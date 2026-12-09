import { expect, test } from "bun:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { testIdentity } from "./fixtures/identity";
import { ChannelError, channelKeysFrom, createChannelKeys, verifyBinding } from "./index";
import { bindingTranscript } from "./keys";

test("binds a fresh X25519 key to the Ed25519 identity", async () => {
	const { keys, signingSecret } = await testIdentity();
	expect(keys.staticPublicKey).toHaveLength(32);
	expect(keys.binding).toEqual(
		ed25519.sign(bindingTranscript(keys.staticPublicKey), signingSecret),
	);
	expect(verifyBinding(keys.signingPublicKey, keys.staticPublicKey, keys.binding)).toBe(true);
});

test("the transcript is the context label followed by the static key", () => {
	const staticKey = new Uint8Array(32).fill(7);
	const transcript = bindingTranscript(staticKey);
	expect(new TextDecoder().decode(transcript.subarray(0, -32))).toBe(
		"thinkrail/channel-binding/v1",
	);
	expect(transcript.subarray(-32)).toEqual(staticKey);
});

test("rebuilds the same keys from a stored static secret", async () => {
	const { keys, signingSecret } = await testIdentity();
	const rebuilt = await channelKeysFrom({
		signingPublicKey: keys.signingPublicKey,
		sign: async (message) => ed25519.sign(message, signingSecret),
		staticPrivateKey: keys.staticPrivateKey,
	});
	expect(rebuilt.staticPublicKey).toEqual(keys.staticPublicKey);
	expect(rebuilt.binding).toEqual(keys.binding);
});

test("rejects a signer that does not hold the signing key", async () => {
	const other = ed25519.keygen();
	const error = await createChannelKeys({
		signingPublicKey: ed25519.keygen().publicKey,
		sign: async (message) => ed25519.sign(message, other.secretKey),
	}).catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(ChannelError);
	expect((error as ChannelError).code).toBe("identity_mismatch");
});

test("a binding verifies only for its own static key and signer", async () => {
	const a = await testIdentity();
	const b = await testIdentity();
	expect(verifyBinding(a.keys.signingPublicKey, b.keys.staticPublicKey, a.keys.binding)).toBe(
		false,
	);
	expect(verifyBinding(b.keys.signingPublicKey, a.keys.staticPublicKey, a.keys.binding)).toBe(
		false,
	);
	expect(verifyBinding(a.keys.signingPublicKey, a.keys.staticPublicKey, new Uint8Array(3))).toBe(
		false,
	);
});
