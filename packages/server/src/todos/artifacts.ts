import { randomUUID } from "node:crypto";
import type { GitFileChange, PiEvent } from "@thinkrail/contracts";
import { WORKSPACE_INTERNAL_DIR } from "@thinkrail/shared/paths";
import { type Todo, type TodoArtifact, type TodoPlan, TodoStore } from "pi-todos/core";
import {
	gitCommitPaths,
	gitHeadSha,
	gitStatus,
	gitUncommittedPaths,
	listCommitsSince,
} from "../git";
import { logger } from "../log";
import { getWorkspace } from "../workspaces";
import {
	type Baseline,
	markOtherSessionWindowsShared,
	markSessionWindowsSharedOnRecovery,
	observeWindow,
	otherSessionWindows,
	readWindows,
	rememberWindow,
	type Seal,
	type Windows,
	type WorkWindow,
	writeWindows,
} from "./baselines";
import { finishReviewWindow, observeReviewStatuses } from "./reviews";

const log = logger("todos");

export type CommitWindow = (opts: { subject: string; paths: string[] }) => { sha: string } | null;

const isAppStatePath = (path: string): boolean =>
	path === WORKSPACE_INTERNAL_DIR || path.startsWith(`${WORKSPACE_INTERNAL_DIR}/`);

export function isTodoToolEnd(event: PiEvent): boolean {
	return (
		event.type === "tool_execution_end" &&
		typeof event.toolName === "string" &&
		event.toolName.startsWith("todo_")
	);
}

function flatten(plan: TodoPlan): TodoPlan["todos"] {
	return [...plan.todos, ...plan.groups.flatMap((g) => g.todos)];
}

const commitQueues = new Map<string, Promise<void>>();

export function enqueueTodoMutation<T>(workspaceId: string, fn: () => T | Promise<T>): Promise<T> {
	const prev = commitQueues.get(workspaceId);
	let reservation: Promise<void> | undefined;
	let next: Promise<T>;
	if (prev) {
		next = prev.then(fn);
	} else {
		let releaseReservation!: () => void;
		reservation = new Promise<void>((resolve) => {
			releaseReservation = resolve;
		});
		commitQueues.set(workspaceId, reservation);
		next = new Promise<T>((resolve, reject) => {
			try {
				resolve(fn());
			} catch (error) {
				reject(error);
			}
		});
		void next.then(releaseReservation, releaseReservation);
	}
	const tail = next.then(
		() => undefined,
		() => undefined,
	);
	if (reservation && commitQueues.get(workspaceId) !== reservation) return next;
	commitQueues.set(workspaceId, tail);
	void tail.finally(() => {
		if (commitQueues.get(workspaceId) === tail) commitQueues.delete(workspaceId);
	});
	return next;
}

export function isReviewable(item: Todo): boolean {
	return (item.artifacts ?? []).some(
		(a) => (a.kind === "commit" && a.sha) || (a.kind === "change" && a.path),
	);
}

export function pausedReviewPaths(workspaceId: string, items: Todo[]) {
	return (id: string, base: Baseline) => {
		const item = items.find((t) => t.id === id);
		if (base.shared || !item || !isReviewable(item)) return [];
		return gitUncommittedPaths(workspaceId).filter(
			(p) => !isAppStatePath(p) && !base.paths.includes(p),
		);
	};
}

function openWindow(base: Baseline, previous?: WorkWindow): WorkWindow {
	const seal = previous?.seal;
	const paused = previous?.paused?.filter((path) => base.paths.includes(path));
	return { base, ...(seal && { seal }), ...(paused?.length && { paused }) };
}

function captureNewWorkWindow(
	workspaceId: string,
	root: string,
	sessionId: string,
	items: TodoPlan["todos"],
	windows: Windows,
	event?: PiEvent,
): void {
	const active = items.find((item) => item.status === "in_progress");
	if (!active || windows[active.id]?.base) return;
	if (
		windows[active.id]?.wire &&
		event &&
		(event.type !== "tool_execution_end" ||
			event.toolName !== "todo_update" ||
			event.isError ||
			event.result?.details?.startedId !== active.id)
	)
		return;
	const shared = markOtherSessionWindowsShared(root, sessionId);
	// A later targeted reconciliation might close the new window before the older ones.
	const older = Object.values(windows).flatMap((w) => w.base ?? []);
	for (const baseline of older) baseline.shared = true;
	try {
		const base = {
			windowId: randomUUID(),
			paths: gitUncommittedPaths(workspaceId).filter((path) => !isAppStatePath(path)),
			head: gitHeadSha(workspaceId),
			...(shared && { shared }),
		};
		windows[active.id] = openWindow(base, windows[active.id]);
		writeWindows(root, sessionId, windows);
	} catch (err) {
		if (older.length) markSessionWindowsSharedOnRecovery(root, sessionId);
		throw err;
	}
}

export function maybeAttachChangeArtifacts(
	workspaceId: string,
	sessionId: string,
	event?: PiEvent,
): Promise<string[]> {
	let windowless: string[] = [];
	try {
		const root = getWorkspace(workspaceId).worktreePath;
		const items = flatten(new TodoStore(root, sessionId).read());
		for (const item of items) {
			observeWindow(root, sessionId, item.id, item.status);
		}
		// Classify before consuming a done edge: a queued pass can close the window before ours.
		let windows: Windows;
		try {
			const capture = pausedReviewPaths(workspaceId, items);
			windows = readWindows(root, sessionId, (id, base) => {
				try {
					return capture(id, base);
				} catch (err) {
					log.warn(`todo paused paths unavailable (${sessionId}/${id})`, err);
					return [];
				}
			});
		} catch (err) {
			// An uncaptured step may finish before older windows in this same queue close.
			if (items.some((item) => item.status === "in_progress")) {
				markSessionWindowsSharedOnRecovery(root, sessionId);
				markOtherSessionWindowsShared(root, sessionId);
			}
			observeReviewStatuses(
				root,
				sessionId,
				items.filter((item) => item.status !== "done"),
			);
			throw err;
		}
		const targets = observeReviewStatuses(
			root,
			sessionId,
			items.filter(
				(item) => item.status !== "done" || !(windows[item.id]?.seal || windows[item.id]?.paused),
			),
		);
		windowless = targets.filter((id) => !windows[id]?.base);
		captureNewWorkWindow(workspaceId, root, sessionId, items, windows, event);
	} catch {
		log.warn(`todo work-window capture skipped (${workspaceId}/${sessionId})`);
	}
	return enqueueTodoMutation(workspaceId, async () => {
		const completed = await runReconcile(workspaceId, sessionId);
		return [...new Set([...completed, ...windowless])];
	});
}

export async function settleChangeArtifacts(workspaceId: string): Promise<void> {
	let current = commitQueues.get(workspaceId);
	while (current) {
		await current;
		const next = commitQueues.get(workspaceId);
		if (next === current) return;
		current = next;
	}
}

export async function runReconcile(
	workspaceId: string,
	sessionId: string,
	onlyId?: string,
): Promise<string[]> {
	const completed: string[] = [];
	try {
		const root = getWorkspace(workspaceId).worktreePath;
		const store = new TodoStore(root, sessionId);
		await reconcileChangeArtifacts(
			store,
			root,
			sessionId,
			async () =>
				(await gitStatus(workspaceId, { kind: "uncommitted" })).changes.map((c) => c.path),
			({ subject, paths }) => gitCommitPaths(workspaceId, subject, paths),
			() => gitHeadSha(workspaceId),
			false,
			(head) => listCommitsSince(workspaceId, head),
			(id) => completed.push(id),
			onlyId,
		);
	} catch {
		log.warn(`todo change-artifacts skipped (${workspaceId}/${sessionId})`);
	}
	return completed;
}

export function unattributedChanges(
	changes: GitFileChange[],
	plan: TodoPlan,
	baselines: Record<string, Baseline>,
): GitFileChange[] {
	const items = flatten(plan);
	const attributed = new Set(
		items.flatMap((t) =>
			(t.artifacts ?? []).flatMap((a) => (a.kind === "change" && a.path ? [a.path] : [])),
		),
	);
	const openWindows = items.flatMap((t) => {
		const base = baselines[t.id];
		return t.status === "in_progress" && base ? [base] : [];
	});
	return changes.filter(
		(c) =>
			!isAppStatePath(c.path) &&
			!attributed.has(c.path) &&
			openWindows.every((b) => b.paths.includes(c.path)),
	);
}

export type WindowCommits = (head: string | null) => Promise<{ sha: string; subject: string }[]>;

function mergeSealed(todo: Todo, seal: Seal, owned: Set<string>): TodoArtifact[] | undefined {
	const existing = todo.artifacts ?? [];
	const artifacts = existing.filter(
		(a) => a.kind !== "change" || !a.path || !seal.removed.includes(a.path),
	);
	const kept = artifacts.length;
	for (const { sha, label } of seal.commits) {
		if (owned.has(sha)) continue;
		artifacts.push({ kind: "commit", sha, label });
		owned.add(sha);
	}
	const live = new Set(artifacts.filter((a) => a.kind === "change").map((a) => a.path));
	for (const path of seal.paths) {
		if (!live.has(path)) artifacts.push({ kind: "change", path });
	}
	return kept === existing.length && kept === artifacts.length ? undefined : artifacts;
}

export async function reconcileChangeArtifacts(
	store: TodoStore,
	root: string,
	sessionId: string,
	getChangedPaths: () => Promise<string[]>,
	commit?: CommitWindow,
	getHead: () => string | null = () => null,
	openMissingWorkWindow = true,
	windowCommits?: WindowCommits,
	onCompletion?: (id: string) => void,
	onlyId?: string,
): Promise<void> {
	const plan = store.read();
	let planFingerprint = JSON.stringify(plan);
	const planUnchanged = (): boolean => JSON.stringify(store.read()) === planFingerprint;
	const windows = readWindows(root, sessionId);
	let persisted = JSON.stringify(windows);
	const unchanged = (): boolean =>
		planUnchanged() && JSON.stringify(readWindows(root, sessionId)) === persisted;
	const flushWindows = (): boolean => {
		if (!unchanged()) return false;
		writeWindows(root, sessionId, windows);
		persisted = JSON.stringify(windows);
		return true;
	};
	let changed: string[] | null = null;
	const currentChanged = async (): Promise<string[]> =>
		(changed ??= (await getChangedPaths()).filter((p) => !isAppStatePath(p)));

	const items = flatten(plan);
	const owned = new Set(
		items.flatMap((t) =>
			(t.artifacts ?? []).flatMap((a) => (a.kind === "commit" && a.sha ? [a.sha] : [])),
		),
	);
	const liveIds = new Set(items.map((t) => t.id));
	const orphans = Object.entries(windows).filter(([id]) => !liveIds.has(id));
	if (orphans.length) {
		for (const [id] of orphans) delete windows[id];
		try {
			if (!flushWindows()) return;
		} catch (err) {
			for (const [id, remove] of orphans) rememberWindow(root, sessionId, id, { remove });
			throw err;
		}
	}
	const closeSeal = (todo: Todo, seal: Seal): boolean => {
		const window = windows[todo.id];
		if (!window || !unchanged()) return false;
		const artifacts = mergeSealed(todo, seal, owned);
		if (artifacts) {
			if (!store.update(todo.id, { artifacts })) return false;
			todo.artifacts = artifacts;
			planFingerprint = JSON.stringify(store.read());
		}
		delete window.seal;
		if (!window.base && !window.wire && !window.paused) delete windows[todo.id];
		if (!flushWindows()) return false;
		const done = todo.status === "done" && !window.base && !window.paused;
		if (done) {
			const liveTarget = seal.paths.length ? todo.id : undefined;
			if (!seal.interrupted || observeReviewStatuses(root, sessionId, [todo], liveTarget).length)
				onCompletion?.(todo.id);
			if (seal.interrupted && !seal.paths.length) return true;
		} else if (!seal.firstLive) return true;
		try {
			finishReviewWindow(root, sessionId, todo, done ? seal : { ...seal, interrupted: true });
		} catch (err) {
			log.warn(`todo review maintenance skipped (${sessionId}/${todo.id})`, err);
		}
		return true;
	};
	// An uncaptured active step also blocks exclusivity for the whole pass.
	const soleWindow =
		Object.values(windows).filter((w) => w.base || w.wire).length === 1 &&
		!items.some((item) => item.status === "in_progress");
	for (const todo of items) {
		const { id } = todo;
		if (onlyId !== undefined && id !== onlyId) continue;
		const prior = windows[id]?.seal;
		if (prior && !closeSeal(todo, prior)) return;
		const window = windows[id];
		const { base, paused } = window ?? {};
		if (todo.status === "in_progress") {
			if (!base && !window?.wire && openMissingWorkWindow) {
				const paths = await currentChanged();
				if (!unchanged()) return;
				const shared = markOtherSessionWindowsShared(root, sessionId);
				const base = { windowId: randomUUID(), paths, head: getHead(), ...(shared && { shared }) };
				windows[id] = openWindow(base, window);
				if (!flushWindows()) return;
			}
			continue;
		}
		if (!window) continue;
		if ((!base && !paused) || todo.status !== "done") {
			if (!paused) {
				delete windows[id];
				if (!flushWindows()) return;
			}
			continue;
		}
		const now = await currentChanged();
		if (!unchanged()) return;
		const deltaPaths = base ? now.filter((path) => !base.paths.includes(path)) : [];
		const exclusive = base && soleWindow && !base.shared && !otherSessionWindows(root, sessionId);
		const commits: Seal["commits"] = [];
		if (windowCommits && exclusive && base.head) {
			const ranged = await windowCommits(base.head);
			if (!unchanged()) return;
			for (const c of ranged) {
				if (!owned.has(c.sha)) commits.push({ sha: c.sha, label: c.subject || todo.title });
			}
		}
		const committed =
			commit && exclusive && deltaPaths.length > 0 && base.paths.every((p) => !now.includes(p))
				? commit({
						subject: (todo.commitSubject ?? todo.title).split(/[\r\n]/u, 1)[0] ?? "",
						paths: deltaPaths,
					})
				: null;
		if (committed) {
			changed = null;
			commits.push({ sha: committed.sha, label: todo.title });
		}
		const live = new Set(committed ? [] : now);
		const paths = committed ? [] : [...deltaPaths];
		for (const path of paused ?? []) {
			if (live.has(path) && !paths.includes(path)) paths.push(path);
		}
		const removed =
			commits.length || deltaPaths.length
				? (todo.artifacts ?? []).flatMap((a) =>
						a.kind === "change" && a.path && !live.has(a.path) ? [a.path] : [],
					)
				: [];
		const seal: Seal = {
			commits,
			paths,
			removed,
			...(!base && { interrupted: true }),
			...(paths.length &&
				!todo.artifacts?.some((a) => a.kind === "change" && a.path) && { firstLive: true }),
		};
		windows[id] = { seal };
		let saved = false;
		try {
			saved = flushWindows();
		} finally {
			if (!saved) rememberWindow(root, sessionId, id, { checkpoint: { original: window, seal } });
		}
		if (!saved || !closeSeal(todo, seal)) return;
	}
}
