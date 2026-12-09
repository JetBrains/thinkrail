import { describe, expect, test } from "bun:test";
import vectors from "./fixtures/cacophony-vectors.json";
import { generateKeyPair, HandshakeState, type NoisePattern, type TransportCiphers } from "./noise";

function hex(text: string): Uint8Array {
	return Uint8Array.from(text.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

function toHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("Noise cross-check against the cacophony vectors", () => {
	for (const vector of vectors.vectors) {
		test(vector.protocol_name, () => {
			const pattern = vector.protocol_name.split("_")[1] as NoisePattern;
			const initiatorRemote =
				"init_remote_static" in vector ? vector.init_remote_static : undefined;
			const initiator = new HandshakeState({
				pattern,
				initiator: true,
				prologue: hex(vector.init_prologue),
				s: generateKeyPair(hex(vector.init_static)),
				e: generateKeyPair(hex(vector.init_ephemeral)),
				...(initiatorRemote === undefined ? {} : { rs: hex(initiatorRemote) }),
			});
			const responder = new HandshakeState({
				pattern,
				initiator: false,
				prologue: hex(vector.resp_prologue),
				s: generateKeyPair(hex(vector.resp_static)),
				e: generateKeyPair(hex(vector.resp_ephemeral)),
			});
			let ciphers: { initiator: TransportCiphers; responder: TransportCiphers } | undefined;
			vector.messages.forEach((message, index) => {
				const initiatorSends = index % 2 === 0;
				const payload = hex(message.payload);
				if (ciphers === undefined) {
					const [sender, receiver] = initiatorSends
						? [initiator, responder]
						: [responder, initiator];
					const written = sender.writeMessage(payload);
					expect(toHex(written)).toBe(message.ciphertext);
					expect(toHex(receiver.readMessage(written))).toBe(message.payload);
					if (initiator.complete) {
						expect(responder.complete).toBe(true);
						expect(toHex(initiator.handshakeHash)).toBe(vector.handshake_hash);
						expect(toHex(responder.handshakeHash)).toBe(vector.handshake_hash);
						ciphers = { initiator: initiator.split(), responder: responder.split() };
					}
					return;
				}
				const [sender, receiver] = initiatorSends
					? [ciphers.initiator, ciphers.responder]
					: [ciphers.responder, ciphers.initiator];
				const written = sender.send.encryptWithAd(new Uint8Array(0), payload);
				expect(toHex(written)).toBe(message.ciphertext);
				expect(toHex(receiver.receive.decryptWithAd(new Uint8Array(0), written))).toBe(
					message.payload,
				);
			});
			expect(ciphers).toBeDefined();
		});
	}

	test("embeds both patterns the channel uses", () => {
		expect(vectors.vectors.map((vector) => vector.protocol_name).sort()).toEqual([
			"Noise_IK_25519_ChaChaPoly_BLAKE2s",
			"Noise_XX_25519_ChaChaPoly_BLAKE2s",
		]);
	});
});

describe("HandshakeState", () => {
	test("rejects a message written out of turn", () => {
		const responder = new HandshakeState({
			pattern: "XX",
			initiator: false,
			prologue: new Uint8Array(0),
			s: generateKeyPair(),
		});
		expect(() => responder.writeMessage(new Uint8Array(0))).toThrow();
	});

	test("fails to read a tampered handshake message", () => {
		const responderKeys = generateKeyPair();
		const initiator = new HandshakeState({
			pattern: "IK",
			initiator: true,
			prologue: new Uint8Array(0),
			s: generateKeyPair(),
			rs: responderKeys.publicKey,
		});
		const responder = new HandshakeState({
			pattern: "IK",
			initiator: false,
			prologue: new Uint8Array(0),
			s: responderKeys,
		});
		const message = initiator.writeMessage(new Uint8Array([1, 2, 3]));
		message[40] = (message[40] ?? 0) ^ 1;
		expect(() => responder.readMessage(message)).toThrow();
	});
});
