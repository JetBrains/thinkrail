import { expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { later, testIdentity } from "./fixtures/identity";
import {
	acceptChannel,
	type ChannelCloseEvent,
	type ChannelTransport,
	connectChannel,
	memoryTransportPair,
	type SecureChannel,
	wsTransport,
} from "./index";

function collect(transport: ChannelTransport): number[][] {
	const seen: number[][] = [];
	transport.onMessage((bytes) => seen.push([...bytes]));
	return seen;
}

test("memory transports deliver in order, never synchronously, and close both ends", async () => {
	const [a, b] = memoryTransportPair();
	const seen = collect(b);
	const closes: string[] = [];
	a.onClose((code) => closes.push(`a:${code}`));
	b.onClose((code) => closes.push(`b:${code}`));
	a.send(new Uint8Array([1]));
	a.send(new Uint8Array([2]));
	expect(seen).toEqual([]);
	a.close(4000);
	a.send(new Uint8Array([3]));
	await later(5);
	expect(seen).toEqual([[1], [2]]);
	expect(closes.sort()).toEqual(["a:4000", "b:4000"]);
});

test("the tamper hook can rewrite or drop a message", async () => {
	const [a, b] = memoryTransportPair({
		tamper: (bytes) => (bytes[0] === 0 ? null : bytes.map((byte) => byte * 2)),
	});
	const seen = collect(b);
	a.send(new Uint8Array([0]));
	a.send(new Uint8Array([3]));
	await later(5);
	expect(seen).toEqual([[6]]);
});

test("a throttled transport spends ticks per byte and reports what it buffers", async () => {
	const [a, b] = memoryTransportPair({ bytesPerTick: 1024 });
	const seen = collect(b);
	a.send(new Uint8Array(4096));
	expect(a.bufferedAmount?.()).toBe(4096);
	await new Promise((resolve) => setImmediate(resolve));
	expect(seen).toHaveLength(0);
	expect(a.bufferedAmount?.()).toBe(3072);
	await later(5);
	expect(seen).toHaveLength(1);
	expect(a.bufferedAmount?.()).toBe(0);
});

test("wsTransport carries a channel over a real WebSocket", async () => {
	const host = await testIdentity();
	const device = await testIdentity();
	const sockets = new Map<
		ServerWebSocket<unknown>,
		{ message(bytes: Uint8Array): void; closed(code: number): void }
	>();
	let serverChannel: Promise<SecureChannel> | undefined;
	const server = Bun.serve({
		port: 0,
		fetch(request, srv) {
			return srv.upgrade(request, { data: undefined })
				? undefined
				: new Response(null, { status: 400 });
		},
		websocket: {
			open(ws) {
				const messages: ((bytes: Uint8Array) => void)[] = [];
				const closes: ((code: number) => void)[] = [];
				sockets.set(ws, {
					message: (bytes) => {
						for (const cb of messages) cb(bytes);
					},
					closed: (code) => {
						for (const cb of closes) cb(code);
					},
				});
				serverChannel = acceptChannel({
					transport: {
						send: (bytes) => {
							ws.send(bytes);
						},
						close: (code) => ws.close(code),
						onMessage: (cb) => messages.push(cb),
						onClose: (cb) => closes.push(cb),
					},
					keys: host.keys,
					admit: async () => ({ ok: true }),
				});
			},
			message(ws, message) {
				if (typeof message !== "string") sockets.get(ws)?.message(new Uint8Array(message));
			},
			close(ws, code) {
				sockets.get(ws)?.closed(code);
			},
		},
	});
	try {
		const client = await connectChannel({
			transport: wsTransport(new WebSocket(`ws://127.0.0.1:${server.port}/channel`)),
			keys: device.keys,
			expect: {
				signingPublicKey: host.keys.signingPublicKey,
				staticPublicKey: host.keys.staticPublicKey,
			},
		});
		const accepted = await serverChannel;
		if (accepted === undefined) throw new Error("the server never accepted");
		accepted.onStream((stream) => {
			stream.onData((chunk) => stream.write(chunk));
			stream.onEnd(() => stream.end());
		});
		const stream = client.openStream("echo");
		const chunks: Uint8Array[] = [];
		const ended = new Promise<void>((resolve) => stream.onEnd(resolve));
		stream.onData((chunk) => {
			chunks.push(chunk);
		});
		const payload = new Uint8Array(300_000).map((_, index) => index % 251);
		await stream.write(payload);
		stream.end();
		await ended;
		expect(Buffer.concat(chunks).equals(Buffer.from(payload))).toBe(true);
		const serverClosed = new Promise<ChannelCloseEvent>((resolve) => accepted.onClose(resolve));
		client.close(4000, "done");
		expect(await serverClosed).toEqual({ code: 4000, reason: "done" });
	} finally {
		await server.stop(true);
	}
});
