import { confirmedEditPath, opensChatRound, type PiEvent } from "@thinkrail/contracts";
import type { ArtifactSessionEvent } from "../artifacts";
import type { ArtifactTools } from "../extensions";
import { logger } from "../log";

const log = logger("host");

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function timestampOf(message: unknown): number {
	return isRecord(message) && typeof message.timestamp === "number"
		? message.timestamp
		: Date.now();
}

function textOf(message: unknown): string {
	if (!isRecord(message) || !Array.isArray(message.content)) return "";
	return message.content
		.flatMap((block: unknown) =>
			isRecord(block) && block.type === "text" && typeof block.text === "string"
				? [block.text]
				: [],
		)
		.join("\n");
}

function extract(
	toolName: string,
	run: (() => readonly string[] | undefined) | undefined,
): readonly string[] | undefined {
	if (!run) return undefined;
	try {
		const paths: unknown = run();
		if (paths instanceof Promise) void paths.catch(() => undefined);
		return Array.isArray(paths) && paths.every((path) => typeof path === "string")
			? paths
			: undefined;
	} catch (error) {
		log.warn(`artifact paths of ${toolName} could not be read`, error);
		return undefined;
	}
}

const callKey = (sessionId: string, toolCallId: string) => `${sessionId}\u0000${toolCallId}`;

export function createArtifactEventMapper(tools: () => ArtifactTools) {
	const argsByCall = new Map<string, unknown>();
	return (sessionId: string, event: PiEvent): ArtifactSessionEvent | null => {
		switch (event.type) {
			case "agent_start":
				return { type: event.type };
			case "agent_settled":
				return { type: event.type };
			case "message_end": {
				const message: unknown = event.message;
				if (opensChatRound(message)) return { type: "round_start", at: timestampOf(message) };
				return isRecord(message) && message.role === "assistant"
					? { type: "assistant_message", text: textOf(message) }
					: null;
			}
			case "tool_execution_start":
				if (tools().has(event.toolName))
					argsByCall.set(callKey(sessionId, event.toolCallId), event.args);
				return {
					type: event.type,
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: event.args,
				};
			case "tool_execution_end": {
				const key = callKey(sessionId, event.toolCallId);
				const args = argsByCall.get(key);
				argsByCall.delete(key);
				const details = isRecord(event.result) ? event.result.details : undefined;
				const edit = event.toolName === "edit";
				const path = edit && !event.isError ? confirmedEditPath(details) : undefined;
				const end = {
					type: event.type,
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					...(path ? { confirmedEditPath: path } : {}),
					...(edit && event.isError ? { editFailed: true as const } : {}),
				};
				const tool = event.isError ? undefined : tools().get(event.toolName);
				if (!tool) return end;
				const presented = extract(
					event.toolName,
					tool.presented && (() => tool.presented?.(args, details)),
				);
				const picked = extract(event.toolName, tool.picked && (() => tool.picked?.(args, details)));
				const published = extract(
					event.toolName,
					tool.published && (() => tool.published?.(args, details)),
				);
				return {
					...end,
					...(presented?.length ? { presented } : {}),
					...(picked?.length ? { picked } : {}),
					...(published?.length ? { published } : {}),
				};
			}
			default:
				return null;
		}
	};
}
