import type { ServerSocketTransport } from "@thinkrail/channel";
import type { Principal } from "../access";
import type { SpeechRelay } from "../speech";
import type { AccessCookieNames } from "./accessAuth";
import type { ClientData, HostClient, SideConnection } from "./clientRegistry";
import type { ListenerKind } from "./listeners";
import type { RequestGuard } from "./requestGuard";
import type { RequestPeer } from "./tailnetIdentity";

export interface SpeechConnection extends SideConnection {
	readonly relay: SpeechRelay;
}

/** `/speech` bypasses the request wire and the registry; a `/channel` socket's streams are its clients. */
export type SocketData =
	| { readonly route: "wire"; readonly client: ClientData; host?: HostClient }
	| { readonly route: "speech"; readonly principal: Principal; connection?: SpeechConnection }
	| { readonly route: "channel"; transport?: ServerSocketTransport };

/** A request as the host serves it, from one of its listeners or forwarded by its relay. */
export interface Incoming {
	readonly req: Request;
	/** The URL the browser used: cookies' `Secure`, redirects and page policies follow it. */
	readonly url: URL;
	/** Whom rate limits count against. */
	readonly address: string;
	/** The headers the request guard checks. */
	readonly headers: Headers;
	readonly guard: RequestGuard;
	/** The TCP peer, for Tailscale mode; none for a relayed request. */
	readonly peer: RequestPeer | null;
	readonly cookies: AccessCookieNames;
	/** The listener it arrived on; only the unix socket may carry a gateway-signed principal, a relayed request none. */
	readonly via?: ListenerKind;
	/** Hands an upgrade over to its socket handler; false when the request is not one. */
	upgrade(data: SocketData): boolean;
}
