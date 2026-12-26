import {
	bytesToBase64Url,
	SPEECH_SOCKET_ROUTE,
	SPEECH_STREAM_KIND,
	sameOriginPath,
	WIRE_STREAM_KIND,
	WS_MAX_FRAME_BYTES,
} from "@thinkrail/contracts";
import type { Server, ServerWebSocket } from "bun";
import { concatBytes, equalBytes, utf8 } from "../bytes";
import type { ChannelStream, SecureChannel } from "../channel";
import {
	decodeHttpResponseHead,
	encodeHttpRequestHead,
	HTTP_STREAM_KIND,
	type HttpHeaders,
	type StreamBody,
	streamBody,
} from "../http";
import { readStreamMessages, writeStreamMessage } from "../messages";
import type { HostLink } from "./hostLink";

const ENTRY_TOKEN_PARAM = "entry";

const SOCKET_KINDS: Readonly<Record<string, string>> = {
	"/ws": WIRE_STREAM_KIND,
	[SPEECH_SOCKET_ROUTE]: SPEECH_STREAM_KIND,
};
const SEND_HIGH_WATER = 1024 * 1024;
const OUTBOUND_LIMIT_BYTES = 256 * 1024 * 1024;
const MAX_HOST_MESSAGE_BYTES = 1024 * 1024 * 1024;
const CLOSED_BY_CLIENT = 1000;
const CANCELLED = 1011;
const CUT_CLOSE_SECONDS = 1;
const NULL_BODY_STATUS: ReadonlySet<number> = new Set([204, 205, 304]);
const MAX_CLOSE_REASON = 120;

/** Never forwarded: this machine's credentials (the channel is the principal) and hop-by-hop headers. */
const DROPPED_REQUEST_HEADERS: ReadonlySet<string> = new Set([
	"authorization",
	"cookie",
	"connection",
	"keep-alive",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);
const DROPPED_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
	"set-cookie",
	"connection",
	"keep-alive",
	"transfer-encoding",
]);

export interface EntryPoint {
	/** `http://127.0.0.1:<port>`. */
	readonly origin: string;
	/** The page to open: the origin with the entry credential, which a redirect turns into a cookie. */
	readonly url: string;
	readonly port: number;
	stop(): void;
}

export interface EntryPointOptions {
	readonly port?: number;
}

interface SocketData {
	readonly kind: string;
	readonly path: string;
	readonly channel: SecureChannel;
	stream?: ChannelStream;
	closed: boolean;
	drained?: () => void;
}

function cookieValue(headers: Headers, name: string): string | null {
	for (const part of (headers.get("cookie") ?? "").split(";")) {
		const separator = part.indexOf("=");
		if (separator !== -1 && part.slice(0, separator).trim() === name) {
			return part.slice(separator + 1).trim();
		}
	}
	return null;
}

/** Whether a page of another origin embeds this: another loopback port, directly or through a redirect elsewhere. */
function foreignEmbed(headers: Headers): boolean {
	const site = headers.get("sec-fetch-site");
	return (
		site === "same-site" || (site === "cross-site" && headers.get("sec-fetch-dest") !== "document")
	);
}

/** Sent to this entry point by name, and by no page of another origin (another loopback port included). */
function fromOwnOrigin(headers: Headers, own: URL): boolean {
	const source = headers.get("origin");
	return (
		headers.get("host") === own.host &&
		(source === null || source === own.origin) &&
		!foreignEmbed(headers)
	);
}

function forwardedHeaders(headers: Headers): HttpHeaders {
	const out: HttpHeaders = [];
	headers.forEach((value, name) => {
		if (!DROPPED_REQUEST_HEADERS.has(name)) out.push([name, value]);
	});
	return out;
}

function responseHeaders(headers: HttpHeaders): Headers {
	const out = new Headers();
	for (const [name, value] of headers) {
		if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) out.append(name, value);
	}
	return out;
}

function withoutToken(url: URL): URL {
	const forwarded = new URL(url);
	forwarded.searchParams.delete(ENTRY_TOKEN_PARAM);
	return forwarded;
}

function pathOf(url: URL): string {
	const { pathname, search } = withoutToken(url);
	return `${pathname}${search}`;
}

function socketCloseCode(code: number): number {
	const reserved = code === 1004 || code === 1005 || code === 1006 || code === 1015;
	return code >= 1000 && code <= 4999 && !reserved ? code : CANCELLED;
}

const unavailable = (): Response =>
	new Response("the host is unavailable", {
		status: 502,
		headers: { "Content-Type": "text/plain" },
	});

function sendBody(stream: ChannelStream, body: ReadableStream<Uint8Array> | null): void {
	void (async () => {
		if (body) for await (const chunk of body) await stream.write(chunk);
		stream.end();
	})().catch(() => stream.reset(CANCELLED, "request body failed"));
}

/** The host's answer; `cut` runs when its body breaks off. */
function receive(stream: ChannelStream, method: string, cut: () => void): Promise<Response> {
	return new Promise((resolve) => {
		let received: Uint8Array = new Uint8Array(0);
		let body: StreamBody | undefined;
		let answered = false;
		const answer = (response: Response): void => {
			if (answered) return;
			answered = true;
			resolve(response);
		};
		stream.onData((chunk) => {
			if (answered) return;
			received = concatBytes(received, chunk);
			let decoded: ReturnType<typeof decodeHttpResponseHead>;
			try {
				decoded = decodeHttpResponseHead(received);
			} catch {
				stream.reset(CANCELLED, "malformed response head");
				answer(unavailable());
				return;
			}
			if (!decoded) return;
			const { head } = decoded;
			if (head.status < 200 || head.status > 599) {
				stream.reset(CANCELLED, "unexpected status");
				answer(unavailable());
				return;
			}
			const headers = responseHeaders(head.headers);
			if (method === "HEAD" || NULL_BODY_STATUS.has(head.status)) {
				stream.onData(() => {});
				answer(new Response(null, { status: head.status, headers }));
				return;
			}
			body = streamBody(stream, decoded.body);
			answer(new Response(body.body, { status: head.status, headers }));
		});
		stream.onEnd(() => answer(unavailable()));
		stream.onReset(() => {
			if (body) cut();
			body?.fail();
			answer(unavailable());
		});
	});
}

async function forward(link: HostLink, req: Request, url: URL, cut: () => void): Promise<Response> {
	let stream: ChannelStream;
	try {
		const channel = await link.channel(req.signal);
		if (req.signal.aborted) return unavailable();
		stream = channel.openStream(
			HTTP_STREAM_KIND,
			encodeHttpRequestHead({
				method: req.method,
				path: pathOf(url),
				headers: forwardedHeaders(req.headers),
			}),
		);
	} catch {
		return unavailable();
	}
	req.signal.addEventListener("abort", () => stream.reset(CANCELLED, "request aborted"), {
		once: true,
	});
	sendBody(stream, req.body);
	return receive(stream, req.method, cut);
}

/** Upgrades once the link is up: until then the page's socket is connecting, so its requests wait and expire in the page. */
async function upgrade(
	link: HostLink,
	req: Request,
	srv: Server<SocketData>,
	head: Pick<SocketData, "kind" | "path">,
): Promise<Response | undefined> {
	let channel: SecureChannel;
	try {
		channel = await link.channel(req.signal);
	} catch {
		return unavailable();
	}
	if (req.signal.aborted) return unavailable();
	return srv.upgrade(req, { data: { ...head, channel, closed: false } })
		? undefined
		: new Response("ws upgrade failed", { status: 400 });
}

function attach(ws: ServerWebSocket<SocketData>): void {
	const { data } = ws;
	let stream: ChannelStream;
	try {
		stream = data.channel.openStream(
			data.kind,
			encodeHttpRequestHead({ method: "GET", path: data.path, headers: [] }),
		);
	} catch {
		ws.close(CANCELLED, "the host is unavailable");
		return;
	}
	data.stream = stream;
	stream.onEnd(() => ws.close());
	stream.onReset((code, reason) =>
		ws.close(socketCloseCode(code), reason.slice(0, MAX_CLOSE_REASON)),
	);
	readStreamMessages(stream, MAX_HOST_MESSAGE_BYTES, async (message) => {
		if (data.closed) return;
		ws.send(message);
		while (!data.closed && ws.getBufferedAmount() > SEND_HIGH_WATER) {
			await new Promise<void>((resolve) => {
				data.drained = resolve;
			});
		}
	});
}

/** Serves the unchanged web app against `link`'s host from `127.0.0.1`, to holders of its credential. */
export function serveEntryPoint(link: HostLink, options: EntryPointOptions = {}): EntryPoint {
	const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
	const expected = utf8(token);
	const holds = (value: string | null): boolean =>
		value !== null && equalBytes(utf8(value), expected);
	let cookie = "";
	const server = Bun.serve<SocketData, never>({
		hostname: "127.0.0.1",
		port: options.port ?? 0,
		idleTimeout: 0,
		fetch(req, srv) {
			if (!fromOwnOrigin(req.headers, new URL(`http://127.0.0.1:${srv.port}`))) {
				return new Response("forbidden", { status: 403 });
			}
			const url = new URL(req.url);
			const queried = url.searchParams.get(ENTRY_TOKEN_PARAM);
			if (!holds(queried) && !holds(cookieValue(req.headers, cookie))) {
				return new Response("unauthorized", { status: 401 });
			}
			const kind = SOCKET_KINDS[url.pathname];
			if (kind !== undefined && req.headers.get("upgrade")?.toLowerCase() === "websocket") {
				return upgrade(link, req, srv, { kind, path: pathOf(url) });
			}
			if (queried !== null && req.method === "GET") {
				return new Response(null, {
					status: 302,
					headers: {
						Location: sameOriginPath(withoutToken(url)),
						"Cache-Control": "no-store",
						"Referrer-Policy": "no-referrer",
						"Set-Cookie": `${cookie}=${token}; HttpOnly; SameSite=Strict; Path=/`,
					},
				});
			}
			return forward(link, req, url, () => srv.timeout(req, CUT_CLOSE_SECONDS));
		},
		websocket: {
			maxPayloadLength: WS_MAX_FRAME_BYTES,
			backpressureLimit: OUTBOUND_LIMIT_BYTES,
			open(ws) {
				attach(ws);
			},
			message(ws, message) {
				const payload = typeof message === "string" ? message : new Uint8Array(message);
				if (ws.data.stream) writeStreamMessage(ws.data.stream, payload).catch(() => {});
			},
			drain(ws) {
				ws.data.drained?.();
			},
			close(ws) {
				ws.data.closed = true;
				ws.data.stream?.reset(CLOSED_BY_CLIENT, "client closed");
				ws.data.drained?.();
			},
		},
	});
	const port = server.port ?? 0;
	cookie = `tr_entry_${port}`;
	const origin = `http://127.0.0.1:${port}`;
	return {
		origin,
		url: `${origin}/?${ENTRY_TOKEN_PARAM}=${token}`,
		port,
		stop: () => server.stop(true),
	};
}
