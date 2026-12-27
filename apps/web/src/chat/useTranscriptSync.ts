import { t } from "@thinkrail/locales/react";
import { useEffect, useRef, useState } from "react";
import { type SessionRuntime, toast, useAppStore } from "../store";
import {
	type ConnectionStatus,
	errorText,
	getSessionMessagesWithSkillBaseline,
} from "../transport";
import { messagesToRuntime } from "./hydrate";

export interface TranscriptSyncNeed {
	connectionGeneration: number | null;
	compactionTurnId: string | null;
	reason: "compaction" | "reconnect";
}

interface TranscriptSyncInput {
	workspaceId: string;
	sessionId: string;
	expectedEventRevision: number;
	connectionGeneration: number;
	reason: "compaction" | "reconnect";
}

interface TranscriptSyncDependencies {
	read: typeof getSessionMessagesWithSkillBaseline;
	hydrate: typeof messagesToRuntime;
	state: () => Pick<
		ReturnType<typeof useAppStore.getState>,
		"status" | "connectionGeneration" | "reconcileSession"
	>;
}

const transcriptSyncDependencies: TranscriptSyncDependencies = {
	read: getSessionMessagesWithSkillBaseline,
	hydrate: messagesToRuntime,
	state: useAppStore.getState,
};

export async function synchronizeTranscript(
	input: TranscriptSyncInput,
	deps: TranscriptSyncDependencies = transcriptSyncDependencies,
): Promise<"applied" | "crossed-idle" | "crossed-streaming" | "deferred-streaming" | "stale"> {
	const { result } = await deps.read({
		workspaceId: input.workspaceId,
		sessionId: input.sessionId,
	});
	const state = deps.state();
	if (state.status !== "connected" || state.connectionGeneration !== input.connectionGeneration) {
		return "stale";
	}
	if (result.summary.isStreaming && input.reason === "compaction") return "deferred-streaming";
	const applied = state.reconcileSession(
		result.summary,
		deps.hydrate(result.messages, result.summary.lastSettlement),
		input.expectedEventRevision,
		input.connectionGeneration,
	);
	if (applied) return "applied";
	return result.summary.isStreaming ? "crossed-streaming" : "crossed-idle";
}

type TranscriptSyncOutcome = Awaited<ReturnType<typeof synchronizeTranscript>>;

const inFlightSyncs = new Map<string, Promise<TranscriptSyncOutcome>>();

export function sharedSynchronizeTranscript(
	input: TranscriptSyncInput,
	deps: TranscriptSyncDependencies = transcriptSyncDependencies,
): Promise<TranscriptSyncOutcome> {
	const key = [
		input.workspaceId,
		input.sessionId,
		input.connectionGeneration,
		input.expectedEventRevision,
		input.reason,
	].join("\u0000");
	const running = inFlightSyncs.get(key);
	if (running) return running;
	const started = synchronizeTranscript(input, deps).finally(() => inFlightSyncs.delete(key));
	inFlightSyncs.set(key, started);
	return started;
}

const TRANSCRIPT_SYNC_RETRY_DELAYS = [500, 1_500] as const;

export function transcriptSyncRetryDelay(failureCount: number): number | null {
	return TRANSCRIPT_SYNC_RETRY_DELAYS[failureCount - 1] ?? null;
}

export function transcriptSyncNeed(
	runtime: Pick<
		SessionRuntime,
		"turns" | "syncedConnectionGeneration" | "runningSnapshotGeneration" | "isStreaming"
	>,
	connectionGeneration: number,
): TranscriptSyncNeed | null {
	const compaction = runtime.turns.findLast(
		(turn) => turn.kind === "compaction" && turn.status === "done" && turn.summary === undefined,
	);
	const readGeneration = runtime.isStreaming
		? Math.max(runtime.syncedConnectionGeneration, runtime.runningSnapshotGeneration)
		: runtime.syncedConnectionGeneration;
	const generation = readGeneration < connectionGeneration ? connectionGeneration : null;
	if (generation === null && compaction === undefined) return null;
	return {
		connectionGeneration: generation,
		compactionTurnId: compaction?.id ?? null,
		reason: generation !== null ? "reconnect" : "compaction",
	};
}

export function useTranscriptSync({
	workspaceId,
	sessionId,
	runtime,
	status,
	connectionGeneration,
	enabled = true,
}: {
	workspaceId: string;
	sessionId: string;
	runtime: Pick<
		SessionRuntime,
		| "turns"
		| "syncedConnectionGeneration"
		| "runningSnapshotGeneration"
		| "eventRevision"
		| "isStreaming"
	>;
	status: ConnectionStatus;
	connectionGeneration: number;
	enabled?: boolean;
}): void {
	const [retry, setRetry] = useState(0);
	const waitingForIdle = useRef<{ key: string; eventRevision: number } | null>(null);
	const failure = useRef<{ key: string; count: number } | null>(null);
	const need = transcriptSyncNeed(runtime, connectionGeneration);
	const needKey = need ? `${connectionGeneration}:${need.compactionTurnId ?? "generation"}` : null;

	useEffect(() => {
		if (!enabled || !needKey || status !== "connected") return;
		const failureCount = failure.current?.key === needKey ? failure.current.count : 0;
		if (failureCount > 0 && transcriptSyncRetryDelay(failureCount) === null) return;
		const waiting = waitingForIdle.current;
		if (waiting?.key === needKey) {
			if (waiting.eventRevision === runtime.eventRevision || runtime.isStreaming) return;
		} else if (waiting) {
			waitingForIdle.current = null;
		}
		waitingForIdle.current = null;
		let current = true;
		let retryTimer: ReturnType<typeof setTimeout> | undefined;
		const expectedEventRevision = runtime.eventRevision;
		void sharedSynchronizeTranscript({
			workspaceId,
			sessionId,
			expectedEventRevision,
			connectionGeneration,
			reason: need?.reason ?? "reconnect",
		})
			.then((outcome) => {
				if (!current || outcome === "stale") return;
				failure.current = null;
				if (outcome === "applied") return;
				const latest = useAppStore.getState().sessions[sessionId];
				if (!latest) return;
				if (outcome === "deferred-streaming") {
					waitingForIdle.current = { key: needKey, eventRevision: latest.eventRevision };
					return;
				}
				if (outcome === "crossed-idle" || !latest.isStreaming) {
					setRetry((value) => value + 1);
					return;
				}
				waitingForIdle.current = { key: needKey, eventRevision: latest.eventRevision };
			})
			.catch((error: unknown) => {
				if (!current) return;
				const previous = failure.current?.key === needKey ? failure.current.count : 0;
				const count = previous + 1;
				failure.current = { key: needKey, count };
				const delay = transcriptSyncRetryDelay(count);
				if (delay !== null) {
					retryTimer = setTimeout(() => {
						if (current) setRetry((value) => value + 1);
					}, delay);
					return;
				}
				const state = useAppStore.getState();
				if (state.status === "connected" && state.connectionGeneration === connectionGeneration) {
					toast.error(errorText(error), t("chat.transcript.refreshFailed"));
				}
			});
		return () => {
			current = false;
			if (retryTimer !== undefined) clearTimeout(retryTimer);
		};
	}, [
		connectionGeneration,
		enabled,
		needKey,
		retry,
		runtime.eventRevision,
		runtime.isStreaming,
		sessionId,
		status,
		workspaceId,
	]);
}
