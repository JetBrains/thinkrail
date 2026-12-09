import { ed25519 } from "@noble/curves/ed25519.js";
import { type ChannelKeys, createChannelKeys } from "../keys";

export interface TestIdentity {
	readonly signingSecret: Uint8Array;
	readonly keys: ChannelKeys;
}

export async function testIdentity(): Promise<TestIdentity> {
	const { secretKey, publicKey } = ed25519.keygen();
	const keys = await createChannelKeys({
		signingPublicKey: publicKey,
		sign: async (message) => ed25519.sign(message, secretKey),
	});
	return { signingSecret: secretKey, keys };
}

export function later(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
