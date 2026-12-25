import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import {
	acceptChannel,
	type ChannelStream,
	connectChannel,
	createChannelKeys,
	decodeHttpResponseHead,
	encodeHttpRequestHead,
	HTTP_STREAM_KIND,
	memoryTransportPair,
	type SecureChannel,
} from "@thinkrail/channel";
import { base64UrlToBytes, PROTOCOL_VERSION, WS_MAX_FRAME_BYTES } from "@thinkrail/contracts";
import { LOCAL_OWNER } from "../access";
import { SIGNED_IN_HEADER } from "../relay";
import type { ChannelServing } from "./channelEndpoint";
import type { SocketData } from "./incoming";
import { type RelayedServing, serveRelayStream } from "./relayStreams";
import { until } from "./testFixtures";

const open: SecureChannel[] = [];
afterEach(() => {
	for (const channel of open.splice(0)) channel.close();
});

async function keys() {
	const pair = generateKeyPairSync("ed25519");
	return createChannelKeys({
		signingPublicKey:
			base64UrlToBytes(pair.publicKey.export({ format: "jwk" }).x ?? "") ?? new Uint8Array(),
		sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
	});
}

/** A relay's end of the link to a host that serves its streams with `route`. */
async function relayEnd(
	route: RelayedServing["route"],
	signedIn = false,
	channel: Partial<ChannelServing> = {},
): Promise<SecureChannel> {
	const [relay, host] = memoryTransportPair();
	const [hostKeys, relayKeys] = await Promise.all([keys(), keys()]);
	const [linked, served] = await Promise.all([
		connectChannel({
			transport: relay,
			keys: relayKeys,
			expect: { signingPublicKey: hostKeys.signingPublicKey },
		}),
		acceptChannel({ transport: host, keys: hostKeys, admit: async () => ({ ok: true }) }),
	]);
	open.push(linked, served);
	const unused = () => {
		throw new Error("not a channel stream");
	};
	const serving: RelayedServing = {
		channel: {
			release: { version: "0.0.0", protocolVersion: PROTOCOL_VERSION },
			outboundLimitBytes: 1024,
			wire: { open: unused, message: unused, drain: unused, close: unused },
			connections: new Set(),
			update: unused,
			prepareWire: unused,
			handle: unused,
			...channel,
		},
		guard: () => () => null,
		admitChannel: () => true,
		signedIn: () => signedIn,
		route,
	};
	const assignment = {
		hostId: "host",
		browserUrl: "https://127.0.0.1:8444",
		clientUrl: "wss://127.0.0.1/c/host",
	};
	served.onStream((stream) => serveRelayStream(stream, assignment, serving));
	return linked;
}

const request = (channel: SecureChannel, method: string): ChannelStream =>
	channel.openStream(HTTP_STREAM_KIND, encodeHttpRequestHead({ method, path: "/", headers: [] }));

function answerOf(stream: ChannelStream) {
	return new Promise<ReturnType<typeof decodeHttpResponseHead>>((resolve) => {
		const chunks: Uint8Array[] = [];
		stream.onData((chunk) => void chunks.push(chunk));
		stream.onEnd(() => resolve(decodeHttpResponseHead(Buffer.concat(chunks))));
	});
}

test("an upload a route refuses unread is dropped, not kept", async () => {
	const channel = await relayEnd(async () => new Response("no", { status: 404 }));
	const stream = request(channel, "POST");
	const sent = stream.write(new Uint8Array(2 * 1024 * 1024)).then(() => "taken");
	expect((await answerOf(stream))?.head.status).toBe(404);
	expect(await Promise.race([sent, Bun.sleep(2000).then(() => "kept waiting")])).toBe("taken");
	stream.end();
});

test("a route that gives up on a partly read upload still delivers its answer", async () => {
	const channel = await relayEnd(async ({ req }) => {
		const reader = req.body?.getReader();
		await reader?.read();
		await reader?.cancel();
		return new Response("too-large", { status: 413 });
	});
	const stream = request(channel, "POST");
	const sent = stream.write(new Uint8Array(2 * 1024 * 1024)).then(() => "taken");
	expect((await answerOf(stream))?.head.status).toBe(413);
	expect(await sent).toBe("taken");
	stream.end();
});

test("a response whose body fails halfway resets the stream", async () => {
	let reads = 0;
	const channel = await relayEnd(
		async () =>
			new Response(
				new ReadableStream({
					pull(controller) {
						if (reads++ === 0) controller.enqueue(new Uint8Array(10));
						else controller.error(new Error("the file is gone"));
					},
				}),
			),
	);
	const stream = request(channel, "GET");
	const reset = new Promise((resolve) => stream.onReset((code) => resolve(code)));
	stream.onData(() => {});
	expect(await Promise.race([reset, Bun.sleep(2000).then(() => "no end")])).toBe(1011);
});

const upgradeRequest = (channel: SecureChannel): ChannelStream =>
	channel.openStream(
		HTTP_STREAM_KIND,
		encodeHttpRequestHead({ method: "GET", path: "/", headers: [["upgrade", "websocket"]] }),
	);

const upgradesTo =
	(data: SocketData): RelayedServing["route"] =>
	async ({ upgrade }) => {
		upgrade(data);
		return undefined;
	};

test("taking a person's access away ends their dictation on the host too", async () => {
	const connections: ChannelServing["connections"] = new Set();
	const route = upgradesTo({ route: "speech", principal: LOCAL_OWNER });
	const stream = upgradeRequest(await relayEnd(route, true, { connections }));
	const reset = new Promise((resolve) => stream.onReset((code) => resolve(code)));
	await until(() => connections.size === 1, "the dictation");
	for (const connection of connections) connection.close();
	expect(connections.size).toBe(0);
	expect(await reset).toBe(4403);
});

test("a message past the size limit ends the client on the host as well", async () => {
	const connections: ChannelServing["connections"] = new Set();
	const life: string[] = [];
	const wire: ChannelServing["wire"] = {
		open: () => void life.push("open"),
		message: async () => {},
		drain: () => {},
		close: () => void life.push("close"),
	};
	const client = { clientKey: "tab", protocolVersion: PROTOCOL_VERSION, principal: LOCAL_OWNER };
	for (const data of [
		{ route: "wire", client },
		{ route: "speech", principal: LOCAL_OWNER },
	] satisfies SocketData[]) {
		const channel = await relayEnd(upgradesTo(data), true, { connections, wire });
		const stream = upgradeRequest(channel);
		const reset = new Promise((resolve) => stream.onReset((code) => resolve(code)));
		const oversized = new Uint8Array(5);
		new DataView(oversized.buffer).setUint32(0, WS_MAX_FRAME_BYTES + 1);
		oversized[4] = 1;
		await stream.write(oversized);
		expect(await reset).toBe(1009);
		channel.close();
	}
	expect(life).toEqual(["open", "close"]);
	expect(connections.size).toBe(0);
});

test("an answer tells the relay whether the request was signed in", async () => {
	for (const signedIn of [true, false]) {
		const stream = request(await relayEnd(async () => new Response("ok"), signedIn), "GET");
		stream.end();
		const headers = (await answerOf(stream))?.head.headers.map(([name]) => name);
		expect(headers?.includes(SIGNED_IN_HEADER)).toBe(signedIn);
	}
});
