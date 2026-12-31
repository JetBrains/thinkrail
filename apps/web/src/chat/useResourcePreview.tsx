import type {
	DelegationRunStatus,
	McpServerResourceSummary,
	SubagentResourceSummary,
	TranscriptMessage,
} from "@thinkrail/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { EMPTY_RUNTIME, isConnectedGeneration, useAppStore } from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import { startDetailPolling } from "./detailPolling";
import { RunModelLabel } from "./ModelEffortLabel";
import { mcpCallError, mcpCallStatus, mcpCallsSummary, mcpServerCalls } from "./mcpServerCalls";
import type {
	ResourceOpenTarget,
	ResourcePreview,
	ResourcePreviewCall,
	ResourcePreviewDetail,
} from "./resources";
import { mcpArgsSummary } from "./tools/mcp/mcpResult";
import { useCommandLog } from "./useChatResources";
import { useSessionWatch } from "./useSessionWatch";

const PREVIEW_CALLS = 3;

export interface SubagentGlimpse {
	now: string | null;
	message: string | null;
}

function firstStringArgument(args: unknown): string | null {
	if (!args || typeof args !== "object") return null;
	for (const value of Object.values(args)) {
		if (typeof value === "string" && value.trim()) return value.trim().split("\n")[0] ?? null;
	}
	return null;
}

export function subagentGlimpse(messages: readonly TranscriptMessage[]): SubagentGlimpse {
	let now: string | null = null;
	let message: string | null = null;
	for (let i = messages.length - 1; i >= 0 && (now === null || message === null); i--) {
		const entry = messages[i];
		if (!entry || !("role" in entry) || entry.role !== "assistant") continue;
		const content = Array.isArray(entry.content) ? entry.content : [];
		if (now === null) {
			for (let j = content.length - 1; j >= 0; j--) {
				const part = content[j];
				if (part?.type !== "toolCall") continue;
				const arg = firstStringArgument(part.arguments);
				now = arg ? `${part.name} · ${arg}` : part.name;
				break;
			}
		}
		if (message === null) {
			const text = content
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join("\n")
				.trim();
			if (text) message = text;
		}
	}
	return { now, message };
}

function isLiveRun(status: DelegationRunStatus | undefined): boolean {
	return status === "queued" || status === "running";
}

function useSubagentGlimpse(workspaceId: string, parentSessionId: string, childId: string | null) {
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const connected = useAppStore((state) => state.status === "connected");
	const [stored, setStored] = useState<{
		childId: string;
		glimpse: SubagentGlimpse | null;
		error: string | null;
	} | null>(null);
	useEffect(() => {
		if (!childId || !connected) return;
		const current = () => isConnectedGeneration(useAppStore.getState(), connectionGeneration);
		return startDetailPolling({
			read: () =>
				getTransport().request("subagent.getTranscript", {
					workspaceId,
					parentSessionId,
					childSessionId: childId,
				}),
			isLive: (response) => current() && isLiveRun(response.status),
			isPermanentError: (error) =>
				!current() || wsErrorCode(error) === "SUBAGENT_TRANSCRIPT_NOT_FOUND",
			onResult: (response) => {
				if (current())
					setStored({ childId, glimpse: subagentGlimpse(response.messages), error: null });
			},
			onError: (error) => {
				if (!current()) return;
				setStored((previous) => ({
					childId,
					glimpse: previous?.childId === childId ? previous.glimpse : null,
					error: errorText(error),
				}));
			},
		}).dispose;
	}, [workspaceId, parentSessionId, childId, connected, connectionGeneration]);
	return stored?.childId === childId ? stored : null;
}

function useMcpPreview(
	sessionId: string,
	server: string | null,
	servers: readonly McpServerResourceSummary[] | null | undefined,
): Extract<ResourcePreviewDetail, { kind: "mcp" }> | null {
	const { turns, toolResults } = useAppStore(
		useShallow((state) => {
			const runtime = (server === null ? null : state.sessions[sessionId]) ?? EMPTY_RUNTIME;
			return { turns: runtime.turns, toolResults: runtime.toolResults };
		}),
	);
	return useMemo(() => {
		if (server === null || !servers) return null;
		const calls = mcpServerCalls(
			turns,
			toolResults,
			server,
			servers.map((candidate) => candidate.name),
		);
		const summary = mcpCallsSummary(calls);
		return {
			kind: "mcp",
			total: summary.calls,
			failed: summary.failed,
			calls: calls.slice(0, PREVIEW_CALLS).map(
				(call): ResourcePreviewCall => ({
					id: call.toolCallId,
					at: call.at,
					tool: call.tool,
					args: mcpArgsSummary(call.args),
					status: mcpCallStatus(call),
					error: mcpCallError(call),
				}),
			),
		};
	}, [server, servers, turns, toolResults]);
}

function renderSubagentModel({ model, thinkingLevel }: SubagentResourceSummary) {
	return <RunModelLabel model={model} thinkingLevel={thinkingLevel} />;
}

export function useResourcePreview(
	workspaceId: string,
	sessionId: string,
	servers: readonly McpServerResourceSummary[] | null | undefined,
): ResourcePreview {
	const [target, setTarget] = useState<ResourceOpenTarget | null>(null);
	const onOpenChange = useCallback((next: ResourceOpenTarget, open: boolean) => {
		setTarget((previous) => {
			if (open) return next;
			return previous?.resource === next.resource && previous.resourceId === next.resourceId
				? null
				: previous;
		});
	}, []);
	const log = useCommandLog(
		workspaceId,
		sessionId,
		target?.resource === "command" ? target.resourceId : null,
	);
	const glimpse = useSubagentGlimpse(
		workspaceId,
		sessionId,
		target?.resource === "subagent" ? target.resourceId : null,
	);
	useSessionWatch(target?.resource === "mcp" ? sessionId : null);
	const mcp = useMcpPreview(
		sessionId,
		target?.resource === "mcp" ? target.resourceId : null,
		servers,
	);
	const resource = target?.resource ?? null;
	const detail = useMemo((): ResourcePreviewDetail | null => {
		switch (resource) {
			case "command":
				return { kind: "command", result: log.result, error: log.error };
			case "subagent":
				return {
					kind: "subagent",
					glimpse: glimpse?.glimpse ?? null,
					error: glimpse?.error ?? null,
				};
			case "mcp":
				return mcp;
			default:
				return null;
		}
	}, [resource, log.result, log.error, glimpse, mcp]);
	return useMemo(
		() => ({ target, detail, onOpenChange, renderSubagentModel }),
		[target, detail, onOpenChange],
	);
}
