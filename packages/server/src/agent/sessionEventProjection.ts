import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AgentSettlement, PiEvent } from "@thinkrail/contracts";
import { stripAnsi } from "@thinkrail/shared/stripAnsi";
import { projectImages } from "../images";

export function projectSessionEvent(
	event: AgentSessionEvent,
	terminal: AgentSettlement | null,
	sessionId: string,
): PiEvent {
	return projectImages(allowlistedEvent(event, terminal), sessionId) as PiEvent;
}

function allowlistedEvent(event: AgentSessionEvent, terminal: AgentSettlement | null): PiEvent {
	if (event.type === "agent_settled") return { type: "agent_settled", terminal };
	if (event.type === "message_update")
		return { type: "message_update", assistantMessageEvent: event.assistantMessageEvent };
	if (event.type === "entry_appended")
		return { type: "entry_appended", entryType: event.entry.type };
	if (event.type === "compaction_end") {
		return {
			type: "compaction_end",
			reason: event.reason,
			result: event.result
				? {
						tokensBefore: event.result.tokensBefore,
						...(event.result.estimatedTokensAfter !== undefined
							? { estimatedTokensAfter: event.result.estimatedTokensAfter }
							: {}),
					}
				: undefined,
			aborted: event.aborted,
			willRetry: event.willRetry,
			...(event.errorMessage !== undefined ? { errorMessage: event.errorMessage } : {}),
		};
	}
	if (event.type === "tool_execution_end")
		return { ...event, result: withoutStructured(event.result) };
	if (event.type === "tool_execution_update") {
		return { ...event, partialResult: withoutStructured(event.partialResult) };
	}
	if (event.type === "session_info_changed") {
		return {
			type: "session_info_changed",
			name: typeof event.name === "string" ? stripAnsi(event.name) : event.name,
		};
	}
	return event;
}

function withoutStructured(result: unknown): unknown {
	if (typeof result !== "object" || result === null || !("structuredContent" in result))
		return result;
	const { structuredContent: _structuredContent, ...rest } = result;
	return rest;
}
