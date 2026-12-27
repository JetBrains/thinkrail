import type { SessionEventPayload } from "@thinkrail/contracts";
import { logger } from "../log";
import type { SendOutcome } from "./socketSend";

const log = logger("host");

export const SNAPSHOT_INTERVAL_MS = 40;

export function snapshotKey({ sessionId, event }: SessionEventPayload): string | undefined {
	if (event.type === "tool_execution_update") {
		return JSON.stringify([sessionId, "tool", event.toolCallId]);
	}
	if (event.type === "message_update" && "partial" in event.assistantMessageEvent) {
		return JSON.stringify([sessionId, "message"]);
	}
	return undefined;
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
	private readonly held = new Map<string, { sessionId: string; frame: () => string }>();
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

	watch(sessionIds: Iterable<string>): void {
		this.watched = new Set(sessionIds);
		this.drain();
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
		const due = [...this.held].filter(([, { sessionId }]) => this.watches(sessionId));
		if (due.length === 0) return "idle";
		if (this.socket.getBufferedAmount() > 0) return "waiting";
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
