import {
	createHash,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	type KeyObject,
	sign,
	verify,
} from "node:crypto";
import { join } from "node:path";
import { base64UrlToBytes, isAccessKey } from "@thinkrail/contracts";
import { readSecretFile, writeSecretFile } from "./secretFile";

const IDENTITY_FILE = "identity.json";
const IDENTITY_VERSION = 1;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

interface StoredIdentity {
	version: number;
	privateKeyPem: string;
	publicKey: string;
}

/** The host's long-term Ed25519 identity, which every device proof is bound to. */
export interface HostIdentity {
	/** base64url raw Ed25519 public key (32 bytes). */
	readonly publicKey: string;
	/** The first 16 base32 characters of SHA-256(public key), lowercase: a stable name for this host. */
	readonly hostId: string;
	/** Four groups of four hex digits of SHA-256(public key), for a person to compare by eye. */
	readonly fingerprint: string;
	/** base64url SHA-256(public key), which claim and invite links carry for a client to check. */
	readonly linkFingerprint: string;
	sign(data: Uint8Array): Uint8Array;
}

function rawPublicKey(key: KeyObject): string {
	const jwk = key.export({ format: "jwk" });
	if (typeof jwk.x !== "string") throw new Error("Ed25519 public key without jwk.x");
	return jwk.x;
}

function digestOf(publicKey: string): Buffer {
	const bytes = base64UrlToBytes(publicKey);
	if (!bytes) throw new Error("public key is not base64url");
	return createHash("sha256").update(bytes).digest();
}

function base32(bytes: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let out = "";
	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
	return out;
}

export function hostIdOf(publicKey: string): string {
	return base32(digestOf(publicKey)).slice(0, 16);
}

export function linkFingerprintOf(publicKey: string): string {
	return digestOf(publicKey).toString("base64url");
}

export function fingerprintOf(publicKey: string): string {
	const hex = digestOf(publicKey).toString("hex").slice(0, 16).toUpperCase();
	return (hex.match(/.{4}/g) ?? []).join(" ");
}

/** Whether `signature` is `publicKey`'s Ed25519 signature over `data`; a malformed key or signature is false. */
export function verifySignature(
	publicKey: string,
	data: Uint8Array,
	signature: Uint8Array,
): boolean {
	if (!isAccessKey(publicKey)) return false;
	try {
		const key = createPublicKey({
			key: { kty: "OKP", crv: "Ed25519", x: publicKey },
			format: "jwk",
		});
		return verify(null, data, key, signature);
	} catch {
		return false;
	}
}

function readStored(path: string): { privateKey: KeyObject; publicKey: string } | null {
	try {
		const text = readSecretFile(path);
		if (text === null) return null;
		const stored = JSON.parse(text) as Partial<StoredIdentity>;
		if (stored.version !== IDENTITY_VERSION || typeof stored.privateKeyPem !== "string") {
			return null;
		}
		const privateKey = createPrivateKey(stored.privateKeyPem);
		const publicKey = rawPublicKey(createPublicKey(stored.privateKeyPem));
		return publicKey === stored.publicKey ? { privateKey, publicKey } : null;
	} catch {
		return null;
	}
}

function generate(path: string): { privateKey: KeyObject; publicKey: string } {
	const pair = generateKeyPairSync("ed25519");
	const publicKey = rawPublicKey(pair.publicKey);
	const stored: StoredIdentity = {
		version: IDENTITY_VERSION,
		privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
		publicKey,
	};
	writeSecretFile(path, `${JSON.stringify(stored, null, "\t")}\n`);
	return { privateKey: pair.privateKey, publicKey };
}

/** Loads the identity from `<dir>/identity.json`, creating it (0600) on first use or when it is corrupt. */
export function loadIdentity(dir: string): HostIdentity {
	const path = join(dir, IDENTITY_FILE);
	const { privateKey, publicKey } = readStored(path) ?? generate(path);
	return {
		publicKey,
		hostId: hostIdOf(publicKey),
		fingerprint: fingerprintOf(publicKey),
		linkFingerprint: linkFingerprintOf(publicKey),
		sign: (data) => new Uint8Array(sign(null, data, privateKey)),
	};
}
