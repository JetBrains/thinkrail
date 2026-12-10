import { afterEach, beforeEach, expect, test } from "bun:test";
import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { p256Jwk } from "./keys";
import { loadVapidKeys, vapidAuthorization } from "./vapid";

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
let root: string;
let dir: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "thinkrail-push-vapid-"));
	dir = join(root, "push");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function decodeJson(part: string | undefined): unknown {
	return JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8"));
}

test("the key pair is created once, owner-only, and reloaded unchanged", () => {
	const created = loadVapidKeys(dir);
	const point = Buffer.from(created.applicationServerKey, "base64url");

	expect(point.length).toBe(65);
	expect(point[0]).toBe(0x04);
	expect(statSync(join(dir, "vapid.json")).mode & 0o777).toBe(0o600);
	expect(statSync(dir).mode & 0o777).toBe(0o700);
	expect(loadVapidKeys(dir).applicationServerKey).toBe(created.applicationServerKey);
	expect(readdirSync(dir)).toEqual(["vapid.json"]);
});

test("an unreadable key file is set aside and replaced", () => {
	const first = loadVapidKeys(dir);
	writeFileSync(join(dir, "vapid.json"), JSON.stringify({ version: 1, privateKey: "AAAA" }));

	const second = loadVapidKeys(dir);

	expect(second.applicationServerKey).not.toBe(first.applicationServerKey);
	expect(readdirSync(dir).filter((name) => name.startsWith("vapid.json.corrupt-"))).toHaveLength(1);
	const stored = JSON.parse(readFileSync(join(dir, "vapid.json"), "utf8"));
	expect(stored.version).toBe(1);
	expect(loadVapidKeys(dir).applicationServerKey).toBe(second.applicationServerKey);
});

test("the authorization is an ES256 JWT for the endpoint's origin that verifies with the public key", () => {
	const keys = loadVapidKeys(dir);
	const header = vapidAuthorization(
		keys,
		"https://push.example.net:8443/wpush/v2/abc?x=1",
		"mailto:owner@example.com",
		NOW,
	);

	const match = /^vapid t=([^,\s]+), k=([A-Za-z0-9_-]+)$/.exec(header);
	expect(match?.[2]).toBe(keys.applicationServerKey);
	const [encodedHeader, encodedClaims, encodedSignature] = (match?.[1] ?? "").split(".");
	expect(decodeJson(encodedHeader)).toEqual({ typ: "JWT", alg: "ES256" });
	expect(decodeJson(encodedClaims)).toEqual({
		aud: "https://push.example.net:8443",
		exp: Math.floor(NOW / 1000) + 12 * 60 * 60,
		sub: "mailto:owner@example.com",
	});

	const publicKey = createPublicKey({
		key: p256Jwk(Buffer.from(keys.applicationServerKey, "base64url")),
		format: "jwk",
	});
	const signature = Buffer.from(encodedSignature ?? "", "base64url");
	expect(signature.length).toBe(64);
	const signed = Buffer.from(`${encodedHeader}.${encodedClaims}`);
	expect(verify("sha256", signed, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature)).toBe(
		true,
	);
	expect(
		verify(
			"sha256",
			Buffer.from("tampered"),
			{ key: publicKey, dsaEncoding: "ieee-p1363" },
			signature,
		),
	).toBe(false);
});

test("the subject must be a mailto: or https: URL", () => {
	const keys = loadVapidKeys(dir);
	const endpoint = "https://push.example.net/sub";
	expect(vapidAuthorization(keys, endpoint, "https://host.example", NOW)).toStartWith("vapid t=");
	expect(() => vapidAuthorization(keys, endpoint, "owner@example.com", NOW)).toThrow(TypeError);
	expect(() => vapidAuthorization(keys, endpoint, "http://host.example", NOW)).toThrow(TypeError);
});
