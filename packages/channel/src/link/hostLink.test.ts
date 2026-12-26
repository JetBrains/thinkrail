import { afterEach, expect, test } from "bun:test";
import {
	bytesToBase64Url,
	type ChannelRelease,
	encodeChannelAdmission,
} from "@thinkrail/contracts";
import type { SecureChannel } from "../channel";
import { type TestIdentity, testIdentity } from "../fixtures/identity";
import { type AdmitDecision, acceptChannel } from "../handshake";
import { type ChannelTransport, memoryTransportPair } from "../transport";
import { type HostLink, type HostLinkState, HostLinkStoppedError, openHostLink } from "./hostLink";
import { reconnectDelay } from "./keepChannel";

const RELEASE: ChannelRelease = { version: "1.0.0", protocolVersion: 1 };
const links: HostLink[] = [];

afterEach(() => {
	for (const link of links.splice(0)) link.close();
});

interface FakeHost {
	readonly identity: TestIdentity;
	readonly accepted: SecureChannel[];
	connect(): ChannelTransport;
}

async function fakeHost(
	decide: (attempt: number) => AdmitDecision | "drop" = () => ({
		ok: true,
		payload: encodeChannelAdmission({ release: RELEASE }),
	}),
): Promise<FakeHost> {
	const identity = await testIdentity();
	const accepted: SecureChannel[] = [];
	let attempts = 0;
	return {
		identity,
		accepted,
		connect() {
			const [device, host] = memoryTransportPair();
			const decision = decide(attempts++);
			if (decision === "drop") {
				host.close(1006);
				return device;
			}
			void acceptChannel({ transport: host, keys: identity.keys, admit: async () => decision })
				.then((channel) => accepted.push(channel))
				.catch(() => {});
			return device;
		},
	};
}

async function link(
	host: FakeHost,
	overrides: { release?: ChannelRelease; pinned?: TestIdentity } = {},
): Promise<{ link: HostLink; states: HostLinkState[] }> {
	const pinned = overrides.pinned ?? host.identity;
	const states: HostLinkState[] = [];
	const opened = openHostLink({
		route: "https://host.example:4443",
		pins: {
			signingPublicKey: bytesToBase64Url(pinned.keys.signingPublicKey),
			channelPublicKey: bytesToBase64Url(pinned.keys.staticPublicKey),
		},
		deviceKeys: (await testIdentity()).keys,
		release: overrides.release ?? RELEASE,
		backoff: { initialMs: 40, maxMs: 1_000 },
		random: () => 0.5,
		connect: () => host.connect(),
	});
	opened.onState((state) => states.push(state));
	links.push(opened);
	return { link: opened, states };
}

function until(states: HostLinkState[], count: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const deadline = Date.now() + 5_000;
		const poll = () => {
			if (states.length >= count) resolve();
			else if (Date.now() > deadline) reject(new Error(`${states.length} states, not ${count}`));
			else setTimeout(poll, 5);
		};
		poll();
	});
}

const kinds = (states: HostLinkState[]): string[] =>
	states.map((state) =>
		state.kind === "waiting" ? `waiting ${state.attempt} ${state.delayMs}ms` : state.kind,
	);

test("the delay is a jittered share of a doubling ceiling", () => {
	expect([0, 1, 2, 3, 10].map((attempt) => reconnectDelay(attempt, {}, () => 0.5))).toEqual([
		250, 500, 1_000, 2_000, 15_000,
	]);
	expect(reconnectDelay(4, { initialMs: 100, maxMs: 1_000 }, () => 0.999)).toBe(999);
	expect(reconnectDelay(4, {}, () => 0)).toBe(0);
});

test("a dropped channel reconnects after a jittered wait, and failed attempts back off", async () => {
	const host = await fakeHost((attempt) =>
		attempt === 1 || attempt === 2
			? "drop"
			: { ok: true, payload: encodeChannelAdmission({ release: RELEASE }) },
	);
	const { link: hostLink, states } = await link(host);
	const first = await hostLink.channel();
	while (host.accepted.length === 0) await Bun.sleep(5);
	host.accepted[0]?.close(4000, "restarting");
	await until(states, 8);
	expect(kinds(states)).toEqual([
		"open",
		"waiting 0 20ms",
		"connecting",
		"waiting 1 40ms",
		"connecting",
		"waiting 2 80ms",
		"connecting",
		"open",
	]);
	expect(await hostLink.channel()).not.toBe(first);
});

test("a wait for the channel ends when its signal aborts, and only that one", async () => {
	const host = await fakeHost((attempt) =>
		attempt === 1 ? "drop" : { ok: true, payload: encodeChannelAdmission({ release: RELEASE }) },
	);
	const { link: hostLink } = await link(host);
	const giveUp = new AbortController();
	const given = hostLink.channel(giveUp.signal);
	const kept = hostLink.channel();
	giveUp.abort(new Error("gave up"));
	await expect(given).rejects.toThrow("gave up");
	expect(await kept).toBeDefined();
	await expect(hostLink.channel(giveUp.signal)).resolves.toBeDefined();
});

test("a refusing host, a host of another release and an unpinned host stop the link", async () => {
	const refused = await link(await fakeHost(() => ({ ok: false, reason: "unknown-device" })));
	await expect(refused.link.channel()).rejects.toBeInstanceOf(HostLinkStoppedError);
	expect(refused.link.state).toEqual({ kind: "stopped", stop: { code: "refused" } });

	const newer: ChannelRelease = { version: "2.0.0", protocolVersion: 2 };
	const mismatched = await link(
		await fakeHost(() => ({
			ok: true,
			payload: encodeChannelAdmission({ release: newer, refused: "version_mismatch" }),
		})),
	);
	await expect(mismatched.link.channel()).rejects.toBeInstanceOf(HostLinkStoppedError);
	expect(mismatched.link.state).toEqual({
		kind: "stopped",
		stop: { code: "version_mismatch", host: newer, client: RELEASE },
	});

	const impostor = await link(await fakeHost(), { pinned: await testIdentity() });
	await expect(impostor.link.channel()).rejects.toBeInstanceOf(HostLinkStoppedError);
	expect(impostor.link.state).toEqual({ kind: "stopped", stop: { code: "identity_mismatch" } });
});

test("closing the link closes its channel and stops reconnecting", async () => {
	const host = await fakeHost();
	const { link: hostLink } = await link(host);
	const channel = await hostLink.channel();
	while (host.accepted.length === 0) await Bun.sleep(5);
	const closed = new Promise((resolve) => channel.onClose(resolve));
	hostLink.close();
	await closed;
	expect(hostLink.state).toEqual({ kind: "stopped", stop: { code: "closed" } });
	await new Promise((resolve) => setTimeout(resolve, 80));
	expect(host.accepted).toHaveLength(1);
});
