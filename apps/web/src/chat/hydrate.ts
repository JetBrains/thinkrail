import type { AgentSettlement, PlanDecisionDetails, TranscriptMessage } from "@thinkrail/contracts";
import {
	customMessageText,
	isBackgroundCommandCompletionMessage,
	isChatHandoffMessage,
	isContinueInWorkspaceRequestMessage,
	isControlMessage,
	isExtensionNoticeMessage,
	isPeerReportMessage,
	isPeerTaskMessage,
	isPlanDecisionMessage,
	isRetriedAttempt,
	isSubagentBatchMessage,
	isSubagentCompletionMessage,
	isSubagentUserRunMessage,
	isTodoReviewFixMessage,
	planDecisionKey,
	readToolResponseMessage,
} from "@thinkrail/contracts";
import { randomUuid, userText } from "../lib";
import { assistantFailure } from "./assistantFailure";
import { insertRoundCloser } from "./roundCloser";
import type { ChatTurn, ToolResultState } from "./types";

export interface HydratedRuntime {
	turns: ChatTurn[];
	toolResults: Record<string, ToolResultState>;
	toolResponses: Record<string, unknown>;
	planDecisions: Record<string, PlanDecisionDetails>;
	turnIdByMessageIndex: (string | null)[];
}

export interface HydrationOptions {
	idScope?: string;
}

function transcriptTurnId(
	message: TranscriptMessage,
	index: number,
	options: HydrationOptions,
): string {
	return options.idScope
		? `${options.idScope}:${message.role}:${message.timestamp}:${index}`
		: randomUuid();
}

export function messagesToRuntime(
	messages: TranscriptMessage[],
	lastSettlement?: AgentSettlement | null,
	options: HydrationOptions = {},
): HydratedRuntime {
	const turns: ChatTurn[] = [];
	const toolResults: Record<string, ToolResultState> = {};
	const toolResponses: HydratedRuntime["toolResponses"] = {};
	const planDecisions: HydratedRuntime["planDecisions"] = {};
	const turnIdByMessageIndex: HydratedRuntime["turnIdByMessageIndex"] = [];
	for (const [index, message] of messages.entries()) {
		const toolResponse = readToolResponseMessage(message);
		let turnId: string | null = null;
		if (message.role === "user") {
			if (!isControlMessage(userText(message.content))) {
				turnId = transcriptTurnId(message, index, options);
				turns.push({ kind: "user", id: turnId, message });
			}
		} else if (message.role === "assistant") {
			if (isRetriedAttempt(messages, index)) {
			} else {
				turnId = transcriptTurnId(message, index, options);
				turns.push({ kind: "assistant", id: turnId, message, streaming: false });
			}
		} else if (message.role === "compactionSummary") {
			turns.push({
				kind: "compaction",
				id: transcriptTurnId(message, index, options),
				status: "done",
				summary: message.summary,
				tokensBefore: message.tokensBefore,
			});
		} else if (message.role === "toolResult") {
			toolResults[message.toolCallId] = {
				status: message.isError ? "error" : "done",
				raw: { content: message.content, details: message.details },
			};
		} else if (toolResponse) {
			toolResponses[toolResponse.toolCallId] = toolResponse.response;
		} else if (isBackgroundCommandCompletionMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "backgroundCommandCompletion",
				id: turnId,
				details: message.details,
				timestamp: message.timestamp,
			});
		} else if (isSubagentCompletionMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "subagentCompletion",
				id: turnId,
				details: message.details,
				text: customMessageText(message.content),
				timestamp: message.timestamp,
			});
		} else if (isSubagentUserRunMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "userAgentRun",
				id: turnId,
				details: message.details,
				timestamp: message.timestamp,
			});
		} else if (isPlanDecisionMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			planDecisions[planDecisionKey(message.details.planPath, message.details.writtenAt)] =
				message.details;
			turns.push({
				kind: "planDecision",
				id: turnId,
				details: message.details,
				timestamp: message.timestamp,
			});
		} else if (isSubagentBatchMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "batchResult",
				id: turnId,
				details: message.details,
				timestamp: message.timestamp,
			});
		} else if (isTodoReviewFixMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "reviewFix",
				id: turnId,
				details: message.details,
				text: customMessageText(message.content),
				timestamp: message.timestamp,
			});
		} else if (isContinueInWorkspaceRequestMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "continuationRequest",
				id: turnId,
				details: message.details,
				timestamp: message.timestamp,
			});
		} else if (isChatHandoffMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "handoff",
				id: turnId,
				details: message.details,
				timestamp: message.timestamp,
			});
		} else if (isPeerTaskMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "peerTask",
				id: turnId,
				details: message.details,
				timestamp: message.timestamp,
			});
		} else if (isPeerReportMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "peerReport",
				id: turnId,
				details: message.details,
				text: customMessageText(message.content),
				timestamp: message.timestamp,
			});
		} else if (isExtensionNoticeMessage(message)) {
			turnId = transcriptTurnId(message, index, options);
			turns.push({
				kind: "system",
				id: turnId,
				text: customMessageText(message.content),
				label: message.customType,
			});
		}
		turnIdByMessageIndex.push(turnId);
	}

	const lastConversationMessage = messages.findLast(
		(message) => message.role === "user" || message.role === "assistant",
	);
	const persistedTerminal =
		lastConversationMessage?.role === "assistant" ? lastConversationMessage : null;
	const failure = assistantFailure(
		lastSettlement === undefined ? persistedTerminal : lastSettlement,
	);
	const closed = failure
		? insertRoundCloser(turns, {
				kind: "error",
				id: options.idScope
					? `${options.idScope}:error:${persistedTerminal?.timestamp ?? "settlement"}`
					: randomUuid(),
				text: failure.message,
				failure: failure.failure,
				recovery: "try-again",
			})
		: turns;

	return { turns: closed, toolResults, toolResponses, planDecisions, turnIdByMessageIndex };
}
