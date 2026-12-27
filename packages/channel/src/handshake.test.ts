import { afterEach, describe, expect, test } from "bun:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { later, type TestIdentity, testIdentity } from "./fixtures/identity";
import {
	type AdmitDecision,
	acceptChannel,
	ChannelError,
	type ChannelKeys,
	type ChannelPeer,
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

function track(channel: SecureChannel): SecureChannel {
	open.push(channel);
	return channel;
}

async function failure(promise: Promise<unknown>): Promise<ChannelError> {
	const outcome = await promise.then(
		(channel) => {
			track(channel as SecureChannel);
			return undefined;
		},
		(error: unknown) => error,
	);
	expect(outcome).toBeInstanceOf(ChannelError);
	return outcome as ChannelError;
}

interface Pairing {
	host: TestIdentity;
	device: TestIdentity;
	transports: [ChannelTransport, ChannelTransport];
}

async function pairing(transport: MemoryTransportOptions = {}): Promise<Pairing> {
	return {
		host: await testIdentity(),
		device: await testIdentity(),
		transports: memoryTransportPair(transport),
	};
}

function connect(
	{ host, device, transports }: Pairing,
	pattern: "IK" | "XX",
	extra: { payload?: Uint8Array; expectSigning?: Uint8Array; expectStatic?: Uint8Array } = {},
) {
	return connectChannel({
		transport: transports[0],
		keys: device.keys,
		expect: {
			signingPublicKey: extra.expectSigning ?? host.keys.signingPublicKey,
			...(pattern === "IK"
				? { staticPublicKey: extra.expectStatic ?? host.keys.staticPublicKey }
				: {}),
		},
		...(extra.payload === undefined ? {} : { payload: extra.payload }),
	});
}

function accept(
	{ host, transports }: Pairing,
	admit: (peer: ChannelPeer) => Promise<AdmitDecision> = async () => ({ ok: true }),
	keys: ChannelKeys = host.keys,
) {
	return acceptChannel({ transport: transports[1], keys, admit });
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe.each(["IK", "XX"] as const)("%s", (pattern) => {
	test("round trip carries payloads both ways and authenticates both identities", async () => {
		const setup = await pairing({ latencyMs: 1 });
		const admitted: ChannelPeer[] = [];
		const [server, client] = await Promise.all([
			accept(setup, async (peer) => {
				admitted.push(peer);
				return { ok: true, payload: bytes("welcome") };
			}),
			connect(setup, pattern, { payload: bytes("claim proof") }),
		]);
		track(server);
		track(client);
		expect(admitted).toHaveLength(1);
		expect(server.peer.signingPublicKey).toEqual(setup.device.keys.signingPublicKey);
		expect(server.peer.staticPublicKey).toEqual(setup.device.keys.staticPublicKey);
		expect(server.peer.payload).toEqual(bytes("claim proof"));
		expect(client.peer.signingPublicKey).toEqual(setup.host.keys.signingPublicKey);
		expect(client.peer.staticPublicKey).toEqual(setup.host.keys.staticPublicKey);
		expect(client.peer.payload).toEqual(bytes("welcome"));
		expect(client.handshakeHash).toEqual(server.handshakeHash);

		server.onStream((stream) => {
			stream.onData((chunk) => stream.write(chunk));
			stream.onEnd(() => stream.end());
		});
		const stream = client.openStream("echo", bytes("hdr"));
		const received: Uint8Array[] = [];
		const ended = new Promise<void>((resolve) => stream.onEnd(resolve));
		stream.onData((chunk) => {
			received.push(chunk);
		});
		await stream.write("hello ");
		await stream.write(bytes("world"));
		stream.end();
		await ended;
		expect(new TextDecoder().decode(Buffer.concat(received))).toBe("hello world");
	});

	test("omits payloads that were not sent", async () => {
		const setup = await pairing();
		const [server, client] = await Promise.all([accept(setup), connect(setup, pattern)]);
		track(server);
		track(client);
		expect("payload" in server.peer).toBe(false);
		expect("payload" in client.peer).toBe(false);
	});

	test("a wrong pinned signing key fails both sides with identity_mismatch", async () => {
		const setup = await pairing();
		const stranger = ed25519.keygen().publicKey;
		const server = failure(accept(setup));
		const client = failure(connect(setup, pattern, { expectSigning: stranger }));
		expect((await client).code).toBe("identity_mismatch");
		expect((await server).code).toBe("identity_mismatch");
	});

	test("a forged initiator binding fails both sides with identity_mismatch", async () => {
		const setup = await pairing();
		const forger = await testIdentity();
		const forged: ChannelKeys = { ...setup.device.keys, binding: forger.keys.binding };
		const server = failure(accept(setup));
		const client = failure(
			connectChannel({
				transport: setup.transports[0],
				keys: forged,
				expect: {
					signingPublicKey: setup.host.keys.signingPublicKey,
					...(pattern === "IK" ? { staticPublicKey: setup.host.keys.staticPublicKey } : {}),
				},
			}),
		);
		expect((await server).code).toBe("identity_mismatch");
		expect((await client).code).toBe("identity_mismatch");
	});

	test("a forged responder binding fails both sides with identity_mismatch", async () => {
		const setup = await pairing();
		const forger = await testIdentity();
		const forged: ChannelKeys = { ...setup.host.keys, binding: forger.keys.binding };
		const server = failure(accept(setup, undefined, forged));
		expect((await failure(connect(setup, pattern))).code).toBe("identity_mismatch");
		expect((await server).code).toBe("identity_mismatch");
	});

	test("an admit refusal fails both sides with refused", async () => {
		const setup = await pairing();
		const server = failure(accept(setup, async () => ({ ok: false, reason: "not invited" })));
		const client = failure(connect(setup, pattern));
		const [serverError, clientError] = await Promise.all([server, client]);
		expect(serverError.code).toBe("refused");
		expect(serverError.reason).toBe("not invited");
		expect(clientError.code).toBe("refused");
		expect(clientError.reason).toBe(pattern === "XX" ? "not invited" : undefined);
	});

	test("a handshake that outlives timeoutMs fails with timeout", async () => {
		const setup = await pairing();
		const server = failure(
			acceptChannel({
				transport: setup.transports[1],
				keys: setup.host.keys,
				admit: () => new Promise<AdmitDecision>(() => {}),
				timeoutMs: 50,
			}),
		);
		const client = failure(connect(setup, pattern));
		expect((await server).code).toBe("timeout");
		expect((await client).code).toBe("timeout");
	});
});

test("IK against a rotated responder key fails with identity_mismatch", async () => {
	const setup = await pairing();
	const rotated = await testIdentity();
	const server = failure(accept(setup));
	const client = failure(connect(setup, "IK", { expectStatic: rotated.keys.staticPublicKey }));
	expect((await server).code).toBe("identity_mismatch");
	expect((await client).code).toBe("identity_mismatch");
});

test("a pinned responder answering IK with an XX message is never accepted", async () => {
	const setup = await pairing();
	const [, responder] = setup.transports;
	responder.onMessage(() => responder.send(Uint8Array.from([2, ...new Uint8Array(96).fill(9)])));
	expect((await failure(connect(setup, "IK"))).code).toBe("identity_mismatch");
});

test("an unknown pattern tag is a protocol failure", async () => {
	const setup = await pairing();
	const server = failure(accept(setup));
	setup.transports[0].send(Uint8Array.from([7, 1, 2, 3]));
	expect((await server).code).toBe("protocol");
});

test("a silent responder makes the initiator time out", async () => {
	const setup = await pairing();
	const error = await failure(
		connectChannel({
			transport: setup.transports[0],
			keys: setup.device.keys,
			expect: { signingPublicKey: setup.host.keys.signingPublicKey },
			timeoutMs: 30,
		}),
	);
	expect(error.code).toBe("timeout");
	await later(5);
});

test("the caller prologue must match on both sides", async () => {
	const setup = await pairing();
	const server = failure(
		acceptChannel({
			transport: setup.transports[1],
			keys: setup.host.keys,
			admit: async () => ({ ok: true }),
			prologue: bytes("host-a"),
		}),
	);
	const client = failure(
		connectChannel({
			transport: setup.transports[0],
			keys: setup.device.keys,
			expect: {
				signingPublicKey: setup.host.keys.signingPublicKey,
				staticPublicKey: setup.host.keys.staticPublicKey,
			},
			prologue: bytes("host-b"),
		}),
	);
	expect((await server).code).toBe("identity_mismatch");
	expect((await client).code).toBe("identity_mismatch");
});

test("a replayed IK first message reaches admit but never opens a channel", async () => {
	let captured: Uint8Array | undefined;
	const setup = await pairing({
		tamper: (message, from) => {
			if (from === "a") captured ??= message.slice();
			return message;
		},
	});
	const [server, client] = await Promise.all([accept(setup), connect(setup, "IK")]);
	track(server);
	track(client);
	if (captured === undefined) throw new Error("no first message");
	const [attacker, responder] = memoryTransportPair();
	const admitted: ChannelPeer[] = [];
	const replayed = failure(
		acceptChannel({
			transport: responder,
			keys: setup.host.keys,
			admit: async (peer) => {
				admitted.push(peer);
				return { ok: true };
			},
			timeoutMs: 50,
		}),
	);
	attacker.send(captured.slice());
	expect((await replayed).code).toBe("timeout");
	expect(admitted.map((peer) => peer.signingPublicKey)).toEqual([
		setup.device.keys.signingPublicKey,
	]);
});
