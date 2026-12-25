import type { SessionCompletion, SessionStateRecord } from "@thinkrail/contracts";

/** A chat that became worth a push: it started waiting for input, or a completion lit up unread. */
export type PushTrigger = {
	readonly sessionId: string;
	readonly workspaceId: string;
	readonly projectId: string;
} & (
	| { readonly kind: "needs-input"; readonly episode: number }
	| { readonly kind: "completed"; readonly completion: SessionCompletion }
);

/** Turns the host's session state records into push triggers; the rules are in this module's SPEC. */
export interface PushTriggers {
	observe(record: SessionStateRecord): PushTrigger | null;
	/** Whether the chat is still in the state the trigger was for, so a delayed push is still worth sending. */
	stillDue(trigger: PushTrigger): boolean;
	/** The chat's title, or its first prompt, as last observed. */
	titleOf(sessionId: string): string | null;
	forget(sessionId: string): void;
}

interface Seen {
	readonly waiting: boolean;
	readonly episode: number;
	readonly handled: string | null;
	/** The completion a trigger was returned for, until it is first seen read. */
	readonly due: string | null;
	readonly title: string | null;
}

function unreadCompletionOf(record: SessionStateRecord): string | null {
	const { completion, completionUnread } = record.state;
	return completionUnread && completion !== null && completion.outcome !== "cancelled"
		? completion.completionId
		: null;
}

export function createPushTriggers(): PushTriggers {
	const seen = new Map<string, Seen>();
	return {
		observe(record) {
			const { needsInput, completion, completionUnread, backgroundWork } = record.state;
			const waiting = needsInput !== null;
			const unread = unreadCompletionOf(record);
			const title = record.title || record.firstPrompt || null;
			const before = seen.get(record.sessionId);
			if (!before) {
				seen.set(record.sessionId, {
					waiting,
					episode: 0,
					handled: completion?.completionId ?? null,
					due: null,
					title,
				});
				return null;
			}
			const chat = {
				sessionId: record.sessionId,
				workspaceId: record.workspaceId,
				projectId: record.projectId,
			};
			let { episode, handled } = before;
			let due = before.due === unread ? unread : null;
			let trigger: PushTrigger | null = null;
			if (waiting && !before.waiting) {
				episode += 1;
				trigger = { ...chat, kind: "needs-input", episode };
			}
			if (unread !== null && unread !== handled) {
				handled = unread;
				if (trigger === null && completion !== null) {
					trigger = { ...chat, kind: "completed", completion };
					due = unread;
				}
			} else if (completion !== null && !completionUnread && !backgroundWork) {
				handled = completion.completionId;
			}
			seen.set(record.sessionId, { waiting, episode, handled, due, title });
			return trigger;
		},
		stillDue(trigger) {
			const current = seen.get(trigger.sessionId);
			if (!current) return false;
			return trigger.kind === "needs-input"
				? current.waiting && current.episode === trigger.episode
				: current.due === trigger.completion.completionId;
		},
		titleOf: (sessionId) => seen.get(sessionId)?.title ?? null,
		forget: (sessionId) => {
			seen.delete(sessionId);
		},
	};
}
