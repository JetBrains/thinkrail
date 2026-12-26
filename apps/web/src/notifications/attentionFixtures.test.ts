import type { SessionState } from "@thinkrail/contracts";
import type { TimerHandle } from "./attentionNotificationEngine";

export function scheduler() {
	let nextId = 1;
	const timers = new Map<number, () => void>();
	return {
		schedule(callback: () => void): TimerHandle {
			const id = nextId++;
			timers.set(id, callback);
			return id;
		},
		cancel(handle: TimerHandle) {
			timers.delete(handle as number);
		},
		run() {
			const callbacks = [...timers.values()];
			timers.clear();
			for (const callback of callbacks) callback();
		},
		get size() {
			return timers.size;
		},
	};
}

export function state(overrides: Partial<SessionState> = {}): SessionState {
	return {
		execution: "idle",
		runId: null,
		needsInput: null,
		completion: null,
		completionUnread: false,
		queuedCount: 0,
		backgroundWork: false,
		...overrides,
	};
}
