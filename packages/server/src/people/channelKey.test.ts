import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyBinding } from "@thinkrail/channel";
import { base64UrlToBytes } from "@thinkrail/contracts";
import { HostChannelKey } from "./channelKey";
import { loadIdentity } from "./identity";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "thinkrail-people-channel-key-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const signingKey = (dir: string): Uint8Array =>
	base64UrlToBytes(loadIdentity(dir).publicKey) ?? new Uint8Array();

test("a stable channel key bound to the host identity, persisted 0600", async () => {
	const keys = await new HostChannelKey(dir, loadIdentity(dir)).keys();
	expect(verifyBinding(signingKey(dir), keys.staticPublicKey, keys.binding)).toBe(true);
	if (process.platform !== "win32") {
		expect(statSync(join(dir, "channel-key.json")).mode & 0o777).toBe(0o600);
	}
	const again = await new HostChannelKey(dir, loadIdentity(dir)).keys();
	expect(again.staticPublicKey).toEqual(keys.staticPublicKey);
	expect(again.binding).toEqual(keys.binding);
});

test("a regenerated identity rebinds the same channel key; a corrupt file makes a new one", async () => {
	const first = await new HostChannelKey(dir, loadIdentity(dir)).keys();
	writeFileSync(join(dir, "identity.json"), "not json");
	const rebound = await new HostChannelKey(dir, loadIdentity(dir)).keys();
	expect(rebound.staticPublicKey).toEqual(first.staticPublicKey);
	expect(verifyBinding(signingKey(dir), rebound.staticPublicKey, rebound.binding)).toBe(true);
	expect(verifyBinding(signingKey(dir), first.staticPublicKey, first.binding)).toBe(false);
	writeFileSync(join(dir, "channel-key.json"), "{}");
	const fresh = await new HostChannelKey(dir, loadIdentity(dir)).keys();
	expect(fresh.staticPublicKey).not.toEqual(first.staticPublicKey);
});
