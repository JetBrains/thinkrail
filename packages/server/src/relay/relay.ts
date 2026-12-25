import { isIP } from "node:net";
import {
	acceptChannel,
	ChannelError,
	type ChannelKeys,
	type ChannelStream,
	decodeHttpResponseHead,
	encodeHttpRequestHead,
	HTTP_STREAM_KIND,
	type HttpHeaders,
	type HttpResponseHead,
	type SecureChannel,
	ServerSocketTransport,
	type StreamMessage,
	StreamMessageReader,
	streamBody,
	streamCloseCode,
	writeStreamMessage,
} from "@thinkrail/channel";
import {
	bytesToBase64Url,
	CHANNEL_ROUTE,
	RELAY_CLIENT_ROUTE,
	RELAY_LINK_ROUTE,
	WS_MAX_FRAME_BYTES,
} from "@thinkrail/contracts";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { logger } from "../log";
import { fingerprintOf, HostChannelKey, hostIdOf, loadIdentity } from "../people";
import { belongsToHost, cookiesForHost, credentialsOf } from "./cookies";
import {
	DEFAULT_RELAY_LIMITS,
	type Exchange,
	HandshakeGate,
	HostMeters,
	type RelayLimits,
} from "./limits";
import {
	CLIENT_ADMITTED,
	CLIENT_STREAM_KIND,
	decodeHello,
	encodeAssignment,
	IN_USE,
	RELAYED_FOR_HEADER,
	REPLACED_CLOSE_CODE,
	type RelayAssignment,
	SIGNED_IN_HEADER,
	UNPAIR_STREAM_KIND,
	UNPAIRED_CLOSE_CODE,
} from "./protocol";
import { KnownSessions } from "./sessions";
import {
	mintPairingToken,
	type PortRange,
	type RelayedHost,
	RelayHosts,
	redeemPairingToken,
} from "./store";

const log = logger("relay");

const HTTPS_PORT = 443;
const SEND_HIGH_WATER = 1024 * 1024;
const RECEIVE_LIMIT = 16 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 1024 * 1024 * 1024;
const NORMAL = 1000;
const PROTOCOL_ERROR = 1002;
const TRY_AGAIN = 1013;
const CANCELLED = 1011;
const MAX_CLOSE_REASON = 120;
const CUT_CLOSE_SECONDS = 1;
const NULL_BODY_STATUS: ReadonlySet<number> = new Set([101, 204, 205, 304]);

/** Hop-by-hop headers, never relayed; `upgrade` is kept on a request, where it marks a WebSocket. */
const HOP_BY_HOP: ReadonlySet<string> = new Set([
	"connection",
	"keep-alive",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"sec-websocket-key",
	"sec-websocket-version",
	"sec-websocket-extensions",
	RELAYED_FOR_HEADER,
	"x-forwarded-host",
	"x-forwarded-proto",
	"forwarded",
]);

/** One listener the relay serves on; the launcher's `listen` decides whether it is TLS. */
export interface RelayListener {
	readonly port: number;
	stop(closeActiveConnections?: boolean): void;
}

export interface RelayHandlers {
	fetch(
		req: Request,
		server: Server<RelaySocket>,
	): Promise<Response | undefined> | Response | undefined;
	readonly websocket: WebSocketHandler<RelaySocket>;
}

export type RelayListen = (port: number, handlers: RelayHandlers) => RelayListener;

export interface RelayOptions {
	/** `<dataDir>/relay/` in production. */
	readonly dir: string;
	/** The IP address or domain hosts and browsers reach the relay at. */
	readonly publicHost: string;
	/** The port of the link and client endpoints (443 in production). */
	readonly port: number;
	/** One port per paired host, for its browsers. */
	readonly hostPorts: PortRange;
	/** Whether `listen` serves TLS, so the URLs say `https` / `wss`. */
	readonly secure: boolean;
	readonly listen: RelayListen;
	readonly limits?: Partial<RelayLimits>;
	readonly now?: () => number;
	readonly handshakeTimeoutMs?: number;
}

export interface RelayedHostSummary {
	readonly hostId: string;
	readonly name: string;
	readonly browserUrl: string;
	readonly online: boolean;
}

export interface RunningRelay {
	/** `wss://<publicHost>[:port]#<relay key>`: what a host pairs with. */
	readonly url: string;
	readonly fingerprint: string;
	readonly port: number;
	mintPairingToken(): { readonly token: string; readonly expiresAt: number };
	hosts(): RelayedHostSummary[];
	stop(): void;
}

interface Pipe {
	fromSocket(message: string | Buffer): void;
	socketClosed(code: number): void;
	drained(): void;
}

/** What each relay socket is: a host's link, an installed client's channel, or a browser's socket. */
export type RelaySocket =
	| { readonly kind: "link"; readonly release: () => void; transport?: ServerSocketTransport }
	| {
			readonly kind: "client";
			readonly hostId: string;
			readonly address: string;
			readonly exchange: Exchange;
			pipe?: Pipe;
	  }
	| {
			readonly kind: "socket";
			readonly stream: ChannelStream;
			readonly exchange: Exchange;
			readonly first: Uint8Array;
			readonly handOver: () => void;
			/** How the stream ended before the socket opened. */
			early?: number;
			pipe?: Pipe;
	  };

interface Linked {
	readonly channel: SecureChannel;
	readonly host: RelayedHost;
}

const text = (body: string, status: number): Response =>
	new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
const offline = (): Response => text("This host is not connected to the relay.", 502);
const busy = (): Response => text("This host is busy on the relay; try again shortly.", 503);

function socketCloseCode(code: number): number {
	const reserved = code === 1004 || code === 1005 || code === 1006 || code === 1015;
	return code >= 1000 && code <= 4999 && !reserved ? code : CANCELLED;
}

function urlHost(publicHost: string): string {
	return isIP(publicHost) === 6 ? `[${publicHost}]` : publicHost;
}

function isUpgrade(req: Request): boolean {
	return req.headers.get("upgrade")?.toLowerCase() === "websocket";
}

function relayedHeaders(headers: Headers, address: string, cookies: string): HttpHeaders {
	const out: HttpHeaders = [];
	headers.forEach((value, name) => {
		if (!HOP_BY_HOP.has(name) && name !== "cookie") out.push([name, value]);
	});
	if (cookies !== "") out.push(["cookie", cookies]);
	out.push([RELAYED_FOR_HEADER, address]);
	return out;
}

function responseHeaders(head: HttpResponseHead, port: number): Headers {
	const out = new Headers();
	for (const [name, value] of head.headers) {
		const lower = name.toLowerCase();
		if (HOP_BY_HOP.has(lower) || lower === SIGNED_IN_HEADER) continue;
		if (lower === "set-cookie" && !belongsToHost(value, port)) continue;
		out.append(name, value);
	}
	return out;
}

/** Waits for the response head; `handOver` lets the stream's next data reach whoever reads the rest. */
function responseHead(
	stream: ChannelStream,
): Promise<{ head: HttpResponseHead; rest: Uint8Array; handOver: () => void } | null> {
	return new Promise((resolve) => {
		let received = new Uint8Array(0);
		let answered = false;
		const answer = (
			value: { head: HttpResponseHead; rest: Uint8Array; handOver: () => void } | null,
		) => {
			if (answered) return;
			answered = true;
			resolve(value);
		};
		stream.onData((chunk) => {
			if (answered) return;
			const joined = new Uint8Array(received.length + chunk.length);
			joined.set(received);
			joined.set(chunk, received.length);
			received = joined;
			let decoded: ReturnType<typeof decodeHttpResponseHead>;
			try {
				decoded = decodeHttpResponseHead(received);
			} catch {
				stream.reset(PROTOCOL_ERROR, "malformed response head");
				answer(null);
				return;
			}
			if (!decoded) return;
			const { head, body } = decoded;
			return new Promise<void>((handOver) => answer({ head, rest: body, handOver }));
		});
		stream.onEnd(() => answer(null));
		stream.onReset(() => answer(null));
	});
}

/** Streams a request body to the host, or calls `cancel` when it cannot; the returned call resets the stream if any of it is still unsent. */
function sendBody(
	stream: ChannelStream,
	body: ReadableStream<Uint8Array> | null,
	exchange: Exchange,
	cancel: (code: number, reason: string) => void,
): () => void {
	let sent = false;
	void (async () => {
		if (body) {
			for await (const chunk of body) {
				if (!exchange.count(chunk.length)) {
					cancel(TRY_AGAIN, "relay limit");
					return;
				}
				await stream.write(chunk);
			}
		}
		sent = true;
		stream.end();
	})().catch(() => cancel(CANCELLED, "request body failed"));
	return () => {
		if (!sent) stream.reset(CANCELLED, "answered without the rest of the body");
	};
}

/** The response body as read from the stream, counted against the host's minute; `answered` runs at its end, `cut` when it breaks off before. */
function meteredBody(
	body: ReadableStream<Uint8Array>,
	exchange: Exchange,
	answered: () => void,
	cut: () => void,
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					answered();
					exchange.close();
					controller.close();
					return;
				}
				if (!exchange.count(value.length)) {
					exchange.close();
					cut();
					await reader.cancel();
					controller.error(new Error("relay limit"));
					return;
				}
				controller.enqueue(value);
			} catch (error) {
				exchange.close();
				cut();
				controller.error(error);
			}
		},
		cancel(reason) {
			exchange.close();
			return reader.cancel(reason);
		},
	});
}

/** Pipes a socket and a stream both ways: a `client` stream as `streamTransport` frames it, a browser `socket` as is. */
function pipe(
	ws: ServerWebSocket<RelaySocket>,
	stream: ChannelStream,
	mode: "client" | "socket",
	exchange: Exchange,
): Pipe & {
	read(message: StreamMessage): Promise<void>;
	refuse(code: number, reason: string): void;
} {
	let closed = false;
	let drained: (() => void) | undefined;
	const finish = (): void => {
		closed = true;
		exchange.close();
		drained?.();
	};
	const closeSocket = (code: number, reason = ""): void => {
		if (closed) return;
		finish();
		ws.close(socketCloseCode(code), reason.slice(0, MAX_CLOSE_REASON));
	};
	const refuse = (code: number, reason: string): void => {
		closeSocket(code, reason);
		stream.reset(code, reason);
	};
	stream.onEnd(() => {
		closeSocket(NORMAL);
		stream.end();
	});
	stream.onReset((code, reason) => closeSocket(code, reason));
	return {
		refuse,
		async read(message) {
			if (closed) return;
			if (mode === "client" && message === CLIENT_ADMITTED) {
				exchange.signIn();
				return;
			}
			if (mode === "client" && typeof message === "string") {
				closeSocket(streamCloseCode(message) ?? NORMAL);
				stream.end();
				return;
			}
			if (!exchange.count(Buffer.byteLength(message))) {
				refuse(TRY_AGAIN, "relay limit");
				return;
			}
			ws.send(message);
			while (!closed && ws.getBufferedAmount() > SEND_HIGH_WATER) {
				await new Promise<void>((resolve) => {
					drained = resolve;
				});
			}
		},
		fromSocket(message) {
			if (closed) return;
			const payload: StreamMessage =
				typeof message === "string" && mode === "socket"
					? message
					: typeof message === "string"
						? new TextEncoder().encode(message)
						: new Uint8Array(message);
			if (!exchange.count(Buffer.byteLength(payload)) || stream.bufferedAmount > RECEIVE_LIMIT) {
				refuse(TRY_AGAIN, "relay limit");
				return;
			}
			writeStreamMessage(stream, payload).catch(() => {});
		},
		socketClosed(code) {
			if (closed) return;
			finish();
			if (mode === "client") {
				writeStreamMessage(stream, String(socketCloseCode(code))).catch(() => {});
				stream.end();
			} else stream.reset(NORMAL, "client closed");
		},
		drained() {
			drained?.();
			drained = undefined;
		},
	};
}

/** Feeds a stream's messages to `piped`; a malformed one ends the socket and the stream. */
function readMessages(piped: ReturnType<typeof pipe>): (chunk: Uint8Array) => Promise<void> {
	const reader = new StreamMessageReader(MAX_MESSAGE_BYTES);
	return async (chunk) => {
		let messages: StreamMessage[];
		try {
			messages = reader.push(chunk);
		} catch {
			piped.refuse(PROTOCOL_ERROR, "malformed message");
			return;
		}
		for (const message of messages) await piped.read(message);
	};
}

/** Serves a relay: hosts' persistent links, installed clients' channels and each host's browser port. */
export async function startRelay(options: RelayOptions): Promise<RunningRelay> {
	const now = options.now ?? Date.now;
	const limits = { ...DEFAULT_RELAY_LIMITS, ...options.limits };
	const identity = loadIdentity(options.dir);
	const keys: ChannelKeys = await new HostChannelKey(options.dir, identity).keys();
	const hosts = new RelayHosts(options.dir, options.hostPorts, [options.port], now);
	const gate = new HandshakeGate(limits, now);
	const meters = new HostMeters(limits, now);
	const sessions = new KnownSessions();
	const links = new Map<string, Linked>();
	const hostListeners = new Map<string, RelayListener>();
	const host = urlHost(options.publicHost);
	let port = options.port;

	const browserUrl = (relayed: RelayedHost): string =>
		`${options.secure ? "https" : "http"}://${host}:${relayed.port}`;
	const origin = (): string => {
		const scheme = options.secure ? "wss" : "ws";
		return port === HTTPS_PORT && options.secure
			? `${scheme}://${host}`
			: `${scheme}://${host}:${port}`;
	};
	const assignmentOf = (relayed: RelayedHost): RelayAssignment => ({
		hostId: relayed.hostId,
		browserUrl: browserUrl(relayed),
		clientUrl: `${origin()}${RELAY_CLIENT_ROUTE}${relayed.hostId}`,
	});

	const upgradeClient = (
		req: Request,
		srv: Server<RelaySocket>,
		hostId: string,
		address: string,
	): Response | undefined => {
		const release = gate.enter(address);
		if (!release) return text("Too many connections; try again in a minute.", 429);
		release();
		if (!hosts.byId(hostId)) return text("No such host on this relay.", 404);
		if (!links.has(hostId)) return offline();
		const exchange = meters.open(hostId, address, false);
		if (!exchange) return busy();
		if (srv.upgrade(req, { data: { kind: "client", hostId, address, exchange } })) {
			return undefined;
		}
		exchange.close();
		return text("ws upgrade failed", 400);
	};

	const forwardHttp = async (
		relayed: RelayedHost,
		req: Request,
		srv: Server<RelaySocket>,
		address: string,
	): Promise<Response | undefined> => {
		const url = new URL(req.url);
		const upgrade = isUpgrade(req);
		if (upgrade && url.pathname === CHANNEL_ROUTE) {
			return upgradeClient(req, srv, relayed.hostId, address);
		}
		const linked = links.get(relayed.hostId);
		if (!linked) return offline();
		const cookies = cookiesForHost(req.headers.get("cookie") ?? "", relayed.port);
		const credentials = credentialsOf(cookies);
		const exchange = meters.open(
			relayed.hostId,
			address,
			sessions.has(relayed.hostId, credentials),
		);
		if (!exchange) return busy();
		let stream: ChannelStream;
		try {
			stream = linked.channel.openStream(
				HTTP_STREAM_KIND,
				encodeHttpRequestHead({
					method: req.method,
					path: `${url.pathname}${url.search}`,
					headers: relayedHeaders(req.headers, address, cookies),
				}),
			);
		} catch {
			exchange.close();
			return offline();
		}
		const cancelled = Promise.withResolvers<Response>();
		const cancel = (code: number, reason: string): void => {
			stream.reset(code, reason);
			cancelled.resolve(code === TRY_AGAIN ? busy() : offline());
		};
		let stopBody = (): void => {};
		if (!upgrade) {
			req.signal.addEventListener("abort", () => cancel(CANCELLED, "request aborted"), {
				once: true,
			});
			stopBody = sendBody(stream, req.body, exchange, cancel);
		}
		const answer = await Promise.race([cancelled.promise, responseHead(stream)]);
		if (!answer || answer instanceof Response) {
			stopBody();
			exchange.close();
			return answer ?? offline();
		}
		const { head, rest, handOver } = answer;
		const signedIn = head.headers.some(([name]) => name === SIGNED_IN_HEADER);
		sessions.answered(relayed.hostId, credentials, signedIn);
		if (signedIn) exchange.signIn();
		if (upgrade && head.status === 101) {
			const data: RelaySocket = { kind: "socket", stream, exchange, first: rest, handOver };
			stream.onEnd(() => {
				data.early ??= NORMAL;
			});
			stream.onReset((code) => {
				data.early ??= code;
			});
			if (srv.upgrade(req, { data })) return undefined;
			stream.reset(CANCELLED, "upgrade failed");
			exchange.close();
			handOver();
			return text("ws upgrade failed", 400);
		}
		if (upgrade) stream.end();
		const headers = responseHeaders(head, relayed.port);
		if (req.method === "HEAD" || NULL_BODY_STATUS.has(head.status)) {
			stream.onData(() => {});
			handOver();
			stopBody();
			exchange.close();
			return new Response(null, { status: head.status, headers });
		}
		const body = streamBody(stream, rest);
		stream.onReset(() => body.fail());
		void cancelled.promise.then(() => body.fail());
		handOver();
		const cut = (): void => srv.timeout(req, CUT_CLOSE_SECONDS);
		return new Response(meteredBody(body.body, exchange, stopBody, cut), {
			status: head.status,
			headers,
		});
	};

	const accept = async (transport: ServerSocketTransport, release: () => void): Promise<void> => {
		let admitted: RelayedHost | undefined;
		let standby = false;
		let channel: SecureChannel;
		try {
			channel = await acceptChannel({
				transport,
				keys,
				...(options.handshakeTimeoutMs ? { timeoutMs: options.handshakeTimeoutMs } : {}),
				admit: async (peer) => {
					const publicKey = bytesToBase64Url(peer.signingPublicKey);
					const hello = decodeHello(peer.payload);
					standby = hello?.standby === true;
					let relayed = hosts.byKey(publicKey);
					if (relayed && standby && links.has(relayed.hostId)) {
						return { ok: false, reason: IN_USE };
					}
					if (!relayed) {
						if (!hello?.token || !redeemPairingToken(options.dir, hello.token, now)) {
							return { ok: false, reason: "unpaired" };
						}
						try {
							relayed = hosts.pair(publicKey, hello.name, serveHost);
						} catch (error) {
							stopServing(hostIdOf(publicKey));
							log.warn("could not pair a host", error);
							return { ok: false, reason: "full" };
						}
						log.info(`paired host ${relayed.name} (${fingerprintOf(publicKey)})`);
					} else if (!serveHost(relayed)) throw new Error("the host's port is not free");
					admitted = relayed;
					return { ok: true, payload: encodeAssignment(assignmentOf(relayed)) };
				},
			});
		} catch (error) {
			log.debug(
				`host link handshake failed (${error instanceof ChannelError ? error.code : "error"})`,
			);
			return;
		} finally {
			release();
		}
		if (!admitted) {
			channel.close();
			return;
		}
		if (standby && links.has(admitted.hostId)) {
			channel.close(REPLACED_CLOSE_CODE, "replaced");
			return;
		}
		const linked: Linked = { channel, host: admitted };
		const previous = links.get(admitted.hostId);
		links.set(admitted.hostId, linked);
		previous?.channel.close(REPLACED_CLOSE_CODE, "replaced");
		channel.onStream((stream) => {
			if (stream.kind !== UNPAIR_STREAM_KIND) {
				stream.reset(PROTOCOL_ERROR, "unexpected stream");
				return;
			}
			try {
				unpair(linked);
			} catch (error) {
				log.warn(`could not unpair host ${linked.host.name}`, error);
				stream.reset(CANCELLED, "unpair failed");
			}
		});
		channel.onClose(() => {
			if (links.get(linked.host.hostId) === linked) links.delete(linked.host.hostId);
		});
	};

	const websocket: WebSocketHandler<RelaySocket> = {
		maxPayloadLength: WS_MAX_FRAME_BYTES,
		open(ws) {
			const { data } = ws;
			if (data.kind === "link") {
				data.transport = new ServerSocketTransport(ws);
				void accept(data.transport, data.release);
				return;
			}
			if (data.kind === "client") {
				const linked = links.get(data.hostId);
				if (!linked) {
					data.exchange.close();
					ws.close(TRY_AGAIN, "host offline");
					return;
				}
				const stream = linked.channel.openStream(
					CLIENT_STREAM_KIND,
					encodeHttpRequestHead({
						method: "GET",
						path: CHANNEL_ROUTE,
						headers: [[RELAYED_FOR_HEADER, data.address]],
					}),
				);
				const piped = pipe(ws, stream, "client", data.exchange);
				data.pipe = piped;
				stream.onData(readMessages(piped));
				return;
			}
			if (data.early !== undefined) {
				data.exchange.close();
				data.stream.end();
				data.handOver();
				ws.close(socketCloseCode(data.early));
				return;
			}
			const piped = pipe(ws, data.stream, "socket", data.exchange);
			data.pipe = piped;
			const read = readMessages(piped);
			void read(data.first).then(() => {
				data.stream.onData(read);
				data.handOver();
			});
		},
		message(ws, message) {
			const { data } = ws;
			if (data.kind === "link") data.transport?.received(message);
			else data.pipe?.fromSocket(message);
		},
		drain(ws) {
			if (ws.data.kind !== "link") ws.data.pipe?.drained();
		},
		close(ws, code) {
			const { data } = ws;
			if (data.kind === "link") data.transport?.closed(code);
			else data.pipe?.socketClosed(code);
		},
	};

	const unpair = ({ channel, host: relayed }: Linked): void => {
		hosts.unpair(relayed.hostId);
		stopServing(relayed.hostId);
		links.delete(relayed.hostId);
		log.info(`unpaired host ${relayed.name} (${fingerprintOf(relayed.publicKey)}) at its request`);
		channel.close(UNPAIRED_CLOSE_CODE, "unpaired");
	};

	const addressOf = (req: Request, srv: Server<RelaySocket>): string =>
		srv.requestIP(req)?.address ?? "unknown";

	const stopServing = (hostId: string): void => {
		hostListeners.get(hostId)?.stop(true);
		hostListeners.delete(hostId);
	};

	/** Whether the host's port is served, now or already. */
	const serveHost = (relayed: RelayedHost): boolean => {
		if (hostListeners.has(relayed.hostId)) return true;
		try {
			hostListeners.set(
				relayed.hostId,
				options.listen(relayed.port, {
					fetch: (req, srv) => forwardHttp(relayed, req, srv, addressOf(req, srv)),
					websocket,
				}),
			);
		} catch (error) {
			log.warn(`could not listen on port ${relayed.port} for host ${relayed.name}`, error);
			return false;
		}
		return true;
	};

	const main = options.listen(options.port, {
		fetch(req, srv) {
			const url = new URL(req.url);
			if (url.pathname === "/health") return new Response("ok");
			const address = addressOf(req, srv);
			if (url.pathname === RELAY_LINK_ROUTE) {
				const release = gate.enter(address);
				if (!release) return text("Too many handshakes; try again in a minute.", 429);
				if (srv.upgrade(req, { data: { kind: "link", release } })) return undefined;
				release();
				return text("ws upgrade failed", 400);
			}
			if (url.pathname.startsWith(RELAY_CLIENT_ROUTE) && isUpgrade(req)) {
				return upgradeClient(req, srv, url.pathname.slice(RELAY_CLIENT_ROUTE.length), address);
			}
			return text("not found", 404);
		},
		websocket,
	});
	port = main.port;
	for (const relayed of hosts.all()) serveHost(relayed);

	return {
		get url() {
			return `${origin()}#${identity.publicKey}`;
		},
		fingerprint: identity.fingerprint,
		get port() {
			return port;
		},
		mintPairingToken: () => mintPairingToken(options.dir, now),
		hosts: () =>
			hosts.all().map((relayed) => ({
				hostId: relayed.hostId,
				name: relayed.name,
				browserUrl: browserUrl(relayed),
				online: links.has(relayed.hostId),
			})),
		stop() {
			for (const { channel } of links.values()) channel.close();
			links.clear();
			for (const listener of hostListeners.values()) listener.stop(true);
			hostListeners.clear();
			main.stop(true);
		},
	};
}
