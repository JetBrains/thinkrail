import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "@/store";
import { awaitingToolCallIdOf } from "./interactionState";
import type { RoundOutcome, StreamStatus } from "./LiveActivity";
import { roundOutcomeOf, streamStatus } from "./LiveActivity";
import { liveRoundToolCount, liveRunStartMs, turnDivider } from "./rows";
import { useDividerSources } from "./useDividerSources";

const OUTCOME_FLASH_MS = 3000;

export interface LiveActivityState {
	status: StreamStatus;
	steps: number;
}

export function useLiveActivity(sessionId: string): LiveActivityState | null {
	const snapshot = useAppStore(
		useShallow((state) => {
			const runtime = state.sessions[sessionId];
			if (!runtime?.isStreaming) return null;
			const { phase, toolName, retry } = streamStatus(
				runtime.turns,
				runtime.currentAssistantId,
				awaitingToolCallIdOf(runtime.hostState) != null,
			);
			return {
				phase,
				toolName,
				retrySource: retry?.source,
				retryAttempt: retry?.attempt,
				retryMax: retry?.maxAttempts,
				startedAt: liveRunStartMs(runtime.turns, runtime.runStartedAt, runtime.idleTurnCount),
				steps: liveRoundToolCount(runtime.turns, runtime.idleTurnCount),
			};
		}),
	);
	return useMemo(() => {
		if (!snapshot) return null;
		const { phase, toolName, retrySource, retryAttempt, retryMax, startedAt, steps } = snapshot;
		const status: StreamStatus = { phase };
		if (toolName !== undefined) status.toolName = toolName;
		if (retrySource !== undefined && retryAttempt !== undefined && retryMax !== undefined)
			status.retry = { source: retrySource, attempt: retryAttempt, maxAttempts: retryMax };
		if (startedAt !== null) status.startedAt = startedAt;
		return { status, steps };
	}, [snapshot]);
}

export function useRoundOutcome(
	workspaceId: string,
	sessionId: string,
	workspaceRoot: string | undefined,
): RoundOutcome | null {
	const tick = useAppStore((state) => state.sessions[sessionId]?.settlementTick ?? 0);
	const [mountTick] = useState(tick);
	const [roundEnd, setRoundEnd] = useState<number | null>(null);
	useEffect(() => {
		if (tick === mountTick) return;
		setRoundEnd((useAppStore.getState().sessions[sessionId]?.turns.length ?? 0) - 1);
		const timer = setTimeout(() => setRoundEnd(null), OUTCOME_FLASH_MS);
		return () => clearTimeout(timer);
	}, [tick, mountTick, sessionId]);
	const turns = useAppStore((state) =>
		roundEnd === null ? null : (state.sessions[sessionId]?.turns ?? null),
	);
	const { isSpec, agentTurns } = useDividerSources(workspaceId, sessionId);
	return useMemo(
		() =>
			turns && roundEnd !== null
				? roundOutcomeOf(turnDivider(turns, roundEnd, isSpec, agentTurns, workspaceRoot))
				: null,
		[turns, roundEnd, isSpec, agentTurns, workspaceRoot],
	);
}
