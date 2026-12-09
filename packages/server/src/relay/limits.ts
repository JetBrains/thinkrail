const MINUTE_MS = 60_000;
const PRUNE_ABOVE = 4096;

/** What a relay lets each host and each unauthenticated address spend. */
export interface RelayLimits {
	/** Streams (client channels, requests, browser sockets) open at once through one host's link. */
	readonly streamsPerHost: number;
	/** Bytes relayed for one host, both ways, per minute. */
	readonly bytesPerMinutePerHost: number;
	/** Host-link handshakes and client connections one address may start per minute. */
	readonly handshakesPerMinute: number;
	/** Host-link handshakes one address may have unfinished at once. */
	readonly pendingHandshakes: number;
}

export const DEFAULT_RELAY_LIMITS: RelayLimits = {
	streamsPerHost: 256,
	bytesPerMinutePerHost: 1024 * 1024 * 1024,
	handshakesPerMinute: 30,
	pendingHandshakes: 8,
};

interface Window {
	start: number;
	used: number;
}

/** A fixed one-minute window of amounts per key. */
class MinuteWindows {
	readonly #now: () => number;
	readonly #windows = new Map<string, Window>();

	constructor(now: () => number) {
		this.#now = now;
	}

	get(key: string): Window {
		const now = this.#now();
		const current = this.#windows.get(key);
		if (current && now - current.start < MINUTE_MS) return current;
		if (this.#windows.size >= PRUNE_ABOVE) {
			for (const [other, window] of this.#windows) {
				if (now - window.start >= MINUTE_MS) this.#windows.delete(other);
			}
		}
		const fresh = { start: now, used: 0 };
		this.#windows.set(key, fresh);
		return fresh;
	}
}

/** One relayed stream's share of its host's budget, held until `close`. */
export interface Exchange {
	/** Counts relayed bytes; false once the host's minute is spent, and the stream must stop. */
	count(bytes: number): boolean;
	close(): void;
}

/** Concurrent streams and bytes per minute, per host. */
export class HostMeters {
	readonly #limits: RelayLimits;
	readonly #bytes: MinuteWindows;
	readonly #streams = new Map<string, number>();

	constructor(limits: RelayLimits, now: () => number) {
		this.#limits = limits;
		this.#bytes = new MinuteWindows(now);
	}

	streams(hostId: string): number {
		return this.#streams.get(hostId) ?? 0;
	}

	/** A new stream for `hostId`, or null while it has as many as it may or has spent its minute. */
	open(hostId: string): Exchange | null {
		const open = this.streams(hostId);
		if (open >= this.#limits.streamsPerHost) return null;
		if (this.#bytes.get(hostId).used >= this.#limits.bytesPerMinutePerHost) return null;
		this.#streams.set(hostId, open + 1);
		let closed = false;
		return {
			count: (bytes) => {
				const window = this.#bytes.get(hostId);
				window.used += bytes;
				return window.used <= this.#limits.bytesPerMinutePerHost;
			},
			close: () => {
				if (closed) return;
				closed = true;
				const left = this.streams(hostId) - 1;
				if (left > 0) this.#streams.set(hostId, left);
				else this.#streams.delete(hostId);
			},
		};
	}
}

/** Unauthenticated handshakes per address: so many a minute, and so many unfinished at once. */
export class HandshakeGate {
	readonly #limits: RelayLimits;
	readonly #started: MinuteWindows;
	readonly #pending = new Map<string, number>();

	constructor(limits: RelayLimits, now: () => number) {
		this.#limits = limits;
		this.#started = new MinuteWindows(now);
	}

	/** Admits one handshake from `address`, or null; the caller releases it once it settled. */
	enter(address: string): (() => void) | null {
		const pending = this.#pending.get(address) ?? 0;
		if (pending >= this.#limits.pendingHandshakes) return null;
		const window = this.#started.get(address);
		if (window.used >= this.#limits.handshakesPerMinute) return null;
		window.used += 1;
		this.#pending.set(address, pending + 1);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			const left = (this.#pending.get(address) ?? 1) - 1;
			if (left > 0) this.#pending.set(address, left);
			else this.#pending.delete(address);
		};
	}
}
