import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type ChannelKeys, channelKeysFrom } from "@thinkrail/channel";
import { base64UrlToBytes, bytesToBase64Url } from "@thinkrail/contracts";
import { readSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";
import type { HostIdentity } from "./identity";

const CHANNEL_KEY_FILE = "channel-key.json";
const CHANNEL_KEY_VERSION = 1;
const X25519_KEY_BYTES = 32;

interface StoredChannelKey {
	version: number;
	privateKey: string;
	publicKey: string;
	binding: string;
}

/** The host's X25519 channel key and its binding to the host identity (`<dir>/channel-key.json`, 0600). */
export class HostChannelKey {
	readonly #path: string;
	readonly #identity: HostIdentity;
	#keys: Promise<ChannelKeys> | undefined;

	constructor(dir: string, identity: HostIdentity) {
		this.#path = join(dir, CHANNEL_KEY_FILE);
		this.#identity = identity;
	}

	/** Loads the key on first use, creating it when it is missing or corrupt. */
	keys(): Promise<ChannelKeys> {
		this.#keys ??= this.#load().catch((error: unknown) => {
			this.#keys = undefined;
			throw error;
		});
		return this.#keys;
	}

	async #load(): Promise<ChannelKeys> {
		const signingPublicKey = base64UrlToBytes(this.#identity.publicKey);
		if (!signingPublicKey) throw new Error("the host identity key is not base64url");
		const stored = this.#read();
		const keys = await channelKeysFrom({
			signingPublicKey,
			sign: async (message) => this.#identity.sign(message),
			staticPrivateKey: stored ?? new Uint8Array(randomBytes(X25519_KEY_BYTES)),
		});
		const file: StoredChannelKey = {
			version: CHANNEL_KEY_VERSION,
			privateKey: bytesToBase64Url(keys.staticPrivateKey),
			publicKey: bytesToBase64Url(keys.staticPublicKey),
			binding: bytesToBase64Url(keys.binding),
		};
		const text = `${JSON.stringify(file, null, "\t")}\n`;
		if (readSecretFile(this.#path) !== text) writeSecretFile(this.#path, text);
		return keys;
	}

	#read(): Uint8Array | null {
		try {
			const stored = JSON.parse(readSecretFile(this.#path) ?? "") as Partial<StoredChannelKey>;
			if (stored.version !== CHANNEL_KEY_VERSION || typeof stored.privateKey !== "string") {
				return null;
			}
			const privateKey = base64UrlToBytes(stored.privateKey);
			return privateKey?.length === X25519_KEY_BYTES ? privateKey : null;
		} catch {
			return null;
		}
	}
}
