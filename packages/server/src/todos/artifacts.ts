import type { GitFileChange, PiEvent } from "@thinkrail/contracts";
import { WORKSPACE_INTERNAL_DIR } from "@thinkrail/shared/paths";
import { type TodoArtifact, type TodoPlan, TodoStore } from "pi-todos/core";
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
	otherSessionWindows,
	readBaselines,
	writeBaselines,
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

function captureNewWorkWindow(
	workspaceId: string,
	root: string,
	sessionId: string,
	items: TodoPlan["todos"],
	baselines: Record<string, Baseline>,
): void {
	const active = items.find((item) => item.status === "in_progress");
	if (!active || baselines[active.id]) return;
	const shared = markOtherSessionWindowsShared(root, sessionId);
	// A later targeted reconciliation might close the new window before the older ones.
	const older = Object.values(baselines);
	for (const baseline of older) baseline.shared = true;
	try {
		baselines[active.id] = {
			paths: gitUncommittedPaths(workspaceId).filter((path) => !isAppStatePath(path)),
			head: gitHeadSha(workspaceId),
			...(shared && { shared }),
		};
		writeBaselines(root, sessionId, baselines);
	} catch (err) {
		if (older.length) markSessionWindowsSharedOnRecovery(root, sessionId);
		throw err;
	}
}

export function maybeAttachChangeArtifacts(
	workspaceId: string,
	sessionId: string,
): Promise<string[]> {
	let windowless: string[] = [];
	try {
		const root = getWorkspace(workspaceId).worktreePath;
		const items = flatten(new TodoStore(root, sessionId).read());
		// Classify before consuming a done edge: a queued pass can close the window before ours.
		let windows: Record<string, Baseline>;
		try {
			windows = readBaselines(root, sessionId);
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
		const targets = observeReviewStatuses(root, sessionId, items);
		windowless = targets.filter((id) => !windows[id]);
		captureNewWorkWindow(workspaceId, root, sessionId, items, windows);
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

function hasChangeSet(artifacts: TodoArtifact[] | undefined): boolean {
	return artifacts?.some((a) => a.kind === "change" || a.kind === "commit") ?? false;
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
	const acceptPlanWrite = (): void => {
		planFingerprint = JSON.stringify(store.read());
	};
	const baselines = readBaselines(root, sessionId);
	let persistedBaselineFingerprint = JSON.stringify(baselines);
	const baselinesUnchanged = (): boolean =>
		JSON.stringify(readBaselines(root, sessionId)) === persistedBaselineFingerprint;
	let baselinesDirty = false;
	const flushBaselines = (): boolean => {
		if (!baselinesDirty) return true;
		if (!planUnchanged()) return false;
		if (!baselinesUnchanged()) return false;
		writeBaselines(root, sessionId, baselines);
		persistedBaselineFingerprint = JSON.stringify(baselines);
		baselinesDirty = false;
		return true;
	};
	const dropBaseline = (id: string): void => {
		if (baselines[id] === undefined) return;
		delete baselines[id];
		baselinesDirty = true;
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
	for (const id of Object.keys(baselines)) {
		if (!liveIds.has(id)) dropBaseline(id);
	}
	if (!flushBaselines()) return;
	// A done window can outlive its status until the queue drains. Keep conflicts for the
	// whole pass, including an active step whose capture failed or was skipped on the wire.
	const soleWindow =
		Object.keys(baselines).length === 1 && !items.some((item) => item.status === "in_progress");
	for (const todo of items) {
		if (onlyId !== undefined && todo.id !== onlyId) continue;
		if (todo.status === "in_progress") {
			if (!baselines[todo.id] && openMissingWorkWindow) {
				const paths = await currentChanged();
				if (!planUnchanged() || !baselinesUnchanged()) return;
				const shared = markOtherSessionWindowsShared(root, sessionId);
				baselines[todo.id] = { paths, head: getHead(), ...(shared && { shared }) };
				baselinesDirty = true;
			}
			if (!flushBaselines()) return;
			continue;
		}
		if (todo.status !== "done") {
			dropBaseline(todo.id);
			if (!flushBaselines()) return;
			continue;
		}
		const base: Baseline | undefined = baselines[todo.id];
		dropBaseline(todo.id);
		const existing = todo.artifacts ?? [];
		if (hasChangeSet(existing) && base === undefined) continue;
		const now = await currentChanged();
		if (!planUnchanged() || !baselinesUnchanged()) return;
		const deltaPaths = base ? now.filter((path) => !base.paths.includes(path)) : [];
		const exclusive = soleWindow && base && !base.shared && !otherSessionWindows(root, sessionId);
		const commits: TodoArtifact[] = [];
		if (windowCommits && base?.head && exclusive) {
			const ranged = await windowCommits(base.head);
			if (!planUnchanged() || !baselinesUnchanged()) return;
			for (const c of ranged) {
				if (owned.has(c.sha)) continue;
				owned.add(c.sha);
				commits.push({ kind: "commit", sha: c.sha, label: c.subject || todo.title });
			}
		}
		const committed =
			commit && deltaPaths.length > 0 && base?.paths.every((p) => !now.includes(p)) && exclusive
				? commit({
						subject: (todo.commitSubject ?? todo.title).split(/[\r\n]/u, 1)[0] ?? "",
						paths: deltaPaths,
					})
				: null;
		if (committed) {
			owned.add(committed.sha);
			changed = null;
			commits.push({ kind: "commit", sha: committed.sha, label: todo.title });
		}
		const changes = committed
			? []
			: deltaPaths.map((path): TodoArtifact => ({ kind: "change", path }));
		if (commits.length || changes.length) {
			const preserved = existing.filter(
				(a) =>
					a.kind !== "change" || (a.path && base?.paths.includes(a.path) && now.includes(a.path)),
			);
			todo.artifacts = [...preserved, ...commits, ...changes];
			store.update(todo.id, { artifacts: todo.artifacts });
			acceptPlanWrite();
		}
		if (!flushBaselines()) return;
		if (base) {
			// Closure is durable now. No later pass will report this window, even if review upkeep fails.
			onCompletion?.(todo.id);
			try {
				finishReviewWindow(root, sessionId, todo);
			} catch (err) {
				log.warn(`todo review maintenance skipped (${sessionId}/${todo.id})`, err);
			}
		}
	}
}
