import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PairedHost } from "@thinkrail/channel/link";
import { bytesToBase64Url } from "@thinkrail/contracts";
import { findHost, readHosts, saveHost } from "./store";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function storeDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "tr-attach-store-"));
	dirs.push(dir);
	return dir;
}

const key = (fill: number) => bytesToBase64Url(new Uint8Array(32).fill(fill));

const paired = (overrides: Partial<PairedHost> = {}): PairedHost => ({
	origin: "https://work.example",
	hostId: "aaaaaaaaaaaaaaaa",
	hostName: "work-server",
	fingerprint: "ABCD EF01 2345 6789",
	pins: { signingPublicKey: key(1), channelPublicKey: key(2) },
	...overrides,
});

test("pairing a host again replaces its entry and keeps one per host", () => {
	const dir = storeDir();
	saveHost(dir, paired(), 1);
	const moved = paired({
		origin: "https://moved.example",
		pins: { signingPublicKey: key(1), channelPublicKey: key(3) },
	});
	expect(saveHost(dir, moved, 2).name).toBe("work-server");
	expect(readHosts(dir)).toEqual([{ ...moved, name: "work-server", pairedAt: 2 }]);
});

test("a host with another key never replaces a saved one", () => {
	const dir = storeDir();
	const saved = saveHost(dir, paired(), 1);
	const other = paired({
		origin: "https://other.example",
		pins: { signingPublicKey: key(9), channelPublicKey: key(2) },
	});
	expect(() => saveHost(dir, other, 2)).toThrow("another key");
	expect(readHosts(dir)).toEqual([saved]);
});

test("a saved name wins over another host's address, and a shared address names no host", () => {
	const dir = storeDir();
	const save = (hostName: string, origin: string, fill: number) =>
		saveHost(
			dir,
			paired({
				hostName,
				origin,
				hostId: String(fill).repeat(16),
				pins: { signingPublicKey: key(fill), channelPublicKey: key(fill) },
			}),
			fill,
		);
	const first = save("first", "http://box:24242", 1);
	const box = save("box", "http://other:24242", 2);
	const hosts = readHosts(dir);
	expect(findHost(hosts, "box")).toEqual(box);
	expect(findHost(hosts, "OTHER")).toEqual(box);
	expect(findHost(hosts, first.hostId)).toEqual(first);
	expect(findHost(hosts, "http://box:24242/")).toEqual(first);
	save("second", "http://other:24243", 3);
	expect(findHost(readHosts(dir), "other")).toBeUndefined();
});
