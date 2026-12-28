import { type ChannelRelease, decodeChannelAdmission, sameRelease } from "@thinkrail/contracts";
import type { SecureChannel } from "../channel";
import type { ChannelError } from "../errors";
import { type HostDialOptions, hostDialer } from "./dial";
import { type KeptState, keepChannel, type LinkBackoff } from "./keepChannel";

export interface HostLinkOptions extends HostDialOptions {
	readonly backoff?: LinkBackoff;
	/** A uniform number in [0, 1), for the jitter. */
	readonly random?: () => number;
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
	channel(signal?: AbortSignal): Promise<SecureChannel>;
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

function hostLinkState(state: KeptState<null, HostLinkStop>): HostLinkState {
	switch (state.kind) {
		case "open":
			return { kind: "open", channel: state.channel };
		case "stopped":
			return {
				kind: "stopped",
				stop: typeof state.stop === "string" ? { code: state.stop } : state.stop,
			};
		default:
			return state;
	}
}

/** Keeps a channel to one paired host up, reconnecting with jittered backoff until it is refused or closed. */
export function openHostLink(options: HostLinkOptions): HostLink {
	const listeners = new Set<(state: HostLinkState) => void>();
	let waiters: { resolve(channel: SecureChannel): void; reject(error: Error): void }[] = [];
	let state: HostLinkState = { kind: "connecting", attempt: 0 };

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

	const kept = keepChannel<null, HostLinkStop>({
		dial: hostDialer(options),
		answer(channel) {
			const admission = decodeChannelAdmission(channel.peer.payload);
			return admission !== null &&
				admission.refused === undefined &&
				sameRelease(admission.release, options.release)
				? { open: null }
				: {
						stop: {
							code: "version_mismatch",
							host: admission?.release ?? null,
							client: options.release,
						},
					};
		},
		onState: (next) => set(hostLinkState(next)),
		...(options.backoff ? { backoff: options.backoff } : {}),
		...(options.random ? { random: options.random } : {}),
	});

	return {
		get state() {
			return state;
		},
		onState(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		channel(signal) {
			if (state.kind === "open") return Promise.resolve(state.channel);
			if (state.kind === "stopped") return Promise.reject(new HostLinkStoppedError(state.stop));
			if (signal?.aborted) return Promise.reject(signal.reason);
			return new Promise((resolve, reject) => {
				const waiter = { resolve, reject };
				waiters.push(waiter);
				signal?.addEventListener(
					"abort",
					() => {
						waiters = waiters.filter((other) => other !== waiter);
						reject(signal.reason);
					},
					{ once: true },
				);
			});
		},
		close: kept.close,
	};
}
