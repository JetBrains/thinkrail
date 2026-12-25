import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type ChannelKeys,
	type ChannelTransport,
	encodeHttpResponseHead,
	wsTransport,
} from "@thinkrail/channel";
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

test("leaving a relay before it admitted the host registers nothing there and leaves the token usable", async () => {
	const relay = await runningRelay();
	const keys = await testHostKeys();
	const { token } = relay.mintPairingToken();
	const dialing = Promise.withResolvers<WebSocket>();
	const mac = hosting(tempDir(), keys, {
		connect(url) {
			const socket = new WebSocket(url);
			dialing.resolve(socket);
			return wsTransport(socket);
		},
	});
	mac.host.link(relay.url, token);
	const socket = await dialing.promise;
	mac.host.unlink();
	expect(socket.readyState).toBeGreaterThanOrEqual(WebSocket.CLOSING);
	await Bun.sleep(300);
	expect(relay.hosts()).toEqual([]);
	mac.host.link(relay.url, token);
	await mac.connected();
});

/** Holds back the relay's answer that admits the host. */
function withoutAdmission(url: string, held: () => void): ChannelTransport {
	const transport = wsTransport(new WebSocket(url));
	let messages = 0;
	return {
		...transport,
		onMessage: (listener) =>
			transport.onMessage((bytes) => {
				messages += 1;
				if (messages === 1) listener(bytes);
				else held();
			}),
	};
}

test("a pairing given up after the relay admitted the host stays there, so the same host returns without a new token", async () => {
	const relay = await runningRelay();
	const keys = await testHostKeys();
	const admitted = Promise.withResolvers<void>();
	let holding = true;
	const mac = hosting(tempDir(), keys, {
		connect: (url) =>
			holding ? withoutAdmission(url, admitted.resolve) : wsTransport(new WebSocket(url)),
	});
	const { token } = relay.mintPairingToken();
	mac.host.link(relay.url, token);
	await admitted.promise;
	expect(mac.status()).toBe("connecting");
	mac.host.unlink();
	await Bun.sleep(100);
	const [kept] = relay.hosts();
	expect(kept?.online).toBe(false);
	holding = false;
	mac.host.link(relay.url);
	await mac.connected();
	await until(() => relay.hosts()[0]?.online === true, "the relay to hear the host");
	expect(relay.hosts().map(({ hostId }) => hostId)).toEqual([kept?.hostId ?? ""]);
	expect(mac.host.browserUrl()).toBe(kept?.browserUrl ?? null);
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

test("a waiting process follows what the active one on its folder chose: it never brings a left relay back", async () => {
	const [first, second] = [await runningRelay(), await runningRelay()];
	const keys = await testHostKeys();
	for (const choice of ["leave", "switch"] as const) {
		const dir = tempDir();
		const waiting = hosting(dir, keys);
		waiting.host.link(first.url, first.mintPairingToken().token);
		await waiting.connected();
		const active = hosting(dir, keys);
		await until(() => waiting.status() === "replaced", "the older process to wait");
		if (choice === "leave") active.host.unlink();
		else {
			active.host.link(second.url, second.mintPairingToken().token);
			await active.connected();
		}
		const chosen = readLinkRecord(dir);
		expect(chosen?.url).toBe(choice === "leave" ? undefined : second.url);
		await until(() => waiting.status() === null, "the waiting process to let go");
		await Bun.sleep(200);
		expect(first.hosts()[0]?.online).toBe(false);
		expect(waiting.status()).toBeNull();
		expect(readLinkRecord(dir)).toEqual(chosen);
	}
});

test("a choice made while the waiting process is already asking wins too", async () => {
	const relay = await runningRelay();
	const keys = await testHostKeys();
	const dir = tempDir();
	const waiting = hosting(dir, keys, {
		connect: (url) => {
			const transport = wsTransport(new WebSocket(url));
			if (leaves) writeLinkRecord(null, dir);
			return transport;
		},
	});
	let leaves = false;
	waiting.host.link(relay.url, relay.mintPairingToken().token);
	await waiting.connected();
	const active = hosting(dir, keys);
	await until(() => waiting.status() === "replaced", "the older process to wait");
	leaves = true;
	active.host.stop();
	await until(() => waiting.status() === null, "the waiting process to let go");
	await until(() => relay.hosts()[0]?.online === false, "its link to close");
	expect(readLinkRecord(dir)).toBeNull();
});

test("a waiting process on a copied folder stops asking a relay that forgot the host", async () => {
	const relay = await runningRelay();
	const keys = await testHostKeys();
	const [own, copied] = [tempDir(), tempDir()];
	const waiting = hosting(copied, keys);
	waiting.host.link(relay.url, relay.mintPairingToken().token);
	await waiting.connected();
	const active = hosting(own, keys);
	active.host.link(relay.url);
	await until(() => waiting.status() === "replaced", "the copy to wait");
	await active.host.unpair();
	await until(() => waiting.status() === "refused", "the copy to stop");
	const { length } = waiting.dialed;
	await Bun.sleep(200);
	expect(waiting.dialed).toHaveLength(length);
});

test("leaving a relay that could never be saved still ends the link", async () => {
	const relay = await runningRelay();
	const dir = join(tempDir(), "file");
	writeFileSync(dir, "");
	const mac = hosting(dir, await testHostKeys());
	mac.host.link(relay.url, relay.mintPairingToken().token);
	await mac.connected();
	mac.host.unlink();
	expect(mac.status()).toBeNull();
	await until(() => relay.hosts()[0]?.online === false, "the link to close");
});

test("a choice that could not be saved is saved once the folder can be written", async () => {
	const relay = await runningRelay();
	const dir = join(tempDir(), "file");
	writeFileSync(dir, "");
	const mac = hosting(dir, await testHostKeys());
	mac.host.link(relay.url, relay.mintPairingToken().token);
	await mac.connected();
	rmSync(dir);
	await until(() => readLinkRecord(dir)?.assignment !== undefined, "the choice to be saved");
	expect(mac.status()).toBe("connected");
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"on a folder that turned read-only a switch changes nothing, and leaving ends the link and says it was not forgotten",
	async () => {
		const [first, second] = [await runningRelay(), await runningRelay()];
		const dir = tempDir();
		const mac = hosting(dir, await testHostKeys());
		mac.host.link(first.url, first.mintPairingToken().token);
		await mac.connected();
		chmodSync(dir, 0o500);
		cleanup.push(() => chmodSync(dir, 0o700));
		const { token } = second.mintPairingToken();
		expect(() => mac.host.link(second.url, token)).toThrow(
			expect.objectContaining({ code: "RELAY_NOT_SAVED" }),
		);
		await Bun.sleep(100);
		expect(mac.host.status()).toMatchObject({ url: first.url, status: "connected" });
		expect(readLinkRecord(dir)?.url).toBe(first.url);
		mac.seen.length = 0;
		expect(() => mac.host.unlink()).toThrow(expect.objectContaining({ code: "RELAY_NOT_SAVED" }));
		expect(mac.seen).toEqual([null]);
		await until(() => first.hosts()[0]?.online === false, "the link to close");
	},
);

test("a waiting process never gets the old relay back while the active one is switching", async () => {
	const [first, second] = [await runningRelay(), await runningRelay()];
	const keys = await testHostKeys();
	const dir = tempDir();
	const waiting = hosting(dir, keys);
	waiting.host.link(first.url, first.mintPairingToken().token);
	await waiting.connected();
	let slow = false;
	const active = hosting(dir, keys, {
		keys: async () => {
			if (slow) await Bun.sleep(350);
			return keys;
		},
	});
	await until(() => waiting.status() === "replaced", "the older process to wait");
	slow = true;
	waiting.seen.length = 0;
	active.host.link(second.url, second.mintPairingToken().token);
	expect(readLinkRecord(dir)?.url).toBe(second.url);
	await active.connected();
	await until(() => waiting.status() === null, "the waiting process to let go");
	expect(waiting.seen).toEqual([null]);
	expect(first.hosts()[0]?.online).toBe(false);
});

test("a choice made in the waiting process ends the link of the active one", async () => {
	const [first, second] = [await runningRelay(), await runningRelay()];
	const keys = await testHostKeys();
	for (const choice of ["leave", "switch"] as const) {
		const dir = tempDir();
		const waiting = hosting(dir, keys);
		waiting.host.link(first.url, first.mintPairingToken().token);
		await waiting.connected();
		const active = hosting(dir, keys);
		await until(() => waiting.status() === "replaced", "the older process to wait");
		if (choice === "leave") waiting.host.unlink();
		else {
			waiting.host.link(second.url, second.mintPairingToken().token);
			await waiting.connected();
		}
		await until(() => active.status() === null, "the active process to let go");
		await until(() => first.hosts()[0]?.online === false, "its link to close");
		await Bun.sleep(150);
		expect(waiting.status()).toBe(choice === "leave" ? null : "connected");
		expect(readLinkRecord(dir)?.url).toBe(choice === "leave" ? undefined : second.url);
	}
});

test("leaving a relay keeps the choice another process made meanwhile", async () => {
	const relay = await runningRelay();
	const dir = tempDir();
	const mac = hosting(dir, await testHostKeys(), { standbyMs: 60_000 });
	mac.host.link(relay.url, relay.mintPairingToken().token);
	await mac.connected();
	const chosen = { url: (await runningRelay()).url };
	writeLinkRecord(chosen, dir);
	mac.host.unlink();
	expect(mac.status()).toBeNull();
	expect(readLinkRecord(dir)).toEqual(chosen);
});

test("unpairing never reads as a refusal", async () => {
	const relay = await runningRelay();
	const dir = tempDir();
	const mac = hosting(dir, await testHostKeys());
	mac.host.link(relay.url, relay.mintPairingToken().token);
	await mac.connected();
	mac.seen.length = 0;
	await mac.host.unpair();
	expect(mac.seen).toEqual([null]);
	expect(readLinkRecord(dir)).toBeNull();
});
