import { randomUUID } from "node:crypto";
import {
	type Dirent,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
	GitDiffScope,
	ReviewAgentOutcome,
	ReviewAnchor,
	ReviewChangedPayload,
	ReviewComment,
	ReviewCommentKind,
	ReviewCommentStatus,
	ReviewGuide,
	ReviewLoopRef,
	ReviewOverrideAction,
	ReviewSnapshot,
} from "@thinkrail/contracts";
import { classifyBytes, decodeText, workspaceRelativePath } from "../fs";
import {
	diffBaseRef,
	readBlobAt,
	readBlobBytesAt,
	readWorktreeEntryBytes,
	resolveCommitOid,
	resolveDiffRange,
} from "../git";
import { logger } from "../log";
import { dataDir } from "../persistence";
import { getWorkspace, workspaceDiffKey } from "../workspaces";
import {
	buildTextQuote,
	hashContent,
	lineRangeOf,
	reanchor,
	textQuoteOf,
	validateSelectors,
} from "./anchoring";
import { renderPackage } from "./packageRender";

const log = logger("reviews");

let publish: (payload: ReviewChangedPayload) => void = () => {};
export function setReviewPublisher(fn: (payload: ReviewChangedPayload) => void): void {
	publish = fn;
}

/** Re-broadcast the current review snapshot so clients refresh (e.g. after a background plan review
 * writes a verdict that isn't itself a comment change). See submodule-server-todos. */
export async function publishReview(workspaceId: string): Promise<void> {
	publish({ workspaceId, ...(await getReviewSnapshot(workspaceId)) });
}

function reviewsDir(): string {
	return join(dataDir(), "reviews");
}

const SAFE_ID = /^[\w-]+$/;

class InvalidReviewIdError extends Error {}
class DamagedReviewFileError extends Error {}

function assertSafeId(id: string, kind: "workspace" | "review"): void {
	if (!SAFE_ID.test(id)) throw new InvalidReviewIdError(`Invalid ${kind} id: ${id}`);
}

function reviewFile(workspaceId: string): string {
	assertSafeId(workspaceId, "workspace");
	return join(reviewsDir(), `${workspaceId}.json`);
}

function archiveRoot(): string {
	return join(reviewsDir(), "archive");
}

function archiveWorkspaceDir(workspaceId: string): string {
	assertSafeId(workspaceId, "workspace");
	return join(archiveRoot(), workspaceId);
}

function archiveReviewFile(workspaceId: string, reviewId: string): string {
	assertSafeId(reviewId, "review");
	return join(archiveWorkspaceDir(workspaceId), `${reviewId}.json`);
}

function readSnapshot(file: string): ReviewSnapshot | null {
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
	try {
		return JSON.parse(raw) as ReviewSnapshot;
	} catch {
		throw new DamagedReviewFileError(
			`Review file ${file} is damaged and was left in place — repair or remove it.`,
		);
	}
}

export function reviewReadFailure(error: unknown): string {
	if (error instanceof DamagedReviewFileError) return "damaged";
	if (error instanceof InvalidReviewIdError) return "invalid id";
	const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
	if (code === "EACCES" || code === "EPERM") return "permission denied";
	if (code === "EISDIR" || code === "ENOTDIR") return "not a file";
	return "read failure";
}

function load(workspaceId: string): ReviewSnapshot | null {
	return readSnapshot(reviewFile(workspaceId));
}

function saveFile(file: string, snapshot: ReviewSnapshot): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	try {
		writeFileSync(tmp, `${JSON.stringify(snapshot, null, "\t")}\n`);
		renameSync(tmp, file);
	} catch (err) {
		rmSync(tmp, { force: true });
		throw err;
	}
}

function save(workspaceId: string, snapshot: ReviewSnapshot): void {
	saveFile(reviewFile(workspaceId), snapshot);
}

function saveArchive(workspaceId: string, snapshot: ReviewSnapshot): void {
	saveFile(archiveReviewFile(workspaceId, snapshot.review.id), snapshot);
}

function archivedReviewFiles(): string[] {
	let workspaceDirs: Dirent[];
	try {
		workspaceDirs = readdirSync(archiveRoot(), { withFileTypes: true });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	const files: string[] = [];
	for (const workspace of workspaceDirs) {
		if (!workspace.isDirectory() || !SAFE_ID.test(workspace.name)) continue;
		const dir = join(archiveRoot(), workspace.name);
		try {
			for (const review of readdirSync(dir, { withFileTypes: true })) {
				if (review.isFile() && review.name.endsWith(".json")) files.push(join(dir, review.name));
			}
		} catch {
			log.warn(`review archive could not be listed for workspace ${workspace.name}`);
		}
	}
	return files;
}

function persistAndPublish(workspaceId: string, snapshot: ReviewSnapshot): void {
	save(workspaceId, snapshot);
	publish({ workspaceId, ...snapshot });
}

function worktreeFilePath(worktreePath: string, path: string): string {
	const rel = workspaceRelativePath(worktreePath, path);
	if (rel === null) throw new Error("Path escapes the worktree");
	return resolve(worktreePath, rel);
}

function anchorPath(workspaceId: string, path: string): string {
	const rel = workspaceRelativePath(getWorkspace(workspaceId).worktreePath, path);
	if (rel === null) throw new Error("Path escapes the worktree");
	if (rel === "") throw new Error("A comment anchor must name a file, not the worktree root.");
	return rel;
}

function readWorktreeFile(worktreePath: string, path: string): string | null {
	const abs = worktreeFilePath(worktreePath, path);
	try {
		return readFileSync(abs, "utf8");
	} catch {
		return null;
	}
}

function readWorktreeBytes(
	workspaceId: string,
	path: string,
	scope?: GitDiffScope,
): Uint8Array | null {
	try {
		if (scope) return readWorktreeEntryBytes(workspaceId, path);
		const abs = worktreeFilePath(getWorkspace(workspaceId).worktreePath, path);
		return readFileSync(abs);
	} catch {
		return null;
	}
}

function capturableContent(bytes: Uint8Array): string | Uint8Array {
	return classifyBytes(bytes).text ? decodeText(bytes) : bytes;
}

function readWorktreeContent(
	workspaceId: string,
	path: string,
	scope?: GitDiffScope,
): string | Uint8Array | null {
	const bytes = readWorktreeBytes(workspaceId, path, scope);
	return bytes === null ? null : capturableContent(bytes);
}

async function freshSnapshot(workspaceId: string): Promise<ReviewSnapshot> {
	for (;;) {
		const ws = getWorkspace(workspaceId);
		const diffKey = workspaceDiffKey(ws);
		const ref = (await resolveDiffRange(ws)).originalRef ?? diffBaseRef(ws);
		const current = getWorkspace(workspaceId);
		if (workspaceDiffKey(current) !== diffKey) continue;
		const base = resolveCommitOid(current.worktreePath, ref);
		return {
			review: {
				id: `rev_${randomUUID().slice(0, 8)}`,
				workspaceId,
				status: "open",
				baseSha: base ?? ref,
				createdAt: Date.now(),
			},
			comments: [],
		};
	}
}

function archiveRecords(workspaceId: string, snapshot: ReviewSnapshot): void {
	const archived: ReviewSnapshot = {
		review: {
			...snapshot.review,
			status: "closed",
			closedAt: snapshot.review.closedAt ?? Date.now(),
		},
		comments: snapshot.comments.filter((comment) => comment.status !== "draft"),
	};
	if (archived.comments.length > 0) saveArchive(workspaceId, archived);
}

const ensuring = new Map<string, Promise<ReviewSnapshot>>();

function ensureSnapshot(workspaceId: string): Promise<ReviewSnapshot> {
	const pending = ensuring.get(workspaceId);
	if (pending) return pending;
	const existing = load(workspaceId);
	if (existing?.review.status === "open") return Promise.resolve(existing);
	const flight = (async () => {
		const snapshot = await freshSnapshot(workspaceId);
		if (existing) archiveRecords(workspaceId, existing);
		save(workspaceId, snapshot);
		return snapshot;
	})().finally(() => {
		if (ensuring.get(workspaceId) === flight) ensuring.delete(workspaceId);
	});
	ensuring.set(workspaceId, flight);
	return flight;
}

function openSnapshot(workspaceId: string): ReviewSnapshot | null {
	const existing = load(workspaceId);
	return existing?.review.status === "open" ? existing : null;
}

async function mutateSnapshot<T>(
	workspaceId: string,
	mutate: (snapshot: ReviewSnapshot) => T,
): Promise<T> {
	const existing = openSnapshot(workspaceId);
	if (existing) return mutate(existing);
	return mutate(await ensureSnapshot(workspaceId));
}

function reanchorSnapshot(workspaceId: string, snapshot: ReviewSnapshot): boolean {
	let changed = false;
	snapshot.comments = snapshot.comments.map((comment) => {
		const anchor = comment.anchor;
		if (!anchor || anchor.side === "base") return comment;
		const content = readWorktreeContent(workspaceId, anchor.path, anchor.scope);
		const result = reanchor(anchor, content);
		const state =
			result.state === "anchored" && comment.anchorState === "moved" ? "moved" : result.state;
		if (state === comment.anchorState && result.anchor === anchor) return comment;
		changed = true;
		return { ...comment, anchorState: state, anchor: result.anchor };
	});
	return changed;
}

export async function getReviewSnapshot(workspaceId: string): Promise<ReviewSnapshot> {
	const snapshot = openSnapshot(workspaceId);
	if (!snapshot) return ensureSnapshot(workspaceId);
	if (reanchorSnapshot(workspaceId, snapshot)) persistAndPublish(workspaceId, snapshot);
	return snapshot;
}

export function reanchorWorkspace(workspaceId: string): void {
	try {
		const snapshot = openSnapshot(workspaceId);
		if (!snapshot || snapshot.comments.length === 0) return;
		if (reanchorSnapshot(workspaceId, snapshot)) persistAndPublish(workspaceId, snapshot);
	} catch {}
}

export function anchorProblem(workspaceId: string, path: string, startLine: number): string | null {
	const ws = getWorkspace(workspaceId);
	const content = readWorktreeFile(ws.worktreePath, path);
	if (content === null)
		return `No file "${path}" in the worktree — a finding must cite a real changed file (check the path).`;
	const lines = content.split("\n").length;
	if (startLine > lines)
		return `"${path}" has ${lines} line(s); line ${startLine} is past the end — cite a line that exists.`;
	return null;
}

export interface AddCommentInput {
	workspaceId: string;
	kind: ReviewCommentKind;
	anchor: ReviewAnchor | null;
	body: string;
	scope?: GitDiffScope;
	author?: "user" | "agent";
	origin?: { todoId: string; reviewedSha: string; sessionId: string };
	loop?: ReviewLoopRef;
}

function captureAnchor(anchor: ReviewAnchor, content: string | Uint8Array): ReviewAnchor {
	const contentHash = hashContent(content);
	if (typeof content !== "string") return { ...anchor, contentHash };
	const range = lineRangeOf(anchor);
	const selectors =
		range && !textQuoteOf(anchor)
			? [...anchor.selectors, buildTextQuote(content, range.startLine, range.endLine)]
			: anchor.selectors;
	return { ...anchor, contentHash, selectors };
}

export async function addComment(input: AddCommentInput): Promise<ReviewComment> {
	const body = input.body.trim();
	if (!body) throw new Error("A comment body is required.");
	if (input.kind !== "review" && !input.anchor?.path)
		throw new Error(`A ${input.kind} comment requires an anchor path.`);
	if (input.kind === "review" && input.anchor)
		throw new Error("A review-level comment carries no anchor.");
	let anchor = input.anchor
		? {
				...input.anchor,
				path: anchorPath(input.workspaceId, input.anchor.path),
				selectors: validateSelectors(input.anchor.selectors),
			}
		: null;
	if (anchor?.side === "base") {
		const ws = getWorkspace(input.workspaceId);
		const originalRef = (await resolveDiffRange(ws, input.scope)).originalRef;
		if (!originalRef)
			throw new Error("This diff has no base side to comment on (nothing precedes the change).");
		const baseRef = resolveCommitOid(ws.worktreePath, originalRef);
		if (!baseRef)
			throw new Error(`Can't pin the base side of this diff: ${originalRef} names no commit.`);
		const bytes = readBlobBytesAt(ws.worktreePath, baseRef, anchor.path);
		if (bytes === null)
			throw new Error(`The base (${baseRef}) has no ${anchor.path} to comment on.`);
		anchor = captureAnchor(
			{ ...anchor, baseRef, ...(input.scope ? { scope: input.scope } : {}) },
			capturableContent(bytes),
		);
	}
	return mutateSnapshot(input.workspaceId, (snapshot) => {
		let captured = anchor;
		if (captured?.side === "worktree") {
			if (input.scope) captured = { ...captured, scope: input.scope };
			const content = readWorktreeContent(input.workspaceId, captured.path, captured.scope);
			if (content !== null) captured = captureAnchor(captured, content);
		}
		const comment: ReviewComment = {
			id: `rc_${randomUUID().slice(0, 8)}`,
			reviewId: snapshot.review.id,
			kind: input.kind,
			anchor: captured,
			body,
			status: "draft",
			anchorState: "anchored",
			...(input.author === "agent" ? { author: "agent" as const } : {}),
			...(input.origin ? { origin: input.origin } : {}),
			...(input.loop ? { loop: input.loop } : {}),
			createdAt: Date.now(),
		};
		snapshot.comments.push(comment);
		const key = reviewSessionKey(comment);
		if (snapshot.review.doneFiles?.includes(key))
			snapshot.review.doneFiles = snapshot.review.doneFiles.filter((p) => p !== key);
		persistAndPublish(input.workspaceId, snapshot);
		return comment;
	});
}

export async function setReviewGuide(workspaceId: string, guide: ReviewGuide): Promise<void> {
	const root = getWorkspace(workspaceId).worktreePath;
	const readingOrder = guide.readingOrder.map((step) => ({
		...step,
		path: workspaceRelativePath(root, step.path) || step.path,
	}));
	return mutateSnapshot(workspaceId, (snapshot) => {
		snapshot.review.guide = { ...guide, readingOrder };
		persistAndPublish(workspaceId, snapshot);
	});
}

export async function markFileDone(workspaceId: string, path: string): Promise<void> {
	return mutateSnapshot(workspaceId, (snapshot) => {
		const unresolved = snapshot.comments.some(
			(c) => reviewSessionKey(c) === path && (c.status === "draft" || c.status === "sent"),
		);
		if (unresolved) throw new Error("The file still has unresolved comments.");
		const done = snapshot.review.doneFiles ?? [];
		if (!done.includes(path)) snapshot.review.doneFiles = [...done, path];
		persistAndPublish(workspaceId, snapshot);
	});
}

function mustFind(snapshot: ReviewSnapshot, id: string): ReviewComment {
	const comment = snapshot.comments.find((c) => c.id === id);
	if (!comment) throw new Error(`Unknown review comment: ${id}`);
	return comment;
}

export async function updateComment(input: {
	workspaceId: string;
	id: string;
	body?: string;
	status?: ReviewCommentStatus;
}): Promise<ReviewComment> {
	return mutateSnapshot(input.workspaceId, (snapshot) => {
		const comment = mustFind(snapshot, input.id);
		if (input.body !== undefined) {
			if (comment.status !== "draft") throw new Error("Only a draft comment's text can be edited.");
			if (!input.body.trim()) throw new Error("A comment body is required.");
			comment.body = input.body.trim();
		}
		if (input.status !== undefined && input.status !== comment.status) {
			if (input.status !== "resolved" && input.status !== "dismissed")
				throw new Error(
					`A comment can only be resolved or dismissed — not set to ${input.status}.`,
				);
			if (comment.status !== "draft" && comment.status !== "sent")
				throw new Error(`A ${comment.status} comment is final — add a new comment instead.`);
			comment.status = input.status;
			if (input.status === "resolved") {
				comment.resolvedBy = "user";
				comment.resolvedAt = Date.now();
			}
			if (comment.loop)
				comment.triage = {
					action: input.status === "resolved" ? "fix" : "dismiss",
					by: "user",
					at: Date.now(),
				};
		}
		persistAndPublish(input.workspaceId, snapshot);
		return comment;
	});
}

export interface CommentOverride {
	comment: ReviewComment;
	previous: ReviewComment;
	at: number;
}

export async function overrideComment(input: {
	workspaceId: string;
	id: string;
	action: ReviewOverrideAction;
	note?: string;
}): Promise<CommentOverride> {
	return mutateSnapshot(input.workspaceId, (snapshot) => {
		const comment = mustFind(snapshot, input.id);
		if (comment.author !== "agent" || !comment.loop)
			throw new Error("Only a reviewer's finding from a review loop can be overridden.");
		if (!comment.sessionId)
			throw new Error("This finding was never sent to a chat: send it from Review instead.");
		const escalated = comment.status === "sent" && comment.triage?.action === "escalate";
		const closed = comment.status === "resolved" || comment.status === "dismissed";
		if (input.action === "fix" && !closed && !escalated)
			throw new Error("This finding is already open in its chat.");
		if (input.action === "dismiss" && !escalated)
			throw new Error("Only an escalated finding can be dismissed here.");
		const previous = structuredClone(comment);
		const at = Date.now();
		const reason = input.note?.trim();
		comment.triage = { action: input.action, ...(reason ? { reason } : {}), by: "user", at };
		if (input.action === "fix") {
			comment.status = "sent";
			comment.sentAt = at;
			delete comment.resolvedAt;
			delete comment.resolvedBy;
			delete comment.resolveNote;
		} else {
			comment.status = "dismissed";
			comment.resolvedBy = "user";
			comment.resolvedAt = at;
			if (reason) comment.resolveNote = reason;
			else delete comment.resolveNote;
		}
		persistAndPublish(input.workspaceId, snapshot);
		return { comment: structuredClone(comment), previous, at };
	});
}

export function restoreOverride(workspaceId: string, override: CommentOverride): void {
	const snapshot = load(workspaceId);
	if (snapshot?.review.status !== "open") return;
	const index = snapshot.comments.findIndex((c) => c.id === override.previous.id);
	const current = snapshot.comments[index];
	if (current?.triage?.by !== "user" || current.triage.at !== override.at) return;
	snapshot.comments[index] = override.previous;
	persistAndPublish(workspaceId, snapshot);
}

export async function deleteComment(workspaceId: string, id: string): Promise<void> {
	return mutateSnapshot(workspaceId, (snapshot) => {
		const comment = mustFind(snapshot, id);
		if (comment.status !== "draft")
			throw new Error("Only a draft can be deleted — a sent comment is a record.");
		snapshot.comments = snapshot.comments.filter((c) => c.id !== id);
		persistAndPublish(workspaceId, snapshot);
	});
}

export async function clearReview(workspaceId: string): Promise<ReviewSnapshot> {
	await ensureSnapshot(workspaceId);
	const fresh = await freshSnapshot(workspaceId);
	const existing = load(workspaceId);
	if (existing) archiveRecords(workspaceId, existing);
	persistAndPublish(workspaceId, fresh);
	return fresh;
}

export async function sendableComments(
	workspaceId: string,
	commentIds?: string[],
): Promise<ReviewComment[]> {
	const snapshot = await getReviewSnapshot(workspaceId);
	const drafts = snapshot.comments.filter((c) => c.status === "draft");
	if (!commentIds) {
		if (drafts.length === 0) throw new Error("No draft comments to send.");
		return drafts;
	}
	return commentIds.map((id) => {
		const comment = mustFind(snapshot, id);
		if (comment.status !== "draft") throw new Error(`Comment ${id} is not a draft.`);
		return comment;
	});
}

export async function buildSendPackage(
	workspaceId: string,
	comments: ReviewComment[],
): Promise<string> {
	const ws = getWorkspace(workspaceId);
	const snapshot = await ensureSnapshot(workspaceId);
	return renderPackage({
		review: snapshot.review,
		branch: ws.branch,
		baseBranch: diffBaseRef(ws),
		comments,
		readFile: (path, comment) => {
			if (!comment.anchor?.scope) return readWorktreeFile(ws.worktreePath, path);
			const content = readWorktreeContent(workspaceId, path, comment.anchor.scope);
			return typeof content === "string" ? content : null;
		},
		readBase: (ref, path) => readBlobAt(ws.worktreePath, ref, path),
	});
}

export const REVIEW_LEVEL_KEY = "";
export function reviewSessionKey(comment: Pick<ReviewComment, "anchor">): string {
	return comment.anchor?.path ?? REVIEW_LEVEL_KEY;
}

export async function markCommentsSent(
	workspaceId: string,
	commentIds: string[],
	sessionId: string,
): Promise<void> {
	return mutateSnapshot(workspaceId, (snapshot) => {
		const comments = commentIds.map((id) => mustFind(snapshot, id));
		for (const comment of comments) {
			if (comment.status !== "draft") throw new Error(`Comment ${comment.id} is not a draft.`);
		}
		for (const comment of comments) {
			comment.status = "sent";
			comment.sentAt = Date.now();
			comment.sessionId = sessionId;
			snapshot.review.fileSessions = {
				...snapshot.review.fileSessions,
				[reviewSessionKey(comment)]: sessionId,
			};
		}
		persistAndPublish(workspaceId, snapshot);
	});
}

export function rollbackSend(workspaceId: string, commentIds: string[], sessionId: string): void {
	const snapshot = load(workspaceId);
	if (snapshot?.review.status !== "open") return;
	const ids = new Set(commentIds);
	let changed = false;
	for (const comment of snapshot.comments) {
		if (!ids.has(comment.id) || comment.status !== "sent" || comment.sessionId !== sessionId)
			continue;
		comment.status = "draft";
		delete comment.sentAt;
		delete comment.sessionId;
		changed = true;
	}
	if (!changed) return;
	const stillReferenced = snapshot.comments.some((c) => c.sessionId === sessionId);
	if (!stillReferenced && snapshot.review.fileSessions) {
		const kept = Object.fromEntries(
			Object.entries(snapshot.review.fileSessions).filter(([, sid]) => sid !== sessionId),
		);
		snapshot.review.fileSessions = kept;
	}
	persistAndPublish(workspaceId, snapshot);
}

export async function fileReviewSession(
	workspaceId: string,
	key: string,
): Promise<string | undefined> {
	return (await ensureSnapshot(workspaceId)).review.fileSessions?.[key];
}

function applyAgentResolution(
	snapshot: ReviewSnapshot,
	sessionId: string,
	commentId: string,
	note: string | undefined,
	outcome: ReviewAgentOutcome,
): ReviewComment | null {
	const comment = snapshot.comments.find((candidate) => candidate.id === commentId);
	if (!comment) return null;
	if (comment.status === "resolved") throw new Error(`Comment ${commentId} is already resolved.`);
	if (comment.status !== "sent")
		throw new Error(`Comment ${commentId} was not sent to a session (status: ${comment.status}).`);
	if (comment.sessionId !== sessionId)
		throw new Error(`Comment ${commentId} was not sent to this chat.`);
	const reason = note?.trim();
	if (outcome !== "resolved" && !comment.loop)
		throw new Error(
			`Comment ${commentId} is not a reviewer finding of a review loop: resolve it once you have addressed it, or reply in the conversation.`,
		);
	if (outcome !== "resolved" && !reason)
		throw new Error(
			`Say why in note: the reason you ${outcome === "dismissed" ? "dismiss" : "escalate"} ${commentId}.`,
		);
	const at = Date.now();
	const action = outcome === "escalated" ? "escalate" : outcome === "dismissed" ? "dismiss" : "fix";
	if (comment.loop) comment.triage = { action, ...(reason ? { reason } : {}), by: "agent", at };
	if (outcome === "escalated") return comment;
	comment.status = outcome;
	comment.resolvedBy = "agent";
	comment.resolvedAt = at;
	if (reason) comment.resolveNote = reason;
	return comment;
}

export function resolveCommentFromAgent(
	sessionId: string,
	commentId: string,
	note?: string,
	outcome: ReviewAgentOutcome = "resolved",
): ReviewComment {
	let files: string[] = [];
	try {
		files = readdirSync(reviewsDir()).filter((file) => file.endsWith(".json"));
	} catch {}
	for (const file of files) {
		const workspaceId = file.slice(0, -".json".length);
		let snapshot: ReviewSnapshot | null = null;
		try {
			snapshot = load(workspaceId);
		} catch (error) {
			const target = SAFE_ID.test(workspaceId) ? ` for workspace ${workspaceId}` : "";
			log.warn(`active review could not be read${target} (${reviewReadFailure(error)})`);
			continue;
		}
		if (snapshot?.review.status !== "open") continue;
		const comment = applyAgentResolution(snapshot, sessionId, commentId, note, outcome);
		if (!comment) continue;
		persistAndPublish(workspaceId, snapshot);
		return comment;
	}

	for (const file of archivedReviewFiles()) {
		let snapshot: ReviewSnapshot | null = null;
		try {
			snapshot = readSnapshot(file);
		} catch (error) {
			log.warn(`archived review could not be read (${reviewReadFailure(error)})`);
			continue;
		}
		if (snapshot?.review.status !== "closed") continue;
		const comment = applyAgentResolution(snapshot, sessionId, commentId, note, outcome);
		if (!comment) continue;
		saveFile(file, snapshot);
		return comment;
	}
	throw new Error(`Unknown review comment: ${commentId}. Use an id from the review package.`);
}

export function removeWorkspaceReviews(workspaceId: string): void {
	rmSync(reviewFile(workspaceId), { force: true });
	rmSync(archiveWorkspaceDir(workspaceId), { recursive: true, force: true });
}
