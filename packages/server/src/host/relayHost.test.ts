import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChannelKeys, encodeHttpResponseHead, wsTransport } from "@thinkrail/channel";
import type { AccessRelayStatus } from "@thinkrail/contracts";
import { readLinkRecord, writeLinkRecord } from "../relay";
import { testHostKeys, testRelay } from "../relay/testRelay";
import { createRelayHosting, type RelayHosting, type RelayHostingOptions } from "./relayHost";
import { until } from "./testFixtures";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "trpi-relay-host-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

async function runningRelay() {
	const running = await testRelay();
	cleanup.push(() => running.stop());
	return running.relay;
}

function hosting(dir: string, keys: ChannelKeys, options: Partial<RelayHostingOptions> = {}) {
	const seen: (AccessRelayStatus | null)[] = [];
	const dialed: string[] = [];
	let started: RelayHosting | null = null;
	const host = createRelayHosting({
		name: () => "Mac",
		keys: async () => keys,
		onStream: (stream) => stream.reset(1002),
		onChange: () => seen.push(started?.status()?.status ?? null),
		dir,
		connect: (url) => {
			dialed.push(url);
			return wsTransport(new WebSocket(url));
		},
		standbyMs: 50,
		...options,
	});
	started = host;
	cleanup.push(() => host.stop());
	return {
		host,
		seen,
		dialed,
		status: () => host.status()?.status ?? null,
		connected: () => until(() => host.status()?.status === "connected", "the relay link"),
	};
}

test("a link that cannot be saved stays up", async () => {
	const relay = await runningRelay();
	const dir = join(tempDir(), "file");
	writeFileSync(dir, "");
	const mac = hosting(dir, await testHostKeys());
	mac.host.link(relay.url, relay.mintPairingToken().token);
	await mac.connected();
	await Bun.sleep(20);
	expect(mac.status()).toBe("connected");
});

test("leaving a relay, or choosing another, never reads as a refusal", async () => {
	const [first, second] = [await runningRelay(), await runningRelay()];
	const mac = hosting(tempDir(), await testHostKeys());
	mac.host.link(first.url, first.mintPairingToken().token);
	await mac.connected();
	mac.seen.length = 0;
	mac.host.link(second.url, second.mintPairingToken().token);
	await mac.connected();
	await until(() => first.hosts()[0]?.online === false, "the first relay's link to close");
	expect(mac.seen).toEqual(["connecting", "connected"]);
	mac.seen.length = 0;
	mac.host.unlink();
	await until(() => second.hosts()[0]?.online === false, "the second relay's link to close");
	expect(mac.seen).toEqual([null]);
});

test("the reply to a request that leaves the relay still crosses the link", async () => {
	const relay = await runningRelay();
	const mac = hosting(tempDir(), await testHostKeys(), {
		onStream(stream) {
			mac.host.unlink();
			void Promise.resolve().then(async () => {
				await stream.write(encodeHttpResponseHead({ status: 200, headers: [] }));
				stream.end();
			});
		},
	});
	mac.host.link(relay.url, relay.mintPairingToken().token);
	await mac.connected();
	expect((await fetch(mac.host.browserUrl() ?? "")).status).toBe(200);
	await until(() => relay.hosts()[0]?.online === false, "the link to close");
});

test("leaving a relay while pairing with it registers nothing there and leaves the token usable", async () => {
	const relay = await runningRelay();
	const keys = await testHostKeys();
	const { token } = relay.mintPairingToken();
	const dialing = Promise.withResolvers<void>();
	const mac = hosting(tempDir(), keys, {
		connect(url) {
			dialing.resolve();
			return wsTransport(new WebSocket(url));
		},
	});
	mac.host.link(relay.url, token);
	await dialing.promise;
	mac.host.unlink();
	await Bun.sleep(300);
	expect(relay.hosts()).toEqual([]);
	mac.host.link(relay.url, token);
	await mac.connected();
});

test("a start with a relay of its own dials that one, not the remembered one", async () => {
	const relay = await runningRelay();
	const dir = tempDir();
	const remembered = await runningRelay();
	writeLinkRecord({ url: remembered.url }, dir);
	const mac = hosting(dir, await testHostKeys(), {
		link: { url: relay.url, token: relay.mintPairingToken().token },
	});
	await mac.connected();
	expect(mac.dialed).toHaveLength(1);
	expect(readLinkRecord(dir)?.url).toBe(relay.url);
});
