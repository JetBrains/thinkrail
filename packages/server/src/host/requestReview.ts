import type {
	PlanReviewResult,
	ReviewComment,
	ReviewFailedPayload,
	ReviewFixComment,
} from "@thinkrail/contracts";
import { isPlanReviewResult } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	getSessionWorkspaceId,
	notifyExtUi,
	type RequestReviewHandler,
	runReviewSubagent,
	sendReviewFixToSession,
	setRequestReviewHandler,
} from "../agent";
import type { AdditionalAnalyticsCapture } from "../analytics";
import { logger } from "../log";
import {
	addComment,
	agentVerifiedFindings,
	anchorProblem,
	buildReviewFixDetails,
	buildSendPackage,
	deleteComment,
	markCommentsSent,
	publishReview,
	rollbackSend,
	setReviewGuide,
	toReviewFixComment,
} from "../reviews";
import { getConfig } from "../settings";
import {
	AUTO_CYCLES_TERMINAL,
	approveTodoReview,
	cancelTodoReview,
	DeferredReplacementError,
	listStoredReviewStates,
	pendingReviewCurrent,
	type ReviewTarget,
	recordAgentChangesRequested,
	renderFixPackage,
	settleChangeArtifacts,
	startTodoReview,
	todoReviewAutoCycles,
} from "../todos";
import { recordWorkspaceActivity } from "../workspaces";
import { ackSend } from "./ackSend";
import { resolveNewChatModel } from "./newChatModel";
import {
	claimItemReview,
	enqueuePlanReview,
	itemReviewActive,
	onItemReviewReleased,
	onPlanChain,
	releaseItemReview,
} from "./planReviewQueue";
import {
	additionalCapture,
	captureAdditional,
	captureReviewCommentAdded,
	captureReviewCommentsSent,
} from "./productAnalytics";
import { REVIEWER_OUTPUT_CONTRACT, REVIEWER_SYSTEM_PROMPT, REVIEWER_TOOLS } from "./reviewerRole";
import { withReviewLock } from "./reviewLock";
import { runObservation } from "./runAnalytics";
import {
	blocksItemApproval,
	claimItemFix,
	itemFindings,
	itemFixActive,
	itemFixFindings,
	itemOpenFindings,
	releaseItemFix,
	reviewDeliveryFailure,
} from "./todoReview";

const log = logger("review");

const DEFAULT_FIX_NOTE = "Address the reviewer's findings below.";

const AUTO_FOLLOW_UP =
	"Resolve addressed findings with resolve_comment before marking done. The host will re-review automatically; do not call request_review for this follow-up.";

let reviewFailedPublisher: (payload: ReviewFailedPayload) => void = () => {};
export function setReviewFailedPublisher(fn: (payload: ReviewFailedPayload) => void): void {
	reviewFailedPublisher = fn;
}

type ReviewParams = ReviewTarget & { signal?: AbortSignal };

function publishReviewFailure(
	{ workspaceId, sessionId, id }: ReviewParams,
	itemTitle: string,
	err: unknown,
): void {
	reviewFailedPublisher({
		workspaceId,
		sessionId,
		itemId: id,
		itemTitle,
		message: err instanceof Error ? err.message : String(err),
		...(err instanceof CodedError && err.detail
			? { errorCode: err.code, errorDetail: err.detail }
			: {}),
	});
}

function verifiedFix(workspaceId: string, sessionId: string) {
	return (id: string, reviewId: string, ids: string[], completedAt: number) =>
		agentVerifiedFindings(workspaceId, sessionId, id, reviewId, ids, completedAt, (comment) =>
			blocksItemApproval({ workspaceId, sessionId, id }, comment),
		);
}

class SupersededReview extends Error {}

function requirePendingReview(params: ReviewParams): void {
	params.signal?.throwIfAborted();
	if (!pendingReviewCurrent(params)) throw new SupersededReview();
}

export function scheduleAutoReReview(...args: Parameters<typeof maybeAutoReReview>): void {
	void maybeAutoReReview(...args).catch((err) =>
		log.warn(`auto re-review skipped (${args[0]}/${args[1]})`, err),
	);
}

function replaceSupersededReview(params: ReviewParams, runner: ReviewRunner): void {
	const { workspaceId, sessionId, id } = params;
	onItemReviewReleased(sessionId, id, () =>
		scheduleAutoReReview(workspaceId, sessionId, runner, [id], params),
	);
}

export { itemTitleOf } from "../todos";

function agentPath(path: string): string {
	return path.replaceAll("\\", "/");
}

export function parseVerdict(
	finalText: string | undefined,
	itemId: string,
	itemTitle: string,
): PlanReviewResult | null {
	if (!finalText) return null;
	const fenced = /```json\s*([\s\S]*?)```/gi.exec(finalText);
	const raw = fenced?.[1] ?? finalText;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.trim());
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const candidate = { ...parsed, itemId, itemTitle };
	if (!isPlanReviewResult(candidate)) return null;
	const findings: ReviewFixComment[] = candidate.findings.map((f) => ({
		id: f.id,
		kind: f.kind ?? "inline",
		body: f.body,
		...(f.path ? { path: agentPath(f.path) } : {}),
		...(f.startLine !== undefined ? { startLine: f.startLine } : {}),
		...(f.endLine !== undefined ? { endLine: f.endLine } : {}),
	}));
	// Construct explicitly, never spread the model object: `blockedByOpenFindings` is host-set only, so a
	// hallucinated value must not survive an approve. See planReview.SPEC.md.
	return {
		verdict: candidate.verdict,
		itemId,
		itemTitle,
		...(candidate.summary !== undefined ? { summary: candidate.summary } : {}),
		...(candidate.readingOrder !== undefined
			? {
					readingOrder: candidate.readingOrder.map((step) => ({
						path: agentPath(step.path),
						why: step.why,
					})),
				}
			: {}),
		findings,
	};
}

export type VerdictOutcome =
	| { kind: "approved" }
	| { kind: "approve-blocked"; openFindings: number }
	| { kind: "changes"; canAutoFix: boolean; findings?: ReviewFixComment[] };

export function composeText(result: PlanReviewResult, outcome: VerdictOutcome): string {
	const list = outcome.kind === "changes" ? (outcome.findings ?? result.findings) : result.findings;
	const findings =
		list.length > 0
			? `\n\n${list
					.map((f) => {
						const loc = f.path
							? ` (${f.path}${f.startLine ? `:${f.startLine}${f.endLine && f.endLine !== f.startLine ? `-${f.endLine}` : ""}` : ""})`
							: "";
						return `- [${f.id}]${loc} ${f.body}`;
					})
					.join("\n")}`
			: "";
	const rationale = result.summary ? `\n\n${result.summary}` : "";
	if (outcome.kind === "approved") {
		return `Review verdict: APPROVE — step "${result.itemTitle}".${rationale}${findings}`;
	}
	if (outcome.kind === "approve-blocked") {
		const n = outcome.openFindings;
		return (
			`Review verdict: APPROVE — step "${result.itemTitle}" — but it is NOT settled: ` +
			`${n} earlier finding${n === 1 ? "" : "s"} on this step ${n === 1 ? "is" : "are"} still open in Review. ` +
			`Resolve each one you actually addressed with resolve_comment, then request_review again.${rationale}${findings}`
		);
	}
	const head = `Review verdict: REQUEST_CHANGES — step "${result.itemTitle}".`;
	const next = outcome.canAutoFix
		? `Fix each finding below NOW without asking the user: set the step back to in_progress (todo_update), apply and verify the fixes, then mark the step done with a fresh summary and commitSubject. ${AUTO_FOLLOW_UP}`
		: "The automatic fix rounds are spent or auto-fix is off: do NOT fix now. Report these findings to the user and wait for their direction.";
	return `${head} ${next}${rationale}${findings}`;
}

/** File a reviewer finding into the Review tab (an inline comment when it anchors, else review-level).
 * Anchor resolution is best-effort — a bad anchor falls back to a review-level comment — but a store-write
 * failure propagates so the caller cancels the review rather than dropping the finding. See host/SPEC.md. */
async function fileFinding(
	params: ReviewParams,
	reviewedSha: string,
	f: ReviewFixComment,
): Promise<ReviewComment> {
	const origin = { todoId: params.id, reviewedSha, sessionId: params.sessionId };
	if (f.path && f.startLine && !anchorProblem(params.workspaceId, f.path, f.startLine)) {
		return addComment({
			workspaceId: params.workspaceId,
			kind: "inline",
			author: "agent",
			body: f.body,
			origin,
			anchor: {
				path: f.path,
				side: "worktree",
				contentHash: "",
				selectors: [
					{ kind: "lineRange", startLine: f.startLine, endLine: f.endLine ?? f.startLine },
				],
			},
		});
	}
	return addComment({
		workspaceId: params.workspaceId,
		kind: "review",
		author: "agent",
		body: f.body,
		origin,
		anchor: null,
	});
}

/** File a whole finding set as one all-or-nothing operation: if any `fileFinding()` write throws
 * partway, the drafts already persisted in this call are deleted before the error propagates, so a
 * partial failure never strands open findings whose canonical ids the caller never received. All filed
 * comments are still drafts here, so `deleteComment` always applies. See planReview.SPEC.md. */
async function fileFindings(
	params: ReviewParams,
	reviewedSha: string,
	raw: ReviewFixComment[],
	capture: AdditionalAnalyticsCapture | null,
): Promise<{ filed: ReviewFixComment[]; comments: ReviewComment[] }> {
	requirePendingReview(params);
	const filed: ReviewFixComment[] = [];
	const comments: ReviewComment[] = [];
	try {
		for (const f of raw) {
			const persisted = await fileFinding(params, reviewedSha, f);
			captureReviewCommentAdded(capture, persisted);
			filed.push({ ...f, id: persisted.id });
			comments.push(persisted);
		}
	} catch (err) {
		for (const f of filed) await deleteComment(params.workspaceId, f.id).catch(() => {});
		throw err;
	}
	return { filed, comments };
}

/** Undo just-filed findings while the review lock is held: roll back any `sent` assignment first, then
 * delete the drafts. Compensates a review-record write that throws AFTER filing so a cancelled review
 * never leaves open findings whose canonical ids the worker never received. Best-effort per comment. */
async function unfileFindings(
	params: ReviewParams,
	filed: ReviewFixComment[],
	sent: boolean,
): Promise<void> {
	if (sent) {
		rollbackSend(
			params.workspaceId,
			filed.map((f) => f.id),
			params.sessionId,
		);
	}
	for (const f of filed) await deleteComment(params.workspaceId, f.id).catch(() => {});
}

type RecordedChanges = ReturnType<typeof recordAgentChangesRequested> & {
	filed: ReviewFixComment[];
	comments: ReviewComment[];
};

/** Reserve the drafts in the same lock hold as filing and recording. Only delivery is unlocked.
 * Before acceptance the filing transaction compensates; afterwards terminate only our own round. */
async function deliverFixToWorker(
	params: ReviewParams,
	note: string,
	record: () => Promise<RecordedChanges>,
	capture: AdditionalAnalyticsCapture | null,
): Promise<VerdictOutcome> {
	let marked: string[] = [];
	let sent: ReviewComment[] = [];
	let filed: ReviewFixComment[] = [];
	let terminateRound: (() => void) | undefined;
	const rollback = reviewDeliveryFailure((err) => {
		try {
			if (marked.length > 0) rollbackSend(params.workspaceId, marked, params.sessionId);
		} finally {
			terminateRound?.();
		}
		notifyExtUi(
			params.sessionId,
			`Fix send failed: ${err instanceof Error ? err.message : String(err)} — the findings stay in Review for you.`,
			"error",
		);
	});
	try {
		const prepared = await withReviewLock(params.workspaceId, async () => {
			const accepted = await record();
			({ filed, terminateRound } = accepted);
			const { item, comments } = accepted;
			const findings: ReviewComment[] = await itemFixFindings(params);
			const sentIds = findings.map((c) => c.id);
			const fixPackage =
				findings.length > 0 ? await buildSendPackage(params.workspaceId, findings) : null;
			if (sentIds.length > 0) {
				await markCommentsSent(params.workspaceId, sentIds, params.sessionId);
				marked = sentIds;
				sent = findings;
			}
			const instructions = renderFixPackage(item, note, AUTO_FOLLOW_UP);
			return {
				text: fixPackage ? `${instructions}\n\n${fixPackage}` : instructions,
				details: buildReviewFixDetails({
					itemId: item.id,
					itemTitle: item.title,
					...(comments[0] && { reviewId: comments[0].reviewId }),
					note,
					comments: findings,
				}),
			};
		});
		await ackSend(
			runObservation.send(params.sessionId, "internal", (stage) =>
				sendReviewFixToSession(params.sessionId, prepared.text, prepared.details, {
					stage,
					onDropped: rollback,
					onDelivered: () => captureReviewCommentsSent(capture, sent),
				}),
			),
		);
		return { kind: "changes", canAutoFix: true, findings: filed };
	} catch (err) {
		if (!terminateRound) throw err;
		rollback(err);
		return { kind: "changes", canAutoFix: false, findings: filed };
	} finally {
		releaseItemFix(params.sessionId, params.id);
	}
}

async function recordVerdict(
	params: ReviewParams,
	result: PlanReviewResult,
	reviewedSha: string,
	deliverFix: boolean,
): Promise<VerdictOutcome> {
	const capture = additionalCapture();
	const decided = (verdict: "approved" | "changes_requested") =>
		captureAdditional(capture, { name: "review_decided", params: { actor: "agent", verdict } });
	const recordGuide = async (): Promise<void> => {
		try {
			await setReviewGuide(params.workspaceId, {
				summary: result.summary ?? "",
				readingOrder: result.readingOrder ?? [],
				verdict: result.verdict,
				todoId: params.id,
				sessionId: params.sessionId,
				reviewedSha,
				at: Date.now(),
			});
		} catch (error) {
			log.warn(`review guide was not recorded for ${params.workspaceId}`, error);
		}
	};
	if (result.verdict === "approve") {
		return withReviewLock(params.workspaceId, async () => {
			await settleChangeArtifacts(params.workspaceId);
			const open = await itemOpenFindings(params);
			requirePendingReview(params);
			if (open.length === 0) {
				approveTodoReview(params, "agent");
				await recordGuide();
				decided("approved");
				return { kind: "approved" };
			}
			cancelTodoReview(params);
			if (deliverFix)
				notifyExtUi(
					params.sessionId,
					`The reviewer approved "${result.itemTitle}", but ${open.length} finding(s) on it are still open in Review — the step stays unreviewed until they are resolved.`,
					"warning",
				);
			return { kind: "approve-blocked", openFindings: open.length };
		});
	}
	const spent = todoReviewAutoCycles(params) ?? 0;
	const { reviewAutoFix, reviewAutoFixRounds } = getConfig();
	const canAutoFix =
		reviewAutoFix !== false && spent !== AUTO_CYCLES_TERMINAL && spent < reviewAutoFixRounds;
	const buttonFix = canAutoFix && deliverFix && claimItemFix(params.sessionId, params.id);
	const toolFix = canAutoFix && !deliverFix;
	const autoCycles = buttonFix || toolFix ? spent + 1 : AUTO_CYCLES_TERMINAL;
	// Only the tool must assign findings before accepting the verdict: its result is the delivery.
	const record = async (): Promise<RecordedChanges> => {
		const { filed, comments } = await fileFindings(params, reviewedSha, result.findings, capture);
		const findingIds = comments.map((c) => c.id);
		let marked = false;
		let accepted: ReturnType<typeof recordAgentChangesRequested>;
		try {
			if (toolFix) {
				await markCommentsSent(params.workspaceId, findingIds, params.sessionId);
				marked = true;
			}
			// Reconciliation can queue while we wait for the lock or persist findings.
			await settleChangeArtifacts(params.workspaceId);
			requirePendingReview(params);
			accepted = recordAgentChangesRequested({
				...params,
				autoCycles,
				...(comments[0] && { fix: { reviewId: comments[0].reviewId, findingIds } }),
				...(result.summary && { note: result.summary }),
			});
		} catch (err) {
			await unfileFindings(params, filed, marked);
			throw err;
		}
		decided("changes_requested");
		await recordGuide();
		return { ...accepted, comments, filed };
	};
	if (buttonFix)
		return deliverFixToWorker(params, result.summary || DEFAULT_FIX_NOTE, record, capture);
	const { filed, comments } = await withReviewLock(params.workspaceId, record);
	if (toolFix) captureReviewCommentsSent(capture, comments);
	return { kind: "changes", canAutoFix: toolFix, findings: filed };
}

export type ReviewRunner = typeof runReviewSubagent;

async function runReview(
	params: ReviewParams,
	{ pkg, reviewedSha, itemTitle, includeHistory }: ReturnType<typeof startTodoReview>,
	runSubagent: ReviewRunner,
): Promise<PlanReviewResult> {
	const cfg = getConfig();
	// Pinned reviewer model + effort, else the host's new-chat defaults — never the worker's silently
	// inherited model or effort. `thinkingLevel` is passed unconditionally so pi-delegation cannot fall
	// back to the parent worker's effort when reviewEffort is unset. See planReview.SPEC.md.
	const def = await resolveNewChatModel({});
	const model = cfg.reviewModel ?? def.model;
	const thinkingLevel = cfg.reviewEffort ?? def.thinkingLevel;
	if (includeHistory) {
		const prior = (await itemFindings(params, true)).map(toReviewFixComment);
		pkg += `\n\nRE-REVIEW: Prior findings (historical evidence, including resolved or outdated comments):\n${JSON.stringify(prior)}`;
	}
	await settleChangeArtifacts(params.workspaceId);
	requirePendingReview(params);
	let run: Awaited<ReturnType<ReviewRunner>> | undefined;
	let aborted = false;
	try {
		run = await runSubagent(
			params.workspaceId,
			params.sessionId,
			`${pkg}\n\n${REVIEWER_OUTPUT_CONTRACT}`,
			{
				systemPrompt: REVIEWER_SYSTEM_PROMPT,
				tools: REVIEWER_TOOLS,
				...(model ? { model: { provider: model.provider, id: model.id } } : {}),
				thinkingLevel,
			},
			params.signal,
		);
	} catch (err) {
		aborted = err instanceof Error && err.name === "AbortError";
		throw err;
	} finally {
		await settleChangeArtifacts(params.workspaceId);
		if (!aborted && run?.status !== "aborted") requirePendingReview(params);
	}
	if (run.status !== "completed") {
		throw new Error(`The review subagent did not complete (${run.status}).`);
	}
	const parsed = parseVerdict(run.finalText, params.id, itemTitle);
	if (!parsed) throw new Error("The review subagent did not return a valid verdict.");
	return { ...parsed, ...(reviewedSha ? { reviewedSha } : {}) };
}

function pendingReviewReceipt(superseded = false) {
	return {
		result: { reviewStatus: "pending" as const },
		text: superseded
			? "The step changed during review. Finish any reopened work and mark it done; the host will re-review automatically. Do not retry. This is not approval."
			: "Review already queued or running for this step. Wait for it to finish; do not retry. This is not approval.",
	};
}

async function handleRequestReview(
	sessionId: string,
	itemId: string,
	signal: AbortSignal | undefined,
	runSubagent: ReviewRunner,
	toolResponseId?: string,
): ReturnType<RequestReviewHandler> {
	const workspaceId = getSessionWorkspaceId(sessionId);
	if (!workspaceId) throw new Error("This chat is not attached to a workspace.");
	signal?.throwIfAborted();
	if (!claimItemReview(sessionId, itemId)) return pendingReviewReceipt();
	let started = false;
	const params: ReviewParams = {
		workspaceId,
		sessionId,
		id: itemId,
		...(signal ? { signal } : {}),
		...(toolResponseId ? { toolResponseId } : {}),
	};
	try {
		// Await the reconciliation barrier so the snapshot sees the just-committed change set. See planReview.SPEC.md.
		await settleChangeArtifacts(workspaceId);
		signal?.throwIfAborted();
		const snapshot = startTodoReview(params, verifiedFix(workspaceId, sessionId), "tool");
		if (!snapshot) {
			return {
				result: { reviewStatus: "completed" },
				text: "This revision was already reviewed. Follow the previous review instructions; check the plan and Review for the outcome. Do not retry. This is not approval.",
			};
		}
		started = true;
		params.autoReReviewed = snapshot.followUp;
		return await onPlanChain(workspaceId, sessionId, async () => {
			const result = await runReview(params, snapshot, runSubagent);
			const outcome = await recordVerdict(params, result, snapshot.reviewedSha, false);
			const blocked =
				outcome.kind === "approve-blocked" ? { blockedByOpenFindings: outcome.openFindings } : {};
			const findings =
				outcome.kind === "changes" ? (outcome.findings ?? result.findings) : result.findings;
			return { result: { ...result, findings, ...blocked }, text: composeText(result, outcome) };
		});
	} catch (err) {
		if (err instanceof SupersededReview && !signal?.aborted) {
			replaceSupersededReview(params, runSubagent);
			return pendingReviewReceipt(true);
		}
		if (started) cancelTodoReview(params, true);
		signal?.throwIfAborted();
		throw err;
	} finally {
		releaseItemReview(sessionId, itemId);
		if (started) await publishReview(workspaceId).catch(() => {});
	}
}

/** Button-triggered plan review; returns immediately. The `reviewing` mark MUST stay synchronous —
 * see planReview.SPEC.md. */
export function startPlanReview(
	workspaceId: string,
	sessionId: string,
	itemId: string,
	runSubagent: ReviewRunner = runReviewSubagent,
	autoReReviewed = false,
	batch?: { title: string; replacement?: ReviewParams },
): boolean {
	if (itemReviewActive(sessionId, itemId)) return false;
	const params: ReviewParams = {
		workspaceId,
		sessionId,
		id: itemId,
		autoReReviewed,
		...(batch?.replacement?.signal ? { signal: batch.replacement.signal } : {}),
	};
	let snapshot: ReturnType<typeof startTodoReview>;
	const automaticBatch = autoReReviewed && !!batch;
	try {
		snapshot = startTodoReview(params, verifiedFix(workspaceId, sessionId), automaticBatch);
	} catch (err) {
		if (automaticBatch && err instanceof DeferredReplacementError) return false;
		if (
			!batch ||
			!(err instanceof CodedError) ||
			err.code !== "RESOURCE_UNAVAILABLE" ||
			err.detail?.reason !== "review-snapshot"
		)
			throw err;
		publishReviewFailure(params, batch.title, err);
		return false;
	}
	const { reviewedSha, itemTitle } = snapshot;
	const started = enqueuePlanReview(workspaceId, sessionId, itemId, async () => {
		try {
			const result = await runReview(params, snapshot, runSubagent);
			await recordVerdict(params, result, reviewedSha, true);
		} catch (err) {
			if (params.signal?.aborted) return cancelTodoReview(params, true);
			if (err instanceof SupersededReview) {
				if (!batch?.replacement) return replaceSupersededReview(params, runSubagent);
				return publishReviewFailure(
					params,
					itemTitle,
					new CodedError(
						"RESOURCE_UNAVAILABLE",
						"This step kept changing during review. Retry when the files stop changing.",
						{ reason: "review-unstable" },
					),
				);
			}
			try {
				cancelTodoReview(params, true);
			} finally {
				publishReviewFailure(params, itemTitle, err);
			}
			throw err;
		} finally {
			await publishReview(workspaceId).catch(() => {});
		}
	});
	if (started) recordWorkspaceActivity(workspaceId);
	return started;
}

/** Re-review completed fixes and replace superseded snapshots, even before the first fix round.
 * Eligible items are enqueued onto the plan's serial chain even while another review runs; the per-item
 * claim dedupes, so a fix landing mid-review is not dropped. */
export async function maybeAutoReReview(
	workspaceId: string,
	sessionId: string,
	runSubagent: ReviewRunner = runReviewSubagent,
	completed?: readonly string[],
	replacement?: ReviewParams,
): Promise<void> {
	if (completed?.length === 0 && !replacement) return;
	await settleChangeArtifacts(workspaceId);
	if (replacement?.signal?.aborted) {
		if (!itemReviewActive(sessionId, replacement.id)) cancelTodoReview(replacement, true);
		return;
	}
	for (const item of listStoredReviewStates(workspaceId, sessionId, completed, "defer")) {
		if (item.needsFollowUp === false) continue;
		if (
			!startPlanReview(workspaceId, sessionId, item.id, runSubagent, true, {
				title: item.title,
				...(replacement ? { replacement } : {}),
			}) &&
			itemFixActive(sessionId, item.id)
		) {
			onItemReviewReleased(sessionId, item.id, () => {
				scheduleAutoReReview(workspaceId, sessionId, runSubagent, [item.id]);
			});
		}
	}
}

export function installRequestReviewSeam(runSubagent: ReviewRunner = runReviewSubagent): void {
	setRequestReviewHandler((sessionId, itemId, signal, responseId) =>
		handleRequestReview(sessionId, itemId, signal, runSubagent, responseId),
	);
}
