import { type SessionEventPayload, WS_CHANNELS } from "@thinkrail/contracts";
import { logger } from "../log";
import type { SendOutcome } from "./socketSend";

const log = logger("host");

export const SNAPSHOT_INTERVAL_MS = 40;

const toolKey = (sessionId: string, toolCallId: string): string =>
	JSON.stringify([sessionId, "tool", toolCallId]);
const messageKey = (sessionId: string): string => JSON.stringify([sessionId, "message"]);

export function snapshotKey({ sessionId, event }: SessionEventPayload): string | undefined {
	if (event.type === "tool_execution_update") {
		return toolKey(sessionId, event.toolCallId);
	}
	if (event.type === "message_update" && "partial" in event.assistantMessageEvent) {
		return messageKey(sessionId);
	}
	return undefined;
}

export function eventFrame(payload: SessionEventPayload): () => string {
	const serialize = () => JSON.stringify({ channel: WS_CHANNELS.piEvent, data: payload });
	if (payload.event.type !== "tool_execution_update") {
		let text: string | undefined;
		return () => {
			text ??= serialize();
			return text;
		};
	}
	try {
		const text = serialize();
		return () => text;
	} catch (error) {
		return () => {
			throw error;
		};
	}
}

interface Snapshot {
	readonly sessionId: string;
	readonly frame: () => string;
}

export class LiveSnapshots {
	private readonly live = new Map<string, Snapshot & { readonly workspaceId: string }>();

	observe(payload: SessionEventPayload, workspaceId: string, frame: () => string): void {
		const { sessionId, event } = payload;
		const key = snapshotKey(payload);
		if (key !== undefined) {
			this.live.delete(key);
			this.live.set(key, { sessionId, workspaceId, frame });
			return;
		}
		switch (event.type) {
			case "tool_execution_end":
				this.live.delete(toolKey(sessionId, event.toolCallId));
				return;
			case "message_start":
			case "message_update":
			case "message_end":
				this.live.delete(messageKey(sessionId));
				return;
			case "agent_end":
			case "agent_settled":
				this.forgetSession(sessionId);
		}
	}

	seed(held: HeldSnapshots, admits: (workspaceId: string) => boolean): void {
		for (const [key, { sessionId, workspaceId, frame }] of this.live) {
			if (admits(workspaceId)) held.hold(key, { sessionId, frame });
		}
	}

	forgetSession(sessionId: string): void {
		for (const [key, entry] of this.live) if (entry.sessionId === sessionId) this.live.delete(key);
	}
}

export interface SnapshotSocket {
	quarantined(): boolean;
	getBufferedAmount(): number;
	send(frame: string): SendOutcome;
}

export type HeldFlush = "idle" | "waiting" | "flushed" | "backpressured" | "dropped";

export function terminalsMayResume(flush: HeldFlush | undefined): boolean {
	return flush === undefined || flush === "idle" || flush === "flushed";
}

type Schedule = (run: () => void) => () => void;

const afterInterval: Schedule = (run) => {
	const timer = setTimeout(run, SNAPSHOT_INTERVAL_MS);
	return () => clearTimeout(timer);
};

export class HeldSnapshots {
	private readonly held = new Map<string, Snapshot>();
	private readonly socket: SnapshotSocket;
	private readonly schedule: Schedule;
	private watched: ReadonlySet<string> | null = null;
	private cancelInterval: (() => void) | null = null;

	constructor(socket: SnapshotSocket, schedule: Schedule = afterInterval) {
		this.socket = socket;
		this.schedule = schedule;
	}

	get size(): number {
		return this.held.size;
	}

	hold(key: string, snapshot: Snapshot): void {
		this.held.set(key, snapshot);
	}

	watch(sessionIds: Iterable<string>): void {
		const before = this.watched;
		const watched = new Set(sessionIds);
		this.watched = watched;
		this.flush((sessionId) => watched.has(sessionId) && !before?.has(sessionId));
	}

	deliver(payload: SessionEventPayload, frame: () => string): SendOutcome | "held" {
		if (this.socket.quarantined()) {
			this.clear();
			return "dropped";
		}
		const { sessionId } = payload;
		const key = snapshotKey(payload);
		if (key !== undefined) {
			this.held.delete(key);
			if (
				!this.watches(sessionId) ||
				this.cancelInterval !== null ||
				this.socket.getBufferedAmount() > 0
			) {
				this.held.set(key, { sessionId, frame });
				return "held";
			}
		}
		if (!this.barrier(sessionId)) return "dropped";
		const outcome = key === undefined ? this.socket.send(frame()) : this.sendSnapshot(frame);
		if (outcome === "dropped") this.clear();
		else if (key !== undefined) this.startInterval();
		return outcome;
	}

	barrier(sessionId: string): boolean {
		for (const [key, entry] of this.held) {
			if (entry.sessionId !== sessionId) continue;
			this.held.delete(key);
			if (this.sendSnapshot(entry.frame) === "dropped") {
				this.clear();
				return false;
			}
		}
		return true;
	}

	drain(): HeldFlush {
		return this.flush((sessionId) => this.watches(sessionId), this.cancelInterval !== null);
	}

	private flush(wants: (sessionId: string) => boolean, intervalOpen = false): HeldFlush {
		const due = [...this.held].filter(([, { sessionId }]) => wants(sessionId));
		if (due.length === 0) return "idle";
		if (this.socket.getBufferedAmount() > 0) return "waiting";
		if (intervalOpen) return "idle";
		this.startInterval();
		for (const [key, entry] of due) {
			this.held.delete(key);
			const outcome = this.sendSnapshot(entry.frame);
			if (outcome === "dropped") {
				this.clear();
				return "dropped";
			}
			if (outcome === "backpressured") return "backpressured";
		}
		return "flushed";
	}

	forgetSession(sessionId: string): void {
		for (const [key, entry] of this.held) if (entry.sessionId === sessionId) this.held.delete(key);
	}

	clear(): void {
		this.held.clear();
		this.cancelInterval?.();
		this.cancelInterval = null;
	}

	private sendSnapshot(frame: () => string): SendOutcome {
		let text: string;
		try {
			text = frame();
		} catch (error) {
			log.warn("a stream snapshot could not be serialized", error);
			return "delivered";
		}
		return this.socket.send(text);
	}

	private watches(sessionId: string): boolean {
		return this.watched === null || this.watched.has(sessionId);
	}

	private startInterval(): void {
		this.cancelInterval?.();
		this.cancelInterval = this.schedule(() => {
			this.cancelInterval = null;
			this.drain();
		});
	}
}
