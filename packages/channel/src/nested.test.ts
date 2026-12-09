import { expect, test } from "bun:test";
import { later, testIdentity } from "./fixtures/identity";
import {
	acceptChannel,
	ChannelError,
	type ChannelStream,
	connectChannel,
	memoryTransportPair,
	type SecureChannel,
	ServerSocketTransport,
	streamTransport,
} from "./index";

async function outerPair(): Promise<[SecureChannel, SecureChannel]> {
	const relay = await testIdentity();
	const host = await testIdentity();
	const [a, b] = memoryTransportPair();
	return Promise.all([
		connectChannel({
			transport: a,
			keys: host.keys,
			expect: { signingPublicKey: relay.keys.signingPublicKey },
		}),
		acceptChannel({ transport: b, keys: relay.keys, admit: async () => ({ ok: true }) }),
	]);
}

function nextStream(channel: SecureChannel): Promise<ChannelStream> {
	return new Promise((resolve) => channel.onStream(resolve));
}

test("a channel runs end to end inside another channel's stream", async () => {
	const [hostSide, relaySide] = await outerPair();
	const host = await testIdentity();
	const device = await testIdentity();
	const relayed = relaySide.openStream("client");
	const arrived = await nextStream(hostSide);
	const [inner, served] = await Promise.all([
		connectChannel({
			transport: streamTransport(relayed),
			keys: device.keys,
			expect: {
				signingPublicKey: host.keys.signingPublicKey,
				staticPublicKey: host.keys.staticPublicKey,
			},
		}),
		acceptChannel({
			transport: streamTransport(arrived),
			keys: host.keys,
			admit: async () => ({ ok: true }),
		}),
	]);
	const echoed = new Promise<string>((resolve) => {
		inner.onStream((stream) => stream.onData((bytes) => resolve(new TextDecoder().decode(bytes))));
	});
	await served.openStream("echo").write("through the relay");
	expect(await echoed).toBe("through the relay");
	hostSide.close();
});

test("a refusal's close code crosses the stream, so the initiator learns `refused`", async () => {
	const [hostSide, relaySide] = await outerPair();
	const host = await testIdentity();
	const device = await testIdentity();
	const relayed = relaySide.openStream("client");
	const arrived = await nextStream(hostSide);
	const accepted = acceptChannel({
		transport: streamTransport(arrived),
		keys: host.keys,
		admit: async () => ({ ok: false, reason: "unknown" }),
	});
	accepted.catch(() => {});
	const connected = connectChannel({
		transport: streamTransport(relayed),
		keys: device.keys,
		expect: {
			signingPublicKey: host.keys.signingPublicKey,
			staticPublicKey: host.keys.staticPublicKey,
		},
	});
	const failure = await connected.catch((error: unknown) => error);
	expect(failure).toBeInstanceOf(ChannelError);
	expect((failure as ChannelError).code).toBe("refused");
	hostSide.close();
});

test("closing a stream transport delivers what it queued, then its code", async () => {
	const [hostSide, relaySide] = await outerPair();
	const sending = relaySide.openStream("client");
	const arrived = await nextStream(hostSide);
	const received = streamTransport(arrived);
	const seen: number[] = [];
	const closes: number[] = [];
	received.onMessage((bytes) => seen.push(bytes.length));
	received.onClose((code) => closes.push(code));
	const transport = streamTransport(sending);
	const local: number[] = [];
	transport.onClose((code) => local.push(code));
	transport.send(new Uint8Array(60_000));
	transport.send(new Uint8Array(60_000));
	transport.close(4403);
	await later(50);
	expect(seen).toEqual([60_000, 60_000]);
	expect(closes).toEqual([4403]);
	expect(local).toEqual([4403]);
	hostSide.close();
});

test("a server socket transport buffers until it is read and closes on text", () => {
	const sent: number[] = [];
	const closed: (number | undefined)[] = [];
	const socket = {
		readyState: 1,
		send: (bytes: Uint8Array) => {
			sent.push(bytes.length);
			return bytes.length;
		},
		close: (code?: number) => closed.push(code),
		terminate: () => closed.push(-1),
		getBufferedAmount: () => 0,
	};
	const transport = new ServerSocketTransport(socket);
	transport.received(new Uint8Array([1, 2]));
	const seen: number[][] = [];
	transport.onMessage((bytes) => seen.push([...bytes]));
	expect(seen).toEqual([[1, 2]]);
	transport.send(new Uint8Array(3));
	expect(sent).toEqual([3]);
	transport.received("text");
	expect(closed).toEqual([4400]);
	const codes: number[] = [];
	transport.closed(4400);
	transport.onClose((code) => codes.push(code));
	expect(codes).toEqual([4400]);
});
