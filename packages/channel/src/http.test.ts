import { afterEach, expect, test } from "bun:test";
import { testIdentity } from "./fixtures/identity";
import {
	acceptChannel,
	ChannelError,
	type ChannelStream,
	connectChannel,
	decodeHttpRequestHead,
	decodeHttpResponseHead,
	encodeHttpRequestHead,
	encodeHttpResponseHead,
	HTTP_STREAM_KIND,
	type HttpRequestHead,
	type HttpResponseHead,
	memoryTransportPair,
	type SecureChannel,
	streamBody,
} from "./index";

const open: SecureChannel[] = [];

afterEach(() => {
	for (const channel of open.splice(0)) channel.close();
});

const request: HttpRequestHead = {
	method: "GET",
	path: "/api/files/raw?path=a%20b.png",
	headers: [
		["range", "bytes=0-99"],
		["accept", "image/*"],
		["accept", "*/*"],
	],
};

const response: HttpResponseHead = {
	status: 206,
	headers: [
		["content-type", "image/png"],
		["content-range", "bytes 0-99/1000"],
	],
};

test("request heads round-trip as compact JSON", () => {
	const encoded = encodeHttpRequestHead(request);
	expect(new TextDecoder().decode(encoded)).toBe(JSON.stringify(request));
	expect(decodeHttpRequestHead(encoded)).toEqual(request);
});

test("response heads round-trip with the body that follows", () => {
	const body = new Uint8Array([1, 2, 3]);
	const encoded = encodeHttpResponseHead(response);
	const joined = new Uint8Array([...encoded, ...body]);
	expect(decodeHttpResponseHead(joined)).toEqual({ head: response, body });
	for (let cut = 0; cut < encoded.length; cut++) {
		expect(decodeHttpResponseHead(encoded.subarray(0, cut))).toBeUndefined();
	}
	expect(decodeHttpResponseHead(encoded)).toEqual({ head: response, body: new Uint8Array(0) });
});

test("malformed heads are protocol errors", () => {
	const text = (value: string) => new TextEncoder().encode(value);
	for (const bad of [
		text("not json"),
		text("[]"),
		text('{"method":"GET","path":"/","headers":[["a"]]}'),
		text('{"method":1,"path":"/","headers":[]}'),
	]) {
		expect(() => decodeHttpRequestHead(bad)).toThrow(ChannelError);
	}
	const json = text('{"status":"200","headers":[]}');
	const head = new Uint8Array([0, 0, 0, json.length, ...json]);
	expect(() => decodeHttpResponseHead(head)).toThrow(ChannelError);
	expect(() => decodeHttpResponseHead(new Uint8Array([0xff, 0xff, 0xff, 0xff]))).toThrow(
		ChannelError,
	);
});

async function channels(): Promise<[SecureChannel, SecureChannel]> {
	const host = await testIdentity();
	const device = await testIdentity();
	const [a, b] = memoryTransportPair();
	const pair = await Promise.all([
		connectChannel({
			transport: a,
			keys: device.keys,
			expect: {
				signingPublicKey: host.keys.signingPublicKey,
				staticPublicKey: host.keys.staticPublicKey,
			},
		}),
		acceptChannel({ transport: b, keys: host.keys, admit: async () => ({ ok: true }) }),
	]);
	open.push(...pair);
	return pair;
}

test("a stream body reads what follows the head as it arrives, and cancelling it resets the stream", async () => {
	const [client, server] = await channels();
	const incoming = new Promise<ChannelStream>((resolve) => server.onStream(resolve));
	const stream = client.openStream("body");
	const payload = new Uint8Array(700_000).map((_, index) => index % 253);
	void stream.write(payload).then(() => stream.end());
	const body = streamBody(await incoming, Uint8Array.of(7, 7)).body;
	const read = new Uint8Array(await new Response(body).arrayBuffer());
	expect(read.length).toBe(payload.length + 2);
	expect(read.subarray(0, 2)).toEqual(Uint8Array.of(7, 7));
	expect(read.subarray(2)).toEqual(payload);

	const nextIncoming = new Promise<ChannelStream>((resolve) => server.onStream(resolve));
	const cancelled = client.openStream("body");
	const reset = new Promise<number>((resolve) => cancelled.onReset((code) => resolve(code)));
	void cancelled.write(payload).catch(() => {});
	await streamBody(await nextIncoming).body.cancel();
	expect(await reset).toBe(1011);
});

test("cancelling a body that discards drops the rest and keeps the stream for the answer", async () => {
	const [client, server] = await channels();
	const incoming = new Promise<ChannelStream>((resolve) => server.onStream(resolve));
	const stream = client.openStream("body");
	const sent = stream.write(new Uint8Array(700_000)).then(() => stream.end());
	const served = await incoming;
	const reader = streamBody(served, undefined, "discard").body.getReader();
	await reader.read();
	await reader.cancel();
	await sent;
	const answer = new Promise<Uint8Array>((resolve) => stream.onData(resolve));
	await served.write("refused");
	expect(new TextDecoder().decode(await answer)).toBe("refused");
});

test("an HTTP exchange rides one stream", async () => {
	const host = await testIdentity();
	const device = await testIdentity();
	const [a, b] = memoryTransportPair();
	const [server, client] = await Promise.all([
		acceptChannel({ transport: b, keys: host.keys, admit: async () => ({ ok: true }) }),
		connectChannel({
			transport: a,
			keys: device.keys,
			expect: {
				signingPublicKey: host.keys.signingPublicKey,
				staticPublicKey: host.keys.staticPublicKey,
			},
		}),
	]);
	open.push(client, server);
	server.onStream((stream) => {
		if (stream.kind !== HTTP_STREAM_KIND) return;
		const head = decodeHttpRequestHead(stream.header);
		let uploaded = 0;
		stream.onData((chunk) => {
			uploaded += chunk.length;
		});
		stream.onEnd(async () => {
			await stream.write(encodeHttpResponseHead(response));
			await stream.write(`${head.method} ${head.path} ${uploaded}`);
			stream.end();
		});
	});
	const stream = client.openStream(HTTP_STREAM_KIND, encodeHttpRequestHead(request));
	let received = new Uint8Array(0);
	const done = new Promise<void>((resolve) => stream.onEnd(resolve));
	stream.onData((chunk) => {
		received = new Uint8Array([...received, ...chunk]);
	});
	await stream.write(new Uint8Array(10));
	stream.end();
	await done;
	const decoded = decodeHttpResponseHead(received);
	expect(decoded?.head).toEqual(response);
	expect(new TextDecoder().decode(decoded?.body)).toBe(`GET ${request.path} 10`);
});
