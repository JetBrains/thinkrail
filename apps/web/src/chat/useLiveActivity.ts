import type { ThinkingLevel } from "@thinkrail/contracts";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { type SettledRun, useAppStore } from "@/store";
import { awaitingToolCallIdOf } from "./interactionState";
import type { RoundOutcome, StreamStatus } from "./LiveActivity";
import { roundOutcomeOf, streamStatus } from "./LiveActivity";
import { liveRoundToolCount, liveRunModel, liveRunStartMs, turnDivider } from "./rows";
import { useDividerSources } from "./useDividerSources";

const OUTCOME_FLASH_MS = 3000;

export interface LiveActivityState {
	status: StreamStatus;
	steps: number;
	model: string | null;
	level: ThinkingLevel | null;
}

export function useLiveActivity(sessionId: string): LiveActivityState | null {
	const snapshot = useAppStore(
		useShallow((state) => {
			const runtime = state.sessions[sessionId];
			if (!runtime?.isStreaming || state.status !== "connected") return null;
			const { phase, toolName, retry } = streamStatus(
				runtime.turns,
				runtime.currentAssistantId,
				awaitingToolCallIdOf(runtime.hostState) != null,
				runtime.toolResults,
			);
			const run = liveRunModel(runtime.turns, runtime.idleTurnCount);
			return {
				phase,
				toolName,
				retrySource: retry?.source,
				retryAttempt: retry?.attempt,
				retryMax: retry?.maxAttempts,
				startedAt: liveRunStartMs(runtime.turns, runtime.runStartedAt, runtime.idleTurnCount),
				steps: liveRoundToolCount(runtime.turns, runtime.idleTurnCount),
				model: run?.model ?? null,
				level: run?.level ?? null,
			};
		}),
	);
	return useMemo(() => {
		if (!snapshot) return null;
		const { phase, toolName, retrySource, retryAttempt, retryMax, startedAt, steps, model, level } =
			snapshot;
		const status: StreamStatus = { phase };
		if (toolName !== undefined) status.toolName = toolName;
		if (retrySource !== undefined && retryAttempt !== undefined && retryMax !== undefined)
			status.retry = { source: retrySource, attempt: retryAttempt, maxAttempts: retryMax };
		if (startedAt !== null) status.startedAt = startedAt;
		return { status, steps, model, level };
	}, [snapshot]);
}

export function useRoundOutcome(
	workspaceId: string,
	sessionId: string,
	workspaceRoot: string | undefined,
): RoundOutcome | null {
	const tick = useAppStore((state) => state.sessions[sessionId]?.settlementTick ?? 0);
	const [mountTick] = useState(tick);
	const [settled, setSettled] = useState<SettledRun | null>(null);
	useEffect(() => {
		if (tick === mountTick) return;
		setSettled(useAppStore.getState().sessions[sessionId]?.settledRun ?? null);
		const timer = setTimeout(() => setSettled(null), OUTCOME_FLASH_MS);
		return () => clearTimeout(timer);
	}, [tick, mountTick, sessionId]);
	const { isSpec, agentTurns } = useDividerSources(workspaceId, sessionId);
	return useMemo(
		() =>
			settled
				? roundOutcomeOf(
						turnDivider(
							settled.turns,
							settled.end,
							isSpec,
							agentTurns,
							workspaceRoot,
							undefined,
							undefined,
							undefined,
							settled,
						),
					)
				: null,
		[settled, isSpec, agentTurns, workspaceRoot],
	);
}
