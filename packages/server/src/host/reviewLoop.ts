import type { ReviewComment, ReviewFixComment, WsParams } from "@thinkrail/contracts";
import {
	ensureSessionAttached,
	type FindingsReport,
	notifyExtUi,
	sendReviewFixToSession,
	setSubagentOutcomeHook,
} from "../agent";
import { logger } from "../log";
import {
	buildReviewFixDetails,
	buildSendPackage,
	deleteComment,
	getReviewSnapshot,
	markCommentsSent,
	overrideComment,
	restoreOverride,
	toReviewFixComment,
} from "../reviews";
import { getConfig } from "../settings";
import { getWorkspace, isChatWorkspaceId } from "../workspaces";
import { ackSend } from "./ackSend";
import {
	additionalCapture,
	captureReviewCommentResolved,
	captureReviewCommentsSent,
} from "./productAnalytics";
import { withReviewLock } from "./reviewLock";
import { fileFindings, parseVerdict } from "./reviewVerdict";
import { runObservation } from "./runAnalytics";
import { reviewDeliveryFailure } from "./todoReview";

const log = logger("review");

export const REVIEW_LOOP_INSTRUCTION = [
	"## Findings for the host",
	"",
	"After your report, end your reply with exactly one fenced json block and nothing after it. The host",
	"files each finding in the user's Review panel and hands it to the agent that asked for the review:",
	"```json",
	'{ "verdict": "approve" | "request_changes",',
	'  "summary": "one sentence: the verdict and why (at most 50 words)",',
	'  "findings": [ { "id": "f1", "path": "src/x.ts", "startLine": 12, "endLine": 14, "body": "Blocking: the problem and the fix in 1–2 sentences" } ] }',
	"```",
	'List every finding of your report there once, its `body` starting with "Blocking:" or "Non-blocking:".',
	"Give `path` (relative to the repository root), `startLine` and `endLine` when the problem is at a",
	"location. `request_changes` needs at least one finding; `approve` may list non-blocking ones or none.",
].join("\n");

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function findingLine(finding: ReviewFixComment): string {
	const lines =
		finding.startLine === undefined
			? ""
			: `:${finding.startLine}${finding.endLine && finding.endLine !== finding.startLine ? `-${finding.endLine}` : ""}`;
	const where = finding.path ? ` (${finding.path}${lines})` : "";
	return `- ${finding.id}${where}: ${truncate(finding.body, 160)}`;
}

function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function reviewLoopNote(
	comments: readonly ReviewComment[],
	report: Pick<FindingsReport, "topLevel" | "childSessionId" | "loop">,
): string {
	const { round, rounds } = report.loop;
	const where = `review loop round ${round} of ${rounds}`;
	const list = comments.map((comment) => findingLine(toReviewFixComment(comment))).join("\n");
	const findings = `the reviewer's ${plural(comments.length, "finding")}`;
	if (!report.topLevel)
		return [
			`The host filed ${findings} in the user's Review panel as drafts (${where}):`,
			list,
			"You cannot resolve them: fix the ones you agree with and list every finding with what you did in your report, so your parent and the user can decide.",
		].join("\n");
	const left = rounds - round;
	return [
		`The host filed ${findings} in the user's Review panel (${where}) and assigned ${comments.length === 1 ? "it" : "them"} to you:`,
		list,
		"Triage each finding with resolve_comment:",
		"- fixed: fix it, then resolve_comment(commentId, note: what you changed);",
		'- wrong: resolve_comment(commentId, outcome: "dismissed", note: the reason);',
		'- the user must decide: resolve_comment(commentId, outcome: "escalated", note: the question), then ask the user with ask_user_question.',
		left > 0
			? `After fixing, you may send the reviewer back to check the fixes (Agent with resume: "${report.childSessionId}"): ${plural(left, "round")} left in this review loop.`
			: "This was the review loop's last round: report what remains to the user; do not run the reviewer again.",
	].join("\n");
}

export async function fileReviewLoopReport(
	workspaceId: string,
	report: FindingsReport,
): Promise<string | undefined> {
	const result = parseVerdict(report.finalText, report.loop.id, report.roleName);
	if (!result || result.findings.length === 0) return undefined;
	const loop = {
		id: report.loop.id,
		round: report.loop.round,
		childSessionId: report.childSessionId,
	};
	const capture = additionalCapture();
	try {
		const comments = await withReviewLock(workspaceId, async () => {
			const { comments: filed } = await fileFindings(
				workspaceId,
				result.findings,
				{ loop },
				capture,
			);
			if (!report.topLevel) return filed;
			try {
				await markCommentsSent(
					workspaceId,
					filed.map((comment) => comment.id),
					report.spawnerSessionId,
				);
			} catch (error) {
				for (const comment of filed) await deleteComment(workspaceId, comment.id).catch(() => {});
				throw error;
			}
			return filed;
		});
		if (report.topLevel) captureReviewCommentsSent(capture, comments);
		return reviewLoopNote(comments, report);
	} catch (error) {
		log.warn(`review loop findings were not filed for ${workspaceId}`, error);
		return undefined;
	}
}

export function installReviewLoopHook(): void {
	setSubagentOutcomeHook((workspaceId) =>
		isChatWorkspaceId(workspaceId)
			? undefined
			: {
					instruction: REVIEW_LOOP_INSTRUCTION,
					rounds: () => getConfig().reviewAutoFixRounds,
					onReport: (report) => fileReviewLoopReport(workspaceId, report),
				},
	);
}

function overrideText(comment: ReviewComment, note: string | undefined): string {
	const why = note ? ` (${note})` : "";
	return comment.status === "sent"
		? `The user overrides the triage of reviewer finding ${comment.id} and wants it fixed${why}. Fix it, then resolve_comment("${comment.id}", note: what you changed).`
		: `The user dismissed reviewer finding ${comment.id}${why}. Do not change the code for it; it needs no resolve_comment.`;
}

export async function overrideReviewFinding(
	params: WsParams<"review.commentOverride">,
): Promise<ReviewComment> {
	const { workspaceId, commentId, action } = params;
	const note = params.note?.trim() || undefined;
	const target = (await getReviewSnapshot(workspaceId)).comments.find((c) => c.id === commentId);
	if (!target) throw new Error(`Unknown review comment: ${commentId}`);
	if (
		target.sessionId &&
		!(await ensureSessionAttached(
			target.sessionId,
			workspaceId,
			getWorkspace(workspaceId).worktreePath,
		))
	)
		throw new Error("This finding's chat is no longer on disk — the override can't reach it.");
	const capture = additionalCapture();
	const prepared = await withReviewLock(workspaceId, async () => {
		const override = await overrideComment({
			workspaceId,
			id: commentId,
			action,
			...(note ? { note } : {}),
		});
		const { comment } = override;
		try {
			const text = overrideText(comment, note);
			return {
				override,
				sessionId: comment.sessionId ?? "",
				text:
					action === "fix" ? `${text}\n\n${await buildSendPackage(workspaceId, [comment])}` : text,
				details: buildReviewFixDetails({
					itemId: "",
					itemTitle: "",
					reviewId: comment.reviewId,
					...(note ? { note } : {}),
					comments: [comment],
					override: action,
				}),
			};
		} catch (error) {
			restoreOverride(workspaceId, override);
			throw error;
		}
	});
	const { override, sessionId, text, details } = prepared;
	if (action === "dismiss") captureReviewCommentResolved(capture, "user", "dismissed");
	const rollback = reviewDeliveryFailure((error) => {
		restoreOverride(workspaceId, override);
		notifyExtUi(
			sessionId,
			`Review override send failed: ${error instanceof Error ? error.message : String(error)}`,
			"error",
		);
	});
	void ackSend(
		runObservation.send(sessionId, "internal", (stage) =>
			sendReviewFixToSession(sessionId, text, details, {
				stage,
				onDropped: rollback,
				onDelivered: () => {
					if (action === "fix") captureReviewCommentsSent(capture, [override.comment]);
				},
			}),
		),
	).catch(rollback);
	return override.comment;
}
