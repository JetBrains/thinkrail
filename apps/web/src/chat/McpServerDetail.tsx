import {
	RiArrowRightSLine as ChevronRight,
	RiArrowRightUpLine,
	RiCheckLine,
	RiCloseLine,
	RiLoader4Line,
} from "@remixicon/react";
import type { McpServerStatus } from "@thinkrail/contracts";
import { T, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { turnTimeLabel } from "@/lib";
import { EMPTY_RUNTIME, SettingsSection, selectWorkspaceById, useAppStore } from "@/store";
import { getTransport, hostUrl } from "@/transport";
import { type ChatActions, ChatActionsContext } from "./ChatActions";
import { ChatMediaContext } from "./ChatImage";
import { StepDetailsProvider } from "./foldState";
import {
	type McpServerCall,
	mcpCallError,
	mcpCallStatus,
	mcpCallsSummary,
	mcpServerCalls,
} from "./mcpServerCalls";
import { turnAnchorText } from "./recentPrompts";
import { ToolRendererBody } from "./ToolRendererBody";
import { mcpArgsSummary } from "./tools/mcp/mcpResult";
import { useTranscriptSync } from "./useTranscriptSync";

function CallResult({ call }: { call: McpServerCall }) {
	const t = useT();
	const status = mcpCallStatus(call);
	if (status === "running") {
		return (
			<span
				data-testid="resource-mcp-call-result"
				className="flex min-w-0 items-center gap-4 text-text-muted"
			>
				<RiLoader4Line
					aria-hidden
					className="size-12 shrink-0 animate-spin motion-reduce:animate-none"
				/>
				<span className="truncate">{t("resources.state.running")}</span>
			</span>
		);
	}
	if (status === "error") {
		const error = mcpCallError(call);
		return (
			<span
				data-testid="resource-mcp-call-result"
				className="flex min-w-0 max-w-192 items-center gap-4 text-feedback-error"
			>
				<RiCloseLine aria-hidden className="size-12 shrink-0" />
				{error ? (
					<>
						<span className="sr-only">{t("resources.state.failed")}</span>
						<span className="truncate" title={error}>
							{error}
						</span>
					</>
				) : (
					<span className="truncate">{t("resources.state.failed")}</span>
				)}
			</span>
		);
	}
	return (
		<span
			data-testid="resource-mcp-call-result"
			className="flex items-center text-feedback-success"
		>
			<RiCheckLine aria-hidden className="size-12 shrink-0" />
			<span className="sr-only">{t("resources.state.done")}</span>
		</span>
	);
}

function McpCallRow({
	call,
	onShowInChat,
}: {
	call: McpServerCall;
	onShowInChat: (call: McpServerCall) => void;
}) {
	const t = useT();
	const [expanded, setExpanded] = useState(false);
	const status = mcpCallStatus(call);
	const time = turnTimeLabel(t, call.at);
	return (
		<li
			data-testid="resource-mcp-call"
			data-tool-call-id={call.toolCallId}
			data-status={status}
			data-expanded={expanded}
			className="col-span-full grid grid-cols-subgrid items-center border-border-muted border-b"
		>
			<button
				type="button"
				data-testid="resource-mcp-call-toggle"
				aria-expanded={expanded}
				onClick={() => setExpanded(!expanded)}
				className="col-span-full grid cursor-pointer select-none grid-cols-subgrid items-center gap-y-2 rounded-sm py-4 pl-4 text-left tr-text-metadata hover:bg-control-bg-hovered focus-visible:focus-ring-inset @xl:col-span-4"
			>
				<span className="col-start-1 row-start-1 flex items-center gap-4 whitespace-nowrap text-text-subtle tabular-nums @xl:col-start-auto @xl:row-start-auto">
					<ChevronRight
						aria-hidden
						className={cn(
							"size-14 shrink-0 text-text-muted transition-transform",
							expanded && "rotate-90",
						)}
					/>
					{time}
				</span>
				<span className="col-start-2 row-start-1 truncate text-text-default tr-code-text-small @xl:col-start-auto @xl:row-start-auto">
					{call.tool}
				</span>
				<span className="col-start-2 row-start-2 truncate text-text-muted tr-code-text-small @max-xl:empty:hidden @xl:col-start-auto @xl:row-start-auto">
					{mcpArgsSummary(call.args)}
				</span>
				<span className="col-start-2 row-start-3 flex min-w-0 @xl:col-start-auto @xl:row-start-auto">
					<CallResult call={call} />
				</span>
			</button>
			<Button
				variant="ghost"
				size="s"
				iconRight={RiArrowRightUpLine}
				className="col-span-full justify-self-end @xl:col-span-1 @xl:justify-self-auto"
				data-testid="mcp-call-show-in-chat"
				aria-label={t("resources.mcp.showInChatLabel", { tool: call.tool, time })}
				onClick={() => onShowInChat(call)}
			>
				{t("resources.mcp.showInChat")}
			</Button>
			{expanded ? (
				<div className={cn("col-span-full pb-8", status === "error" && "text-feedback-error")}>
					<ToolRendererBody
						toolCallId={call.toolCallId}
						toolName={call.toolName}
						args={call.args}
						result={call.result?.raw}
						status={status}
						streaming={call.streaming}
						imageLabel={call.tool}
					/>
				</div>
			) : null}
		</li>
	);
}

function CallsSummary({
	calls,
	toolCount,
}: {
	calls: readonly McpServerCall[];
	toolCount: number | undefined;
}) {
	const summary = mcpCallsSummary(calls);
	const figure = [<span key="figure" className="tr-title-card text-text-default tabular-nums" />];
	return (
		<p
			data-testid="mcp-calls-summary"
			className="flex flex-wrap items-baseline gap-x-16 gap-y-4 border-border-muted border-b pb-8 text-text-muted tr-text-metadata"
		>
			<span>
				<T i18nKey="resources.mcp.summary.calls" count={summary.calls} components={figure} />
			</span>
			<span>
				<T i18nKey="resources.mcp.summary.failed" count={summary.failed} components={figure} />
			</span>
			<span>
				{toolCount === undefined ? (
					<T i18nKey="resources.mcp.summary.tools" count={summary.toolsUsed} components={figure} />
				) : (
					<T
						i18nKey="resources.mcp.summary.toolsOf"
						count={toolCount}
						values={{ used: summary.toolsUsed }}
						components={figure}
					/>
				)}
			</span>
		</p>
	);
}

function serverStatus(
	statuses: readonly McpServerStatus[] | undefined,
	server: string,
): McpServerStatus | undefined {
	return statuses?.find((status) => status.name === server);
}

function showCallInChat(workspaceId: string, sessionId: string, call: McpServerCall): void {
	const state = useAppStore.getState();
	const workspace = selectWorkspaceById(state, workspaceId);
	if (!workspace) return;
	const runtime = state.sessions[sessionId];
	const turn = runtime?.turns.find((candidate) => candidate.id === call.turnId);
	state.requestChatLocation({
		workspaceId,
		projectId: workspace.projectId,
		sessionId,
		messageIndex: runtime?.turnIdByMessageIndex?.indexOf(call.turnId) ?? -1,
		anchorText: turn ? turnAnchorText(turn) : "",
		toolCallId: call.toolCallId,
	});
}

const noop = () => {};

function mcpCallActions(workspaceId: string, sessionId: string): ChatActions {
	return {
		cancelAutomaticReveal: noop,
		focusComposer: noop,
		focusToolCall: noop,
		mayClaimFocus: () => false,
		landingChord: "",
		openSubagentTranscript: noop,
		respondToTool: () => Promise.resolve(),
		resultOpener: () => undefined,
		revealChatElement: noop,
		readMcpOutput: (toolCallId) =>
			getTransport().request("mcp.readOutput", { workspaceId, sessionId, toolCallId }),
		openMcpSettings: () => useAppStore.getState().openSettings(SettingsSection.Mcp),
		openProviderSettings: () => useAppStore.getState().openSettings(SettingsSection.Providers),
	};
}

export function McpServerDetail({
	workspaceId,
	sessionId,
	server,
	servers,
	toolCount,
}: {
	workspaceId: string;
	sessionId: string;
	server: string;
	servers: readonly string[];
	toolCount: number | undefined;
}) {
	const { turns, toolResults, syncedConnectionGeneration, eventRevision, isStreaming, installed } =
		useAppStore(
			useShallow((s) => {
				const runtime = s.sessions[sessionId] ?? EMPTY_RUNTIME;
				return {
					turns: runtime.turns,
					toolResults: runtime.toolResults,
					syncedConnectionGeneration: runtime.syncedConnectionGeneration,
					eventRevision: runtime.eventRevision,
					isStreaming: runtime.isStreaming,
					installed: s.sessions[sessionId] !== undefined,
				};
			}),
		);
	const connection = useAppStore((s) => s.status);
	const connectionGeneration = useAppStore((s) => s.connectionGeneration);
	useTranscriptSync({
		workspaceId,
		sessionId,
		runtime: { turns, syncedConnectionGeneration, eventRevision, isStreaming },
		status: connection,
		connectionGeneration,
		enabled: installed,
	});
	const status = useAppStore((s) =>
		serverStatus(s.mcpByWorkspace[workspaceId]?.sessions[sessionId]?.snapshot.servers, server),
	);
	const retryEpoch = useAppStore((s) => s.sessions[sessionId]?.syncedConnectionGeneration ?? 0);
	const showStepDetails = useAppStore((s) => s.showStepDetails);
	const actions = useMemo(() => mcpCallActions(workspaceId, sessionId), [workspaceId, sessionId]);
	return (
		<ChatMediaContext.Provider value={{ resolveUrl: hostUrl, retryEpoch }}>
			<ChatActionsContext.Provider value={actions}>
				<StepDetailsProvider defaultExpanded={showStepDetails}>
					<McpServerDetailView
						status={status}
						calls={mcpServerCalls(turns, toolResults, server, servers)}
						toolCount={toolCount}
						onShowInChat={(call) => showCallInChat(workspaceId, sessionId, call)}
					/>
				</StepDetailsProvider>
			</ChatActionsContext.Provider>
		</ChatMediaContext.Provider>
	);
}

export function McpServerDetailView({
	status,
	calls,
	toolCount,
	onShowInChat,
}: {
	status: McpServerStatus | undefined;
	calls: readonly McpServerCall[];
	toolCount: number | undefined;
	onShowInChat: (call: McpServerCall) => void;
}) {
	const t = useT();
	return (
		<div
			data-testid="resource-mcp-body"
			className="@container flex min-h-0 flex-1 flex-col gap-12 overflow-y-auto"
		>
			{calls.length > 0 ? <CallsSummary calls={calls} toolCount={toolCount} /> : null}
			{status?.detail ? (
				<section data-testid="resource-mcp-status" className="flex flex-col gap-4">
					<h3 className="tr-text-eyebrow text-text-subtle">
						{t("resources.mcp.statusAt", { time: turnTimeLabel(t, status.updatedAt) })}
					</h3>
					<pre className="whitespace-pre-wrap break-words rounded-sm border border-border-default bg-container-header-bg px-8 py-4 tr-code-text-small text-text-default">
						{status.detail}
					</pre>
				</section>
			) : null}
			<section data-testid="resource-mcp-calls" className="flex flex-col gap-8">
				{calls.length === 0 ? (
					<p className="text-text-subtle tr-text-metadata">{t("resources.mcp.callsEmpty")}</p>
				) : (
					<div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-12 @xl:grid-cols-[auto_minmax(0,max-content)_minmax(8rem,1fr)_minmax(0,max-content)_auto]">
						<div
							aria-hidden
							className="col-span-full grid grid-cols-subgrid border-border-muted border-b pb-4 pl-4 tr-text-eyebrow text-text-subtle"
						>
							<span className="truncate">{t("resources.mcp.column.time")}</span>
							<span className="truncate">{t("resources.mcp.column.tool")}</span>
							<span className="truncate @max-xl:hidden">{t("resources.mcp.column.arguments")}</span>
							<span className="truncate @max-xl:hidden">{t("resources.mcp.column.result")}</span>
						</div>
						<ul className="col-span-full grid grid-cols-subgrid">
							{calls.map((call) => (
								<McpCallRow key={call.toolCallId} call={call} onShowInChat={onShowInChat} />
							))}
						</ul>
					</div>
				)}
				<p className="text-text-subtle tr-text-metadata">{t("resources.mcp.callsSource")}</p>
			</section>
		</div>
	);
}
