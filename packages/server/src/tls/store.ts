import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { writeSecretFile } from "@thinkrail/shared/secretFile";
import { dataDir } from "../persistence";

export interface StoredCertificate {
	cert: string;
	key: string;
}

export interface TlsStore {
	readonly dir: string;
	accountKey(): KeyObject;
	readCertificate(name: string): StoredCertificate | null;
	writeCertificate(name: string, certificate: StoredCertificate): void;
}

const ACCOUNT_FILE = "account.json";
const ACCOUNT_VERSION = 1;
const CHAIN_START = "-----BEGIN CERTIFICATE-----";
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export function tlsDir(): string {
	return join(dataDir(), "tls");
}

function checkedName(name: string): string {
	if (!NAME.test(name)) throw new TypeError(`Invalid certificate name: ${name}`);
	return name;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function readAccountKey(path: string): KeyObject | null {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		const key = isRecord(parsed) && isRecord(parsed.key) ? parsed.key : {};
		const { kty, crv, x, y, d } = key;
		if (kty === "EC" && crv === "P-256" && [x, y, d].every((part) => typeof part === "string")) {
			return createPrivateKey({
				key: { kty, crv, x: String(x), y: String(y), d: String(d) },
				format: "jwk",
			});
		}
	} catch {}
	renameSync(path, `${path}.corrupt-${Date.now()}`);
	return null;
}

/** Account key and certificates under `dir` (default `<dataDir>/tls`), secrets written 0600. */
export function createTlsStore(dir: string = tlsDir()): TlsStore {
	let account: KeyObject | null = null;
	const pairPath = (name: string): string => join(dir, `${checkedName(name)}.pem`);

	return {
		dir,
		accountKey() {
			if (account) return account;
			const path = join(dir, ACCOUNT_FILE);
			account = readAccountKey(path);
			if (account) return account;
			const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
			const record = { version: ACCOUNT_VERSION, key: privateKey.export({ format: "jwk" }) };
			writeSecretFile(path, `${JSON.stringify(record, null, "\t")}\n`);
			account = privateKey;
			return account;
		},
		readCertificate(name) {
			const path = pairPath(name);
			try {
				const pair = readFileSync(path, "utf8");
				const chainAt = pair.indexOf(CHAIN_START);
				return chainAt > 0 ? { key: pair.slice(0, chainAt), cert: pair.slice(chainAt) } : null;
			} catch {
				return null;
			}
		},
		writeCertificate(name, { cert, key }) {
			writeSecretFile(pairPath(name), `${key}${cert}`);
		},
	};
}
