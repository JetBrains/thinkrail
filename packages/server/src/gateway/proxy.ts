import { GATEWAY_PRINCIPAL_HEADER } from "@thinkrail/contracts";
import type { ServerWebSocket, WebSocketHandler } from "bun";
import { logger } from "../log";
import { type Revoked, signGatewayPrincipal } from "../people";
import type { HostVisitor } from "./handoff";
import type { ReachedHost } from "./hosts";

const log = logger("gateway");

/** The gateway's own credential cookies: never forwarded to a host, never set by one. */
export const GATEWAY_COOKIES = {
	owner: "tr_gateway_owner",
	session: "tr_gateway_session",
} as const;
const GATEWAY_COOKIE_PREFIX = "tr_gateway_";

/** The session cookie of a person's host origin on `port`; no other port reads it. */
export const hostCookieName = (port: number): string => `${GATEWAY_COOKIE_PREFIX}host_${port}`;

const HOP_BY_HOP = new Set([
	"connection",
	"keep-alive",
	"transfer-encoding",
	"te",
	"trailer",
	"upgrade",
	"proxy-authorization",
	"proxy-connection",
	GATEWAY_PRINCIPAL_HEADER,
]);
const WEBSOCKET_HANDSHAKE = /^sec-websocket-/;
const MAX_QUEUED_MESSAGES = 256;
/** What a stopped (going away) or crashed (no close frame) host leaves on its sockets. */
const HOST_GONE: ReadonlySet<number> = new Set([1001, 1006]);

/** The `Cookie` header without the gateway's own cookies, or null when nothing else is left. */
export function withoutGatewayCookies(header: string | null): string | null {
	if (!header) return null;
	const kept = header
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part !== "" && !part.startsWith(GATEWAY_COOKIE_PREFIX));
	return kept.length > 0 ? kept.join("; ") : null;
}

/** `url` is the request as the browser made it, so the host sees the public name behind any reverse proxy. */
function upstreamHeaders(source: Headers, url: URL, websocket: boolean): Headers {
	const headers = new Headers();
	for (const [name, value] of source) {
		if (HOP_BY_HOP.has(name) || name === "cookie") continue;
		if (websocket && WEBSOCKET_HANDSHAKE.test(name)) continue;
		headers.set(name, value);
	}
	const cookie = withoutGatewayCookies(source.get("cookie"));
	if (cookie) headers.set("cookie", cookie);
	headers.set("host", url.host);
	return headers;
}

function downstreamHeaders(source: Headers): Headers {
	const headers = new Headers();
	for (const [name, value] of source) {
		if (HOP_BY_HOP.has(name) || name === "set-cookie") continue;
		headers.set(name, value);
	}
	for (const cookie of source.getSetCookie()) {
		if (!cookie.trimStart().startsWith(GATEWAY_COOKIE_PREFIX)) headers.append("set-cookie", cookie);
	}
	return headers;
}

const targetOf = (url: URL): string => `${url.pathname}${url.search}`;

/** One HTTP request to the person's host over its socket, signed as `personId` or, for null, unsigned; bodies stream both ways. */
export async function proxyHttp(
	req: Request,
	url: URL,
	host: ReachedHost,
	personId: string | null,
): Promise<Response> {
	const target = targetOf(url);
	const headers = upstreamHeaders(req.headers, url, false);
	if (personId !== null) {
		headers.set(
			GATEWAY_PRINCIPAL_HEADER,
			signGatewayPrincipal(host.link.secret, { method: req.method, path: target }, personId),
		);
	}
	const hasBody = req.method !== "GET" && req.method !== "HEAD";
	const answer = await fetch(`http://localhost${target}`, {
		unix: host.socketPath,
		method: req.method,
		headers,
		...(hasBody ? { body: req.body, duplex: "half" } : {}),
		redirect: "manual",
		decompress: false,
		signal: req.signal,
	});
	return new Response(answer.body, {
		status: answer.status,
		statusText: answer.statusText,
		headers: downstreamHeaders(answer.headers),
	});
}

type Message = string | Uint8Array<ArrayBuffer>;

/** Bun's client, which takes headers and `ws+unix://`; the DOM lib in scope types only the browser's. */
const HostWebSocket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> },
) => WebSocket;

/** A browser WebSocket the gateway relays to the same route on the person's host. */
export interface RelayedSocket {
	readonly personId: string;
	readonly deviceId?: string;
	readonly signInId?: string;
	readonly host: ReachedHost;
	readonly target: string;
	readonly headers: Headers;
	upstream?: WebSocket;
	queue: Message[];
}

const sendableCode = (code: number): number =>
	code === 1000 || (code >= 3000 && code <= 4999) ? code : 1001;

/** Relays upgraded sockets and remembers them per person, so removing a person, revoking a device or signing out ends theirs at once. */
export class SocketRelay {
	readonly #open = new Map<string, Set<ServerWebSocket<RelayedSocket>>>();
	readonly #onHostLost: (host: ReachedHost) => void;

	constructor(onHostLost: (host: ReachedHost) => void) {
		this.#onHostLost = onHostLost;
	}

	data(req: Request, url: URL, host: ReachedHost, visitor: HostVisitor): RelayedSocket {
		const { personId, deviceId, signInId } = visitor;
		return {
			personId,
			...(deviceId ? { deviceId } : {}),
			...(signInId ? { signInId } : {}),
			host,
			target: targetOf(url),
			headers: upstreamHeaders(req.headers, url, true),
			queue: [],
		};
	}

	closeFor(revoked: Revoked): void {
		if ("personId" in revoked) {
			for (const ws of this.#open.get(revoked.personId) ?? []) ws.close(1001, "removed");
		}
		for (const ws of [...this.#open.values()].flatMap((sockets) => [...sockets])) {
			const { deviceId, signInId } = ws.data;
			if ("deviceId" in revoked && deviceId === revoked.deviceId) ws.close(1001, "removed");
			if ("signInIds" in revoked && signInId && revoked.signInIds.includes(signInId)) {
				ws.close(1001, "signed out");
			}
		}
	}

	/** Everyone connected to this person's host, whoever they are. */
	closeHost(personId: string): void {
		for (const ws of [...this.#open.values()].flatMap((sockets) => [...sockets])) {
			if (ws.data.host.link.personId === personId) ws.close(1001, "host closed");
		}
	}

	closeAll(): void {
		for (const sockets of this.#open.values()) for (const ws of sockets) ws.close(1001);
	}

	readonly handler: WebSocketHandler<RelayedSocket> = {
		maxPayloadLength: 16 * 1024 * 1024,
		backpressureLimit: 256 * 1024 * 1024,
		open: (ws) => {
			const { data } = ws;
			const sockets = this.#open.get(data.personId) ?? new Set();
			sockets.add(ws);
			this.#open.set(data.personId, sockets);
			const headers: Record<string, string> = Object.fromEntries(data.headers);
			headers[GATEWAY_PRINCIPAL_HEADER] = signGatewayPrincipal(
				data.host.link.secret,
				{ method: "GET", path: data.target },
				data.personId,
			);
			const upstream = new HostWebSocket(`ws+unix://${data.host.socketPath}:${data.target}`, {
				headers,
			});
			upstream.binaryType = "arraybuffer";
			data.upstream = upstream;
			upstream.onopen = () => {
				for (const message of data.queue) upstream.send(message);
				data.queue = [];
			};
			upstream.onmessage = (event) => {
				const frame = event.data as string | ArrayBuffer;
				if (ws.send(frame) === 0) ws.close(1013, "slow consumer");
			};
			const hostLost = () => {
				if (ws.readyState === WebSocket.OPEN) this.#onHostLost(data.host);
			};
			upstream.onclose = (event) => {
				if (HOST_GONE.has(event.code)) hostLost();
				ws.close(sendableCode(event.code), event.reason);
			};
			upstream.onerror = () => {
				log.debug("a relayed socket's host side failed");
				hostLost();
				ws.close(1011);
			};
		},
		message: (ws, raw) => {
			const { upstream, queue } = ws.data;
			const message: Message = typeof raw === "string" ? raw : Uint8Array.from(raw);
			if (upstream?.readyState === WebSocket.OPEN) upstream.send(message);
			else if (queue.length < MAX_QUEUED_MESSAGES) queue.push(message);
			else ws.close(1013, "host not ready");
		},
		close: (ws, code, reason) => {
			this.#open.get(ws.data.personId)?.delete(ws);
			const { upstream } = ws.data;
			if (upstream && upstream.readyState <= WebSocket.OPEN) {
				upstream.close(sendableCode(code), reason);
			}
		},
	};
}
