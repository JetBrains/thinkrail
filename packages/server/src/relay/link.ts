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
import { type HostLinkBackoff, reconnectDelay } from "@thinkrail/channel/link";
import { base64UrlToBytes, type RelayAddress } from "@thinkrail/contracts";
import {
	decodeAssignment,
	encodeHello,
	REPLACED_CLOSE_CODE,
	type RelayAssignment,
	UNPAIR_STREAM_KIND,
	UNPAIRED_CLOSE_CODE,
} from "./protocol";

const UNPAIR_TIMEOUT_MS = 10_000;
const STANDBY_MS = 60_000;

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
	readonly backoff?: HostLinkBackoff;
	/** How often a replaced link asks whether the relay is free again. */
	readonly standbyMs?: number;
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

/** Keeps the host's link to its relay up, reconnecting with jittered backoff until refused or closed. */
export function openRelayLink(options: RelayLinkOptions): RelayLink {
	const random = options.random ?? Math.random;
	const connect = options.connect ?? ((url: string) => wsTransport(new WebSocket(url)));
	const relayKey = base64UrlToBytes(options.relay.key) ?? new Uint8Array(32);
	const listeners = new Set<(state: RelayLinkState) => void>();
	let token = options.token;
	let state: RelayLinkState = { kind: "connecting", attempt: 0 };
	let timer: ReturnType<typeof setTimeout> | undefined;
	let current: SecureChannel | undefined;

	const set = (next: RelayLinkState): void => {
		state = next;
		for (const listener of listeners) listener(next);
	};
	const stopped = (): boolean => state.kind === "stopped";

	const retry = (attempt: number, error: ChannelErrorCode): void => {
		const delayMs = reconnectDelay(attempt, options.backoff ?? {}, random);
		set({ kind: "waiting", attempt, delayMs, error });
		timer = setTimeout(() => {
			timer = undefined;
			void attemptLink(attempt + 1);
		}, delayMs);
	};

	const standBy = (): void => {
		if (state.kind !== "replaced") set({ kind: "replaced" });
		timer = setTimeout(() => {
			timer = undefined;
			void attemptLink(0, true);
		}, options.standbyMs ?? STANDBY_MS);
	};

	const attemptLink = async (attempt: number, standby = false): Promise<void> => {
		if (stopped()) return;
		if (!standby) set({ kind: "connecting", attempt });
		let channel: SecureChannel;
		try {
			channel = await connectChannel({
				transport: connect(options.relay.linkUrl),
				keys: await options.keys(),
				expect: { signingPublicKey: relayKey },
				payload: encodeHello({
					name: options.name,
					...(token === undefined ? {} : { token }),
					...(standby ? { standby } : {}),
				}),
				...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
				...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
				...(options.deadMs === undefined ? {} : { deadMs: options.deadMs }),
			});
		} catch (error) {
			if (stopped()) return;
			const code = error instanceof ChannelError ? error.code : "closed";
			if (standby) {
				standBy();
				return;
			}
			if (code === "refused" || code === "identity_mismatch") {
				set({ kind: "stopped", reason: code });
				return;
			}
			retry(attempt, code);
			return;
		}
		if (stopped()) {
			channel.close();
			return;
		}
		const assignment = decodeAssignment(channel.peer.payload);
		if (!assignment) {
			channel.close();
			retry(attempt, "protocol");
			return;
		}
		token = undefined;
		current = channel;
		set({ kind: "open", assignment });
		channel.onStream((stream) => options.onStream(stream, assignment));
		channel.onClose((event) => {
			if (current !== channel) return;
			current = undefined;
			if (event.code === UNPAIRED_CLOSE_CODE) set({ kind: "stopped", reason: "unpaired" });
			else if (event.code === REPLACED_CLOSE_CODE) standBy();
			else if (!stopped()) retry(0, event.error?.code ?? "closed");
		});
	};

	void attemptLink(0);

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
			if (!channel || state.kind !== "open") return Promise.resolve(false);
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
			if (stopped()) return;
			if (timer !== undefined) clearTimeout(timer);
			set({ kind: "stopped", reason: "closed" });
			const open = current;
			current = undefined;
			open?.close();
		},
	};
}
