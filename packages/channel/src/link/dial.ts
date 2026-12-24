import {
	base64UrlToBytes,
	CHANNEL_ROUTE,
	type ChannelRelease,
	encodeChannelRelease,
} from "@thinkrail/contracts";
import type { SecureChannel } from "../channel";
import { ChannelError } from "../errors";
import { connectChannel } from "../handshake";
import type { ChannelKeys } from "../keys";
import { type ChannelTransport, wsTransport } from "../transport";
import type { HostPins } from "./pair";

export interface HostDialOptions {
	/** The host's origin (`https://host:port`) or its channel WebSocket URL (`wss://host/channel`). */
	readonly route: string;
	readonly pins: HostPins;
	/** This device's channel keys: its Ed25519 identity and the X25519 secret it keeps. */
	readonly deviceKeys: ChannelKeys;
	/** This client's release; a host of another serves it nothing but an update. */
	readonly release: ChannelRelease;
	readonly timeoutMs?: number;
	readonly keepaliveMs?: number;
	readonly deadMs?: number;
	/** Opens the transport to `url`; a WebSocket by default. */
	readonly connect?: (url: string) => ChannelTransport;
}

function channelUrl(route: string): string {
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

/** Each call opens one channel to the pinned host, its handshake naming this client's release. */
export function hostDialer(options: HostDialOptions): () => Promise<SecureChannel> {
	const url = channelUrl(options.route);
	const connect = options.connect ?? ((target: string) => wsTransport(new WebSocket(target)));
	const expect = {
		signingPublicKey: pinned(options.pins.signingPublicKey),
		staticPublicKey: pinned(options.pins.channelPublicKey),
	};
	return async () =>
		connectChannel({
			transport: connect(url),
			keys: options.deviceKeys,
			expect,
			payload: encodeChannelRelease(options.release),
			...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
			...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
			...(options.deadMs === undefined ? {} : { deadMs: options.deadMs }),
		});
}
