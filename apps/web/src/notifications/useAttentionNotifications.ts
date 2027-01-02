import { currentTranslator } from "@thinkrail/locales/react";
import { useEffect } from "react";
import {
	selectCompletionMarkedUnread,
	selectWorkspaceById,
	useAppStore,
	workspaceName,
} from "@/store";
import { createAttentionNotificationEngine, type TimerHandle } from "./attentionNotificationEngine";
import { createAttentionObserver } from "./attentionObserver";
import { selectNotificationChannel } from "./channel";
import { type AttentionCandidate, isLit } from "./detectAttention";
import type { NotificationSpec } from "./formatNotification";
import { isPromptSnoozed } from "./notificationPrompt";

/** Collection-window length: enqueued edges accumulate this long, then flush as one batch. */
export const ATTENTION_WINDOW_MS = 1000;

type AppState = ReturnType<typeof useAppStore.getState>;

function collectCandidates(state: AppState): AttentionCandidate[] {
	const candidates: AttentionCandidate[] = [];
	const t = currentTranslator();
	for (const records of Object.values(state.sessionStateByWorkspace)) {
		for (const record of Object.values(records)) {
			const workspace = selectWorkspaceById(state, record.workspaceId);
			candidates.push({
				sessionId: record.sessionId,
				workspaceId: record.workspaceId,
				worktreeName: workspace ? workspaceName(t, workspace) : "",
				state: record.state,
			});
		}
	}
	return candidates;
}

function navigate(spec: NotificationSpec): void {
	const state = useAppStore.getState();
	if (spec.target.kind === "search") {
		// Several worktrees need attention — surface the cross-workspace palette so the user picks
		// one, instead of just focusing a window that may not be showing the right chat.
		state.openSearch();
		return;
	}
	const projectId = selectWorkspaceById(state, spec.target.workspaceId)?.projectId;
	if (!projectId) return;
	// The route-based open lands the chat at its latest message (no message jump/flash), same as a
	// deep link — not requestChatLocation, which reveals a specific message.
	state.activateWorkspaceFromRoute(
		{ id: spec.target.workspaceId, projectId },
		spec.target.sessionId,
	);
}

/**
 * The attention-notification observer: it watches session-state transitions (the green dot), feeds
 * rising edges into the engine, and renders surviving batches as browser notifications. Mount once.
 */
export function useAttentionNotifications(): void {
	useEffect(() => {
		const channel = selectNotificationChannel();
		const engine = createAttentionNotificationEngine({
			windowMs: ATTENTION_WINDOW_MS,
			isEnabled: () => useAppStore.getState().notificationsEnabled,
			permission: channel.permission,
			isWindowFocused: channel.isWindowFocused,
			isStillLit: (sessionId) => {
				const state = useAppStore.getState();
				for (const records of Object.values(state.sessionStateByWorkspace)) {
					const record = records[sessionId];
					if (record) return isLit(record.state) && !selectCompletionMarkedUnread(state, record);
				}
				return false;
			},
			emit: (spec) => channel.show(spec, () => navigate(spec)),
			onPermissionNeeded: () => {
				const permission = channel.permission();
				if (permission === "denied" || permission === "unsupported") return;
				if (isPromptSnoozed()) return;
				useAppStore.getState().openNotificationPrompt();
			},
			schedule: (callback, delay): TimerHandle => setTimeout(callback, delay),
			cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
		});

		const observer = createAttentionObserver((event) => engine.enqueue(event));
		// Cheap gate: the store notifies on every mutation (streaming deltas included), but attention
		// only moves when sessionStateClock advances, so skip the candidate rebuild otherwise.
		let lastClock: number | null = null;
		const evaluate = (state: AppState, previous?: AppState) => {
			if (state.sessionStateClock === lastClock) return;
			lastClock = state.sessionStateClock;
			const snapshot = state.sessionStateSnapshot;
			const prior = previous?.sessionStateSnapshot;
			observer.observe({
				snapshotInstalled: snapshot !== null,
				recovery:
					snapshot && prior && snapshot !== prior
						? {
								workspaceIds: prior.incompleteWorkspaceIds,
								bufferedSessionIds: snapshot.bufferedSessionIds,
								clearedSessionIds: snapshot.clearedSessionIds,
							}
						: undefined,
				connectionGeneration: state.connectionGeneration,
				candidates: collectCandidates(state),
			});
		};

		evaluate(useAppStore.getState());
		const unsubscribe = useAppStore.subscribe(evaluate);
		return () => {
			unsubscribe();
			engine.dispose();
		};
	}, []);
}
