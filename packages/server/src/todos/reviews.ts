import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { WORKSPACE_TODOS_DIR } from "@thinkrail/shared/paths";
import type { Todo } from "pi-todos/core";
import { logger } from "../log";
import type { Seal } from "./baselines";
import { liveFingerprint, liveIdentity, NO_LIVE_PATHS } from "./liveFingerprint";
import { PendingEdits, readSidecar, retry, strings, writeSidecar } from "./sidecar";

const log = logger("todos");
const REVIEWS_SUFFIX = ".reviews.json";

interface ReviewWatermark {
	reviewedShas: string[];
	liveFingerprint?: string;
	fix?: { reviewId: string; findingIds: string[]; completedAt?: number };
}

export interface TodoReviewRecord extends ReviewWatermark {
	state: "reviewed" | "changes_requested";
	toolResponseId?: string;
	feedback?: string;
	at: string;
	reviewedBy?: "agent";
	autoReReviewed?: true;
	requestId?: string;
}

interface PendingReview {
	at: string;
	shas?: string[];
	liveFingerprint?: string;
	automatic?: true;
}

export interface TodoReviewMeta {
	replacements: string[];
	autoCycles: Record<string, number>;
	droppedWatermarks?: Record<string, ReviewWatermark>;
	pending: Record<string, PendingReview>;
}

/** `autoCycles` value of an item whose automatic fix rounds are over: the human decides. */
export const AUTO_CYCLES_TERMINAL = -1;

interface ReviewsFile extends Partial<TodoReviewMeta> {
	version: 2;
	items: Record<string, TodoReviewRecord>;
	awaitingDone?: string[];
	// Auto fix→re-review cycles spent per item, kept OUTSIDE `items` on purpose: a redo that can't be
	// committed (shared window / foreign dirt) drops the item's `items` entry entirely so the item reads
	// `unreviewed` again (no sha to watermark a path-list delta against — see `todos/artifacts.ts`), but
	// the auto-cycle cap must survive that reset, else the dropped record silently regrants a spent cycle.
	// Value = fix rounds delivered, or AUTO_CYCLES_TERMINAL. Version 1 used `2` as its terminal mark.
	autoCycleRequests?: Record<string, string>;
}

// The session id was validated as a safe path segment by `TodoStore` before any record exists.
function reviewsPath(root: string, sessionId: string): string {
	return join(root, WORKSPACE_TODOS_DIR, `${sessionId}${REVIEWS_SUFFIX}`);
}

function isFix(raw: unknown): boolean {
	if (typeof raw !== "object" || raw === null) return false;
	const fix = raw as Record<string, unknown>;
	return (
		typeof fix.reviewId === "string" &&
		strings(fix.findingIds) &&
		(fix.completedAt === undefined || typeof fix.completedAt === "number")
	);
}

function isWatermark(raw: unknown): raw is ReviewWatermark {
	if (typeof raw !== "object" || raw === null) return false;
	const o = raw as Record<string, unknown>;
	return (
		strings(o.reviewedShas) &&
		(o.fix === undefined || isFix(o.fix)) &&
		(o.liveFingerprint === undefined || typeof o.liveFingerprint === "string")
	);
}

function isRecord(raw: unknown): raw is TodoReviewRecord {
	if (typeof raw !== "object" || raw === null) return false;
	const o = raw as Record<string, unknown>;
	return (
		isWatermark(o) &&
		(o.state === "reviewed" || o.state === "changes_requested") &&
		(o.toolResponseId === undefined || typeof o.toolResponseId === "string") &&
		(o.feedback === undefined || typeof o.feedback === "string") &&
		(o.reviewedBy === undefined || o.reviewedBy === "agent") &&
		(o.autoReReviewed === undefined || o.autoReReviewed === true) &&
		(o.requestId === undefined || typeof o.requestId === "string") &&
		typeof o.at === "string"
	);
}

function parseAutoCycles(raw: unknown, legacy: boolean): Record<string, number> | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const autoCycles = Object.fromEntries(
		Object.entries(raw)
			.filter((entry): entry is [string, number] => typeof entry[1] === "number")
			.map(([id, n]) => [id, legacy && n >= 2 ? AUTO_CYCLES_TERMINAL : n]),
	);
	return Object.keys(autoCycles).length > 0 ? autoCycles : undefined;
}

function readDiskFile(path: string): ReviewsFile {
	const text = readSidecar(path);
	if (!text) return { version: 2, items: {} };
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return { version: 2, items: {} };
		const o = parsed as Record<string, unknown>;
		const items: Record<string, TodoReviewRecord> = {};
		if (typeof o.items === "object" && o.items !== null) {
			for (const [id, value] of Object.entries(o.items)) {
				if (isRecord(value)) items[id] = value;
			}
		}
		const file: ReviewsFile = { version: 2, items };
		if (typeof o.pending === "object" && o.pending !== null) {
			const pending: ReviewsFile["pending"] = {};
			for (const [id, value] of Object.entries(o.pending)) {
				const entry = value as Record<string, unknown> | null;
				const at = entry?.at;
				if (typeof at !== "string") continue;
				pending[id] = {
					at,
					...(strings(entry?.shas) && { shas: entry.shas }),
					...(entry?.automatic === true && { automatic: true }),
					...(typeof entry?.liveFingerprint === "string" && {
						liveFingerprint: entry.liveFingerprint,
					}),
				};
			}
			if (Object.keys(pending).length > 0) file.pending = pending;
		}
		if (Array.isArray(o.replacements))
			file.replacements = o.replacements.filter((id) => typeof id === "string");
		const autoCycles = parseAutoCycles(o.autoCycles, o.version !== 2);
		if (Array.isArray(o.awaitingDone))
			file.awaitingDone = o.awaitingDone.filter(
				(id) =>
					typeof id === "string" &&
					(file.replacements?.includes(id) || (autoCycles?.[id] ?? 0) > 0),
			);
		if (autoCycles) file.autoCycles = autoCycles;
		if (autoCycles && typeof o.droppedWatermarks === "object" && o.droppedWatermarks) {
			for (const [id, watermark] of Object.entries(o.droppedWatermarks)) {
				if ((autoCycles[id] ?? 0) <= 0 || !isWatermark(watermark)) continue;
				file.droppedWatermarks ??= {};
				file.droppedWatermarks[id] = watermark;
			}
		}
		if (autoCycles && typeof o.autoCycleRequests === "object" && o.autoCycleRequests) {
			for (const [id, request] of Object.entries(o.autoCycleRequests)) {
				if ((autoCycles[id] ?? 0) <= 0 || typeof request !== "string") continue;
				file.autoCycleRequests ??= {};
				file.autoCycleRequests[id] = request;
			}
		}
		return file;
	} catch {
		return { version: 2, items: {} };
	}
}

// Replay missed transitions, never an old sidecar snapshot. Every writer reads synchronously first.
type Transition = "open" | "done" | "reopenedDone" | "defer" | "cancel";
const unwritten = new PendingEdits<Transition>();
const completions = new PendingEdits<{
	round: string;
	completedAt?: number;
	reviewedCommitOnly: boolean;
	dropped: boolean;
}>();

function fixRound(file: ReviewsFile, id: string, fix: NonNullable<ReviewWatermark["fix"]>) {
	return JSON.stringify([
		file.autoCycleRequests?.[id],
		file.autoCycles?.[id],
		fix.reviewId,
		fix.findingIds,
	]);
}

function readFile(root: string, sessionId: string): ReviewsFile {
	const path = reviewsPath(root, sessionId);
	const file = readDiskFile(path);
	unwritten.replay(path, (id, transition) => applyTransition(file, id, transition));
	completions.replay(path, (id, { round, completedAt, reviewedCommitOnly, dropped }) => {
		const record = file.items[id];
		const watermark = record ?? file.droppedWatermarks?.[id];
		const fix = watermark?.fix;
		if (!fix || fixRound(file, id, fix) !== round) return false;
		// First-live proof survives a pause or a completion in the same millisecond.
		let changed = false;
		if (
			completedAt !== undefined &&
			(fix.completedAt === undefined || fix.completedAt < completedAt)
		) {
			fix.completedAt = completedAt;
			changed = true;
		}
		if (reviewedCommitOnly && watermark.liveFingerprint === undefined) {
			watermark.liveFingerprint = NO_LIVE_PATHS;
			changed = true;
		}
		if (record && dropped) {
			discardVerdict(file, id, record);
			changed = true;
		}
		return changed;
	});
	return file;
}

function writeFile(root: string, sessionId: string, file: ReviewsFile): void {
	const path = reviewsPath(root, sessionId);
	const empty =
		Object.keys(file.items).length === 0 &&
		Object.keys(file.pending ?? {}).length === 0 &&
		!file.replacements?.length &&
		Object.keys(file.autoCycles ?? {}).length === 0;
	writeSidecar(path, empty ? undefined : file);
	unwritten.delete(path);
	completions.delete(path);
}

function persistTransitions(root: string, sessionId: string, file: ReviewsFile): void {
	const path = reviewsPath(root, sessionId);
	if (!unwritten.has(path) && !completions.has(path)) return;
	try {
		retry(() => writeFile(root, sessionId, file));
	} catch (err) {
		log.warn(`todo review maintenance failed (${sessionId})`, err);
	}
}

export function readReviewState(root: string, sessionId: string, pausedCompletions: string[] = []) {
	const file = readFile(root, sessionId);
	for (const id of pausedCompletions) {
		if (applyTransition(file, id, "defer"))
			unwritten.remember(reviewsPath(root, sessionId), id, "defer");
	}
	persistTransitions(root, sessionId, file);
	const { pending = {}, replacements = [], autoCycles = {} } = file;
	const meta: TodoReviewMeta = { pending, replacements, autoCycles };
	if (file.droppedWatermarks) meta.droppedWatermarks = file.droppedWatermarks;
	return { records: file.items, meta };
}

export function readReviewMeta(root: string, sessionId: string): TodoReviewMeta {
	return readReviewState(root, sessionId).meta;
}

function clearReplacement(file: ReviewsFile, id: string, edgeOnly = false): void {
	if (file.awaitingDone) file.awaitingDone = file.awaitingDone.filter((key) => key !== id);
	if (!edgeOnly && file.replacements)
		file.replacements = file.replacements.filter((key) => key !== id);
}

export function markReviewPending(
	root: string,
	sessionId: string,
	id: string,
	snapshot: { shas: string[]; liveFingerprint?: string; automatic?: true },
	followUp: boolean,
): void {
	const file = readFile(root, sessionId);
	clearReplacement(file, id);
	if (followUp) {
		delete file.items[id]?.autoReReviewed;
		delete file.items[id]?.toolResponseId;
		delete file.items[id]?.fix;
		delete file.droppedWatermarks?.[id]?.fix;
	}
	file.pending = {
		...(file.pending ?? {}),
		[id]: { at: new Date().toISOString(), ...snapshot },
	};
	writeFile(root, sessionId, file);
}

export function clearReviewPending(
	root: string,
	sessionId: string,
	id: string,
	deferOnFailure = false,
): void {
	try {
		const file = readFile(root, sessionId);
		if (applyTransition(file, id, "cancel")) writeFile(root, sessionId, file);
	} catch (err) {
		if (!deferOnFailure) throw err;
		unwritten.remember(reviewsPath(root, sessionId), id, "cancel");
		log.warn(`todo review cleanup deferred (${sessionId}/${id})`, err);
	}
}

export function readAutoCycles(root: string, sessionId: string, id: string): number | undefined {
	return readFile(root, sessionId).autoCycles?.[id];
}

export function setAutoCycles(
	root: string,
	sessionId: string,
	id: string,
	value: number,
	expectedRequestId?: string,
): void {
	const file = readFile(root, sessionId);
	if (expectedRequestId && file.autoCycleRequests?.[id] !== expectedRequestId) return;
	delete file.autoCycleRequests?.[id];
	if (value <= 0) delete file.droppedWatermarks?.[id];
	file.autoCycles = { ...(file.autoCycles ?? {}), [id]: value };
	writeFile(root, sessionId, file);
}

export function readReviewRecords(
	root: string,
	sessionId: string,
): Record<string, TodoReviewRecord> {
	return readFile(root, sessionId).items;
}

export function putReviewRecord(
	root: string,
	sessionId: string,
	id: string,
	record: TodoReviewRecord,
): TodoReviewRecord | undefined {
	const file = readFile(root, sessionId);
	const previous = file.items[id];
	file.items[id] = record;
	writeFile(root, sessionId, file);
	return previous;
}

/** Apply a review-verdict transition — the item's record, its auto-cycle count, and its pending-mark
 * clear — as ONE snapshot write, so a partial failure can never leave the sidecar inconsistent (e.g.
 * `changes_requested` at a spent cycle with the pending mark still set, which strands the automatic
 * flow). `autoCycles` is a number to set or `"clear"` to drop. See host/planReview.SPEC.md. */
export function commitReviewTransition(
	root: string,
	sessionId: string,
	id: string,
	opts: {
		record: TodoReviewRecord;
		autoCycles: number | "clear";
		autoCycleRequest?: string;
		clearPending?: boolean;
	},
): void {
	const file = readFile(root, sessionId);
	file.items[id] = opts.record;
	delete file.droppedWatermarks?.[id];
	clearReplacement(file, id);
	if (opts.autoCycles === "clear") {
		if (file.autoCycles?.[id] !== undefined) delete file.autoCycles[id];
	} else {
		file.autoCycles = { ...(file.autoCycles ?? {}), [id]: opts.autoCycles };
	}
	if (opts.autoCycleRequest && opts.autoCycles !== "clear" && opts.autoCycles > 0) {
		file.autoCycleRequests ??= {};
		file.autoCycleRequests[id] = opts.autoCycleRequest;
	} else delete file.autoCycleRequests?.[id];
	if (opts.clearPending && file.pending?.[id]) delete file.pending[id];
	writeFile(root, sessionId, file);
}

export function restoreReviewRecord(
	root: string,
	sessionId: string,
	id: string,
	expected: TodoReviewRecord,
	previous: TodoReviewRecord | undefined,
): boolean {
	const file = readFile(root, sessionId);
	if (file.items[id]?.requestId !== expected.requestId) return false;
	if (previous) file.items[id] = previous;
	else delete file.items[id];
	writeFile(root, sessionId, file);
	return true;
}

export function prepareItemReviewRemoval(root: string, sessionId: string, id: string) {
	const file = readFile(root, sessionId);
	if (file.pending?.[id]) return;
	delete file.items[id];
	delete file.autoCycles?.[id];
	delete file.autoCycleRequests?.[id];
	delete file.droppedWatermarks?.[id];
	clearReplacement(file, id);
	return () => writeFile(root, sessionId, file);
}

function discardVerdict(file: ReviewsFile, id: string, record: TodoReviewRecord): void {
	if ((file.autoCycles?.[id] ?? 0) > 0) {
		const { reviewedShas, liveFingerprint, fix } = record;
		file.droppedWatermarks ??= {};
		file.droppedWatermarks[id] = {
			reviewedShas,
			...(liveFingerprint && { liveFingerprint }),
			...(fix && { fix }),
		};
	}
	delete file.items[id];
}

// A durable closure reports even when the review sidecar is unreadable. Replay the
// consumed edge without losing a still-unwritten reopen or cancellation.
function rememberDone(path: string, id: string): void {
	const prior = unwritten.get(path)?.get(id);
	if (prior === "cancel") return;
	const reopened = prior === "open" || prior === "reopenedDone";
	unwritten.remember(path, id, reopened ? "reopenedDone" : "done");
}

// Consume the observed edge, not the replacement demand. A new provisional delta can
// also warrant a check, but it is never verification of the interrupted fix.
function consumeDone(file: ReviewsFile, path: string, id: string, checkDelta: boolean): boolean {
	if (file.awaitingDone?.includes(id)) {
		clearReplacement(file, id, true);
		rememberDone(path, id);
		return true;
	}
	return checkDelta && (!!file.replacements?.includes(id) || (file.autoCycles?.[id] ?? 0) > 0);
}

export function finishReviewWindow(
	root: string,
	sessionId: string,
	item: Todo,
	seal: Seal,
	done = item.status === "done",
	onCompletion?: (id: string) => void,
): void {
	const { id } = item;
	const closed = done && !seal.interrupted;
	if (!done && !seal.firstLive) return;
	const path = reviewsPath(root, sessionId);
	if (closed) rememberDone(path, id);
	const file = retry(() => readFile(root, sessionId));
	if (done && !closed && consumeDone(file, path, id, seal.paths.length > 0)) onCompletion?.(id);
	const record = file.items[id];
	const pending = file.pending?.[id];
	const watermark = record ?? file.droppedWatermarks?.[id];
	let changed = unwritten.has(path);
	if (seal.firstLive && watermark && watermark.liveFingerprint === undefined) {
		watermark.liveFingerprint = NO_LIVE_PATHS;
		changed = true;
	}
	const completedAt = Date.now();
	const fingerprint =
		(closed || seal.paths.length) && (record || pending) ? liveFingerprint(root, item) : null;
	if (record && liveIdentity(record.liveFingerprint, fingerprint) === "changed") {
		discardVerdict(file, id, record);
		changed = true;
	}
	if ((closed || seal.firstLive) && watermark?.fix && (file.autoCycles?.[id] ?? 0) > 0) {
		const { fix } = watermark;
		if (closed) fix.completedAt = completedAt;
		completions.remember(path, id, {
			round: fixRound(file, id, fix),
			...(fix.completedAt !== undefined && { completedAt: fix.completedAt }),
			reviewedCommitOnly: watermark.liveFingerprint === NO_LIVE_PATHS,
			dropped: !file.items[id],
		});
		changed = true;
	}
	if (pending && liveIdentity(pending.liveFingerprint, fingerprint) === "changed") {
		replacePending(file, id);
		changed = true;
	}
	if (changed) retry(() => writeFile(root, sessionId, file));
}

function replacePending(file: ReviewsFile, id: string): void {
	delete file.pending?.[id];
	file.replacements ??= [];
	file.replacements.push(id);
	delete file.items[id]?.autoReReviewed;
	delete file.items[id]?.toolResponseId;
}

export function expiresOnReopen(pending: PendingReview): boolean {
	return (
		liveIdentity(pending.liveFingerprint, NO_LIVE_PATHS) === "changed" || pending.automatic === true
	);
}

function applyTransition(file: ReviewsFile, id: string, transition: Transition): boolean {
	const pending = file.pending?.[id];
	if (transition === "cancel") {
		if (!pending && !file.replacements?.includes(id) && !file.awaitingDone?.includes(id))
			return false;
		delete file.pending?.[id];
		clearReplacement(file, id);
		return true;
	}
	const superseded =
		(transition === "open" || transition === "reopenedDone") && pending && expiresOnReopen(pending);
	if (superseded) replacePending(file, id);
	if (transition === "defer" && (pending || (file.autoCycles?.[id] ?? 0) <= 0)) return false;
	if (transition === "open" && !file.replacements?.includes(id)) {
		const fix = (file.items[id] ?? file.droppedWatermarks?.[id])?.fix;
		if (pending || (file.autoCycles?.[id] ?? 0) <= 0 || !fix?.findingIds.length) return false;
	}
	const open = transition === "open" || transition === "defer";
	if (open === !!file.awaitingDone?.includes(id)) return !!superseded;
	if (open) {
		file.awaitingDone ??= [];
		file.awaitingDone.push(id);
	} else clearReplacement(file, id, true);
	return true;
}

export function observeReviewStatuses(
	root: string,
	sessionId: string,
	items: Todo[],
	closingWindowId?: string,
): string[] {
	const path = reviewsPath(root, sessionId);
	if (!items.length) return [];
	const read = () => readFile(root, sessionId);
	let file: ReviewsFile;
	try {
		file = items.some((item) => item.status === "done") ? retry(read) : read();
	} catch (err) {
		for (const { id, status } of items) {
			const prior = unwritten.get(path)?.get(id);
			if (status !== "done" && prior !== "cancel" && prior !== "defer")
				unwritten.remember(path, id, "open");
		}
		log.warn(`todo review status read failed (${sessionId})`, err);
		return [];
	}
	const completed: string[] = [];
	for (const { id, status } of items) {
		if (status !== "done") {
			if (applyTransition(file, id, "open")) unwritten.remember(path, id, "open");
		} else if (consumeDone(file, path, id, id === closingWindowId)) completed.push(id);
	}
	persistTransitions(root, sessionId, file);
	return completed;
}

export function supersedeReview(root: string, sessionId: string, id: string): void {
	const file = readFile(root, sessionId);
	if (!file.pending?.[id]) return;
	replacePending(file, id);
	retry(() => writeFile(root, sessionId, file));
}

export function dropReviewRecord(
	root: string,
	sessionId: string,
	id: string,
	previous?: TodoReviewRecord,
): void {
	const file = readFile(root, sessionId);
	if (previous) file.items[id] = previous;
	else if (file.items[id] === undefined) return;
	else discardVerdict(file, id, file.items[id]);
	writeFile(root, sessionId, file);
}

export function removeSessionReviews(root: string, sessionId: string): void {
	const path = reviewsPath(root, sessionId);
	unwritten.delete(path);
	completions.delete(path);
	try {
		rmSync(path, { force: true });
	} catch {}
}

/** Host-restart reconciliation — see host/SPEC.md ("reconcilePendingReviewsOnBoot"). */
export function clearAllPendingReviews(root: string): { sessionId: string; itemIds: string[] }[] {
	let names: string[];
	try {
		names = readdirSync(join(root, WORKSPACE_TODOS_DIR)).filter((n) => n.endsWith(REVIEWS_SUFFIX));
	} catch {
		return [];
	}
	const cleared: { sessionId: string; itemIds: string[] }[] = [];
	for (const name of names) {
		const sessionId = name.slice(0, -REVIEWS_SUFFIX.length);
		try {
			const file = readFile(root, sessionId);
			const itemIds = Object.keys(file.pending ?? {});
			if (itemIds.length === 0) continue;
			file.pending = {};
			writeFile(root, sessionId, file);
			cleared.push({ sessionId, itemIds });
		} catch (err) {
			log.warn(`todo review boot cleanup failed (${sessionId})`, err);
		}
	}
	return cleared;
}
