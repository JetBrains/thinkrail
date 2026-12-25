import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChannelKeys, wsTransport } from "@thinkrail/channel";
import type { AccessRelayStatus } from "@thinkrail/contracts";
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
