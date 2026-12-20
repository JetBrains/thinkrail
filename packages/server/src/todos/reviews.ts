import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { WORKSPACE_TODOS_DIR } from "@thinkrail/shared/paths";
import type { Todo } from "pi-todos/core";
import { logger } from "../log";
import type { Seal } from "./baselines";
import { liveFingerprint, liveIdentity, NO_LIVE_PATHS } from "./liveFingerprint";
import { readSidecar } from "./sidecar";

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

interface ReviewsFile {
	version: 2;
	items: Record<string, TodoReviewRecord>;
	pending?: TodoReviewMeta["pending"];
	replacements?: string[];
	awaitingDone?: string[];
	// Auto fix→re-review cycles spent per item, kept OUTSIDE `items` on purpose: a redo that can't be
	// committed (shared window / foreign dirt) drops the item's `items` entry entirely so the item reads
	// `unreviewed` again (no sha to watermark a path-list delta against — see `todos/artifacts.ts`), but
	// the auto-cycle cap must survive that reset, else the dropped record silently regrants a spent cycle.
	// Value = fix rounds delivered, or AUTO_CYCLES_TERMINAL. Version 1 used `2` as its terminal mark.
	autoCycles?: Record<string, number>;
	autoCycleRequests?: Record<string, string>;
	droppedWatermarks?: TodoReviewMeta["droppedWatermarks"];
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
		Array.isArray(fix.findingIds) &&
		fix.findingIds.every((id) => typeof id === "string") &&
		(fix.completedAt === undefined || typeof fix.completedAt === "number")
	);
}

function isWatermark(raw: unknown): raw is ReviewWatermark {
	if (typeof raw !== "object" || raw === null) return false;
	const o = raw as Record<string, unknown>;
	return (
		Array.isArray(o.reviewedShas) &&
		o.reviewedShas.every((s) => typeof s === "string") &&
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
	if (text === undefined) return { version: 2, items: {} };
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
				const shas =
					Array.isArray(entry?.shas) && entry.shas.every((s) => typeof s === "string")
						? entry.shas
						: undefined;
				pending[id] = {
					at,
					...(shas ? { shas } : {}),
					...(entry?.automatic === true && { automatic: true }),
					...(typeof entry?.liveFingerprint === "string"
						? { liveFingerprint: entry.liveFingerprint }
						: {}),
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
type Transition = "open" | "done" | "defer" | "cancel";
const unwritten = new Map<string, Map<string, Transition>>();

function rememberTransition(path: string, id: string, transition: Transition): void {
	const missed = unwritten.get(path) ?? new Map<string, Transition>();
	missed.set(id, transition);
	unwritten.set(path, missed);
}

function readFile(root: string, sessionId: string): ReviewsFile {
	const path = reviewsPath(root, sessionId);
	const file = readDiskFile(path);
	const missed = unwritten.get(path);
	if (missed) {
		for (const [id, transition] of missed) {
			if (!applyTransition(file, id, transition)) missed.delete(id);
		}
		if (!missed.size) unwritten.delete(path);
	}
	return file;
}

function writeFile(root: string, sessionId: string, file: ReviewsFile): void {
	const path = reviewsPath(root, sessionId);
	const empty =
		Object.keys(file.items).length === 0 &&
		Object.keys(file.pending ?? {}).length === 0 &&
		!file.replacements?.length &&
		Object.keys(file.autoCycles ?? {}).length === 0;
	if (empty) {
		rmSync(path, { force: true });
	} else {
		mkdirSync(dirname(path), { recursive: true });
		const tmp = `${path}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(file, null, "\t")}\n`, "utf8");
		renameSync(tmp, path);
	}
	unwritten.delete(path);
}

// Retry only window maintenance, synchronously, with the same round and completion time.
function writeMaintenance(root: string, sessionId: string, file: ReviewsFile): void {
	try {
		writeFile(root, sessionId, file);
	} catch {
		writeFile(root, sessionId, file);
	}
}

function persistTransitions(root: string, sessionId: string, file: ReviewsFile): void {
	if (!unwritten.has(reviewsPath(root, sessionId))) return;
	try {
		writeMaintenance(root, sessionId, file);
	} catch (err) {
		log.warn(`todo review maintenance failed (${sessionId})`, err);
	}
}

export function readReviewState(root: string, sessionId: string, pausedCompletions: string[] = []) {
	const file = readFile(root, sessionId);
	for (const id of pausedCompletions) {
		if (applyTransition(file, id, "defer"))
			rememberTransition(reviewsPath(root, sessionId), id, "defer");
	}
	persistTransitions(root, sessionId, file);
	const {
		items: records,
		pending = {},
		replacements = [],
		autoCycles = {},
		droppedWatermarks,
	} = file;
	const meta: TodoReviewMeta = {
		pending,
		replacements,
		autoCycles,
		...(droppedWatermarks && { droppedWatermarks }),
	};
	return { records, meta };
}

export function readReviewMeta(root: string, sessionId: string): TodoReviewMeta {
	return readReviewState(root, sessionId).meta;
}

function clearAwaitingDone(file: ReviewsFile, id: string): void {
	if (!file.awaitingDone?.includes(id)) return;
	file.awaitingDone = file.awaitingDone.filter((key) => key !== id);
	if (!file.awaitingDone.length) delete file.awaitingDone;
}

function clearReplacement(file: ReviewsFile, id: string): void {
	clearAwaitingDone(file, id);
	if (!file.replacements?.includes(id)) return;
	file.replacements = file.replacements.filter((key) => key !== id);
	if (!file.replacements.length) delete file.replacements;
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
		rememberTransition(reviewsPath(root, sessionId), id, "cancel");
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

export function finishReviewWindow(root: string, sessionId: string, item: Todo, seal: Seal): void {
	const file = readFile(root, sessionId);
	const { id } = item;
	const record = file.items[id];
	const pending = file.pending?.[id];
	const watermark = record ?? file.droppedWatermarks?.[id];
	const fix = watermark?.fix;
	// The synchronous classification read may have failed before this queued closure.
	let changed = !seal.interrupted && !!file.awaitingDone?.includes(id);
	if (changed) {
		clearAwaitingDone(file, id);
		rememberTransition(reviewsPath(root, sessionId), id, "done");
	}
	if (seal.firstLive && watermark && watermark.liveFingerprint === undefined) {
		watermark.liveFingerprint = NO_LIVE_PATHS;
		changed = true;
	}
	if (!changed && !record && !pending && !fix) return;
	const fingerprint = liveFingerprint(root, item);
	if (!seal.interrupted && fix && (file.autoCycles?.[id] ?? 0) > 0) {
		fix.completedAt = Date.now();
		changed = true;
	}
	if (record && liveIdentity(record.liveFingerprint, fingerprint) === "changed") {
		discardVerdict(file, id, record);
		changed = true;
	}
	if (pending && liveIdentity(pending.liveFingerprint, fingerprint) === "changed") {
		replacePending(file, id);
		changed = true;
	}
	if (changed) writeMaintenance(root, sessionId, file);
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
	const superseded = transition !== "defer" && pending && expiresOnReopen(pending);
	if (superseded) replacePending(file, id);
	if (transition === "defer" && (pending || (file.autoCycles?.[id] ?? 0) <= 0)) return false;
	if (transition === "open" && !file.replacements?.includes(id)) {
		const fix = (file.items[id] ?? file.droppedWatermarks?.[id])?.fix;
		if (pending || (file.autoCycles?.[id] ?? 0) <= 0 || !fix?.findingIds.length) return false;
	}
	const open = transition !== "done";
	if (open === !!file.awaitingDone?.includes(id)) return !!superseded;
	if (open) {
		file.awaitingDone ??= [];
		file.awaitingDone.push(id);
	} else clearAwaitingDone(file, id);
	return true;
}

export function observeReviewStatuses(
	root: string,
	sessionId: string,
	items: Todo[],
	closingWindowId?: string,
): string[] {
	const path = reviewsPath(root, sessionId);
	let file: ReviewsFile;
	try {
		try {
			file = readFile(root, sessionId);
		} catch (err) {
			if (!items.some((item) => item.status === "done")) throw err;
			file = readFile(root, sessionId);
		}
	} catch (err) {
		for (const item of items) {
			const prior = unwritten.get(path)?.get(item.id);
			if (item.status !== "done" && prior !== "cancel" && prior !== "defer")
				rememberTransition(path, item.id, "open");
		}
		log.warn(`todo review status read failed (${sessionId})`, err);
		return [];
	}
	const completed: string[] = [];
	for (const { id, status } of items) {
		if (status !== "done") {
			if (applyTransition(file, id, "open")) rememberTransition(path, id, "open");
		} else if (file.awaitingDone?.includes(id)) {
			clearAwaitingDone(file, id);
			rememberTransition(path, id, "done");
			completed.push(id);
		} else if (
			id === closingWindowId &&
			(file.replacements?.includes(id) || (file.autoCycles?.[id] ?? 0) > 0)
		) {
			completed.push(id);
		}
	}
	persistTransitions(root, sessionId, file);
	return completed;
}

export function supersedeReview(root: string, sessionId: string, id: string): void {
	const file = readFile(root, sessionId);
	if (!file.pending?.[id]) return;
	replacePending(file, id);
	writeMaintenance(root, sessionId, file);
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
