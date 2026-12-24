import { isIP } from "node:net";

const MINUTE_MS = 60_000;
const PRUNE_ABOVE = 4096;

/** What a relay lets each host and each unauthenticated address spend. */
export interface RelayLimits {
	/** Signed-in streams (client channels, requests, browser sockets) open at once through one host's link. */
	readonly streamsPerHost: number;
	/** Bytes relayed for one host's signed-in streams, both ways, per minute. */
	readonly bytesPerMinutePerHost: number;
	/** The same two for all the other traffic of one host together. */
	readonly anonymousStreams: number;
	readonly anonymousBytesPerMinute: number;
	/** What one address may use of the anonymous traffic of one host. */
	readonly streamsPerAddress: number;
	readonly bytesPerMinutePerAddress: number;
	/** Host-link handshakes and client connections one address may start per minute. */
	readonly handshakesPerMinute: number;
	/** Host-link handshakes one address may have unfinished at once. */
	readonly pendingHandshakes: number;
}

export const DEFAULT_RELAY_LIMITS: RelayLimits = {
	streamsPerHost: 256,
	bytesPerMinutePerHost: 1024 * 1024 * 1024,
	anonymousStreams: 128,
	anonymousBytesPerMinute: 256 * 1024 * 1024,
	streamsPerAddress: 32,
	bytesPerMinutePerAddress: 64 * 1024 * 1024,
	handshakesPerMinute: 30,
	pendingHandshakes: 8,
};

/** What limits count an address by: an IPv6 network's /64, which one machine may use all of, else the address. */
export function addressShare(address: string): string {
	if (isIP(address) !== 6) return address;
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
	if (mapped) return mapped;
	const groups = (part: string): string[] => (part === "" ? [] : part.split(":"));
	const [head = "", tail] = address.split("::");
	const left = groups(head);
	const right = groups(tail ?? "");
	const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0");
	const network = [...left, ...zeros, ...right].slice(0, 4);
	return `${network.map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/64`;
}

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

/** One relayed stream's share of its host's budgets, held until `close`. */
export interface Exchange {
	/** Counts relayed bytes; false once a budget it draws on is spent, and the stream must stop. */
	count(bytes: number): boolean;
	/** The host answered it as signed in: from now on it draws on that budget, while there is room. */
	signIn(): void;
	close(): void;
}

/** Streams open at once and bytes per minute, per key. */
class Meter {
	readonly #maxStreams: number;
	readonly #maxBytes: number;
	readonly #bytes: MinuteWindows;
	readonly #streams = new Map<string, number>();

	constructor(maxStreams: number, maxBytes: number, now: () => number) {
		this.#maxStreams = maxStreams;
		this.#maxBytes = maxBytes;
		this.#bytes = new MinuteWindows(now);
	}

	hasRoom(key: string): boolean {
		return (
			(this.#streams.get(key) ?? 0) < this.#maxStreams && this.#bytes.get(key).used < this.#maxBytes
		);
	}

	add(key: string): void {
		this.#streams.set(key, (this.#streams.get(key) ?? 0) + 1);
	}

	remove(key: string): void {
		const left = (this.#streams.get(key) ?? 0) - 1;
		if (left > 0) this.#streams.set(key, left);
		else this.#streams.delete(key);
	}

	count(key: string, bytes: number): boolean {
		const window = this.#bytes.get(key);
		window.used += bytes;
		return window.used <= this.#maxBytes;
	}
}

type Budget = readonly { readonly meter: Meter; readonly key: string }[];

/** Each host's streams and bytes: a budget for signed-in traffic, and one all other traffic shares, by address. */
export class HostMeters {
	readonly #signedIn: Meter;
	readonly #anonymous: Meter;
	readonly #address: Meter;

	constructor(limits: RelayLimits, now: () => number) {
		this.#signedIn = new Meter(limits.streamsPerHost, limits.bytesPerMinutePerHost, now);
		this.#anonymous = new Meter(limits.anonymousStreams, limits.anonymousBytesPerMinute, now);
		this.#address = new Meter(limits.streamsPerAddress, limits.bytesPerMinutePerAddress, now);
	}

	/** A new stream for `hostId`, or null while the budget it draws on has no room. */
	open(hostId: string, address: string, signedIn: boolean): Exchange | null {
		const hasRoom = (budget: Budget): boolean =>
			budget.every(({ meter, key }) => meter.hasRoom(key));
		const own: Budget = [{ meter: this.#signedIn, key: hostId }];
		const shared: Budget = [
			{ meter: this.#anonymous, key: hostId },
			{ meter: this.#address, key: `${hostId} ${addressShare(address)}` },
		];
		let held = signedIn ? own : shared;
		if (!hasRoom(held)) return null;
		for (const { meter, key } of held) meter.add(key);
		let closed = false;
		const close = (): void => {
			if (closed) return;
			closed = true;
			for (const { meter, key } of held) meter.remove(key);
		};
		return {
			count: (bytes) =>
				held.map(({ meter, key }) => meter.count(key, bytes)).every((within) => within),
			signIn: () => {
				if (closed || held === own || !hasRoom(own)) return;
				close();
				held = own;
				closed = false;
				for (const { meter, key } of held) meter.add(key);
			},
			close,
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

	/** Admits one handshake from `from`, or null; the caller releases it once it settled. */
	enter(from: string): (() => void) | null {
		const address = addressShare(from);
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
