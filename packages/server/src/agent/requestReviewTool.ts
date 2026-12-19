import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { PlanReviewReceipt, PlanReviewResult } from "@thinkrail/contracts";
import { Type } from "typebox";

export const REQUEST_REVIEW_TOOL_NAME = "request_review";

export const RequestReviewSchema = Type.Object({
	itemId: Type.String({
		description: "The plan item id (todo id) whose completed change set should be reviewed.",
	}),
});

const DESCRIPTION = `Request an independent, read-only review of a completed plan step's change set. Call this for an initial review when the step changed files. Follow the result's next action: fix, report, or wait. After an automatic fix the host re-reviews the completed step; do not call request_review for that follow-up.`;

const PROMPT_GUIDELINES = [
	"For initial review, call request_review with the step's id after marking a step done that changed files.",
	"Skip request_review for a step that changed no files — running checks, opening a PR, replying to a comment: it has no change set, so there is nothing to review and the tool refuses it.",
	"Follow the next action stated in the tool result. When told to fix automatically, reopen the step, fix immediately without asking, resolve addressed comments with resolve_comment, then mark done. The host re-reviews automatically; do not call request_review for that follow-up. When told to stop and report or wait, do that instead.",
];

export interface RequestReviewOutcome {
	result: PlanReviewResult | PlanReviewReceipt;
	/** The worker-facing text the tool returns — composed host-side so it can honor reviewAutoFix. */
	text: string;
}

export type RequestReviewHandler = (
	sessionId: string,
	itemId: string,
	signal: AbortSignal | undefined,
	responseId?: string,
) => Promise<RequestReviewOutcome>;

const unavailableHandler: RequestReviewHandler = () => {
	throw new Error("Plan-step review is not available on this host.");
};

let handler = unavailableHandler;

export function setRequestReviewHandler(fn: RequestReviewHandler | null): void {
	handler = fn ?? unavailableHandler;
}

export function createRequestReviewTool(): ToolDefinition<
	typeof RequestReviewSchema,
	RequestReviewOutcome["result"]
> {
	return {
		name: REQUEST_REVIEW_TOOL_NAME,
		label: "Request Review",
		description: DESCRIPTION,
		promptGuidelines: PROMPT_GUIDELINES,
		parameters: RequestReviewSchema,
		async execute(toolCallId, params, signal, _onUpdate, ctx) {
			const { itemId } = params;
			const manager = ctx.sessionManager;
			let entry = manager.getLeafEntry();
			while (entry && !(entry.type === "message" && entry.message.role === "assistant")) {
				entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
			}
			const responseId =
				entry?.message.role === "assistant" &&
				entry.message.content.some((part) => part.type === "toolCall" && part.id === toolCallId)
					? entry.id
					: undefined;
			const { result, text } = await handler(manager.getSessionId(), itemId, signal, responseId);
			return { content: [{ type: "text", text }], details: result };
		},
	};
}

export function requestReviewExtension(pi: ExtensionAPI): void {
	pi.registerTool(createRequestReviewTool());
}
