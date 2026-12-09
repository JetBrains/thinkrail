import { createPrivateKey, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { type ChannelKeys, channelKeysFrom, createChannelKeys } from "@thinkrail/channel";
import type { DeviceKey } from "@thinkrail/channel/link";
import { base64UrlToBytes, bytesToBase64Url } from "@thinkrail/contracts";
import type { StoredDeviceKey } from "./store";

/** A device identity for one host: the signer pairing uses, and the channel keys every link uses. */
export interface DeviceIdentity {
	readonly deviceKey: DeviceKey;
	readonly channelKeys: ChannelKeys;
	readonly stored: StoredDeviceKey;
}

function publicKeyOf(privateKey: KeyObject): string {
	const jwk = privateKey.export({ format: "jwk" });
	if (typeof jwk.x !== "string") throw new Error("Ed25519 key without jwk.x");
	return jwk.x;
}

async function identityOf(
	privateKey: KeyObject,
	channelPrivateKey: Uint8Array | null,
): Promise<DeviceIdentity> {
	const publicKey = publicKeyOf(privateKey);
	const signingPublicKey = base64UrlToBytes(publicKey);
	if (!signingPublicKey) throw new Error("the device key is not base64url");
	const signer = async (message: Uint8Array) => new Uint8Array(sign(null, message, privateKey));
	const source = { signingPublicKey, sign: signer };
	const channelKeys = channelPrivateKey
		? await channelKeysFrom({ ...source, staticPrivateKey: channelPrivateKey })
		: await createChannelKeys(source);
	return {
		deviceKey: { publicKey, sign: signer },
		channelKeys,
		stored: {
			privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
			publicKey,
			channelPrivateKey: bytesToBase64Url(channelKeys.staticPrivateKey),
		},
	};
}

/** A fresh Ed25519 device key with its own X25519 channel key, for pairing with one host. */
export function newDeviceIdentity(): Promise<DeviceIdentity> {
	return identityOf(generateKeyPairSync("ed25519").privateKey, null);
}

/** Rebuilds a stored device identity; fails when the file's halves do not belong together. */
export async function loadDeviceIdentity(stored: StoredDeviceKey): Promise<DeviceIdentity> {
	const channelPrivateKey = base64UrlToBytes(stored.channelPrivateKey);
	if (!channelPrivateKey) throw new Error("the channel key is not base64url");
	const identity = await identityOf(createPrivateKey(stored.privateKeyPem), channelPrivateKey);
	if (identity.deviceKey.publicKey !== stored.publicKey) {
		throw new Error("the stored device key does not match its public key");
	}
	return identity;
}
