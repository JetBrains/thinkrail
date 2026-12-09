import {
	base64UrlToBytes,
	CHANNEL_ROUTE,
	type ChannelRelease,
	decodeChannelAdmission,
	encodeChannelRelease,
	sameRelease,
} from "@thinkrail/contracts";
import type { SecureChannel } from "../channel";
import { ChannelError } from "../errors";
import { connectChannel } from "../handshake";
import type { ChannelKeys } from "../keys";
import { type ChannelTransport, wsTransport } from "../transport";
import type { HostPins } from "./pair";

export interface HostLinkBackoff {
	/** The first retry waits up to this long; each failed attempt doubles it. */
	readonly initialMs?: number;
	readonly maxMs?: number;
}

export interface HostLinkOptions {
	/** The host's origin (`https://host:port`) or its channel WebSocket URL (`wss://host/channel`). */
	readonly route: string;
	readonly pins: HostPins;
	/** This device's channel keys: its Ed25519 identity and the X25519 secret it keeps. */
	readonly deviceKeys: ChannelKeys;
	/** This client's release; the host refuses another. */
	readonly release: ChannelRelease;
	readonly backoff?: HostLinkBackoff;
	/** A uniform number in [0, 1), for the jitter. */
	readonly random?: () => number;
	readonly timeoutMs?: number;
	readonly keepaliveMs?: number;
	readonly deadMs?: number;
	/** Opens the transport to `url`; a WebSocket by default. */
	readonly connect?: (url: string) => ChannelTransport;
}

/** Why a link stopped for good: closed here, refused by the host, or not the pinned host. */
export type HostLinkStop =
	| { readonly code: "closed" }
	| { readonly code: "refused" }
	| { readonly code: "identity_mismatch" }
	| {
			readonly code: "version_mismatch";
			/** The host's release, or null when its answer named none. */
			readonly host: ChannelRelease | null;
			readonly client: ChannelRelease;
	  };

export type HostLinkState =
	| { readonly kind: "connecting"; readonly attempt: number }
	| { readonly kind: "open"; readonly channel: SecureChannel }
	| {
			readonly kind: "waiting";
			readonly attempt: number;
			readonly delayMs: number;
			readonly error: ChannelError;
	  }
	| { readonly kind: "stopped"; readonly stop: HostLinkStop };

export interface HostLink {
	readonly state: HostLinkState;
	/** Calls `listener` on every change; returns the unsubscribe. */
	onState(listener: (state: HostLinkState) => void): () => void;
	/** The open channel, or the next one; rejects once the link has stopped. */
	channel(): Promise<SecureChannel>;
	close(): void;
}

export class HostLinkStoppedError extends Error {
	readonly stop: HostLinkStop;

	constructor(stop: HostLinkStop) {
		super(`the host link stopped: ${stop.code}`);
		this.name = "HostLinkStoppedError";
		this.stop = stop;
	}
}

const DEFAULT_BACKOFF = { initialMs: 500, maxMs: 30_000 };

/** Full jitter: a uniform wait up to the attempt's exponential ceiling. */
export function reconnectDelay(
	attempt: number,
	backoff: HostLinkBackoff,
	random: () => number,
): number {
	const initial = backoff.initialMs ?? DEFAULT_BACKOFF.initialMs;
	const max = backoff.maxMs ?? DEFAULT_BACKOFF.maxMs;
	return Math.floor(random() * Math.min(max, initial * 2 ** attempt));
}

export function channelUrl(route: string): string {
	const url = new URL(route);
	if (url.protocol === "http:" || url.protocol === "https:") {
		url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		url.pathname = CHANNEL_ROUTE;
		url.search = "";
		url.hash = "";
	}
	return url.toString();
}

function pinned(text: string): Uint8Array {
	const bytes = base64UrlToBytes(text);
	if (!bytes) throw new ChannelError("identity_mismatch", "a pinned key is not base64url");
	return bytes;
}

/** Keeps a channel to one paired host up, reconnecting with jittered backoff until it is refused or closed. */
export function openHostLink(options: HostLinkOptions): HostLink {
	const url = channelUrl(options.route);
	const random = options.random ?? Math.random;
	const connect = options.connect ?? ((target: string) => wsTransport(new WebSocket(target)));
	const expect = {
		signingPublicKey: pinned(options.pins.signingPublicKey),
		staticPublicKey: pinned(options.pins.channelPublicKey),
	};
	const listeners = new Set<(state: HostLinkState) => void>();
	let waiters: { resolve(channel: SecureChannel): void; reject(error: Error): void }[] = [];
	let state: HostLinkState = { kind: "connecting", attempt: 0 };
	let timer: ReturnType<typeof setTimeout> | undefined;

	const set = (next: HostLinkState): void => {
		state = next;
		if (next.kind === "open") {
			for (const waiter of waiters) waiter.resolve(next.channel);
			waiters = [];
		} else if (next.kind === "stopped") {
			const error = new HostLinkStoppedError(next.stop);
			for (const waiter of waiters) waiter.reject(error);
			waiters = [];
		}
		for (const listener of listeners) listener(next);
	};

	const stopped = (): boolean => state.kind === "stopped";

	const retry = (attempt: number, error: ChannelError): void => {
		const delayMs = reconnectDelay(attempt, options.backoff ?? {}, random);
		set({ kind: "waiting", attempt, delayMs, error });
		timer = setTimeout(() => {
			timer = undefined;
			void attemptChannel(attempt + 1);
		}, delayMs);
	};

	const attemptChannel = async (attempt: number): Promise<void> => {
		if (stopped()) return;
		set({ kind: "connecting", attempt });
		let channel: SecureChannel;
		try {
			channel = await connectChannel({
				transport: connect(url),
				keys: options.deviceKeys,
				expect,
				payload: encodeChannelRelease(options.release),
				...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
				...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
				...(options.deadMs === undefined ? {} : { deadMs: options.deadMs }),
			});
		} catch (error) {
			if (stopped()) return;
			const failure =
				error instanceof ChannelError ? error : new ChannelError("closed", String(error));
			if (failure.code === "refused" || failure.code === "identity_mismatch") {
				set({ kind: "stopped", stop: { code: failure.code } });
				return;
			}
			retry(attempt, failure);
			return;
		}
		if (stopped()) {
			channel.close();
			return;
		}
		const admission = decodeChannelAdmission(channel.peer.payload);
		if (
			admission === null ||
			admission.refused !== undefined ||
			!sameRelease(admission.release, options.release)
		) {
			channel.close();
			set({
				kind: "stopped",
				stop: {
					code: "version_mismatch",
					host: admission?.release ?? null,
					client: options.release,
				},
			});
			return;
		}
		set({ kind: "open", channel });
		channel.onClose((event) => {
			if (state.kind !== "open" || state.channel !== channel) return;
			retry(0, event.error ?? new ChannelError("closed", event.reason || `closed (${event.code})`));
		});
	};

	void attemptChannel(0);

	return {
		get state() {
			return state;
		},
		onState(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		channel() {
			if (state.kind === "open") return Promise.resolve(state.channel);
			if (state.kind === "stopped") return Promise.reject(new HostLinkStoppedError(state.stop));
			return new Promise((resolve, reject) => {
				waiters.push({ resolve, reject });
			});
		},
		close() {
			if (stopped()) return;
			if (timer !== undefined) clearTimeout(timer);
			const open = state.kind === "open" ? state.channel : undefined;
			set({ kind: "stopped", stop: { code: "closed" } });
			open?.close();
		},
	};
}
