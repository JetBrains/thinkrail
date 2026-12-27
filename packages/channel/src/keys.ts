import { ed25519 } from "@noble/curves/ed25519.js";
import { concatBytes, utf8 } from "./bytes";
import { ChannelError } from "./errors";
import { generateKeyPair } from "./noise";

const BINDING_CONTEXT = utf8("thinkrail/channel-binding/v1");

/** A device's channel identity: its Ed25519 signing key and the X25519 static key it signs for. */
export interface ChannelKeys {
	readonly signingPublicKey: Uint8Array;
	readonly staticPublicKey: Uint8Array;
	readonly staticPrivateKey: Uint8Array;
	readonly binding: Uint8Array;
}

export interface ChannelKeySource {
	signingPublicKey: Uint8Array;
	sign(message: Uint8Array): Promise<Uint8Array>;
}

export function bindingTranscript(staticPublicKey: Uint8Array): Uint8Array {
	return concatBytes(BINDING_CONTEXT, staticPublicKey);
}

/** Makes a fresh X25519 channel key signed by the identity key. */
export function createChannelKeys(source: ChannelKeySource): Promise<ChannelKeys> {
	return channelKeysFrom({ ...source, staticPrivateKey: generateKeyPair().privateKey });
}

/** Rebuilds channel keys from a stored X25519 secret. */
export async function channelKeysFrom(
	source: ChannelKeySource & { staticPrivateKey: Uint8Array },
): Promise<ChannelKeys> {
	const { publicKey, privateKey } = generateKeyPair(source.staticPrivateKey);
	const binding = await source.sign(bindingTranscript(publicKey));
	if (!verifyBinding(source.signingPublicKey, publicKey, binding)) {
		throw new ChannelError("identity_mismatch", "the signer does not hold signingPublicKey");
	}
	return {
		signingPublicKey: source.signingPublicKey,
		staticPublicKey: publicKey,
		staticPrivateKey: privateKey,
		binding,
	};
}

export function verifyBinding(
	signingPublicKey: Uint8Array,
	staticPublicKey: Uint8Array,
	binding: Uint8Array,
): boolean {
	try {
		return ed25519.verify(binding, bindingTranscript(staticPublicKey), signingPublicKey, {
			zip215: false,
		});
	} catch {
		return false;
	}
}
