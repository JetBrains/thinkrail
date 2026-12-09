import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprintOf, hostIdOf, loadIdentity, verifySignature } from "./identity";
import { OWNER_TOKEN_ENV, OwnerToken, readOwnerToken } from "./ownerToken";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "thinkrail-people-identity-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("loadIdentity", () => {
	test("creates a stable identity, persisted 0600", () => {
		const first = loadIdentity(dir);
		expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(first.hostId).toMatch(/^[a-z2-7]{16}$/);
		expect(first.fingerprint).toMatch(/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/);
		if (process.platform !== "win32") {
			expect(statSync(join(dir, "identity.json")).mode & 0o777).toBe(0o600);
		}
		const second = loadIdentity(dir);
		expect(second.publicKey).toBe(first.publicKey);
		expect(second.hostId).toBe(hostIdOf(first.publicKey));
		expect(second.fingerprint).toBe(fingerprintOf(first.publicKey));
	});

	test("signs what its public key verifies and nothing else", () => {
		const identity = loadIdentity(dir);
		const data = new TextEncoder().encode("challenge");
		const signature = identity.sign(data);
		expect(verifySignature(identity.publicKey, data, signature)).toBe(true);
		expect(verifySignature(identity.publicKey, new TextEncoder().encode("other"), signature)).toBe(
			false,
		);
		expect(verifySignature("not-a-key", data, signature)).toBe(false);
	});

	test("regenerates a corrupt or mismatched file", () => {
		const first = loadIdentity(dir).publicKey;
		writeFileSync(join(dir, "identity.json"), "not json");
		const second = loadIdentity(dir).publicKey;
		expect(second).not.toBe(first);
		const stored = JSON.parse(readFileSync(join(dir, "identity.json"), "utf8"));
		writeFileSync(join(dir, "identity.json"), JSON.stringify({ ...stored, publicKey: first }));
		expect(loadIdentity(dir).publicKey).not.toBe(first);
	});
});

describe("OwnerToken", () => {
	test("persists a random token 0600 and matches only it", () => {
		const token = new OwnerToken(dir, {});
		expect(token.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
		if (process.platform !== "win32") {
			expect(statSync(join(dir, "owner-token")).mode & 0o777).toBe(0o600);
		}
		expect(new OwnerToken(dir, {}).value).toBe(token.value);
		expect(token.matches(token.value)).toBe(true);
		expect(token.matches(`${token.value}x`)).toBe(false);
		expect(token.matches("")).toBe(false);
		expect(token.matches(null)).toBe(false);
	});

	test("takes the environment override, and a rotation replaces both", () => {
		const token = new OwnerToken(dir, {
			[OWNER_TOKEN_ENV]: "e2e-owner-token-0123456789-abcdefghij",
		});
		expect(token.value).toBe("e2e-owner-token-0123456789-abcdefghij");
		const rotated = token.rotate();
		expect(rotated).not.toBe("e2e-owner-token-0123456789-abcdefghij");
		expect(token.matches("e2e-owner-token-0123456789-abcdefghij")).toBe(false);
		expect(token.matches(rotated)).toBe(true);
		expect(new OwnerToken(dir, {}).value).toBe(rotated);
	});

	test("reads the token a host uses without creating one", () => {
		expect(readOwnerToken(dir, {})).toBeNull();
		const token = new OwnerToken(dir, {});
		expect(readOwnerToken(dir, {})).toBe(token.value);
		expect(readOwnerToken(dir, { [OWNER_TOKEN_ENV]: " override-0123456789-abcdefghij " })).toBe(
			"override-0123456789-abcdefghij",
		);
	});
});
