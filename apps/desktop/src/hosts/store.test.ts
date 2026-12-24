import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytesToBase64Url } from "@thinkrail/contracts";
import { loadDeviceIdentity, newDeviceIdentity } from "./deviceKeys";
import { HostStore, type SavedHost } from "./store";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function storeDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "tr-hosts-"));
	dirs.push(dir);
	return dir;
}

const key = (fill: number) => bytesToBase64Url(new Uint8Array(32).fill(fill));

function host(hostId: string, overrides: Partial<SavedHost> = {}): SavedHost {
	return {
		hostId,
		name: "devbox",
		fingerprint: "ABCD EF01 2345 6789",
		kind: "link",
		route: "https://devbox.example",
		pins: { signingPublicKey: key(1), channelPublicKey: key(2) },
		addedAt: 1,
		...overrides,
	};
}

test("a saved host and its device key survive a reload; the key file and the list are 0600", async () => {
	const dir = storeDir();
	const identity = await newDeviceIdentity();
	new HostStore(dir).save(host("aaaaaaaaaaaaaaaa"), identity.stored);
	const store = new HostStore(dir);
	expect(store.hosts()).toEqual([host("aaaaaaaaaaaaaaaa")]);
	const stored = store.key("aaaaaaaaaaaaaaaa");
	expect(stored).toEqual(identity.stored);
	if (process.platform !== "win32") {
		expect(statSync(join(dir, "keys", "aaaaaaaaaaaaaaaa.json")).mode & 0o777).toBe(0o600);
		expect(statSync(join(dir, "hosts.json")).mode & 0o777).toBe(0o600);
	}
	const reloaded = await loadDeviceIdentity(stored ?? identity.stored);
	expect(reloaded.deviceKey.publicKey).toBe(identity.deviceKey.publicKey);
	expect(reloaded.channelKeys.staticPublicKey).toEqual(identity.channelKeys.staticPublicKey);
	const message = new TextEncoder().encode("same signer");
	expect(await reloaded.deviceKey.sign(message)).toEqual(await identity.deviceKey.sign(message));
});

test("saving a host again replaces it; removing it drops its key", async () => {
	const dir = storeDir();
	const store = new HostStore(dir);
	const { stored } = await newDeviceIdentity();
	store.save(host("aaaaaaaaaaaaaaaa"), stored);
	store.save(
		host("bbbbbbbbbbbbbbbb", { kind: "ssh", ssh: { alias: "devbox", remotePort: 24242 } }),
		stored,
	);
	store.save(host("aaaaaaaaaaaaaaaa", { name: "renamed" }), stored);
	expect(store.hosts().map((one) => [one.hostId, one.name])).toEqual([
		["bbbbbbbbbbbbbbbb", "devbox"],
		["aaaaaaaaaaaaaaaa", "renamed"],
	]);
	store.remove("aaaaaaaaaaaaaaaa");
	expect(store.hosts().map((one) => one.hostId)).toEqual(["bbbbbbbbbbbbbbbb"]);
	expect(store.key("aaaaaaaaaaaaaaaa")).toBeNull();
});

test("a host with another key never replaces a saved one or its device key", async () => {
	const store = new HostStore(storeDir());
	const [first, second] = [await newDeviceIdentity(), await newDeviceIdentity()];
	store.save(host("aaaaaaaaaaaaaaaa"), first.stored);
	const other = host("aaaaaaaaaaaaaaaa", {
		route: "https://other.example",
		pins: { signingPublicKey: key(9), channelPublicKey: key(2) },
	});
	expect(() => store.save(other, second.stored)).toThrow("another key");
	expect(store.hosts()).toEqual([host("aaaaaaaaaaaaaaaa")]);
	expect(store.key("aaaaaaaaaaaaaaaa")).toEqual(first.stored);
});

test("an entry that does not validate, or whose key is gone, is left out rather than repaired", async () => {
	const dir = storeDir();
	const store = new HostStore(dir);
	const { stored } = await newDeviceIdentity();
	store.save(host("aaaaaaaaaaaaaaaa"), stored);
	const document = JSON.parse(readFileSync(join(dir, "hosts.json"), "utf8"));
	document.hosts.push(
		{ ...host("cccccccccccccccc"), route: "javascript:alert(1)" },
		{ ...host("dddddddddddddddd"), kind: "ssh", ssh: { alias: "-oProxyCommand=x", remotePort: 1 } },
		host("eeeeeeeeeeeeeeee"),
	);
	writeFileSync(join(dir, "hosts.json"), JSON.stringify(document));
	expect(store.hosts().map((one) => one.hostId)).toEqual(["aaaaaaaaaaaaaaaa"]);
	expect(() => store.save({ ...host("ffffffffffffffff"), route: "file:///etc" }, stored)).toThrow();
	expect(() => store.key("../../etc/passwd")).toThrow();
});
