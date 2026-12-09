import {
	createECDH,
	createPrivateKey,
	generateKeyPairSync,
	type KeyObject,
	sign,
} from "node:crypto";
import { join } from "node:path";
import { createPrivateJson, isObject, pushDir, readJsonFile, setAside } from "./files";
import { base64url, decodeBase64url, p256Jwk } from "./keys";

const VAPID_FILE = "vapid.json";
const VAPID_VERSION = 1;
const P256_SCALAR_BYTES = 32;
const JWT_LIFETIME_SECONDS = 12 * 60 * 60;

/** The host's own VAPID identity (RFC 8292). */
export interface VapidKeys {
	readonly applicationServerKey: string;
	readonly privateKey: KeyObject;
}

function keysFromScalar(d: string): VapidKeys {
	const scalar = decodeBase64url(d, P256_SCALAR_BYTES);
	if (scalar === null) throw new TypeError("a VAPID private key is a 32-octet P-256 scalar");
	const ecdh = createECDH("prime256v1");
	ecdh.setPrivateKey(scalar);
	const point = ecdh.getPublicKey();
	return {
		applicationServerKey: base64url(point),
		privateKey: createPrivateKey({ key: p256Jwk(point, d), format: "jwk" }),
	};
}

function storedKeys(value: unknown): VapidKeys | null {
	if (!isObject(value) || value.version !== VAPID_VERSION || typeof value.privateKey !== "string") {
		return null;
	}
	try {
		return keysFromScalar(value.privateKey);
	} catch {
		return null;
	}
}

function newScalar(): string {
	const { d } = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
		format: "jwk",
	});
	if (d === undefined) throw new Error("P-256 key generation returned no private scalar");
	return d;
}

/** Loads `<dir>/vapid.json`, creating the key pair (0600) on first use. */
export function loadVapidKeys(dir: string = pushDir()): VapidKeys {
	const file = join(dir, VAPID_FILE);
	const stored = readJsonFile(file);
	if (stored.found) {
		const keys = storedKeys(stored.value);
		if (keys !== null) return keys;
		setAside(file);
	}
	const privateKey = newScalar();
	if (createPrivateJson(file, { version: VAPID_VERSION, privateKey })) {
		return keysFromScalar(privateKey);
	}
	const winner = readJsonFile(file);
	const keys = winner.found ? storedKeys(winner.value) : null;
	if (keys === null) throw new Error(`${VAPID_FILE} was created concurrently without a valid key`);
	return keys;
}

function isVapidSubject(subject: string): boolean {
	if (!URL.canParse(subject)) return false;
	const { protocol } = new URL(subject);
	return protocol === "mailto:" || protocol === "https:";
}

function encodedJson(value: unknown): string {
	return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function vapidAuthorization(
	keys: VapidKeys,
	endpoint: string,
	subject: string,
	now: number,
): string {
	if (!isVapidSubject(subject)) throw new TypeError("a VAPID subject is a mailto: or https: URL");
	const claims = {
		aud: new URL(endpoint).origin,
		exp: Math.floor(now / 1000) + JWT_LIFETIME_SECONDS,
		sub: subject,
	};
	const signingInput = `${encodedJson({ typ: "JWT", alg: "ES256" })}.${encodedJson(claims)}`;
	const signature = sign("sha256", Buffer.from(signingInput), {
		key: keys.privateKey,
		dsaEncoding: "ieee-p1363",
	});
	return `vapid t=${signingInput}.${base64url(signature)}, k=${keys.applicationServerKey}`;
}
