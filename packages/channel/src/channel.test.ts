import { afterEach, expect, test } from "bun:test";
import { HIGH_WATER, STREAM_WINDOW } from "./channel";
import { later, testIdentity } from "./fixtures/identity";
import { FRAME_HEADER, MAX_DATA } from "./frames";
import {
	acceptChannel,
	type ChannelCloseEvent,
	type ChannelStream,
	type ChannelTransport,
	connectChannel,
	type MemoryTransportOptions,
	memoryTransportPair,
	type SecureChannel,
} from "./index";

const open: SecureChannel[] = [];

afterEach(() => {
	for (const channel of open.splice(0)) channel.close();
});

interface Timing {
	keepaliveMs?: number;
	deadMs?: number;
}

async function channelPair(
	{
		capture,
		...transport
	}: MemoryTransportOptions & { capture?: (a: ChannelTransport) => void } = {},
	timing: { client?: Timing; server?: Timing } = {},
): Promise<{ client: SecureChannel; server: SecureChannel }> {
	const host = await testIdentity();
	const device = await testIdentity();
	const [a, b] = memoryTransportPair(transport);
	capture?.(a);
	const [server, client] = await Promise.all([
		acceptChannel({
			transport: b,
			keys: host.keys,
			admit: async () => ({ ok: true }),
			...timing.server,
		}),
		connectChannel({
			transport: a,
			keys: device.keys,
			expect: {
				signingPublicKey: host.keys.signingPublicKey,
				staticPublicKey: host.keys.staticPublicKey,
			},
			...timing.client,
		}),
	]);
	open.push(client, server);
	return { client, server };
}

function closed(channel: SecureChannel): Promise<ChannelCloseEvent> {
	return new Promise((resolve) => channel.onClose(resolve));
}

function nextStream(channel: SecureChannel): Promise<ChannelStream> {
	return new Promise((resolve) => channel.onStream(resolve));
}

function pattern(size: number, seed: number): Uint8Array {
	const out = new Uint8Array(size);
	let state = seed * 2654435761;
	for (let i = 0; i < size; i++) {
		state = (state * 1103515245 + 12345) >>> 0;
		out[i] = state >>> 24;
	}
	return out;
}

test("one flipped ciphertext byte closes the channel with protocol", async () => {
	let armed = false;
	const { client, server } = await channelPair({
		tamper: (bytes, from) => {
			if (armed && from === "a") {
				armed = false;
				bytes[bytes.length - 20] = (bytes[bytes.length - 20] ?? 0) ^ 0x01;
			}
			return bytes;
		},
	});
	const serverClosed = closed(server);
	const clientClosed = closed(client);
	armed = true;
	const stream = client.openStream("doomed");
	const streamReset = new Promise<number>((resolve) => stream.onReset((code) => resolve(code)));
	const serverEvent = await serverClosed;
	expect(serverEvent.error?.code).toBe("protocol");
	expect(serverEvent.reason).toBe("protocol");
	const clientEvent = await clientClosed;
	expect(clientEvent.code).toBe(serverEvent.code);
	expect(clientEvent.reason).toBe("protocol");
	expect(await streamReset).toBe(serverEvent.code);
});

test("three 5 MiB streams cross a throttled transport intact, in order, within their windows", async () => {
	const { client, server } = await channelPair({ bytesPerTick: 1024 });
	const size = 5 * 1024 * 1024;
	const writeSize = 32 * 1024;
	const unreadLimit = STREAM_WINDOW + MAX_DATA;
	const peaks: number[] = [];

	const pump = async (stream: ChannelStream, payload: Uint8Array, state: { attempted: number }) => {
		for (let offset = 0; offset < payload.length; offset += writeSize) {
			const chunk = payload.subarray(offset, offset + writeSize);
			state.attempted += chunk.length;
			await stream.write(chunk);
		}
		stream.end();
	};

	const drain = (stream: ChannelStream, expected: Uint8Array, state: { attempted: number }) =>
		new Promise<number>((resolve, reject) => {
			let consumed = 0;
			let peak = 0;
			let slow = 0;
			stream.onData(async (chunk) => {
				peak = Math.max(peak, state.attempted - consumed);
				const want = expected.subarray(consumed, consumed + chunk.length);
				if (want.length !== chunk.length || Buffer.compare(want, chunk) !== 0) {
					reject(new Error(`stream ${stream.id} diverged at ${consumed}`));
				}
				consumed += chunk.length;
				if (++slow % 7 === 0) await later(1);
			});
			stream.onEnd(() => {
				peaks.push(peak);
				if (consumed === expected.length) resolve(consumed);
				else reject(new Error(`stream ${stream.id} ended at ${consumed}`));
			});
			stream.onReset((code) => reject(new Error(`stream ${stream.id} reset ${code}`)));
		});

	const payloads = [pattern(size, 1), pattern(size, 2), pattern(size, 3)] as const;
	const states = payloads.map(() => ({ attempted: 0 }));
	const incoming: ChannelStream[] = [];
	const serverSawTwo = new Promise<void>((resolve) =>
		server.onStream((stream) => {
			incoming.push(stream);
			if (incoming.length === 2) resolve();
		}),
	);
	const up = [client.openStream("bulk"), client.openStream("bulk")];
	const clientSawOne = nextStream(client);
	const down = server.openStream("bulk");
	await serverSawTwo;
	const back = await clientSawOne;
	const [up0, up1] = up;
	const [in0, in1] = incoming;
	if (up0 === undefined || up1 === undefined || in0 === undefined || in1 === undefined) {
		throw new Error("streams missing");
	}
	expect([up0.id, up1.id, down.id]).toEqual([1, 3, 2]);
	expect([in0.id, in1.id, back.id]).toEqual([1, 3, 2]);

	const [p0, p1, p2] = payloads;
	const [s0, s1, s2] = states as [
		{ attempted: number },
		{ attempted: number },
		{ attempted: number },
	];
	const received = Promise.all([drain(in0, p0, s0), drain(in1, p1, s1), drain(back, p2, s2)]);
	await Promise.all([pump(up0, p0, s0), pump(up1, p1, s1), pump(down, p2, s2)]);
	expect(await received).toEqual([size, size, size]);
	for (const peak of peaks) expect(peak).toBeLessThanOrEqual(unreadLimit);
}, 60_000);

test("a missing pong closes the channel with timeout", async () => {
	let silenced = false;
	const { client } = await channelPair(
		{ tamper: (bytes, from) => (silenced && from === "b" ? null : bytes) },
		{ client: { keepaliveMs: 20, deadMs: 60 } },
	);
	const event = closed(client);
	silenced = true;
	const started = performance.now();
	expect((await event).error?.code).toBe("timeout");
	expect(performance.now() - started).toBeGreaterThanOrEqual(55);
});

test("answered pings keep an idle channel open", async () => {
	const { client, server } = await channelPair(
		{ latencyMs: 2 },
		{ client: { keepaliveMs: 10, deadMs: 100 }, server: { keepaliveMs: 10, deadMs: 100 } },
	);
	let closes = 0;
	client.onClose(() => closes++);
	server.onClose(() => closes++);
	await later(300);
	expect(closes).toBe(0);
});

test("streams buffer until handlers attach and deliver end after data", async () => {
	const { client, server } = await channelPair();
	const stream = client.openStream("late", new Uint8Array([1, 2, 3]));
	await stream.write("abc");
	stream.end();
	await later(10);
	const incoming = await nextStream(server);
	expect(incoming.kind).toBe("late");
	expect(incoming.header).toEqual(new Uint8Array([1, 2, 3]));
	const chunks: string[] = [];
	const ended = new Promise<void>((resolve) => incoming.onEnd(resolve));
	incoming.onData((chunk) => {
		chunks.push(new TextDecoder().decode(chunk));
	});
	await ended;
	expect(chunks.join("")).toBe("abc");
	await expect(stream.write("more")).rejects.toMatchObject({ code: "closed" });
});

test("a reset reaches the peer and rejects pending writes", async () => {
	const { client, server } = await channelPair();
	const incomingPromise = nextStream(server);
	const stream = client.openStream("cancel");
	const big = stream.write(new Uint8Array(STREAM_WINDOW * 2));
	const incoming = await incomingPromise;
	const reset = new Promise<[number, string]>((resolve) =>
		incoming.onReset((code, reason) => resolve([code, reason])),
	);
	stream.reset(42, "user cancelled");
	await expect(big).rejects.toMatchObject({ code: "closed" });
	expect(await reset).toEqual([42, "user cancelled"]);
});

test("a failing consumer resets its stream, and both sides hear of it", async () => {
	const { client, server } = await channelPair();
	const heard: string[] = [];
	server.onStream((stream) => {
		stream.onReset((_, reason) => heard.push(reason));
		stream.onData(() => {
			throw new Error("consumer bug");
		});
	});
	const stream = client.openStream("boom");
	const reset = new Promise<string>((resolve) => stream.onReset((_, reason) => resolve(reason)));
	await stream.write("x");
	expect(await reset).toBe("consumer failed");
	expect(heard).toEqual(["consumer failed"]);
});

test("closing the channel delivers the code and reason and resets open streams", async () => {
	const { client, server } = await channelPair();
	const incomingPromise = nextStream(server);
	const stream = client.openStream("open");
	await stream.write("x");
	const incoming = await incomingPromise;
	const streamReset = new Promise<number>((resolve) => incoming.onReset((code) => resolve(code)));
	const serverClosed = closed(server);
	client.close(4000, "bye");
	expect(await serverClosed).toEqual({ code: 4000, reason: "bye" });
	expect(await streamReset).toBe(4000);
	expect(() => client.openStream("after")).toThrow();
	await expect(stream.write("late")).rejects.toMatchObject({ code: "closed" });
});

test("a transport drop closes with closed", async () => {
	const host = await testIdentity();
	const device = await testIdentity();
	const [a, b] = memoryTransportPair();
	const [server, client] = await Promise.all([
		acceptChannel({ transport: b, keys: host.keys, admit: async () => ({ ok: true }) }),
		connectChannel({
			transport: a,
			keys: device.keys,
			expect: { signingPublicKey: host.keys.signingPublicKey },
		}),
	]);
	open.push(client, server);
	const event = closed(server);
	a.close(1001);
	expect((await event).error?.code).toBe("closed");
});

test("data pauses while the transport buffers more than the high-water mark", async () => {
	let sender: ChannelTransport | undefined;
	let peak = 0;
	const { client, server } = await channelPair({
		bytesPerTick: 16 * 1024,
		tamper: (bytes, from) => {
			if (from === "a") peak = Math.max(peak, sender?.bufferedAmount?.() ?? 0);
			return bytes;
		},
		capture: (a) => {
			sender = a;
		},
	});
	const streams = 6;
	const size = STREAM_WINDOW;
	let done = 0;
	const finished = new Promise<void>((resolve) =>
		server.onStream((stream) => {
			stream.onData(() => {});
			stream.onEnd(() => {
				if (++done === streams) resolve();
			});
		}),
	);
	await Promise.all(
		Array.from({ length: streams }, async () => {
			const stream = client.openStream("bulk");
			await stream.write(new Uint8Array(size));
			stream.end();
		}),
	);
	await finished;
	expect(peak).toBeGreaterThan(HIGH_WATER / 2);
	expect(peak).toBeLessThanOrEqual(HIGH_WATER + MAX_DATA + FRAME_HEADER + 16);
}, 30_000);

test("a responder that accepts and closes at once still hands over an open-then-closed channel", async () => {
	const host = await testIdentity();
	const device = await testIdentity();
	const [a, b] = memoryTransportPair();
	const accepted = acceptChannel({
		transport: b,
		keys: host.keys,
		admit: async () => ({ ok: true }),
	});
	const connecting = connectChannel({
		transport: a,
		keys: device.keys,
		expect: {
			signingPublicKey: host.keys.signingPublicKey,
			staticPublicKey: host.keys.staticPublicKey,
		},
	});
	(await accepted).close(4001, "maintenance");
	const client = await connecting;
	expect(await closed(client)).toEqual({ code: 4001, reason: "maintenance" });
});

test("bufferedAmount counts what waits for credit and drops to zero as the peer reads", async () => {
	const { client, server } = await channelPair();
	const accepted = nextStream(server);
	const stream = client.openStream("bulk");
	const written = stream.write(pattern(STREAM_WINDOW + 100_000, 7));
	expect(stream.bufferedAmount).toBe(100_000);
	const remote = await accepted;
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let received = 0;
	remote.onData(async (bytes) => {
		received += bytes.length;
		await gate;
	});
	await later(20);
	expect(stream.bufferedAmount).toBe(100_000);
	release();
	await written;
	expect(stream.bufferedAmount).toBe(0);
	while (received < STREAM_WINDOW + 100_000) await later(5);
});
