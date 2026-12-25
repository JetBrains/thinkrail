import { afterEach, expect, test } from "bun:test";
import { later, testIdentity } from "./fixtures/identity";
import {
	acceptChannel,
	type ChannelStream,
	connectChannel,
	encodeStreamMessage,
	memoryTransportPair,
	readStreamMessages,
	type SecureChannel,
	type StreamMessage,
	StreamMessageReader,
	writeStreamMessage,
} from "./index";

const open: SecureChannel[] = [];

afterEach(() => {
	for (const channel of open.splice(0)) channel.close();
});

async function pair(): Promise<[SecureChannel, SecureChannel]> {
	const [a, b] = memoryTransportPair({ bytesPerTick: 4096 });
	const [client, host] = await Promise.all([testIdentity(), testIdentity()]);
	const channels = await Promise.all([
		connectChannel({
			transport: a,
			keys: client.keys,
			expect: {
				signingPublicKey: host.keys.signingPublicKey,
				staticPublicKey: host.keys.staticPublicKey,
			},
		}),
		acceptChannel({ transport: b, keys: host.keys, admit: async () => ({ ok: true }) }),
	]);
	open.push(...channels);
	return channels;
}

const nextStream = (channel: SecureChannel): Promise<ChannelStream> =>
	new Promise((resolve) => channel.onStream(resolve));

test("messages split anywhere come back whole, text and binary alike", () => {
	const bytes = new Uint8Array(70_000).map((_, index) => index % 251);
	const wire = new Uint8Array([
		...encodeStreamMessage("héllo"),
		...encodeStreamMessage(bytes),
		...encodeStreamMessage(""),
	]);
	for (const size of [1, 3, 5, 4096, wire.length]) {
		const reader = new StreamMessageReader(1 << 20);
		const out: StreamMessage[] = [];
		for (let offset = 0; offset < wire.length; offset += size) {
			out.push(...reader.push(wire.subarray(offset, offset + size)));
		}
		expect(out).toEqual(["héllo", bytes, ""]);
	}
});

test("an oversized, untyped or non-UTF-8 message is refused", () => {
	expect(() => new StreamMessageReader(4).push(encodeStreamMessage("12345"))).toThrow(RangeError);
	expect(() => new StreamMessageReader(8).push(Uint8Array.of(0, 0, 0, 0, 9))).toThrow(
		"unknown stream message kind",
	);
	expect(() => new StreamMessageReader(8).push(Uint8Array.of(0, 0, 0, 1, 1, 0xff))).toThrow(
		"not UTF-8",
	);
});

test("messages cross a stream in order, and an oversized one resets it", async () => {
	const [client, host] = await pair();
	const received: StreamMessage[] = [];
	const accepted = nextStream(host);
	const stream = client.openStream("wire");
	const served = await accepted;
	readStreamMessages(served, 128 * 1024, (message) => {
		received.push(message);
	});
	const big = "x".repeat(100_000);
	await writeStreamMessage(stream, "one");
	await writeStreamMessage(stream, Uint8Array.of(1, 2, 3));
	await writeStreamMessage(stream, big);
	while (received.length < 3) await later(5);
	expect(received).toEqual(["one", Uint8Array.of(1, 2, 3), big]);

	const heard: number[] = [];
	served.onReset((code) => heard.push(code));
	const reset = new Promise<[number, string]>((resolve) =>
		stream.onReset((code, reason) => resolve([code, reason])),
	);
	void writeStreamMessage(stream, "y".repeat(200_000)).catch(() => {});
	expect(await reset).toEqual([1009, "message too big"]);
	host.close();
	expect(heard).toEqual([1009]);
});
