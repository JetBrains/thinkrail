import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTlsStore, tlsDir } from "./store";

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

test("writes a certificate and its 0600 key, and refuses names that leave the folder", () => {
	const store = createTlsStore(dir);
	expect(store.readCertificate("203.0.113.5")).toBeNull();
	store.writeCertificate("203.0.113.5", { cert: "CERT", key: "KEY" });
	expect(store.readCertificate("203.0.113.5")).toEqual({ cert: "CERT", key: "KEY" });
	expect(statSync(join(dir, "203.0.113.5.key")).mode & 0o777).toBe(0o600);
	expect(() => store.writeCertificate("../escape", { cert: "", key: "" })).toThrow(TypeError);
	expect(existsSync(join(dir, "..", "escape.pem"))).toBe(false);
});

test("defaults to <dataDir>/tls", () => {
	expect(tlsDir()).toMatch(/[/\\]tls$/);
	expect(createTlsStore().dir).toBe(tlsDir());
});
