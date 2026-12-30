import { reportBoundaryError } from "../components/ErrorBoundary";

type Listener = (intent: unknown) => void;

/** Intents kept for a tab that has not taken them yet; older ones beyond it are dropped. */
export const PENDING_INTENT_LIMIT = 8;

function deliver(listener: Listener, intent: unknown) {
	try {
		listener(intent);
	} catch (error) {
		reportBoundaryError(
			error instanceof Error ? error : new Error("Extension panel intent failed"),
			"extension-panel-intent",
		);
	}
}

export interface PanelIntents {
	send(key: string, intent: unknown): void;
	follow(key: string, listener: Listener): () => void;
	/** Forgets what a closed tab never took. */
	drop(key: string): void;
}

/** One bus per page: a tab's intents wait until the tab subscribes, then go to its listeners as they come. */
export function createPanelIntents(): PanelIntents {
	const pending = new Map<string, unknown[]>();
	const listeners = new Map<string, Set<Listener>>();
	return {
		send(key, intent) {
			const following = listeners.get(key);
			if (following && following.size > 0) {
				for (const listener of [...following]) deliver(listener, intent);
				return;
			}
			const queued = [...(pending.get(key) ?? []), intent];
			pending.set(key, queued.slice(-PENDING_INTENT_LIMIT));
		},
		follow(key, listener) {
			const following = listeners.get(key) ?? new Set<Listener>();
			following.add(listener);
			listeners.set(key, following);
			const queued = pending.get(key) ?? [];
			pending.delete(key);
			for (const intent of queued) deliver(listener, intent);
			return () => {
				following.delete(listener);
				if (following.size === 0) listeners.delete(key);
			};
		},
		drop(key) {
			pending.delete(key);
		},
	};
}

export const panelIntents = createPanelIntents();

/** A tab's intent key: its workspace and its resource identity (the view-state key). */
export function panelIntentKey(workspaceId: string, viewKey: string): string {
	return `${workspaceId}\u0000${viewKey}`;
}
