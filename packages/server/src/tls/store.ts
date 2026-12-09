import { createPrivateKey, generateKeyPairSync, type KeyObject, randomUUID } from "node:crypto";
import {
	closeSync,
	fchmodSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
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
const SECRET_MODE = 0o600;
const PUBLIC_MODE = 0o644;
const DIR_MODE = 0o700;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export function tlsDir(): string {
	return join(dataDir(), "tls");
}

function writeAtomic(dir: string, file: string, content: string, mode: number): void {
	mkdirSync(dir, { recursive: true, mode: DIR_MODE });
	const target = join(dir, file);
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		const fd = openSync(temporary, "w", mode);
		try {
			fchmodSync(fd, mode);
			writeFileSync(fd, content);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(temporary, target);
	} finally {
		rmSync(temporary, { force: true });
	}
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

	return {
		dir,
		accountKey() {
			if (account) return account;
			const path = join(dir, ACCOUNT_FILE);
			account = readAccountKey(path);
			if (account) return account;
			const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
			const record = { version: ACCOUNT_VERSION, key: privateKey.export({ format: "jwk" }) };
			writeAtomic(dir, ACCOUNT_FILE, `${JSON.stringify(record, null, "\t")}\n`, SECRET_MODE);
			account = privateKey;
			return account;
		},
		readCertificate(name) {
			const stem = join(dir, checkedName(name));
			try {
				return {
					cert: readFileSync(`${stem}.pem`, "utf8"),
					key: readFileSync(`${stem}.key`, "utf8"),
				};
			} catch {
				return null;
			}
		},
		writeCertificate(name, { cert, key }) {
			const stem = checkedName(name);
			writeAtomic(dir, `${stem}.key`, key, SECRET_MODE);
			writeAtomic(dir, `${stem}.pem`, cert, PUBLIC_MODE);
		},
	};
}
