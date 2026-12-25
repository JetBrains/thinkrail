import {
	ChannelError,
	type ChannelErrorCode,
	type ChannelKeys,
	type ChannelStream,
	type ChannelTransport,
	connectChannel,
	type SecureChannel,
	wsTransport,
} from "@thinkrail/channel";
import { type KeptState, keepChannel, type LinkBackoff } from "@thinkrail/channel/link";
import { base64UrlToBytes, type RelayAddress } from "@thinkrail/contracts";
import {
	decodeAssignment,
	encodeHello,
	IN_USE,
	REPLACED_CLOSE_CODE,
	type RelayAssignment,
	UNPAIR_STREAM_KIND,
	UNPAIRED_CLOSE_CODE,
} from "./protocol";

const UNPAIR_TIMEOUT_MS = 10_000;

export interface RelayLinkOptions {
	readonly relay: RelayAddress;
	/** The host's channel keys, bound to its identity: the key the relay pairs. */
	readonly keys: () => Promise<ChannelKeys>;
	readonly name: string;
	/** The relay's one-time pairing token; sent until the relay admits this host once. */
	readonly token?: string;
	/** Every stream the relay opens over the link: `client` channels and browser `http` requests. */
	readonly onStream: (stream: ChannelStream, assignment: RelayAssignment) => void;
	readonly connect?: (url: string) => ChannelTransport;
	readonly backoff?: LinkBackoff;
	/** How often a replaced link asks whether the relay is free again. */
	readonly standbyMs?: number;
	/** Called before a replaced link asks for its place back; closing the link here ends it instead. */
	readonly onStandbyDial?: () => void;
	readonly random?: () => number;
	readonly timeoutMs?: number;
	readonly keepaliveMs?: number;
	readonly deadMs?: number;
}

/** `stopped` for good: closed here, refused (not paired, a bad token), not the relay the URL pins, or unpaired. `replaced`: another process with this host's key holds the link; this one takes it only once it is free. */
export type RelayLinkState =
	| { readonly kind: "connecting"; readonly attempt: number }
	| { readonly kind: "open"; readonly assignment: RelayAssignment }
	| {
			readonly kind: "waiting";
			readonly attempt: number;
			readonly delayMs: number;
			readonly error: ChannelErrorCode;
	  }
	| { readonly kind: "replaced" }
	| {
			readonly kind: "stopped";
			readonly reason: "closed" | "refused" | "identity_mismatch" | "unpaired";
	  };

export interface RelayLink {
	readonly state: RelayLinkState;
	/** Calls `listener` on every change; returns the unsubscribe. */
	onState(listener: (state: RelayLinkState) => void): () => void;
	/** Asks the relay over the open link to forget this host; true once it did (the link then stops for good). */
	unpair(timeoutMs?: number): Promise<boolean>;
	close(): void;
}

function relayLinkState(state: KeptState<RelayAssignment, "unpaired">): RelayLinkState {
	switch (state.kind) {
		case "open":
			return { kind: "open", assignment: state.value };
		case "waiting":
			return { ...state, error: state.error.code };
		case "stopped":
			return { kind: "stopped", reason: state.stop };
		default:
			return state;
	}
}

/** Keeps the host's link to its relay up, reconnecting with jittered backoff until refused or closed. */
export function openRelayLink(options: RelayLinkOptions): RelayLink {
	const connect = options.connect ?? ((url: string) => wsTransport(new WebSocket(url)));
	const relayKey = base64UrlToBytes(options.relay.key) ?? new Uint8Array(32);
	const listeners = new Set<(state: RelayLinkState) => void>();
	let token = options.token;
	let state: RelayLinkState = { kind: "connecting", attempt: 0 };
	let current: SecureChannel | undefined;
	let pending: ChannelTransport | undefined;

	const set = (next: RelayLinkState): void => {
		state = next;
		for (const listener of listeners) listener(next);
	};

	const kept = keepChannel<RelayAssignment, "unpaired">({
		async dial(standby) {
			if (standby) options.onStandbyDial?.();
			const keys = await options.keys();
			if (state.kind === "stopped") throw new ChannelError("closed", "the link was closed");
			pending = connect(options.relay.linkUrl);
			return connectChannel({
				transport: pending,
				keys,
				expect: { signingPublicKey: relayKey },
				payload: encodeHello({
					name: options.name,
					...(token === undefined ? {} : { token }),
					...(standby ? { standby } : {}),
				}),
				...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
				...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
				...(options.deadMs === undefined ? {} : { deadMs: options.deadMs }),
			}).finally(() => {
				pending = undefined;
			});
		},
		inUse: IN_USE,
		answer(channel) {
			const assignment = decodeAssignment(channel.peer.payload);
			if (!assignment) {
				return { retry: new ChannelError("protocol", "the relay sent no assignment") };
			}
			token = undefined;
			return { open: assignment };
		},
		ended(event) {
			if (event.code === UNPAIRED_CLOSE_CODE) return { stop: "unpaired" };
			return event.code === REPLACED_CLOSE_CODE ? "standby" : undefined;
		},
		onStandby() {
			current = undefined;
			set({ kind: "replaced" });
		},
		onState(next) {
			current = next.kind === "open" ? next.channel : undefined;
			set(relayLinkState(next));
			if (next.kind === "open") {
				next.channel.onStream((stream) => options.onStream(stream, next.value));
			}
		},
		...(options.backoff ? { backoff: options.backoff } : {}),
		...(options.random ? { random: options.random } : {}),
		...(options.standbyMs === undefined ? {} : { standbyMs: options.standbyMs }),
	});

	return {
		get state() {
			return state;
		},
		onState(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		unpair(timeoutMs = UNPAIR_TIMEOUT_MS) {
			const channel = current;
			if (!channel) return Promise.resolve(false);
			return new Promise<boolean>((resolve) => {
				const timer = setTimeout(() => resolve(false), timeoutMs);
				const settle = (unpaired: boolean): void => {
					clearTimeout(timer);
					resolve(unpaired);
				};
				channel.onClose((event) => settle(event.code === UNPAIRED_CLOSE_CODE));
				try {
					const stream = channel.openStream(UNPAIR_STREAM_KIND);
					stream.onReset((code) => {
						if (code !== UNPAIRED_CLOSE_CODE) settle(false);
					});
					stream.end();
				} catch {
					settle(false);
				}
			});
		},
		close() {
			kept.close();
			pending?.close();
		},
	};
}
