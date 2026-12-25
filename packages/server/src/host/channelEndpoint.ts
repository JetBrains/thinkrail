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
	type StreamBody,
	streamBody,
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
	encodeHostUpdateAnswer,
	type HostUpdateAnswer,
	SPEECH_PROTOCOL_VERSION,
	SPEECH_SOCKET_ROUTE,
	SPEECH_STREAM_KIND,
	sameRelease,
	UPDATE_STREAM_KIND,
	WIRE_STREAM_KIND,
	WS_MAX_FRAME_BYTES,
} from "@thinkrail/contracts";
import type { Principal } from "../access";
import { logger } from "../log";
import {
	devicePrincipal,
	deviceSeen,
	isCurrentPrincipal,
	type PeopleState,
	peopleState,
} from "../people";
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
/** How long a device of another release may take to ask for an update before its channel closes. */
const UPDATE_WINDOW_MS = 30_000;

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
	/** Runs this host's own update for `principal` and answers how it ended. */
	update(principal: Principal): Promise<HostUpdateAnswer>;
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

/** Runs a wire client over `stream`, as a `/ws` socket's client runs. */
export function openWireStream(
	stream: ChannelStream,
	data: ClientData,
	serving: ChannelServing,
): void {
	const client = new StreamClient(stream, data, serving.wire, serving.outboundLimitBytes);
	serving.wire.open(client);
	client.listen();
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
	await serving.prepareWire();
	openWireStream(stream, clientDataOf(url.searchParams, principal), serving);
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
	openSpeechStream(stream, principal, serving);
}

/** Runs a voice-input relay over `stream` for an admitted principal, as a `/speech` socket's runs. */
export function openSpeechStream(
	stream: ChannelStream,
	principal: Principal,
	serving: ChannelServing,
): void {
	const relay = createSpeechRelay({
		send: (message) => {
			writeStreamMessage(stream, message).catch(() => {});
		},
		close: () => stream.end(),
	});
	const connection: SideConnection = {
		principal,
		close: () => {
			stream.reset(FORBIDDEN, CHANNEL_REVOKED);
			finish();
		},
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

function requestOf(head: HttpRequestHead, body: StreamBody | null, signal: AbortSignal): Request {
	const headers = new Headers();
	for (const [name, value] of head.headers) {
		if (!DROPPED_REQUEST_HEADERS.has(name.toLowerCase())) headers.append(name, value);
	}
	const url = new URL(head.path, `http://${headers.get("host") ?? "channel.invalid"}`);
	return new Request(url, {
		method: head.method,
		headers,
		signal,
		...(body ? { body: body.body } : {}),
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
	const body =
		head.method === "GET" || head.method === "HEAD"
			? null
			: streamBody(stream, undefined, "discard");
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
	if (!(await sendResponse(stream, response, head.method, null))) aborted.abort();
	body?.fail();
}

/**
 * Writes `response` as the stream's answer; false when the stream failed meanwhile. A relay gets these
 * headers with it; null is a paired device, which never gets a cookie.
 */
export async function sendResponse(
	stream: ChannelStream,
	response: Response,
	method: string,
	relay: HttpHeaders | null,
): Promise<boolean> {
	const headers: HttpHeaders = [...(relay ?? [])];
	response.headers.forEach((value, name) => {
		if (relay || name !== "set-cookie") headers.push([name, value]);
	});
	try {
		await stream.write(encodeHttpResponseHead({ status: response.status, headers }));
		if (response.body && method !== "HEAD") {
			for await (const chunk of response.body) await stream.write(chunk);
		}
		stream.end();
		return true;
	} catch {
		stream.reset(TERMINATED, "response failed");
		return false;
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

/** A device of another release: its first stream may ask this host to update, and anything else closes the channel. */
function serveUpdateOnly(
	channel: SecureChannel,
	principal: Principal,
	serving: ChannelServing,
): void {
	const refuse = (): void => channel.close(CHANNEL_REFUSED_CODE, CHANNEL_VERSION_MISMATCH);
	let timer = setTimeout(refuse, UPDATE_WINDOW_MS);
	channel.onClose(() => clearTimeout(timer));
	let asked = false;
	channel.onStream((stream) => {
		if (asked || stream.kind !== UPDATE_STREAM_KIND) {
			refuse();
			return;
		}
		asked = true;
		clearTimeout(timer);
		void serving
			.update(principal)
			.then((answer) => writeStreamMessage(stream, encodeHostUpdateAnswer(answer)))
			.then(() => {
				stream.end();
				timer = setTimeout(refuse, UPDATE_WINDOW_MS);
			})
			.catch(refuse);
	});
}

/** Answers a `/channel` socket's handshake and serves its streams as the device it proves; never rejects. */
export async function serveChannel(
	transport: ChannelTransport,
	serving: ChannelServing,
	onAdmitted?: () => void,
): Promise<void> {
	let state: PeopleState;
	let keys: ChannelKeys;
	try {
		state = peopleState();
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
	const { principal, mismatch = false } = admitted;
	if (!principal) {
		channel.close();
		return;
	}
	try {
		serveDevice(channel, principal, mismatch, state, serving, onAdmitted);
	} catch (error) {
		log.warn("serving a channel failed", error);
		channel.close(TERMINATED, "internal error");
	}
}

function serveDevice(
	channel: SecureChannel,
	principal: Principal,
	mismatch: boolean,
	state: PeopleState,
	serving: ChannelServing,
	onAdmitted?: () => void,
): void {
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
	onAdmitted?.();
	if (mismatch) {
		serveUpdateOnly(channel, principal, serving);
		return;
	}
	if (principal.deviceId) deviceSeen(state, principal.deviceId);
	publishAccessChanged();
	channel.onStream((stream) => serveStream(stream, principal, serving));
}
