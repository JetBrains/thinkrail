import { randomUUID } from "node:crypto";
import type { GitFileChange, PiEvent } from "@thinkrail/contracts";
import { WORKSPACE_INTERNAL_DIR } from "@thinkrail/shared/paths";
import {
	type Todo,
	type TodoArtifact,
	type TodoPlan,
	TodoStore,
	type TodoUpdateResult,
} from "pi-todos/core";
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
	hasPendingWindowEdits,
	markOtherSessionWindowsShared,
	markSessionWindowsSharedOnRecovery,
	newlyDirty,
	observeWindow,
	otherSessionWindows,
	readWindows,
	rememberWindow,
	resumedPaths,
	type Seal,
	type Windows,
	type WorkWindow,
	writeWindows,
} from "./baselines";
import { finishReviewWindow, observeReviewStatuses } from "./reviews";
import { retry } from "./sidecar";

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

// A single tool end may pause one step and start another on the very same dirt.
function dirtyPaths(workspaceId: string) {
	let paths: string[] | undefined;
	return () =>
		(paths ??= retry(() => gitUncommittedPaths(workspaceId)).filter((p) => !isAppStatePath(p)));
}

export function pausedReviewPaths(workspaceId: string, items: Todo[], capture?: () => string[]) {
	const read = capture ?? dirtyPaths(workspaceId);
	return (id: string) => {
		const item = items.find((t) => t.id === id);
		if (!item || !isReviewable(item)) return [];
		try {
			return read();
		} catch {
			if (!capture) throw new Error("Cannot read worktree paths for this TODO update.");
			log.warn(`todo paused paths unavailable (${workspaceId}/${id})`);
			return "unknown" as const;
		}
	};
}

function openWindow(
	paths: string[],
	head: string | null,
	shared: boolean,
	previous?: WorkWindow,
): WorkWindow {
	const base = { windowId: randomUUID(), paths, head, ...(shared && { shared }) };
	const seal = previous?.seal;
	const paused = resumedPaths(previous?.paused, paths);
	const owner = paused === "unknown" ? { wire: true } : { base };
	return { ...owner, ...(seal && { seal }), ...(paused?.length && { paused }) };
}

export function maybeAttachChangeArtifacts(
	workspaceId: string,
	sessionId: string,
	event?: PiEvent,
): Promise<string[]> {
	let windowless: string[] = [];
	let missingPlan = false;
	try {
		const root = getWorkspace(workspaceId).worktreePath;
		const store = new TodoStore(root, sessionId);
		const details: (TodoUpdateResult & { startedId?: string }) | undefined =
			event?.type === "tool_execution_end" && event.toolName === "todo_update" && !event.isError
				? event.result?.details
				: undefined;
		// TodoStore returns an empty plan on I/O failure. Never lose a tool-observed reopen.
		let items = flatten(store.read());
		if (!items.length) items = flatten(store.read());
		if (!items.length && details?.todo) {
			missingPlan = true;
			items = [details.todo, ...(details.paused ?? [])];
		}
		const active = items.find((item) => item.status === "in_progress");
		for (const { id, status } of items) observeWindow(root, sessionId, id, status);
		const capture = dirtyPaths(workspaceId);
		let windows: Windows | undefined;
		try {
			windows = readWindows(root, sessionId, pausedReviewPaths(workspaceId, items, capture));
		} catch (err) {
			if (active) {
				markSessionWindowsSharedOnRecovery(root, sessionId);
				markOtherSessionWindowsShared(root, sessionId);
			}
			throw err;
		} finally {
			// Always observe reopens. Only consume windowless edges here: a queued closure
			// consumes its own edge after the seal drains, even if classification failed.
			windowless = observeReviewStatuses(
				root,
				sessionId,
				items.filter(({ id, status }) => status !== "done" || (windows && !windows[id])),
			);
		}
		const current = active && windows[active.id];
		if (
			active &&
			!current?.base &&
			(!current?.wire || !event || details?.startedId === active.id)
		) {
			const shared = markOtherSessionWindowsShared(root, sessionId);
			const older = Object.values(windows).flatMap((w) => w.base ?? []);
			for (const baseline of older) baseline.shared = true;
			try {
				const paths = capture();
				const head = retry(() => gitHeadSha(workspaceId));
				windows[active.id] = openWindow(paths, head, shared, current);
				writeWindows(root, sessionId, windows);
			} catch (err) {
				if (older.length) markSessionWindowsSharedOnRecovery(root, sessionId);
				throw err;
			}
		}
		// An idle queue would synchronously reread the same plan and windows. An active
		// owner alone has nothing to drain. Never skip queued work or a failed write.
		if (
			!commitQueues.has(workspaceId) &&
			!hasPendingWindowEdits(root, sessionId) &&
			Object.keys(windows).every((id) => id === active?.id && !current?.seal)
		) {
			return Promise.resolve(windowless);
		}
	} catch {
		log.warn(`todo work-window capture skipped (${workspaceId}/${sessionId})`);
	}
	return enqueueTodoMutation(workspaceId, async () => {
		const completed = await runReconcile(workspaceId, sessionId, undefined, missingPlan);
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
	requireNonemptyPlan = false,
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
			requireNonemptyPlan,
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
	const removed = new Set(seal.removed);
	const artifacts = existing.filter((a) => a.kind !== "change" || !a.path || !removed.has(a.path));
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
	requireNonemptyPlan = false,
): Promise<void> {
	const plan = store.read();
	const items = flatten(plan);
	// After a partial tool observation, another empty read cannot authorize orphan pruning.
	if (requireNonemptyPlan && !items.length) return;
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
		if (!window) return false;
		const artifacts = mergeSealed(todo, seal, owned);
		if (artifacts) {
			if (!unchanged()) return false;
			const result = store.update(todo.id, { artifacts });
			if (!result) return false;
			// Compare the exact store result on flush, not a fresh read which could include drift.
			delete todo.artifacts;
			Object.assign(todo, result.todo);
			planFingerprint = JSON.stringify(plan);
		}
		delete window.seal;
		if (!window.base && !window.wire && !window.paused) delete windows[todo.id];
		if (!flushWindows()) return false;
		const done = todo.status === "done" && !window.base && !window.paused;
		if (done && !seal.interrupted) onCompletion?.(todo.id);
		try {
			finishReviewWindow(root, sessionId, todo, seal, done, onCompletion);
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
				windows[id] = openWindow(paths, getHead(), shared, window);
				if (!flushWindows()) return;
			}
			continue;
		}
		if (!window || paused === "unknown") continue;
		if ((!base && !paused) || todo.status !== "done") {
			if (!paused) {
				delete windows[id];
				if (!flushWindows()) return;
			}
			continue;
		}
		const now = await currentChanged();
		if (!unchanged()) return;
		const deltaPaths = base ? newlyDirty(now, base) : [];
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
			commit && exclusive && deltaPaths.length > 0 && now.length === deltaPaths.length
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
		const paths = new Set(committed ? [] : deltaPaths);
		for (const path of paused ?? []) if (live.has(path)) paths.add(path);
		const ownedPaths = (todo.artifacts ?? []).flatMap((a) =>
			a.kind === "change" && a.path ? [a.path] : [],
		);
		const seal: Seal = {
			commits,
			paths: [...paths],
			removed: commits.length || deltaPaths.length ? ownedPaths.filter((p) => !live.has(p)) : [],
			...(!base && { interrupted: true }),
			...(paths.size && !ownedPaths.length && { firstLive: true }),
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
