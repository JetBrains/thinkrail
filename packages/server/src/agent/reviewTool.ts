import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ReviewAgentOutcome } from "@thinkrail/contracts";
import { Type } from "typebox";

export const RESOLVE_COMMENT_TOOL_NAME = "resolve_comment";

export const ResolveCommentSchema = Type.Object({
	commentId: Type.String({
		description: 'The review comment id from the review package (e.g. "rc_1a2b3c4d").',
	}),
	note: Type.Optional(
		Type.String({
			description:
				"One short line: what you did about the comment (shown in the review sidebar). Required to dismiss (the reason) or escalate (the question for the user).",
		}),
	),
	outcome: Type.Optional(
		Type.Union([Type.Literal("resolved"), Type.Literal("dismissed"), Type.Literal("escalated")], {
			description:
				'Reviewer findings only: "dismissed" when you judge the finding wrong, "escalated" when the user must decide. Leave out once you have addressed the comment.',
		}),
	),
});

const DESCRIPTION = `Mark a review comment as resolved, after you have actually addressed it (by editing the file, or by answering when no change is needed). Only valid for comment ids you received in a review package or a reviewer's findings in this conversation. If a comment is unclear or you disagree with it, reply in the conversation instead — do NOT resolve it. A reviewer's finding is triaged instead: resolve it once fixed, dismiss it with outcome "dismissed" and the reason in note, or escalate it with outcome "escalated" and the question in note, then ask the user.`;

export interface ResolveCommentOutcome {
	resolvedBody: string;
}

type ResolveCommentHandler = (
	sessionId: string,
	commentId: string,
	note: string | undefined,
	outcome: ReviewAgentOutcome,
) => ResolveCommentOutcome;

const unavailableHandler: ResolveCommentHandler = () => {
	throw new Error("Review comments are not available on this host.");
};

let handler = unavailableHandler;

export function setReviewCommentHandler(fn: ResolveCommentHandler | null): void {
	handler = fn ?? unavailableHandler;
}

function resultText(commentId: string, body: string, outcome: ReviewAgentOutcome, note?: string) {
	const quoted = `"${truncate(body, 80)}"`;
	if (outcome === "dismissed") return `Dismissed review comment ${commentId} (${quoted}).`;
	if (outcome === "escalated")
		return `Escalated review comment ${commentId} (${quoted}): it stays open in Review, marked for the user. Ask the user now with ask_user_question: ${note ?? ""}`;
	return `Resolved review comment ${commentId} (${quoted}).`;
}

export function createResolveCommentTool(): ToolDefinition<typeof ResolveCommentSchema> {
	return {
		name: RESOLVE_COMMENT_TOOL_NAME,
		label: "Resolve Review Comment",
		description: DESCRIPTION,
		parameters: ResolveCommentSchema,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const { commentId, note } = params;
			const outcome = params.outcome ?? "resolved";
			const result = handler(ctx.sessionManager.getSessionId(), commentId, note, outcome);
			return {
				content: [
					{ type: "text", text: resultText(commentId, result.resolvedBody, outcome, note) },
				],
				details: {
					commentId,
					...(note ? { note } : {}),
					...(params.outcome ? { outcome } : {}),
				},
			};
		},
	};
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function reviewToolExtension(pi: ExtensionAPI): void {
	pi.registerTool(createResolveCommentTool());
}
