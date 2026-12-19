import type {
	PlanReviewResult,
	ReviewComment,
	ReviewFailedPayload,
	ReviewFixComment,
} from "@thinkrail/contracts";
import { isPlanReviewResult } from "@thinkrail/contracts";
import type { Todo } from "pi-todos/core";
import {
	getSessionWorkspaceId,
	notifyExtUi,
	runReviewSubagent,
	sendReviewFixToSession,
	setRequestReviewHandler,
} from "../agent";
import type { AdditionalAnalyticsCapture } from "../analytics";
import { logger } from "../log";
import {
	addComment,
	anchorProblem,
	buildReviewFixDetails,
	buildSendPackage,
	deleteComment,
	getReviewSnapshot,
	markCommentsSent,
	publishReview,
	rollbackSend,
	setReviewGuide,
} from "../reviews";
import { getConfig } from "../settings";
import {
	AUTO_CYCLES_TERMINAL,
	approveTodoReview,
	cancelTodoReview,
	listTodos,
	recordAgentChangesRequested,
	renderFixPackage,
	settleChangeArtifacts,
	startTodoReview,
	todoReviewAutoCycles,
	todoReviewShas,
} from "../todos";
import { recordWorkspaceActivity } from "../workspaces";
import { ackSend } from "./ackSend";
import { resolveNewChatModel } from "./newChatModel";
import {
	claimItemReview,
	enqueuePlanReview,
	itemReviewActive,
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
	claimItemFix,
	itemFixFindings,
	itemOpenFindings,
	releaseItemFix,
	reviewDeliveryFailure,
} from "./todoReview";

const log = logger("review");

const DEFAULT_FIX_NOTE = "Address the reviewer's findings below.";

let reviewFailedPublisher: (payload: ReviewFailedPayload) => void = () => {};
export function setReviewFailedPublisher(fn: (payload: ReviewFailedPayload) => void): void {
	reviewFailedPublisher = fn;
}

type ReviewParams = { workspaceId: string; sessionId: string; id: string };

/** Resolve an item's display title across every plan collection — stored todos, grouped todos, AND
 * wire-only `adoptedCommits` (a Review-All target the plan never stored) — so a result card or a
 * detached-review failure toast names the commit subject, not the opaque `commit:<sha>` id. Falls back
 * to the id when nothing matches. */
export function itemTitleOf(
	workspaceId: string,
	sessionId: string,
	itemId: string,
): Promise<string> {
	return listTodos({ workspaceId, sessionId }).then((plan) => {
		const all = [
			...plan.todos,
			...plan.groups.flatMap((g) => g.todos),
			...(plan.adoptedCommits ?? []),
		];
		return all.find((t) => t.id === itemId)?.title ?? itemId;
	});
}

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

function verdictDetails(result: PlanReviewResult, outcome: VerdictOutcome): string {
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
	return `${rationale}${findings}`;
}

export function composeText(result: PlanReviewResult, outcome: VerdictOutcome): string {
	const details = verdictDetails(result, outcome);
	if (outcome.kind === "approved") {
		return `Review verdict: APPROVE — step "${result.itemTitle}".${details}`;
	}
	if (outcome.kind === "approve-blocked") {
		const n = outcome.openFindings;
		return (
			`Review verdict: APPROVE — step "${result.itemTitle}" — but it is NOT settled: ` +
			`${n} earlier finding${n === 1 ? "" : "s"} on this step ${n === 1 ? "is" : "are"} still open in Review. ` +
			`Resolve each one you actually addressed with resolve_comment, then request_review again.${details}`
		);
	}
	const head = `Review verdict: REQUEST_CHANGES — step "${result.itemTitle}".`;
	const next = outcome.canAutoFix
		? "Fix each finding below NOW without asking the user: set the step back to in_progress (todo_update), apply the fixes, mark it done, then call request_review again."
		: "The automatic fix rounds are spent or auto-fix is off: do NOT fix now. Report these findings to the user and wait for their direction.";
	return `${head} ${next}${details}`;
}

/** The worker-facing text when the fix for a joined detached run was already queued to its chat. */
function composeQueuedFixText(result: PlanReviewResult, outcome: VerdictOutcome): string {
	const head = `Review verdict: REQUEST_CHANGES — step "${result.itemTitle}".`;
	const next =
		"The fix request for these findings has already been sent to this chat — wait for that message and follow it instead of fixing again.";
	return `${head} ${next}${verdictDetails(result, outcome)}`;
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

/** Own the whole button-path critical section: file the reviewer's findings, record the round, select
 * them, and mark them `sent` — all in ONE `withReviewLock` hold — then deliver the structured
 * `todo-review-fix` message to the worker chat. Filing and reservation share the lock so no interleaved
 * Review send can mark the just-filed drafts `sent` in a gap and leave the worker a generic request with
 * no canonical ids (which would strand a later approve). Failure semantics split on whether filing
 * completed: a *filing* failure throws (nothing recorded yet, so the caller cancels the review — and
 * `fileFindings` already compensated its partial persist); any *post-filing* failure records
 * AUTO_CYCLES_TERMINAL to end the automatic rounds, rolls any marked findings to draft, and returns the terminal outcome.
 * The caller must not have recorded the round before calling this. See host/SPEC.md and planReview.SPEC.md. */
async function deliverFixToWorker(
	params: ReviewParams,
	note: string,
	reviewedSha: string,
	raw: ReviewFixComment[],
	round: number,
	record: (autoCycles: number) => ReturnType<typeof recordAgentChangesRequested>,
	capture: AdditionalAnalyticsCapture | null,
	recordGuide: () => Promise<void>,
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
			const snapshot = await getReviewSnapshot(params.workspaceId);
			filed = (await fileFindings(params, reviewedSha, raw, capture)).filed;
			let item: Todo;
			try {
				({ item, terminateRound } = record(round));
			} catch (err) {
				await unfileFindings(params, filed, false);
				throw err;
			}
			await recordGuide();
			const findings: ReviewComment[] = await itemFixFindings(params);
			const sentIds = findings.map((c) => c.id);
			const fixPackage =
				findings.length > 0 ? await buildSendPackage(params.workspaceId, findings) : null;
			if (sentIds.length > 0) {
				await markCommentsSent(params.workspaceId, sentIds, params.sessionId);
				marked = sentIds;
				sent = findings;
			}
			return {
				text: fixPackage
					? `${renderFixPackage(item, note)}\n\n${fixPackage}`
					: renderFixPackage(item, note),
				details: buildReviewFixDetails({
					itemId: item.id,
					itemTitle: item.title,
					reviewId: snapshot.review.id,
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
			const open = await itemOpenFindings(params);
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
	decided("changes_requested");
	const spent = todoReviewAutoCycles(params) ?? 0;
	const { reviewAutoFix, reviewAutoFixRounds } = getConfig();
	const canAutoFix =
		reviewAutoFix !== false && spent !== AUTO_CYCLES_TERMINAL && spent < reviewAutoFixRounds;
	const round = spent + 1;
	const note = result.summary || DEFAULT_FIX_NOTE;
	const record = (autoCycles: number) =>
		recordAgentChangesRequested({
			...params,
			...(result.summary ? { note: result.summary } : {}),
			autoCycles,
		});
	if (!canAutoFix) {
		// Auto-fix off / rounds spent: file + record under the lock so a concurrent send can't mark one
		// draft `sent` between two writes (defeating fileFindings' compensation), and a record-write failure
		// deletes the just-filed drafts rather than stranding them past the cancel. See planReview.SPEC.md.
		const findings = await withReviewLock(params.workspaceId, async () => {
			const { filed } = await fileFindings(params, reviewedSha, result.findings, capture);
			try {
				record(AUTO_CYCLES_TERMINAL);
			} catch (err) {
				await unfileFindings(params, filed, false);
				throw err;
			}
			await recordGuide();
			return filed;
		});
		return { kind: "changes", canAutoFix: false, findings };
	}
	if (!deliverFix) {
		// Tool path: file the findings, mark them sent to the worker, and record the round as one locked
		// transaction, so a concurrent clear or a non-draft collision can't strand open findings whose
		// canonical ids the worker never received. `fileFindings` compensates a mid-loop persist failure;
		// a mark failure deletes the just-filed drafts; a record failure rolls the sent findings back and
		// deletes them so the cancel leaves nothing open. See planReview.SPEC.md.
		const { filed: findings, comments } = await withReviewLock(params.workspaceId, async () => {
			const filing = await fileFindings(params, reviewedSha, result.findings, capture);
			const { filed } = filing;
			try {
				await markCommentsSent(
					params.workspaceId,
					filed.map((f) => f.id),
					params.sessionId,
				);
			} catch (err) {
				await unfileFindings(params, filed, false);
				throw err;
			}
			try {
				record(round);
			} catch (err) {
				await unfileFindings(params, filed, true);
				throw err;
			}
			await recordGuide();
			return filing;
		});
		captureReviewCommentsSent(capture, comments);
		return { kind: "changes", canAutoFix: true, findings };
	}
	// Button path: when we win the fix claim, deliverFixToWorker files + records + marks-sent + sends as
	// one transaction (see its doc) so an interleaved Review send can't strand the findings; it records
	// the round itself. If we lost the claim (another fix is in flight) we only file the findings for the
	// user, under the lock, and record the terminal mark here. See planReview.SPEC.md.
	if (claimItemFix(params.sessionId, params.id))
		return deliverFixToWorker(
			params,
			note,
			reviewedSha,
			result.findings,
			round,
			record,
			capture,
			recordGuide,
		);
	const findings = await withReviewLock(params.workspaceId, async () => {
		const { filed } = await fileFindings(params, reviewedSha, result.findings, capture);
		try {
			record(AUTO_CYCLES_TERMINAL);
		} catch (err) {
			await unfileFindings(params, filed, false);
			throw err;
		}
		await recordGuide();
		return filed;
	});
	return { kind: "changes", canAutoFix: false, findings };
}

export type ReviewRunner = typeof runReviewSubagent;

async function runReview(
	params: ReviewParams,
	pkg: string,
	reviewedSha: string,
	itemTitle: string,
	signal: AbortSignal | undefined,
	runSubagent: ReviewRunner,
): Promise<PlanReviewResult> {
	const cfg = getConfig();
	// Pinned reviewer model + effort, else the host's new-chat defaults — never the worker's silently
	// inherited model or effort. `thinkingLevel` is passed unconditionally so pi-delegation cannot fall
	// back to the parent worker's effort when reviewEffort is unset. See planReview.SPEC.md.
	const def = await resolveNewChatModel({});
	const model = cfg.reviewModel ?? def.model;
	const thinkingLevel = cfg.reviewEffort ?? def.thinkingLevel;
	const run = await runSubagent(
		params.workspaceId,
		params.sessionId,
		`${pkg}\n\n${REVIEWER_OUTPUT_CONTRACT}`,
		{
			systemPrompt: REVIEWER_SYSTEM_PROMPT,
			tools: REVIEWER_TOOLS,
			...(model ? { model: { provider: model.provider, id: model.id } } : {}),
			thinkingLevel,
		},
		signal,
	);
	if (run.status !== "completed") {
		throw new Error(`The review subagent did not complete (${run.status}).`);
	}
	const parsed = parseVerdict(run.finalText, params.id, itemTitle);
	if (!parsed) throw new Error("The review subagent did not return a valid verdict.");
	return { ...parsed, ...(reviewedSha ? { reviewedSha } : {}) };
}

type ReviewOutcomeMessage = { result: PlanReviewResult; text: string };

interface InFlightOutcome {
	readonly promise: Promise<ReviewOutcomeMessage>;
	/** True when the run queues its fix to the worker chat itself (the detached path). */
	readonly deliverFix: boolean;
	/** The run's start-time change-set snapshot; unset until the run stamps its pending mark. */
	shas: readonly string[] | undefined;
	resolve: (outcome: ReviewOutcomeMessage) => void;
	reject: (error: unknown) => void;
}

const inFlightOutcomes = new Map<string, InFlightOutcome>();
const outcomeKey = (sessionId: string, itemId: string): string =>
	JSON.stringify([sessionId, itemId]);

function composeOutcome(
	result: PlanReviewResult,
	outcome: VerdictOutcome,
	deliverFix: boolean,
): ReviewOutcomeMessage {
	const blocked =
		outcome.kind === "approve-blocked" ? { blockedByOpenFindings: outcome.openFindings } : {};
	const findings =
		outcome.kind === "changes" ? (outcome.findings ?? result.findings) : result.findings;
	const text =
		deliverFix && outcome.kind === "changes" && outcome.canAutoFix
			? composeQueuedFixText(result, outcome)
			: composeText(result, outcome);
	return { result: { ...result, findings, ...blocked }, text };
}

/** Track the run under the item's claim so a second `request_review` joins it instead of failing. */
function publishInFlightOutcome(key: string, deliverFix: boolean): InFlightOutcome {
	let resolve!: InFlightOutcome["resolve"];
	let reject!: InFlightOutcome["reject"];
	const promise = new Promise<ReviewOutcomeMessage>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	promise.catch(() => {});
	const entry: InFlightOutcome = { promise, deliverFix, shas: undefined, resolve, reject };
	inFlightOutcomes.set(key, entry);
	return entry;
}

function sameShas(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((sha, index) => sha === right[index]);
}

function abortReason(signal: AbortSignal): unknown {
	return signal.reason ?? new Error("The review was cancelled.");
}

function awaitInFlight(
	promise: Promise<ReviewOutcomeMessage>,
	signal: AbortSignal | undefined,
): Promise<ReviewOutcomeMessage> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(abortReason(signal));
	return new Promise<ReviewOutcomeMessage>((resolve, reject) => {
		const abort = () => reject(abortReason(signal));
		signal.addEventListener("abort", abort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", abort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", abort);
				reject(error);
			},
		);
	});
}

function cancelFailedReview(params: ReviewParams): void {
	try {
		cancelTodoReview(params);
	} catch (cleanupError) {
		log.warn(`review cancel failed (${params.sessionId}/${params.id})`, cleanupError);
	}
}

async function handleRequestReview(
	sessionId: string,
	itemId: string,
	signal: AbortSignal | undefined,
	runSubagent: ReviewRunner,
): Promise<ReviewOutcomeMessage> {
	const workspaceId = getSessionWorkspaceId(sessionId);
	if (!workspaceId) throw new Error("This chat is not attached to a workspace.");
	const key = outcomeKey(sessionId, itemId);
	const params = { workspaceId, sessionId, id: itemId };
	for (;;) {
		if (signal?.aborted) throw abortReason(signal);
		if (!claimItemReview(sessionId, itemId)) {
			// The auto re-review (or a button review) holds the item: join that run when it covers the
			// requested change set, else wait for it and review the newer delta.
			const active = inFlightOutcomes.get(key);
			if (!active) throw new Error("This step is already being reviewed.");
			await settleChangeArtifacts(workspaceId);
			if (active.shas && !sameShas(todoReviewShas(params), active.shas)) {
				await awaitInFlight(active.promise, signal).catch(() => {});
				continue;
			}
			return awaitInFlight(active.promise, signal);
		}
		const entry = publishInFlightOutcome(key, false);
		let value: ReviewOutcomeMessage | undefined;
		let failure: unknown;
		let failed = false;
		try {
			// Await the reconciliation barrier so the snapshot sees the just-committed change set. See planReview.SPEC.md.
			await settleChangeArtifacts(workspaceId);
			const { pkg, reviewedSha, shas } = startTodoReview(params);
			entry.shas = shas;
			value = await onPlanChain(workspaceId, sessionId, async () => {
				const itemTitle = await itemTitleOf(workspaceId, sessionId, itemId);
				const result = await runReview(params, pkg, reviewedSha, itemTitle, signal, runSubagent);
				const outcome = await recordVerdict(params, result, reviewedSha, false);
				return composeOutcome(result, outcome, false);
			});
		} catch (err) {
			failed = true;
			failure = err;
			cancelFailedReview(params);
		} finally {
			inFlightOutcomes.delete(key);
			releaseItemReview(sessionId, itemId);
		}
		if (failed) entry.reject(failure);
		else entry.resolve(value as ReviewOutcomeMessage);
		await publishReview(workspaceId).catch(() => {});
		if (failed) throw failure;
		return value as ReviewOutcomeMessage;
	}
}

/** Button-triggered plan review; returns immediately. The `reviewing` mark MUST stay synchronous —
 * see planReview.SPEC.md. */
export function startPlanReview(
	workspaceId: string,
	sessionId: string,
	itemId: string,
	runSubagent: ReviewRunner = runReviewSubagent,
): boolean {
	if (itemReviewActive(sessionId, itemId)) return false;
	const params = { workspaceId, sessionId, id: itemId };
	const { pkg, reviewedSha, shas } = startTodoReview(params);
	const key = outcomeKey(sessionId, itemId);
	const entry = publishInFlightOutcome(key, true);
	entry.shas = shas;
	let value: ReviewOutcomeMessage | undefined;
	let failure: unknown;
	let failed = false;
	const started = enqueuePlanReview(
		workspaceId,
		sessionId,
		itemId,
		async () => {
			let itemTitle = itemId;
			try {
				itemTitle = await itemTitleOf(workspaceId, sessionId, itemId);
				const result = await runReview(params, pkg, reviewedSha, itemTitle, undefined, runSubagent);
				const outcome = await recordVerdict(params, result, reviewedSha, true);
				value = composeOutcome(result, outcome, true);
			} catch (err) {
				failed = true;
				failure = err;
				cancelFailedReview(params);
				// The detached path has no chat to carry the error; publish it so the plan page can toast. See planReview.SPEC.md.
				reviewFailedPublisher({
					workspaceId,
					sessionId,
					itemId,
					itemTitle,
					message: err instanceof Error ? err.message : String(err),
				});
				throw err;
			}
		},
		() => {
			// Runs with the queue's claim release, so a retry or a joined waiter never sees a stale claim.
			inFlightOutcomes.delete(key);
			if (failed) entry.reject(failure);
			else entry.resolve(value as ReviewOutcomeMessage);
			void publishReview(workspaceId).catch(() => {});
		},
	);
	if (!started) {
		inFlightOutcomes.delete(key);
		return false;
	}
	recordWorkspaceActivity(workspaceId);
	return started;
}

/** After a fix lands (the worker re-marks the step done), re-review exactly the items whose automatic fix
 * round was delivered and not yet re-reviewed (`autoCycles` > 0; terminal is negative) — see host/SPEC.md ("auto re-review") for why `unreviewed` counts as a fresh delta.
 * Eligible items are enqueued onto the plan's serial chain even while another review runs; the per-item
 * claim dedupes, so a fix landing mid-review is not dropped. */
export async function maybeAutoReReview(
	workspaceId: string,
	sessionId: string,
	runSubagent: ReviewRunner = runReviewSubagent,
): Promise<void> {
	try {
		const plan = await listTodos({ workspaceId, sessionId });
		const items = [...plan.todos, ...plan.groups.flatMap((g) => g.todos)];
		for (const item of items) {
			const r = item.review;
			if (r?.reviewing || item.status !== "done") continue;
			if ((todoReviewAutoCycles({ workspaceId, sessionId, id: item.id }) ?? 0) <= 0) continue;
			const freshCommitDelta =
				r?.state === "changes_requested" && (r.unreviewedShas?.length ?? 0) > 0;
			if (!freshCommitDelta && r?.state !== "unreviewed") continue;
			startPlanReview(workspaceId, sessionId, item.id, runSubagent);
		}
	} catch (err) {
		log.warn(`auto re-review skipped (${workspaceId}/${sessionId})`, err);
	}
}

export function installRequestReviewSeam(runSubagent: ReviewRunner = runReviewSubagent): void {
	setRequestReviewHandler((sessionId, itemId, signal) =>
		handleRequestReview(sessionId, itemId, signal, runSubagent),
	);
}
