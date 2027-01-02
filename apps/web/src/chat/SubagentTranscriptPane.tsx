import type { DelegationRunStatus, TranscriptMessage } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useEffect, useMemo, useState } from "react";
import { isConnectedGeneration, useAppStore } from "@/store";
import { errorText, getTransport, hostUrl, wsErrorCode } from "@/transport";
import { ChatActionsContext } from "./ChatActions";
import { ChatMediaContext } from "./ChatImage";
import { startDetailPolling } from "./detailPolling";
import { StepDetailsProvider } from "./foldState";
import { messagesToRuntime } from "./hydrate";
import { deriveInteractionStates, InteractionStatesContext } from "./interactionState";
import { deriveMessageActions } from "./messageActions";
import { deriveRows } from "./rows";
import { useToolRegistry } from "./toolRegistry";
import { ChatTurnView } from "./turns";

function isLiveTranscriptStatus(status: DelegationRunStatus | undefined): boolean {
	return status === "queued" || status === "running";
}

function isPermanentTranscriptError(error: unknown): boolean {
	return wsErrorCode(error) === "SUBAGENT_TRANSCRIPT_NOT_FOUND";
}

interface TranscriptScope {
	workspaceId: string;
	parentSessionId: string;
	childSessionId: string;
}

function useSubagentTranscript({ workspaceId, parentSessionId, childSessionId }: TranscriptScope) {
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const status = useAppStore((state) => state.status);
	const [messages, setMessages] = useState<TranscriptMessage[] | null>(null);
	const [polls, setPolls] = useState(0);
	const [live, setLive] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (status !== "connected") return;
		const current = () => isConnectedGeneration(useAppStore.getState(), connectionGeneration);
		return startDetailPolling({
			read: () =>
				getTransport().request("subagent.getTranscript", {
					workspaceId,
					parentSessionId,
					childSessionId,
				}),
			isLive: (response) => current() && isLiveTranscriptStatus(response.status),
			isPermanentError: (error) => !current() || isPermanentTranscriptError(error),
			onResult: (response) => {
				if (!current()) return;
				setMessages(response.messages);
				setPolls((count) => count + 1);
				setError(null);
				setLive(isLiveTranscriptStatus(response.status));
			},
			onError: (requestError) => {
				if (!current()) return;
				setError(errorText(requestError));
				if (isPermanentTranscriptError(requestError)) setLive(false);
			},
		}).dispose;
	}, [workspaceId, parentSessionId, childSessionId, status, connectionGeneration]);

	const runtime = useMemo(
		() =>
			messages
				? messagesToRuntime(messages, undefined, { idScope: `subagent:${childSessionId}` })
				: null,
		[messages, childSessionId],
	);
	const registry = useToolRegistry();
	const rows = useMemo(
		() =>
			runtime
				? deriveRows(
						runtime.turns,
						runtime.toolResults,
						live,
						undefined,
						[],
						undefined,
						[],
						registry,
					)
				: [],
		[runtime, live, registry],
	);
	const messageActions = useMemo(
		() => deriveMessageActions(rows, live, registry),
		[rows, live, registry],
	);
	const interactionContext = useMemo(
		() => ({
			states: runtime
				? deriveInteractionStates(
						runtime.turns,
						runtime.toolResponses,
						runtime.toolResults,
						registry,
					)
				: {},
			focusScope: {},
		}),
		[runtime, registry],
	);
	return { messages, polls, live, error, rows, messageActions, interactionContext };
}

export function SubagentTranscriptPane(scope: TranscriptScope) {
	const t = useT();
	const showStepDetails = useAppStore((state) => state.showStepDetails);
	const { messages, polls, live, error, rows, messageActions, interactionContext } =
		useSubagentTranscript(scope);
	return (
		<ChatMediaContext.Provider value={{ resolveUrl: hostUrl, retryEpoch: polls }}>
			<ChatActionsContext.Provider value={null}>
				<InteractionStatesContext.Provider value={interactionContext}>
					<StepDetailsProvider defaultExpanded={showStepDetails}>
						<div
							data-testid="subagent-transcript"
							data-live={live || undefined}
							className="relative flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto"
						>
							{error ? (
								<span role="alert" className="text-feedback-error tr-text-ui">
									{error}
								</span>
							) : messages === null ? (
								<span className="text-text-muted tr-text-metadata">{t("common.loading")}</span>
							) : rows.length === 0 ? (
								<span className="text-text-muted tr-text-metadata italic">
									{t("chat.subagentTranscript.empty")}
								</span>
							) : (
								rows.map((row) => (
									<div key={row.id}>
										<ChatTurnView
											row={row}
											agentResponded={messageActions.agentRespondedByUserId.get(row.id) ?? false}
											isFinalAnswer={messageActions.finalAnswerRowIds.has(row.id)}
										/>
									</div>
								))
							)}
						</div>
					</StepDetailsProvider>
				</InteractionStatesContext.Provider>
			</ChatActionsContext.Provider>
		</ChatMediaContext.Provider>
	);
}
