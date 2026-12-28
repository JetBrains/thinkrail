import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostIdOf } from "../people";
import {
	mintPairingToken,
	PAIRING_TOKEN_TTL_MS,
	RelayFullError,
	RelayHosts,
	readLinkRecord,
	redeemPairingToken,
	writeLinkRecord,
} from "./store";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "trpi-relay-store-"));
	dirs.push(dir);
	return dir;
}

const key = (): string =>
	generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x ?? "";

test("paired hosts get the lowest free port outside the relay's own and survive a restart", () => {
	const dir = tempDir();
	const hosts = new RelayHosts(dir, { first: 8443, last: 8445 }, [8444], () => 1);
	const first = hosts.pair(key(), "Mac");
	const second = hosts.pair(key(), "Studio");
	expect([first.port, second.port]).toEqual([8443, 8445]);
	expect(first.hostId).toBe(hostIdOf(first.publicKey));
	expect(() => hosts.pair(key(), "Third")).toThrow(RelayFullError);
	expect(statSync(join(dir, "hosts.json")).mode & 0o777).toBe(0o600);
	const reloaded = new RelayHosts(dir, { first: 8443, last: 8445 }, [8444], () => 2);
	expect(reloaded.all()).toEqual([first, second]);
	expect(reloaded.byKey(second.publicKey)).toEqual(second);
	expect(reloaded.byId(first.hostId)).toEqual(first);
});

test("an unpaired host is forgotten for good, across a restart, and its port goes back to the range", () => {
	const dir = tempDir();
	const hosts = new RelayHosts(dir, { first: 8443, last: 8444 }, [], () => 1);
	const mac = hosts.pair(key(), "Mac");
	hosts.pair(key(), "Studio");
	expect(hosts.unpair(mac.hostId)).toEqual(mac);
	expect(hosts.unpair(mac.hostId)).toBeUndefined();
	expect(hosts.byKey(mac.publicKey)).toBeUndefined();
	const reloaded = new RelayHosts(dir, { first: 8443, last: 8444 }, [], () => 2);
	expect(reloaded.all().map((host) => host.name)).toEqual(["Studio"]);
	expect(reloaded.pair(key(), "Laptop").port).toBe(mac.port);
});

test("a pairing or an unpairing that cannot be saved changes nothing", () => {
	const dir = tempDir();
	const hosts = new RelayHosts(dir, { first: 8443, last: 8444 }, [], () => 1);
	const mac = hosts.pair(key(), "Mac");
	rmSync(join(dir, "hosts.json"));
	mkdirSync(join(dir, "hosts.json"));
	const studio = key();
	expect(() => hosts.pair(studio, "Studio")).toThrow();
	expect(hosts.byKey(studio)).toBeUndefined();
	expect(() => hosts.unpair(mac.hostId)).toThrow();
	expect(hosts.all()).toEqual([mac]);
});

test("a corrupt hosts file is set aside and the relay starts with none", () => {
	const dir = tempDir();
	writeFileSync(join(dir, "hosts.json"), "{");
	expect(new RelayHosts(dir, { first: 1, last: 2 }, [], () => 7).all()).toEqual([]);
	expect(readdirSync(dir)).toContain("hosts.json.corrupt-7");
});

test("a pairing token works once, before it expires, and a new one replaces it", () => {
	const dir = tempDir();
	let clock = 1_000;
	const now = () => clock;
	const { token, expiresAt } = mintPairingToken(dir, now);
	expect(expiresAt).toBe(1_000 + PAIRING_TOKEN_TTL_MS);
	expect(redeemPairingToken(dir, "wrong", now)).toBe(false);
	expect(redeemPairingToken(dir, token, now)).toBe(true);
	expect(redeemPairingToken(dir, token, now)).toBe(false);

	const replaced = mintPairingToken(dir, now);
	const current = mintPairingToken(dir, now);
	expect(redeemPairingToken(dir, replaced.token, now)).toBe(false);
	clock = current.expiresAt;
	expect(redeemPairingToken(dir, current.token, now)).toBe(false);
	expect(readdirSync(dir).join()).not.toContain(current.token);
});

test("a host remembers its relay link and its assignment, and forgets it on unlink", () => {
	const dir = tempDir();
	expect(readLinkRecord(dir)).toBeNull();
	writeLinkRecord({ url: "wss://relay#k" }, dir);
	expect(readLinkRecord(dir)).toEqual({ url: "wss://relay#k" });
	const assignment = {
		hostId: "abc",
		browserUrl: "https://relay:8443",
		clientUrl: "wss://relay/c/abc",
	};
	writeLinkRecord({ url: "wss://relay#k", assignment }, dir);
	expect(readLinkRecord(dir)).toEqual({ url: "wss://relay#k", assignment });
	writeLinkRecord(null, dir);
	expect(readLinkRecord(dir)).toBeNull();
	expect(existsSync(join(dir, "link.json"))).toBe(false);
});
