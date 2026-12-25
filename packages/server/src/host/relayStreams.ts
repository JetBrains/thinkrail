import {
	type ChannelStream,
	decodeHttpRequestHead,
	encodeHttpResponseHead,
	HTTP_STREAM_KIND,
	type HttpHeaders,
	type HttpRequestHead,
	type StreamBody,
	streamBody,
	streamTransport,
	writeStreamMessage,
} from "@thinkrail/channel";
import { accessCookieNames } from "@thinkrail/contracts";
import { logger } from "../log";
import {
	CLIENT_ADMITTED,
	CLIENT_STREAM_KIND,
	RELAYED_FOR_HEADER,
	type RelayAssignment,
	SIGNED_IN_HEADER,
} from "../relay";
import type { AccessCookieNames } from "./accessAuth";
import {
	type ChannelServing,
	openSpeechStream,
	openWireStream,
	sendResponse,
	serveChannel,
} from "./channelEndpoint";
import type { Incoming, SocketData } from "./incoming";
import type { RequestGuard } from "./requestGuard";

const log = logger("host");
const PROTOCOL_ERROR = 1002;
const TRY_AGAIN = 1013;
const SIGNED_IN: HttpHeaders = [[SIGNED_IN_HEADER, "1"]];
const HOP_BY_HOP: ReadonlySet<string> = new Set([
	"connection",
	"keep-alive",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
]);

/** What the host lends the streams its relay opens: its request pipeline and its channel endpoint. */
export interface RelayedServing {
	readonly channel: ChannelServing;
	/** The request guard for requests through `assignment`, which also admits the relay's host name. */
	guard(assignment: RelayAssignment): RequestGuard;
	/** Counts one channel handshake from `address`; false past the host's limit. */
	admitChannel(address: string): boolean;
	/** Whether the request proves a live sign-in, which the relay counts it by. */
	signedIn(req: Request, url: URL, cookies: AccessCookieNames): boolean;
	route(incoming: Incoming): Promise<Response | undefined>;
}

function relayedFor(head: HttpRequestHead): string {
	const entry = head.headers.find(([name]) => name.toLowerCase() === RELAYED_FOR_HEADER);
	return entry?.[1] ?? "relay";
}

function attachUpgrade(stream: ChannelStream, data: SocketData, serving: ChannelServing): void {
	const headers = data.route === "channel" ? [] : SIGNED_IN;
	stream.write(encodeHttpResponseHead({ status: 101, headers })).catch(() => {});
	if (data.route === "wire") openWireStream(stream, data.client, serving);
	else if (data.route === "speech") openSpeechStream(stream, data.principal, serving);
	else void serveChannel(streamTransport(stream), serving);
}

async function serveRequest(
	stream: ChannelStream,
	assignment: RelayAssignment,
	serving: RelayedServing,
): Promise<void> {
	let head: HttpRequestHead;
	try {
		head = decodeHttpRequestHead(stream.header);
	} catch {
		stream.reset(PROTOCOL_ERROR, "malformed request head");
		return;
	}
	const browser = new URL(assignment.browserUrl);
	const headers = new Headers();
	for (const [name, value] of head.headers) {
		const lower = name.toLowerCase();
		if (!HOP_BY_HOP.has(lower) && lower !== RELAYED_FOR_HEADER) headers.append(name, value);
	}
	const upgrade = headers.get("upgrade")?.toLowerCase() === "websocket";
	const aborted = new AbortController();
	let body: StreamBody | null = null;
	if (!upgrade) {
		body =
			head.method === "GET" || head.method === "HEAD"
				? null
				: streamBody(stream, undefined, "discard");
		if (!body) stream.onData(() => {});
		stream.onReset(() => {
			aborted.abort();
			body?.fail();
		});
	}
	let req: Request;
	let url: URL;
	try {
		url = new URL(head.path, `${browser.protocol}//${headers.get("host") ?? browser.host}`);
		req = new Request(url, {
			method: head.method,
			headers,
			signal: aborted.signal,
			...(body ? { body: body.body } : {}),
		});
	} catch {
		stream.reset(PROTOCOL_ERROR, "malformed request head");
		return;
	}
	const cookies = accessCookieNames(
		Number(browser.port) || (browser.protocol === "https:" ? 443 : 80),
	);
	let response: Response | undefined;
	try {
		response = await serving.route({
			req,
			url,
			address: relayedFor(head),
			headers,
			guard: serving.guard(assignment),
			peer: null,
			cookies,
			upgrade: (data) => {
				if (!upgrade) return false;
				attachUpgrade(stream, data, serving.channel);
				return true;
			},
		});
	} catch (error) {
		log.warn("a request through the relay failed", error);
		response = new Response("internal error", { status: 500 });
	}
	if (response === undefined) return;
	const vouched = serving.signedIn(req, url, cookies) ? SIGNED_IN : [];
	if (!(await sendResponse(stream, response, head.method, vouched))) aborted.abort();
	body?.fail();
}

/** Serves a stream the relay opened: an installed client's own channel, or a browser's request. */
export function serveRelayStream(
	stream: ChannelStream,
	assignment: RelayAssignment,
	serving: RelayedServing,
): void {
	if (stream.kind === CLIENT_STREAM_KIND) {
		let address = "relay";
		try {
			address = relayedFor(decodeHttpRequestHead(stream.header));
		} catch {}
		if (!serving.admitChannel(address)) {
			stream.reset(TRY_AGAIN, "too many handshakes");
			return;
		}
		void serveChannel(streamTransport(stream), serving.channel, () => {
			writeStreamMessage(stream, CLIENT_ADMITTED).catch(() => {});
		});
		return;
	}
	if (stream.kind === HTTP_STREAM_KIND) {
		void serveRequest(stream, assignment, serving);
		return;
	}
	stream.reset(PROTOCOL_ERROR, "unknown stream kind");
}
