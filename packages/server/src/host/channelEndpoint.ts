import {
	acceptChannel,
	ChannelError,
	type ChannelKeys,
	type ChannelStream,
	type ChannelTransport,
	decodeHttpRequestHead,
	encodeHttpResponseHead,
	HTTP_STREAM_KIND,
	type HttpHeaders,
	type HttpRequestHead,
	readStreamMessages,
	type SecureChannel,
	writeStreamMessage,
} from "@thinkrail/channel";
import {
	bytesToBase64Url,
	CHANNEL_REFUSED_CODE,
	CHANNEL_REVOKED,
	CHANNEL_VERSION_MISMATCH,
	type ChannelRelease,
	decodeChannelRelease,
	encodeChannelAdmission,
	SPEECH_PROTOCOL_VERSION,
	SPEECH_SOCKET_ROUTE,
	SPEECH_STREAM_KIND,
	sameRelease,
	WIRE_STREAM_KIND,
	WS_MAX_FRAME_BYTES,
} from "@thinkrail/contracts";
import type { ServerWebSocket } from "bun";
import type { Principal } from "../access";
import { logger } from "../log";
import { devicePrincipal, deviceSeen, isCurrentPrincipal, peopleState } from "../people";
import { createSpeechRelay } from "../speech";
import { refusedRoute } from "./accessGate";
import { publishAccessChanged } from "./accessWire";
import {
	type ClientData,
	type ClientLifecycle,
	clientDataOf,
	clientProtocolVersion,
	type HostClient,
	type SideConnection,
} from "./clientRegistry";

const log = logger("host");

/** Only a stream's query is read; its origin is a placeholder. */
const STREAM_ORIGIN = "http://channel.invalid";
const PROTOCOL_ERROR = 1002;
const POLICY_VIOLATION = 1008;
const FORBIDDEN = 4403;
const TERMINATED = 1011;
const REQUEST_BODY_HIGH_WATER = 256 * 1024;

/** Request headers a channel never passes on: credentials (the channel is the principal) and hop-by-hop. */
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

/** What the host lends the channel endpoint: the one client lifecycle and the one request handler. */
export interface ChannelServing {
	readonly release: ChannelRelease;
	readonly outboundLimitBytes: number;
	readonly wire: ClientLifecycle;
	/** Revocation closes what is in here. */
	readonly connections: Set<SideConnection>;
	/** Awaited before a wire client opens, as the `/ws` upgrade awaits it. */
	prepareWire(): Promise<void>;
	handle(request: Request, principal: Principal, address: string): Promise<Response>;
}

/** A `/channel` socket as the channel's transport; the Bun handlers feed it. */
export class SocketTransport implements ChannelTransport {
	readonly #ws: ServerWebSocket<unknown>;
	readonly #inbox: Uint8Array[] = [];
	#onMessage: ((bytes: Uint8Array) => void) | undefined;
	#onClose: ((code: number) => void) | undefined;
	#closedWith: number | undefined;

	constructor(ws: ServerWebSocket<unknown>) {
		this.#ws = ws;
	}

	send(bytes: Uint8Array<ArrayBuffer>): void {
		if (this.#ws.send(bytes) === 0 && this.#ws.readyState === WebSocket.OPEN) this.#ws.terminate();
	}

	close(code?: number): void {
		this.#ws.close(code);
	}

	onMessage(cb: (bytes: Uint8Array) => void): void {
		this.#onMessage = cb;
		for (const bytes of this.#inbox.splice(0)) cb(bytes);
	}

	onClose(cb: (code: number) => void): void {
		this.#onClose = cb;
		if (this.#closedWith !== undefined) cb(this.#closedWith);
	}

	bufferedAmount(): number {
		return this.#ws.getBufferedAmount();
	}

	received(message: string | Uint8Array): void {
		if (typeof message === "string") {
			this.#ws.close(4400);
			return;
		}
		if (this.#onMessage) this.#onMessage(message);
		else this.#inbox.push(message);
	}

	closed(code: number): void {
		if (this.#closedWith !== undefined) return;
		this.#closedWith = code;
		this.#onClose?.(code);
	}
}

/** A wire client carried by a channel stream; its messages are length-prefixed frames. */
class StreamClient implements HostClient {
	readonly data: ClientData;
	readonly #stream: ChannelStream;
	readonly #lifecycle: ClientLifecycle;
	readonly #limitBytes: number;
	readonly #channels = new Set<string>();
	#open = true;
	#backpressured = false;

	constructor(
		stream: ChannelStream,
		data: ClientData,
		lifecycle: ClientLifecycle,
		limitBytes: number,
	) {
		this.#stream = stream;
		this.data = data;
		this.#lifecycle = lifecycle;
		this.#limitBytes = limitBytes;
	}

	/** Once open: the peer's end or reset closes the client, and each message is one wire frame. */
	listen(): void {
		this.#stream.onEnd(() => this.close());
		this.#stream.onReset(() => this.#ended());
		const decoder = new TextDecoder();
		readStreamMessages(this.#stream, WS_MAX_FRAME_BYTES, (message) => {
			if (!this.#open) return;
			void this.#lifecycle.message(
				this,
				typeof message === "string" ? message : decoder.decode(message),
			);
		});
	}

	get readyState(): number {
		return this.#open ? WebSocket.OPEN : WebSocket.CLOSED;
	}

	/** As a socket's send: 0 dropped (closed, or past the limit before sending), -1 queued behind backpressure. */
	send(frame: string): number {
		if (!this.#open || this.#stream.bufferedAmount >= this.#limitBytes) return 0;
		writeStreamMessage(this.#stream, frame).then(
			() => this.#progressed(),
			() => {},
		);
		if (this.#stream.bufferedAmount === 0) return Math.max(1, frame.length);
		this.#backpressured = true;
		return -1;
	}

	getBufferedAmount(): number {
		return this.#stream.bufferedAmount;
	}

	close(): void {
		if (!this.#open) return;
		this.#stream.end();
		this.#ended();
	}

	terminate(): void {
		this.#stream.reset(TERMINATED, "terminated");
		this.#ended();
	}

	subscribe(channel: string): void {
		this.#channels.add(channel);
	}

	isSubscribed(channel: string): boolean {
		return this.#channels.has(channel);
	}

	#progressed(): void {
		if (!this.#open || !this.#backpressured || this.#stream.bufferedAmount > 0) return;
		this.#backpressured = false;
		this.#lifecycle.drain(this);
	}

	#ended(): void {
		if (!this.#open) return;
		this.#open = false;
		this.#lifecycle.close(this);
	}
}

function streamUrl(stream: ChannelStream): URL | null {
	try {
		return new URL(decodeHttpRequestHead(stream.header).path, STREAM_ORIGIN);
	} catch {
		return null;
	}
}

async function serveWire(
	stream: ChannelStream,
	principal: Principal,
	serving: ChannelServing,
): Promise<void> {
	const url = streamUrl(stream);
	if (!url) {
		stream.reset(PROTOCOL_ERROR, "malformed stream head");
		return;
	}
	const client = new StreamClient(
		stream,
		clientDataOf(url.searchParams, principal),
		serving.wire,
		serving.outboundLimitBytes,
	);
	await serving.prepareWire();
	serving.wire.open(client);
	client.listen();
}

function serveSpeech(stream: ChannelStream, principal: Principal, serving: ChannelServing): void {
	const url = streamUrl(stream);
	if (!url) {
		stream.reset(PROTOCOL_ERROR, "malformed stream head");
		return;
	}
	if (clientProtocolVersion(url.searchParams.get("protocol")) < SPEECH_PROTOCOL_VERSION) {
		stream.reset(POLICY_VIOLATION, "speech needs a newer client");
		return;
	}
	if (refusedRoute(principal, new URL(SPEECH_SOCKET_ROUTE, STREAM_ORIGIN), "GET")) {
		stream.reset(FORBIDDEN, "forbidden");
		return;
	}
	const relay = createSpeechRelay({
		send: (message) => {
			writeStreamMessage(stream, message).catch(() => {});
		},
		close: () => stream.end(),
	});
	const connection: SideConnection = {
		principal,
		close: () => stream.reset(FORBIDDEN, CHANNEL_REVOKED),
	};
	serving.connections.add(connection);
	let finished = false;
	const finish = (): void => {
		if (finished) return;
		finished = true;
		relay.close();
		serving.connections.delete(connection);
		stream.end();
	};
	stream.onEnd(finish);
	stream.onReset(finish);
	readStreamMessages(stream, WS_MAX_FRAME_BYTES, (message) => relay.message(message));
}

interface RequestBody {
	readonly stream: ReadableStream<Uint8Array>;
	fail(): void;
}

/** The request's DATA as a body stream that credits the channel only as the handler reads. */
function requestBody(stream: ChannelStream): RequestBody {
	let wake: (() => void) | undefined;
	let failed = false;
	let fail: () => void = () => {};
	const body = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				fail = () => {
					failed = true;
					try {
						controller.error(new Error("the request stream was reset"));
					} catch {}
					wake?.();
				};
				stream.onData(async (chunk) => {
					if (failed) return;
					controller.enqueue(chunk);
					if ((controller.desiredSize ?? 0) > 0) return;
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
				});
				stream.onEnd(() => {
					if (!failed) controller.close();
				});
			},
			pull() {
				wake?.();
				wake = undefined;
			},
			cancel() {
				failed = true;
				stream.reset(TERMINATED, "request body cancelled");
				wake?.();
			},
		},
		{ highWaterMark: REQUEST_BODY_HIGH_WATER, size: (chunk) => chunk?.byteLength ?? 0 },
	);
	return { stream: body, fail: () => fail() };
}

function requestOf(head: HttpRequestHead, body: RequestBody | null, signal: AbortSignal): Request {
	const headers = new Headers();
	for (const [name, value] of head.headers) {
		if (!DROPPED_REQUEST_HEADERS.has(name.toLowerCase())) headers.append(name, value);
	}
	const url = new URL(head.path, `http://${headers.get("host") ?? "channel.invalid"}`);
	return new Request(url, {
		method: head.method,
		headers,
		signal,
		...(body ? { body: body.stream } : {}),
	});
}

async function serveHttp(
	stream: ChannelStream,
	principal: Principal,
	serving: ChannelServing,
): Promise<void> {
	let head: HttpRequestHead;
	try {
		head = decodeHttpRequestHead(stream.header);
	} catch {
		stream.reset(PROTOCOL_ERROR, "malformed request head");
		return;
	}
	const aborted = new AbortController();
	const body = head.method === "GET" || head.method === "HEAD" ? null : requestBody(stream);
	if (!body) stream.onData(() => {});
	stream.onReset(() => {
		aborted.abort();
		body?.fail();
	});
	let request: Request;
	try {
		request = requestOf(head, body, aborted.signal);
	} catch {
		stream.reset(PROTOCOL_ERROR, "malformed request head");
		return;
	}
	let response: Response;
	try {
		response = await serving.handle(request, principal, `channel:${principal.deviceId ?? ""}`);
	} catch (error) {
		log.warn("a request over a channel failed", error);
		response = new Response("internal error", { status: 500 });
	}
	const headers: HttpHeaders = [];
	response.headers.forEach((value, name) => {
		if (name !== "set-cookie") headers.push([name, value]);
	});
	try {
		await stream.write(encodeHttpResponseHead({ status: response.status, headers }));
		if (response.body && head.method !== "HEAD") {
			for await (const chunk of response.body) await stream.write(chunk);
		}
		stream.end();
	} catch {
		aborted.abort();
	}
}

function serveStream(stream: ChannelStream, principal: Principal, serving: ChannelServing): void {
	switch (stream.kind) {
		case WIRE_STREAM_KIND:
			void serveWire(stream, principal, serving);
			return;
		case SPEECH_STREAM_KIND:
			serveSpeech(stream, principal, serving);
			return;
		case HTTP_STREAM_KIND:
			void serveHttp(stream, principal, serving);
			return;
		default:
			stream.reset(PROTOCOL_ERROR, "unknown stream kind");
	}
}

/**
 * Runs the responder's handshake on a `/channel` socket and serves its streams as the device it proves.
 * An unknown device is refused; a device of another release is told so inside the channel and closed.
 */
export async function serveChannel(
	transport: ChannelTransport,
	serving: ChannelServing,
): Promise<void> {
	const state = peopleState();
	let keys: ChannelKeys;
	try {
		keys = await state.channelKey.keys();
	} catch (error) {
		log.warn("the host channel key is unavailable", error);
		transport.close(TERMINATED);
		return;
	}
	const admitted: { principal?: Principal; mismatch?: boolean } = {};
	let channel: SecureChannel;
	try {
		channel = await acceptChannel({
			transport,
			keys,
			admit: async (peer) => {
				const principal = devicePrincipal(state, bytesToBase64Url(peer.signingPublicKey));
				if (!principal) return { ok: false, reason: "unknown-device" };
				const release = decodeChannelRelease(peer.payload);
				const mismatch = release === null || !sameRelease(release, serving.release);
				admitted.principal = principal;
				admitted.mismatch = mismatch;
				return {
					ok: true,
					payload: encodeChannelAdmission(
						mismatch
							? { release: serving.release, refused: CHANNEL_VERSION_MISMATCH }
							: { release: serving.release },
					),
				};
			},
		});
	} catch (error) {
		log.debug(`channel handshake failed (${error instanceof ChannelError ? error.code : "error"})`);
		return;
	}
	const { principal } = admitted;
	if (!principal) {
		channel.close();
		return;
	}
	if (admitted.mismatch) {
		channel.close(CHANNEL_REFUSED_CODE, CHANNEL_VERSION_MISMATCH);
		return;
	}
	if (!isCurrentPrincipal(state, principal)) {
		channel.close(CHANNEL_REFUSED_CODE, CHANNEL_REVOKED);
		return;
	}
	const served: SideConnection = {
		principal,
		close: () => channel.close(CHANNEL_REFUSED_CODE, CHANNEL_REVOKED),
	};
	serving.connections.add(served);
	channel.onClose(() => serving.connections.delete(served));
	if (principal.deviceId) deviceSeen(state, principal.deviceId);
	publishAccessChanged();
	channel.onStream((stream) => serveStream(stream, principal, serving));
}
