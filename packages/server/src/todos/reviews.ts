import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { WORKSPACE_TODOS_DIR } from "@thinkrail/shared/paths";
import type { Todo } from "pi-todos/core";
import { liveFingerprint } from "./liveFingerprint";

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

function readSidecar(path: string): string {
	try {
		return readFileSync(path, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") throw err;
		return readFileSync(path, "utf8");
	}
}

function readFile(root: string, sessionId: string): ReviewsFile {
	try {
		const parsed: unknown = JSON.parse(readSidecar(reviewsPath(root, sessionId)));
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

function writeFile(root: string, sessionId: string, file: ReviewsFile): void {
	const path = reviewsPath(root, sessionId);
	const empty =
		Object.keys(file.items).length === 0 &&
		Object.keys(file.pending ?? {}).length === 0 &&
		!file.replacements?.length &&
		Object.keys(file.autoCycles ?? {}).length === 0;
	if (empty) {
		rmSync(path, { force: true });
		return;
	}
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(file, null, "\t")}\n`, "utf8");
	renameSync(tmp, path);
}

// Retry only window maintenance, synchronously, with the same round and completion time.
function writeMaintenance(root: string, sessionId: string, file: ReviewsFile): void {
	try {
		writeFile(root, sessionId, file);
	} catch {
		writeFile(root, sessionId, file);
	}
}

export function readReviewState(root: string, sessionId: string) {
	const {
		items: records,
		pending = {},
		replacements = [],
		autoCycles = {},
		droppedWatermarks,
	} = readFile(root, sessionId);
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

function clearReplacement(file: ReviewsFile, id: string): void {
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

export function clearReviewPending(root: string, sessionId: string, id: string): void {
	const file = readFile(root, sessionId);
	if (!file.pending?.[id] && !file.replacements?.includes(id)) return;
	clearReplacement(file, id);
	delete file.pending?.[id];
	writeFile(root, sessionId, file);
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

export function removeItemReview(root: string, sessionId: string, id: string): void {
	const file = readFile(root, sessionId);
	delete file.items[id];
	delete file.autoCycles?.[id];
	delete file.autoCycleRequests?.[id];
	delete file.droppedWatermarks?.[id];
	clearReplacement(file, id);
	writeFile(root, sessionId, file);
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

export function finishReviewWindow(root: string, sessionId: string, item: Todo): void {
	const file = readFile(root, sessionId);
	const { id } = item;
	const record = file.items[id];
	const pending = file.pending?.[id];
	const fix = (record ?? file.droppedWatermarks?.[id])?.fix;
	if (!record && !pending && !fix) return;
	const fingerprint = liveFingerprint(root, item);
	let changed = false;
	if (fix && (file.autoCycles?.[id] ?? 0) > 0) {
		fix.completedAt = Date.now();
		changed = true;
	}
	if (record && record.liveFingerprint !== fingerprint) {
		discardVerdict(file, id, record);
		changed = true;
	}
	if (pending && pending.liveFingerprint !== fingerprint) {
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
	return pending.liveFingerprint !== undefined || pending.automatic === true;
}

export function supersedeReviews(
	root: string,
	sessionId: string,
	ids: string[],
	reason: "reopen" | "stale",
): void {
	if (!ids.length) return;
	const file = readFile(root, sessionId);
	let changed = false;
	for (const id of ids) {
		const pending = file.pending?.[id];
		if (!pending || (reason === "reopen" && !expiresOnReopen(pending))) continue;
		replacePending(file, id);
		changed = true;
	}
	if (changed) writeMaintenance(root, sessionId, file);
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
	try {
		rmSync(reviewsPath(root, sessionId), { force: true });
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
		const file = readFile(root, sessionId);
		const itemIds = Object.keys(file.pending ?? {});
		if (itemIds.length === 0) continue;
		file.pending = {};
		writeFile(root, sessionId, file);
		cleared.push({ sessionId, itemIds });
	}
	return cleared;
}
