import { randomUUID } from "node:crypto";
import type {
	GitFileChange,
	TodoArtifact,
	TodoItem,
	TodoPlan,
	TodoReviewInfo,
	WsParams,
} from "@thinkrail/contracts";
import {
	flatItems,
	groupStatus,
	type Todo as StoredItem,
	type TodoPlan as StoredPlan,
	type TodoPatch,
	TodoStore,
} from "pi-todos/core";
import { suggestPlanSummary } from "../assist";
import { gitStatus, listCommits, readCommitSubject, resolveListedCommit } from "../git";
import { getWorkspace, isChatWorkspace } from "../workspaces";
import {
	enqueueTodoMutation,
	isReviewable,
	pausedReviewPaths,
	runReconcile,
	settleChangeArtifacts,
	unattributedChanges,
} from "./artifacts";
import {
	baselinesOf,
	discardWindows,
	markOtherSessionWindowsShared,
	markSessionWindowsShared,
	observeWindow,
	readWindows,
	removeSessionBaselines,
	type Windows,
} from "./baselines";
import { liveFingerprint, liveIdentity, snapshotFingerprint } from "./liveFingerprint";
import {
	AUTO_CYCLES_TERMINAL,
	clearReviewPending,
	commitReviewTransition,
	dropReviewRecord,
	expiresOnReopen,
	markReviewPending,
	observeReviewStatuses,
	prepareItemReviewRemoval,
	putReviewRecord,
	readAutoCycles,
	readReviewMeta,
	readReviewRecords,
	readReviewState,
	removeSessionReviews,
	restoreReviewRecord,
	setAutoCycles,
	supersedeReview,
	type TodoReviewMeta,
	type TodoReviewRecord,
} from "./reviews";

type ItemRef = WsParams<"todo.review">;
export type ReviewTarget = ItemRef & { autoReReviewed?: boolean; toolResponseId?: string };

function storeFor(workspaceId: string, sessionId: string): TodoStore {
	return new TodoStore(getWorkspace(workspaceId).worktreePath, sessionId);
}

const commitFilesCache = new Map<string, GitFileChange[]>();

async function resolveCommitFiles(
	workspaceId: string,
	sha: string,
): Promise<GitFileChange[] | undefined> {
	const key = `${workspaceId}\u0000${sha}`;
	const hit = commitFilesCache.get(key);
	if (hit) return hit;
	try {
		const files = (await gitStatus(workspaceId, { kind: "commit", sha })).changes;
		commitFilesCache.set(key, files);
		return files;
	} catch {
		return undefined;
	}
}

async function toWireItem(
	workspaceId: string,
	root: string,
	item: StoredItem,
	record: TodoReviewRecord | undefined,
	reviewing: boolean,
): Promise<TodoItem> {
	if (!item.artifacts) return item;
	const artifacts = await Promise.all(
		item.artifacts.map(async (a): Promise<TodoArtifact> => {
			if (a.kind !== "commit" || !a.sha) return a;
			const files = await resolveCommitFiles(workspaceId, a.sha);
			return files ? { ...a, files } : a;
		}),
	);
	const review = reviewInfo(
		item,
		record && currentRecord(record, liveFingerprint(root, item)),
		reviewing,
	);
	return review ? { ...item, artifacts, review } : { ...item, artifacts };
}

function commitShas(item: StoredItem): string[] {
	return (item.artifacts ?? []).flatMap((a) => (a.kind === "commit" && a.sha ? [a.sha] : []));
}

function currentRecord(record: TodoReviewRecord | undefined, fingerprint: string | null) {
	return liveIdentity(record?.liveFingerprint, fingerprint) === "unchanged" ? record : undefined;
}

function reviewInfo(
	item: StoredItem,
	record: TodoReviewRecord | undefined,
	reviewing = false,
): TodoReviewInfo | undefined {
	if (!isReviewable(item)) return undefined;
	const shas = commitShas(item);
	const info: TodoReviewInfo = { state: record?.state ?? "unreviewed", revision: shas.length };
	if (reviewing) info.reviewing = true;
	if (record?.state === "reviewed" && record.reviewedBy) info.reviewedBy = record.reviewedBy;
	if (record) {
		const seen = new Set(record.reviewedShas);
		const unreviewed = shas.filter((sha) => !seen.has(sha));
		if (unreviewed.length > 0) info.unreviewedShas = unreviewed;
		if (record.state === "changes_requested" && record.feedback) info.feedback = record.feedback;
		info.at = record.at;
	}
	return info;
}

async function resolveAdoptedCommits(
	workspaceId: string,
	plan: StoredPlan,
	decorate: (item: StoredItem) => Promise<TodoItem>,
): Promise<TodoItem[]> {
	try {
		const owned = new Set(flatItems(plan).flatMap(commitShas));
		const { commits } = await listCommits(workspaceId);
		const adopted = commits.filter((c) => !owned.has(c.sha));
		if (adopted.length === 0) return [];
		return await Promise.all(
			adopted.map(async (c): Promise<TodoItem> => {
				const id = `commit:${c.sha}`;
				const at = c.committedAt || new Date().toISOString();
				const synthetic: StoredItem = {
					id,
					title: c.subject || c.sha.slice(0, 12),
					status: "done",
					origin: "agent",
					artifacts: [{ kind: "commit", sha: c.sha, ...(c.subject ? { label: c.subject } : {}) }],
					createdAt: at,
					updatedAt: at,
				};
				const wire = await decorate(synthetic);
				return { ...wire, origin: "adopted" };
			}),
		);
	} catch {
		return [];
	}
}

export async function listTodos(params: {
	workspaceId: string;
	sessionId: string;
}): Promise<TodoPlan> {
	await settleChangeArtifacts(params.workspaceId);
	const workspace = getWorkspace(params.workspaceId);
	const root = workspace.worktreePath;
	const plan = new TodoStore(root, params.sessionId).read();
	const { records, meta } = readReviewState(root, params.sessionId);
	let windows: Windows | undefined;
	try {
		windows = readWindows(root, params.sessionId);
	} catch {} // Unreadable windows cannot certify a prior verdict.
	const decorate = (t: StoredItem) =>
		toWireItem(
			params.workspaceId,
			root,
			t,
			windows && windows[t.id]?.paused !== "unknown" ? records[t.id] : undefined,
			t.id in meta.pending,
		);
	const wire: TodoPlan = {
		todos: await Promise.all(plan.todos.map(decorate)),
		groups: await Promise.all(
			plan.groups.map(async (group) => ({
				...group,
				todos: await Promise.all(group.todos.map(decorate)),
				status: groupStatus(group),
			})),
		),
	};
	if (plan.summary) wire.summary = plan.summary;
	if (isChatWorkspace(workspace)) return wire;
	if (windows) {
		try {
			const { changes } = await gitStatus(params.workspaceId, { kind: "uncommitted" });
			const rest = unattributedChanges(changes, plan, baselinesOf(windows));
			if (rest.length) wire.unattributed = rest;
		} catch {} // Git may be unavailable.
	}
	const adoptedCommits = await resolveAdoptedCommits(params.workspaceId, plan, decorate);
	if (adoptedCommits.length > 0) wire.adoptedCommits = adoptedCommits;
	return wire;
}

export function countOpenTodos(params: { workspaceId: string; sessionId: string }): number {
	return openTodoCount(storeFor(params.workspaceId, params.sessionId).read());
}

export function openTodoCount(plan: StoredPlan): number {
	return flatItems(plan).filter((item) => item.status !== "done").length;
}

export function removeSessionTodoWindows(params: {
	workspaceId: string;
	sessionId: string;
}): Promise<void> {
	return enqueueTodoMutation(params.workspaceId, () => {
		const root = getWorkspace(params.workspaceId).worktreePath;
		removeSessionBaselines(root, params.sessionId);
		removeSessionReviews(root, params.sessionId);
	});
}

export function addTodo(params: {
	workspaceId: string;
	sessionId: string;
	title: string;
	note?: string;
}): Promise<TodoItem> {
	return enqueueTodoMutation(params.workspaceId, () => {
		const title = params.title?.trim();
		if (!title) throw new Error("A TODO title is required.");
		const input: { title: string; note?: string; origin: "user" } = {
			title,
			origin: "user",
		};
		if (params.note !== undefined) input.note = params.note;
		return storeFor(params.workspaceId, params.sessionId).add(input);
	});
}

const summaryInFlight = new Map<string, Promise<{ summary: string | null }>>();

// The exact step set a draft was generated from: id + status + the fields fed to the model. Persist only
// if the plan still matches this, so a draft never lands on a plan mutated (steps removed/replaced) mid-call.
function planSummaryFingerprint(items: StoredItem[]): string {
	return JSON.stringify(
		items.map((t) => [t.id, t.status, t.title, t.summary ?? "", t.verification ?? ""]),
	);
}

/**
 * Auto-draft the plan-level summary when the plan is fully done but the agent left none. Best-effort:
 * returns the existing note untouched, `{ summary: null }` when the plan isn't complete / generation
 * fails, or the freshly generated + persisted note. The slow model call runs OUTSIDE the write lock; the
 * final re-check + `setSummary` runs inside `enqueueTodoMutation` and never clobbers an agent-authored
 * note, a plan that re-opened, or a plan whose step set changed mid-call (a fingerprint of the exact
 * steps the draft was built from must still match). One in-flight generation per session; a concurrent
 * caller shares its result.
 */
export async function generateTodoSummary(params: {
	workspaceId: string;
	sessionId: string;
}): Promise<{ summary: string | null }> {
	const { workspaceId, sessionId } = params;
	const plan = storeFor(workspaceId, sessionId).read();
	const existing = plan.summary?.trim();
	if (existing) return { summary: existing };
	const items = flatItems(plan);
	if (items.length === 0 || items.some((t) => t.status !== "done")) return { summary: null };
	const key = `${workspaceId}\u0000${sessionId}`;
	const inFlight = summaryInFlight.get(key);
	if (inFlight) return inFlight;
	const generation = draftTodoSummary(workspaceId, sessionId, items).finally(() =>
		summaryInFlight.delete(key),
	);
	summaryInFlight.set(key, generation);
	return generation;
}

async function draftTodoSummary(
	workspaceId: string,
	sessionId: string,
	items: StoredItem[],
): Promise<{ summary: string | null }> {
	const fingerprint = planSummaryFingerprint(items);
	const text = await suggestPlanSummary(
		items.map((t) => ({ title: t.title, summary: t.summary, verification: t.verification })),
	);
	if (!text) return { summary: null };
	return await enqueueTodoMutation(workspaceId, () => {
		const store = storeFor(workspaceId, sessionId);
		const fresh = store.read();
		if (fresh.summary?.trim()) return { summary: fresh.summary };
		// Discard the draft unless the plan is still the exact all-done step set it was built from.
		if (planSummaryFingerprint(flatItems(fresh)) !== fingerprint) return { summary: null };
		store.setSummary(text);
		return { summary: text };
	});
}

export async function updateTodo(
	params: WsParams<"todo.update">,
	onCompletion?: (ids: string[]) => Promise<void> | void,
): Promise<TodoItem> {
	const { workspaceId, sessionId, id, status } = params;
	const { todo, completed } = await enqueueTodoMutation(workspaceId, async () => {
		const patch: TodoPatch = {};
		if (status !== undefined) patch.status = status;
		if (params.title !== undefined) patch.title = params.title;
		if (params.note !== undefined) patch.note = params.note;
		const root = getWorkspace(workspaceId).worktreePath;
		const store = new TodoStore(root, sessionId);
		const windows = status === undefined ? undefined : readWindows(root, sessionId);
		let restore: (() => void) | undefined;
		let result: ReturnType<typeof store.update>;
		try {
			result = store.update(id, patch, ({ todo, paused }) => {
				if (!windows) return;
				const resume = todo.status === "in_progress" && windows[id]?.paused ? id : undefined;
				const affected = [todo, ...paused].filter(
					(t) =>
						t.id === resume ||
						t.status === "pending" ||
						(t.status === "done" && windows[t.id]?.wire),
				);
				restore = discardWindows(
					root,
					sessionId,
					windows,
					affected.map((t) => t.id),
					pausedReviewPaths(workspaceId, affected),
					resume,
				);
			});
		} catch (err) {
			restore?.();
			throw err;
		}
		if (!result) throw new Error(`No TODO with id "${id}".`);
		const { todo, paused } = result;
		if (!windows) return { todo, completed: [] };
		if (status === "in_progress") {
			observeWindow(root, sessionId, id, status, true);
			markSessionWindowsShared(root, sessionId, id);
			markOtherSessionWindowsShared(root, sessionId);
		}
		const window = windows[id];
		const closing = status === "done" && !!window?.base;
		const retrySeal = !closing && !!(window?.seal || window?.paused);
		const completed =
			status === "done" && retrySeal
				? []
				: observeReviewStatuses(root, sessionId, [todo, ...paused], closing ? id : undefined);
		if (!retrySeal && !(closing && completed.length)) return { todo, completed };
		const closed = await runReconcile(workspaceId, sessionId, id);
		return { todo: store.get(id) ?? todo, completed: closed };
	});
	if (completed.length) await onCompletion?.(completed);
	return todo;
}

const ADOPTED_COMMIT_ID = /^commit:([0-9a-f]{4,64})$/;

function adoptedCommitSha(id: string): string | undefined {
	return ADOPTED_COMMIT_ID.exec(id)?.[1];
}

// origin is "agent": StoredItem has no "adopted"; the wire item gets "adopted" in listTodos. see todos/SPEC.md
function lookupItem(workspaceId: string, id: string, plan: StoredPlan): StoredItem | null {
	const items = flatItems(plan);
	const stored = items.find((item) => item.id === id);
	if (stored) return stored;
	const raw = adoptedCommitSha(id);
	if (!raw) return null;
	const sha = resolveListedCommit(workspaceId, raw);
	if (!sha || id !== `commit:${sha}`) return null;
	if (items.some((item) => commitShas(item).includes(sha))) return null;
	const subject = readCommitSubject(workspaceId, sha);
	if (subject === null) return null;
	const now = new Date().toISOString();
	return {
		id,
		title: subject || sha.slice(0, 12),
		status: "done",
		origin: "agent",
		artifacts: [{ kind: "commit", sha, ...(subject ? { label: subject } : {}) }],
		createdAt: now,
		updatedAt: now,
	};
}

export async function itemTitleOf(
	workspaceId: string,
	sessionId: string,
	id: string,
): Promise<string> {
	await settleChangeArtifacts(workspaceId);
	return lookupItem(workspaceId, id, storeFor(workspaceId, sessionId).read())?.title ?? id;
}

function reviewableItem(
	{ workspaceId, sessionId, id }: ItemRef,
	root = getWorkspace(workspaceId).worktreePath,
	store = new TodoStore(root, sessionId),
) {
	const item = lookupItem(workspaceId, id, store.read());
	if (!item) throw new Error(`No TODO with id "${id}".`);
	if (!isReviewable(item)) throw new Error(`TODO "${id}" has no change set to review.`);
	const window = readWindows(root, sessionId)[item.id];
	if (window?.paused === "unknown")
		throw new DeferredReplacementError("Resume this step with a clean worktree before review.");
	if (item.status === "done" && window)
		throw new DeferredReplacementError(
			"Wait for the step’s changes to finish reconciling before review.",
		);
	return { root, item };
}

function reviewedWatermark(root: string, item: StoredItem, params: ReviewTarget) {
	const { sessionId, id, toolResponseId } = params;
	const pending = readReviewMeta(root, sessionId).pending[id];
	return {
		...(toolResponseId && { toolResponseId }),
		reviewedShas: pending?.shas ?? commitShas(item),
		liveFingerprint: pending?.liveFingerprint ?? snapshotFingerprint(root, item),
	};
}

export function removeTodo(
	params: { workspaceId: string; sessionId: string; id: string },
	isUnderActiveReview: () => boolean = () => false,
): Promise<{ ok: true }> {
	return enqueueTodoMutation(params.workspaceId, () => {
		const root = getWorkspace(params.workspaceId).worktreePath;
		const store = new TodoStore(root, params.sessionId);
		const item = store.get(params.id);
		if (!item) return { ok: true } as const;
		if (item.status === "done") {
			throw new Error(
				`TODO "${params.id}" is already done \u2014 completed steps are the plan's history and can't be removed from the UI.`,
			);
		}
		const removeReview = prepareItemReviewRemoval(root, params.sessionId, params.id);
		if (!removeReview || isUnderActiveReview()) {
			throw new Error(
				`TODO "${params.id}" is currently under review \u2014 cancel or wait for the review to finish before removing it.`,
			);
		}
		const windows = readWindows(root, params.sessionId);
		const restore = discardWindows(root, params.sessionId, windows, [params.id]);
		try {
			if (!store.remove(params.id)) throw new Error(`Could not remove TODO "${params.id}".`);
		} catch (err) {
			restore?.();
			throw err;
		}
		removeReview();
		return { ok: true } as const;
	});
}

export function approveTodoReview(params: ReviewTarget, by?: "agent"): { ok: true } {
	const { root, item } = reviewableItem(params);
	commitReviewTransition(root, params.sessionId, params.id, {
		record: {
			state: "reviewed",
			...reviewedWatermark(root, item, params),
			...(by && params.autoReReviewed ? { autoReReviewed: true } : {}),
			at: new Date().toISOString(),
			...(by ? { reviewedBy: by } : {}),
		},
		autoCycles: "clear",
		clearPending: true,
	});
	return { ok: true } as const;
}

type VerifiedFix = (id: string, reviewId: string, ids: string[], at: number) => boolean;

function needsFollowUp(
	root: string,
	item: StoredItem,
	record: TodoReviewRecord | undefined,
	meta: TodoReviewMeta,
	verified?: VerifiedFix | "defer",
	fingerprint?: string,
): boolean | null {
	const { id } = item;
	if (item.status !== "done" || meta.pending[id] || !isReviewable(item)) return false;
	if (meta.replacements.includes(id)) return true;
	if ((meta.autoCycles[id] ?? 0) <= 0) return false;
	// A missing verdict alone proves nothing: a human can close the last finding.
	const watermark = record ?? meta.droppedWatermarks?.[id];
	if (!watermark) return false;
	const live = fingerprint ?? liveFingerprint(root, item);
	if (live === null) return null;
	if (liveIdentity(watermark.liveFingerprint, live) === "changed") return true;
	if (record && record.state !== "changes_requested") return false;
	const seen = new Set(watermark.reviewedShas);
	if (commitShas(item).some((sha) => !seen.has(sha))) return true;
	const fix = watermark.fix;
	if (!fix?.findingIds.length || fix.completedAt === undefined) return false;
	if (verified === "defer") return null; // Only read findings on the definitive start snapshot.
	return verified?.(id, fix.reviewId, fix.findingIds, fix.completedAt) ?? false;
}

export function listStoredReviewStates(
	workspaceId: string,
	sessionId: string,
	completed?: readonly string[],
	verified?: VerifiedFix | "defer",
) {
	const root = getWorkspace(workspaceId).worktreePath;
	const store = new TodoStore(root, sessionId);
	let items: StoredItem[];
	if (completed?.length === 1 && completed[0]) {
		const target = store.get(completed[0]);
		items = target ? [target] : [];
	} else {
		const targets = completed && new Set(completed);
		items = store.flat().filter(({ id }) => !targets || targets.has(id));
	}
	if (!items.length) return [];
	const paused = completed ? items.filter((t) => t.status !== "done").map((t) => t.id) : [];
	const { records, meta } = readReviewState(root, sessionId, paused);
	const windows = readWindows(root, sessionId);
	return items.map((item) => ({
		id: item.id,
		title: item.title,
		needsFollowUp: !windows[item.id] && needsFollowUp(root, item, records[item.id], meta, verified),
	}));
}

/** Only automatic reviews must also settle the latest commits. */
export function pendingReviewCurrent({ workspaceId, sessionId, id }: ItemRef): boolean {
	const root = getWorkspace(workspaceId).worktreePath;
	const pending = readReviewMeta(root, sessionId).pending[id];
	if (!pending) return false;
	const item = new TodoStore(root, sessionId).get(id);
	if (!item) return true; // Adopted commits have no stored step. Validate membership at verdict.
	if (item.status !== "done" && expiresOnReopen(pending)) {
		observeReviewStatuses(root, sessionId, [item]);
		return false;
	}
	if (
		liveIdentity(pending.liveFingerprint, liveFingerprint(root, item), true) === "changed" ||
		(pending.automatic && commitShas(item).some((sha) => !pending.shas?.includes(sha)))
	) {
		supersedeReview(root, sessionId, id);
		return false;
	}
	return true;
}

export function isDeferredReplacement(
	item: Pick<TodoItem, "id" | "status">,
	meta: TodoReviewMeta,
): boolean {
	return item.status !== "done" && meta.replacements.includes(item.id);
}

export class DeferredReplacementError extends Error {}

function reviewSnapshot(params: ReviewTarget, verified: VerifiedFix | undefined, probe = false) {
	const root = getWorkspace(params.workspaceId).worktreePath;
	const store = new TodoStore(root, params.sessionId);
	const { records, meta } = readReviewState(root, params.sessionId);
	const prior = records[params.id];
	const sameResponse = !!params.toolResponseId && prior?.toolResponseId === params.toolResponseId;
	if (probe && !sameResponse && !prior?.autoReReviewed) return;
	const { item } = reviewableItem(params, root, store);
	if (probe && !sameResponse && item.status !== "done") return;
	if (!probe && isDeferredReplacement(item, meta))
		throw new DeferredReplacementError(
			"Finish the reopened step first. The host will re-review it when done.",
		);
	const fingerprint = snapshotFingerprint(root, item);
	const record = currentRecord(prior, fingerprint);
	const shas = commitShas(item);
	const followUp = needsFollowUp(root, item, prior, meta, verified, fingerprint) === true;
	const completed =
		!!record &&
		!followUp &&
		(sameResponse || (item.status === "done" && !!record.autoReReviewed)) &&
		shas.length === record.reviewedShas.length &&
		shas.every((sha, i) => sha === record.reviewedShas[i]);
	const includeHistory = (meta.autoCycles[item.id] ?? 0) > 0;
	return { root, item, fingerprint, record, shas, followUp, completed, includeHistory };
}

export function alreadyAutoReReviewed(params: ReviewTarget, verified?: VerifiedFix): boolean {
	return reviewSnapshot(params, verified, true)?.completed ?? false;
}

type ReviewStart = {
	pkg: string;
	itemTitle: string;
	followUp: boolean;
	includeHistory: boolean;
	reviewedSha: string;
};

export function startTodoReview(
	params: ReviewTarget,
	verified: VerifiedFix,
	mode: "tool",
): ReviewStart | undefined;
export function startTodoReview(
	params: ReviewTarget,
	verified?: VerifiedFix,
	requireFollowUp?: boolean,
): ReviewStart;
export function startTodoReview(
	params: ReviewTarget,
	verified?: VerifiedFix,
	mode: boolean | "tool" = false,
) {
	const snapshot = reviewSnapshot(params, verified);
	if (!snapshot || (mode === "tool" && snapshot.completed)) return;
	const { root, item, fingerprint, record, shas, followUp } = snapshot;
	if (mode === true && !followUp) throw new DeferredReplacementError("No outstanding follow-up.");
	const automatic = params.autoReReviewed ?? followUp;
	markReviewPending(
		root,
		params.sessionId,
		params.id,
		{ shas, liveFingerprint: fingerprint, ...(automatic && { automatic: true }) },
		followUp,
	);
	return {
		followUp,
		includeHistory: snapshot.includeHistory,
		itemTitle: item.title,
		pkg: renderReviewPackage(item, params.sessionId, record),
		reviewedSha: shas.at(-1) ?? "",
	};
}

export function reviewedShaSuperseded(
	params: { workspaceId: string; sessionId: string; id: string },
	reviewedSha: string,
): boolean {
	if (!reviewedSha) return false;
	let item: StoredItem;
	try {
		item = reviewableItem(params).item;
	} catch {
		return false;
	}
	const shas = commitShas(item);
	return shas.length > 0 && shas.at(-1) !== reviewedSha;
}

export function cancelTodoReview(
	{ workspaceId, sessionId, id }: ItemRef,
	deferOnFailure = false,
): void {
	clearReviewPending(getWorkspace(workspaceId).worktreePath, sessionId, id, deferOnFailure);
}

export function dropTodoReviewVerdict(params: {
	workspaceId: string;
	sessionId: string;
	id: string;
}): void {
	dropReviewRecord(getWorkspace(params.workspaceId).worktreePath, params.sessionId, params.id);
}

export function recordAgentChangesRequested(
	params: ReviewTarget & {
		note?: string;
		fix?: { reviewId: string; findingIds: string[] };
		autoCycles: number;
	},
): { item: StoredItem; terminateRound: () => void } {
	const { root, item } = reviewableItem(params);
	const requestId = randomUUID();
	commitReviewTransition(root, params.sessionId, params.id, {
		record: {
			state: "changes_requested",
			...reviewedWatermark(root, item, params),
			...(params.autoReReviewed ? { autoReReviewed: true } : {}),
			...(params.autoCycles > 0 && params.fix ? { fix: params.fix } : {}),
			...(params.note ? { feedback: params.note } : {}),
			at: new Date().toISOString(),
		},
		autoCycles: params.autoCycles,
		autoCycleRequest: requestId,
		clearPending: true,
	});
	return {
		item,
		terminateRound: () =>
			setAutoCycles(root, params.sessionId, params.id, AUTO_CYCLES_TERMINAL, requestId),
	};
}

export function todoReviewRecord(params: {
	workspaceId: string;
	sessionId: string;
	id: string;
}): TodoReviewRecord | undefined {
	return readReviewRecords(getWorkspace(params.workspaceId).worktreePath, params.sessionId)[
		params.id
	];
}

/** Auto fix→re-review cycles spent on an item, durable independent of the review record (survives
 * the path-list fallback's `finishReviewWindow` — see `todos/artifacts.ts`, `reviews.ts`). */
export function todoReviewAutoCycles(params: {
	workspaceId: string;
	sessionId: string;
	id: string;
}): number | undefined {
	return readAutoCycles(getWorkspace(params.workspaceId).worktreePath, params.sessionId, params.id);
}

export function renderReviewPackage(
	item: StoredItem,
	workerSessionId: string,
	prior: TodoReviewRecord | undefined,
): string {
	const shas = commitShas(item);
	const seen = new Set(prior?.reviewedShas ?? []);
	const fresh = shas.filter((s) => !seen.has(s));
	const paths = (item.artifacts ?? []).flatMap((a) =>
		a.kind === "change" && a.path ? [a.path] : [],
	);
	const changeSet =
		shas.length > 0
			? `commit${shas.length === 1 ? "" : "s"} ${shas.map((s) => s.slice(0, 12)).join(", ")}${paths.length > 0 ? `; uncommitted paths: ${paths.join(", ")}` : ""}`
			: `changed paths: ${paths.join(", ")}`;
	const rereview = prior && fresh.length > 0 && fresh.length < shas.length;
	// Facts-only reference — the reviewer role and output contract live in host/reviewerRole; see planReview.SPEC.
	const adopted = adoptedCommitSha(item.id);
	const subject = adopted
		? `Commit ${adopted.slice(0, 12)} ("${item.title}") of chat ${workerSessionId} belongs to no plan step and awaits review.`
		: `Plan step ${item.id} ("${item.title}") of chat ${workerSessionId} is done and awaits review.`;
	const lines = [
		subject,
		"",
		...(item.note ? [`Step note: ${item.note}`] : []),
		...(item.summary ? [`Worker's completion summary: ${item.summary}`] : []),
		...(item.verification
			? [`Worker's verification claim: ${item.verification} (verify the claim, don't trust it)`]
			: ["Worker reported NO verification — weigh that in your review."]),
		`Change set: ${changeSet}`,
		...(rereview
			? [
					`RE-REVIEW: only ${fresh.map((s) => s.slice(0, 12)).join(", ")} is new since the last verdict — start with that delta.`,
				]
			: []),
	];
	return lines.join("\n");
}

export function requestTodoFix(params: {
	workspaceId: string;
	sessionId: string;
	id: string;
	feedback: string;
}): {
	pkg: string;
	itemTitle: string;
	previous: TodoReviewRecord | undefined;
	requested: TodoReviewRecord;
} {
	const feedback = params.feedback.trim();
	if (!feedback) throw new Error("Fix feedback must not be empty.");
	const { root, item } = reviewableItem(params);
	const requested: TodoReviewRecord = {
		state: "changes_requested",
		reviewedShas: commitShas(item),
		liveFingerprint: snapshotFingerprint(root, item),
		feedback,
		at: new Date().toISOString(),
		requestId: randomUUID(),
	};
	const previous = putReviewRecord(root, params.sessionId, params.id, requested);
	return { pkg: renderFixPackage(item, feedback), itemTitle: item.title, previous, requested };
}

export function rollbackTodoFix(
	params: { workspaceId: string; sessionId: string; id: string },
	previous: TodoReviewRecord | undefined,
	requested: TodoReviewRecord,
): boolean {
	return restoreReviewRecord(
		getWorkspace(params.workspaceId).worktreePath,
		params.sessionId,
		params.id,
		requested,
		previous,
	);
}

export function renderFixPackage(item: StoredItem, feedback: string, followUp?: string): string {
	const shas = commitShas(item);
	const paths = (item.artifacts ?? []).flatMap((a) =>
		a.kind === "change" && a.path ? [a.path] : [],
	);
	const changeSet =
		shas.length > 0
			? `commit${shas.length === 1 ? "" : "s"} ${shas.map((s) => s.slice(0, 12)).join(", ")}${paths.length > 0 ? `; uncommitted paths: ${paths.join(", ")}` : ""}`
			: `changed paths: ${paths.join(", ")}`;
	const lines = [
		`The user reviewed your completed step ${item.id} ("${item.title}") and asked for a fix.`,
		"",
		...(item.note ? [`Step note: ${item.note}`] : []),
		...(item.summary ? [`Your completion summary: ${item.summary}`] : []),
		...(item.verification ? [`Your verification claim: ${item.verification}`] : []),
		`Change set under review: ${changeSet}`,
		"",
		"User feedback:",
		'"""',
		feedback,
		'"""',
		"",
		adoptedCommitSha(item.id)
			? `Address the feedback by revising the change in ${changeSet}: make the fix and commit it. This commit belongs to no plan step, so there is nothing to re-open — your follow-up commit surfaces as a new entry. Leave unrelated commits untouched.`
			: `Address the feedback on THIS step: flip ${item.id} back to in_progress (todo_update), make the fix, then mark it done with a fresh summary AND a fresh commitSubject describing the fix (the revision is its own commit). Do not create a new item for it.${followUp ? ` ${followUp}` : ""}`,
	];
	return lines.join("\n");
}
