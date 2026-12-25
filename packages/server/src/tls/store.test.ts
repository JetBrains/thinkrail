import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTlsStore, tlsDir } from "./store";

const chainOf = (body: string): string =>
	`-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
const OLD = { cert: chainOf("OLD"), key: "OLD KEY\n" };

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "trpi-tls-store-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("persists one ES256 account key 0600 and reloads it", () => {
	const key = createTlsStore(dir).accountKey();
	expect(key.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
	expect(statSync(join(dir, "account.json")).mode & 0o777).toBe(0o600);
	const reloaded = createTlsStore(dir).accountKey();
	expect(reloaded.export({ format: "jwk" })).toEqual(key.export({ format: "jwk" }));
});

test("sets an unreadable account file aside and creates a new key", () => {
	writeFileSync(join(dir, "account.json"), "{ not json");
	createTlsStore(dir).accountKey();
	expect(readdirSync(dir).some((name) => name.startsWith("account.json.corrupt-"))).toBe(true);
	expect(statSync(join(dir, "account.json")).mode & 0o777).toBe(0o600);
});

test("writes a certificate with its key in one 0600 file, and refuses names that leave the folder", () => {
	const store = createTlsStore(dir);
	expect(store.readCertificate("203.0.113.5")).toBeNull();
	store.writeCertificate("203.0.113.5", OLD);
	expect(store.readCertificate("203.0.113.5")).toEqual(OLD);
	expect(statSync(join(dir, "203.0.113.5.pem")).mode & 0o777).toBe(0o600);
	expect(() => store.writeCertificate("../escape", { cert: "", key: "" })).toThrow(TypeError);
	expect(existsSync(join(dir, "..", "escape.pem"))).toBe(false);
});

test.skipIf(process.platform === "win32")(
	"a certificate that cannot be written leaves the previous pair whole",
	() => {
		createTlsStore(dir).writeCertificate("203.0.113.5", OLD);
		const renewed = { cert: chainOf("N".repeat(256 * 1024)), key: "NEW KEY\n" };
		const renewedPath = join(dir, "renewed.json");
		writeFileSync(renewedPath, JSON.stringify(renewed));
		const script = `
			const { createTlsStore } = await import(${JSON.stringify(join(import.meta.dir, "store.ts"))});
			try {
				const renewed = await Bun.file(${JSON.stringify(renewedPath)}).json();
				createTlsStore(${JSON.stringify(dir)}).writeCertificate("203.0.113.5", renewed);
			} catch (error) {
				console.log(error.code);
			}`;
		const limited = Bun.spawnSync(
			["sh", "-c", 'ulimit -f 64; exec "$0" -e "$1"', process.execPath, script],
			{ cwd: import.meta.dir },
		);
		expect(limited.stdout.toString().trim()).toBe("EFBIG");
		expect(createTlsStore(dir).readCertificate("203.0.113.5")).toEqual(OLD);
	},
);

test("defaults to <dataDir>/tls", () => {
	expect(tlsDir()).toMatch(/[/\\]tls$/);
	expect(createTlsStore().dir).toBe(tlsDir());
});
