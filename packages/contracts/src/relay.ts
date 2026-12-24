import { isAccessKey } from "./access";

/** The relay's endpoint for a host's persistent link. */
export const RELAY_LINK_ROUTE = "/relay/link";
/** An installed client reaches a relayed host at `wss://<relay>/c/<hostId>`. */
export const RELAY_CLIENT_ROUTE = "/c/";

/** A relay as a host pairs with it: `wss://<relay>[:port]#<relay key>`, the fragment pinning its Ed25519 key. */
export interface RelayAddress {
	/** The canonical relay URL. */
	url: string;
	/** Where the host opens its link. */
	linkUrl: string;
	/** The relay's Ed25519 key, base64url. */
	key: string;
}

/** A relay URL as `thinkrail relay` prints it (`https://` and `ws(s)://` alike), or null. */
export function parseRelayUrl(text: string): RelayAddress | null {
	let url: URL;
	try {
		url = new URL(text.trim());
	} catch {
		return null;
	}
	const secure = url.protocol === "wss:" || url.protocol === "https:";
	if (!secure && url.protocol !== "ws:" && url.protocol !== "http:") return null;
	if (url.username || url.password || url.search || (url.pathname !== "/" && url.pathname !== "")) {
		return null;
	}
	const key = url.hash.slice(1);
	if (!isAccessKey(key)) return null;
	const origin = `${secure ? "wss" : "ws"}://${url.host}`;
	return { url: `${origin}#${key}`, linkUrl: `${origin}${RELAY_LINK_ROUTE}`, key };
}

/** How a host's link to its relay stands, as Settings → People & devices shows it. */
/** `replaced`: another process with this host's key holds the link; this one takes it only once it is free. */
export type AccessRelayStatus =
	| "connecting"
	| "connected"
	| "retrying"
	| "refused"
	| "mismatch"
	| "replaced";

/** `access.state.relay`, from `RELAY_PROTOCOL_VERSION`: the relay this host is reachable through. */
export interface AccessRelayLink {
	url: string;
	status: AccessRelayStatus;
	/** The relay's port for this host, which browsers open; known once the relay admitted it. */
	browserUrl?: string;
	/** Where installed clients reach this host through the relay. */
	clientUrl?: string;
}

/** `access.relayLink`: pair with the relay at `url` using its one-time token, replacing any link. */
export interface AccessRelayLinkParams {
	url: string;
	/** Needed only while the relay does not know this host yet. */
	token?: string;
}
