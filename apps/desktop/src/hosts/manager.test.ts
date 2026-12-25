import { afterEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChannelKeys } from "@thinkrail/channel";
import type { EntryPoint, HostLink, HostLinkOptions, HostLinkState } from "@thinkrail/channel/link";
import {
	base64UrlToBytes,
	bytesToBase64Url,
	type ChannelRelease,
	type HostUpdateAnswer,
	hostFingerprintOfDigest,
	hostIdOfDigest,
	type ShellState,
} from "@thinkrail/contracts";
import { HostManager, type HostManagerOptions, LOCAL_HOST_ID } from "./manager";
import { olderRelease } from "./release";
import {
	installCommand,
	lookCommand,
	type SshProcess,
	type SshRunner,
	serveCommand,
	undoCommand,
} from "./ssh";
import { HostStore } from "./store";

const RELEASE: ChannelRelease = { version: "0.5.0", protocolVersion: 152 };
const LOCAL = {
	hostId: "localhostlocalho",
	name: "This Mac",
	surfaceUrl: "http://127.0.0.1:40000/?owner=t#/v1",
	surfaceOrigin: "http://127.0.0.1:40000",
};

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

/** A host's access API as `fetch`: whoami, challenge, claim/join and the owner link, with a real identity. */
async function fakeHost(hostName: string, { joinWaits = false, publicUrls = [] as string[] } = {}) {
	const pair = generateKeyPairSync("ed25519");
	const hostPublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
	const raw = base64UrlToBytes(hostPublicKey) ?? new Uint8Array();
	const digest = createHash("sha256").update(raw).digest();
	const channel = await createChannelKeys({
		signingPublicKey: raw,
		sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
	});
	const host = {
		hostId: hostIdOfDigest(digest),
		linkFingerprint: digest.toString("base64url"),
		hostPublicKey,
		requests: [] as string[],
		ownerTokens: [] as string[],
		joined: [] as string[],
		proxied: [] as string[],
	};
	const fetchImpl = (async (input: string | URL | Request, init?: BunFetchRequestInit) => {
		const url = new URL(String(input));
		if (init?.proxy !== false) host.proxied.push(url.pathname);
		host.requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
		const json = (body: unknown, status = 200) => Response.json(body, { status });
		switch (url.pathname) {
			case "/access/whoami":
				return json({
					hostId: host.hostId,
					fingerprint: hostFingerprintOfDigest(digest),
					hostName,
					hostPublicKey,
					channelPublicKey: bytesToBase64Url(channel.staticPublicKey),
					channelBinding: bytesToBase64Url(channel.binding),
					protocolVersion: RELEASE.protocolVersion,
					publicUrls,
					principal: { kind: "anonymous", role: null },
				});
			case "/access/challenge":
				return json({ challenge: bytesToBase64Url(new Uint8Array(32).fill(9)), expiresAt: 0 });
			case "/access/owner-link":
				host.ownerTokens.push(new Headers(init?.headers).get("authorization") ?? "");
				return json({
					kind: "join",
					token: "invite-token",
					expiresAt: 0,
					linkFingerprint: host.linkFingerprint,
				});
			case "/access/claim":
			case "/access/join": {
				const body = JSON.parse(String(init?.body)) as { deviceName: string };
				host.joined.push(body.deviceName);
				if (joinWaits)
					return json({ status: "pending", joinId: "j", expiresAt: Date.now() + 60_000 });
				return url.pathname === "/access/join"
					? json({ status: "joined", principal: { kind: "person", role: "owner" } })
					: json({ principal: { kind: "person", role: "owner" } });
			}
			case "/access/join-status":
				return json({ status: "approved" });
			default:
				return json({ error: "invalid-request" }, 400);
		}
	}) as typeof fetch;
	return { host, fetch: fetchImpl };
}

interface FakeLink extends HostLink {
	options: HostLinkOptions;
	set(state: HostLinkState): void;
}

function fakeLinks() {
	const opened: FakeLink[] = [];
	const openLink = (options: HostLinkOptions): HostLink => {
		const listeners = new Set<(state: HostLinkState) => void>();
		let state: HostLinkState = { kind: "connecting", attempt: 0 };
		const link: FakeLink = {
			options,
			get state() {
				return state;
			},
			set(next) {
				state = next;
				for (const listener of listeners) listener(next);
			},
			onState(listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			channel: () => new Promise(() => {}),
			close() {
				link.set({ kind: "stopped", stop: { code: "closed" } });
			},
		};
		opened.push(link);
		return link;
	};
	let port = 41000;
	const serveEntry = (): EntryPoint => {
		port += 1;
		return {
			origin: `http://127.0.0.1:${port}`,
			url: `http://127.0.0.1:${port}/?entry=e${port}`,
			port,
			stop() {},
		};
	};
	return { opened, openLink, serveEntry };
}

function manager(overrides: Partial<HostManagerOptions> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "tr-host-manager-"));
	const links = fakeLinks();
	const hosts = new HostManager({
		dir,
		release: RELEASE,
		local: LOCAL,
		homeDir: dir,
		deviceName: "Dana's Mac",
		openLink: links.openLink,
		serveEntry: links.serveEntry,
		sleep: async () => {},
		freePort: () => 51000,
		...overrides,
	});
	cleanup.push(() => {
		hosts.stop();
		rmSync(dir, { recursive: true, force: true });
	});
	return { hosts, dir, links };
}

const statusOf = (state: ShellState, hostId: string) =>
	state.hosts.find((host) => host.hostId === hostId)?.status;

describe("adding by link", () => {
	test("pairs with the host the link names, opens its link and entry point, and shows it", async () => {
		const { host, fetch } = await fakeHost("devbox");
		const { hosts, links } = manager({ fetch });
		const result = await hosts.addByLink({
			link: `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`,
			deviceName: "Dana's Mac",
		});
		expect(result).toEqual({ ok: true, hostId: host.hostId });
		const state = hosts.state();
		expect(state.activeHostId).toBe(host.hostId);
		expect(state.hosts.map((one) => [one.hostId, one.kind, one.status])).toEqual([
			[LOCAL_HOST_ID, "local", "connected"],
			[host.hostId, "link", "connecting"],
		]);
		expect(links.opened[0]?.options).toMatchObject({
			route: "https://devbox.example",
			release: RELEASE,
			pins: { signingPublicKey: host.hostPublicKey },
		});
		expect(hosts.hostForOrigin("http://127.0.0.1:41001")).toBe(host.hostId);
		expect(hosts.hostForOrigin(LOCAL.surfaceOrigin)).toBe(LOCAL_HOST_ID);
		expect(hosts.hostForOrigin("http://127.0.0.1:9")).toBeUndefined();
	});

	test("a link made on another host pairs nothing; the same host is not added twice", async () => {
		const { host, fetch } = await fakeHost("devbox");
		const { hosts } = manager({ fetch });
		expect(
			await hosts.addByLink({
				link: `https://devbox.example/join#k=tok&fp=${"A".repeat(43)}`,
				deviceName: "x",
			}),
		).toEqual({ ok: false, error: "wrong-host" });
		expect(host.joined).toEqual([]);
		expect(
			await hosts.addByLink({ link: "https://devbox.example/other#k=1", deviceName: "x" }),
		).toEqual({
			ok: false,
			error: "invalid-link",
		});
		const link = `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`;
		expect((await hosts.addByLink({ link, deviceName: "x" })).ok).toBe(true);
		expect(await hosts.addByLink({ link, deviceName: "x" })).toEqual({
			ok: false,
			error: "already-added",
		});
	});

	test("a cancel as the host lets this device in lists no host", async () => {
		const { host, fetch } = await fakeHost("box");
		const { hosts } = manager({
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				const response = await fetch(String(input), { ...init, signal: null });
				if (new URL(String(input)).pathname === "/access/join") hosts.cancelAdd();
				return response;
			}) as typeof globalThis.fetch,
		});
		const link = `https://box.example/join#k=t&fp=${host.linkFingerprint}`;
		expect(await hosts.addByLink({ link, deviceName: "Mac" })).toMatchObject({ ok: false });
		expect(hosts.state().hosts).toHaveLength(1);
	});

	test("a cancel once the host accepted this device as its owner keeps the host and its key, not on screen", async () => {
		const { host, fetch } = await fakeHost("box");
		const { hosts, dir } = manager({
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				const response = await fetch(String(input), init);
				if (new URL(String(input)).pathname === "/access/claim") hosts.cancelAdd();
				return response;
			}) as typeof globalThis.fetch,
		});
		const link = `https://box.example/claim#k=t&fp=${host.linkFingerprint}`;
		expect(await hosts.addByLink({ link, deviceName: "Mac", personName: "Dana" })).toEqual({
			ok: true,
			hostId: host.hostId,
		});
		expect(new HostStore(dir).key(host.hostId)).not.toBeNull();
		expect(hosts.state().hosts.map((one) => one.hostId)).toEqual([LOCAL_HOST_ID, host.hostId]);
		expect(hosts.activeHostId).toBe(LOCAL_HOST_ID);
	});

	test("a join that waits for approval shows its six digits", async () => {
		const { host, fetch } = await fakeHost("devbox", { joinWaits: true });
		const { hosts } = manager({ fetch });
		const shown: ShellState["adding"][] = [];
		hosts.subscribe((state) => shown.push(state.adding));
		const result = await hosts.addByLink({
			link: `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`,
			deviceName: "x",
		});
		expect(result.ok).toBe(true);
		expect(shown.map((adding) => adding?.step)).toEqual(["pairing", "pending", undefined]);
		expect(shown[1]?.code).toMatch(/^\d{6}$/);
	});

	test("saved hosts reopen after a restart, and removing one forgets it", async () => {
		const { host, fetch } = await fakeHost("devbox");
		const first = manager({ fetch });
		await first.hosts.addByLink({
			link: `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`,
			deviceName: "x",
		});
		const links = fakeLinks();
		const again = new HostManager({
			dir: first.dir,
			release: RELEASE,
			local: LOCAL,
			homeDir: first.dir,
			deviceName: "x",
			openLink: links.openLink,
			serveEntry: links.serveEntry,
		});
		cleanup.push(() => again.stop());
		await again.start();
		expect(again.state().hosts.map((one) => one.hostId)).toEqual([LOCAL_HOST_ID, host.hostId]);
		expect(links.opened[0]?.options.pins.signingPublicKey).toBe(host.hostPublicKey);
		again.select(host.hostId);
		again.remove(host.hostId);
		expect(again.state()).toMatchObject({ activeHostId: LOCAL_HOST_ID });
		expect(again.state().hosts).toHaveLength(1);
	});
});

describe("status", () => {
	async function added() {
		const { host, fetch } = await fakeHost("devbox");
		const made = manager({ fetch });
		await made.hosts.addByLink({
			link: `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`,
			deviceName: "x",
		});
		const link = made.links.opened[0];
		if (!link) throw new Error("no link");
		return { ...made, host, link };
	}

	test("follows the link: connected, unreachable, revoked, identity changed", async () => {
		const { hosts, host, link } = await added();
		const channel = {} as never;
		link.set({ kind: "open", channel });
		expect(statusOf(hosts.state(), host.hostId)).toBe("connected");
		link.set({ kind: "waiting", attempt: 0, delayMs: 10, error: new Error("drop") as never });
		expect(statusOf(hosts.state(), host.hostId)).toBe("unreachable");
		link.set({ kind: "connecting", attempt: 1 });
		expect(statusOf(hosts.state(), host.hostId)).toBe("unreachable");
		link.set({ kind: "stopped", stop: { code: "refused" } });
		expect(statusOf(hosts.state(), host.hostId)).toBe("revoked");
		link.set({ kind: "stopped", stop: { code: "identity_mismatch" } });
		expect(statusOf(hosts.state(), host.hostId)).toBe("identity-changed");
	});

	test("a host has a surface only once it first connected, and keeps it when it drops", async () => {
		const { hosts, link } = await added();
		const surface = () => hosts.state().hosts[1]?.surfaceUrl;
		link.set({ kind: "waiting", attempt: 0, delayMs: 10, error: new Error("off") as never });
		expect(surface()).toBeUndefined();
		link.set({ kind: "open", channel: {} as never });
		expect(surface()).toBe("http://127.0.0.1:41001/?entry=e41001");
		expect(hosts.state().hosts[1]?.surfaceOrigin).toBe("http://127.0.0.1:41001");
		link.set({ kind: "waiting", attempt: 0, delayMs: 10, error: new Error("drop") as never });
		expect(surface()).toBe("http://127.0.0.1:41001/?entry=e41001");
	});

	test("a host's surface URL stays the same while its surface moves to another route", async () => {
		let route = "#/v1";
		const { host, fetch } = await fakeHost("devbox");
		const { hosts, links } = manager({ fetch, routeFor: () => route });
		await hosts.addByLink({
			link: `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`,
			deviceName: "x",
		});
		links.opened[0]?.set({ kind: "open", channel: {} as never });
		const surfaceUrl = () => hosts.state().hosts[1]?.surfaceUrl;
		const first = surfaceUrl();
		expect(first).toEndWith("#/v1");
		route = "#/v1/projects/p1";
		hosts.select(LOCAL_HOST_ID);
		expect(surfaceUrl()).toBe(first);
	});

	const older: ChannelRelease = { version: "0.4.9", protocolVersion: 151 };

	/** A paired host of an older release, whose answer to the update request the test gives. */
	async function outdated(
		answer: () => Promise<HostUpdateAnswer | null>,
		overrides: Partial<HostManagerOptions> = {},
	) {
		const updates: string[] = [];
		const { host, fetch } = await fakeHost("devbox");
		const made = manager({
			...overrides,
			fetch,
			requestUpdate: (request) => {
				updates.push(request.route);
				return answer();
			},
		});
		await made.hosts.addByLink({
			link: `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`,
			deviceName: "x",
		});
		const stop = (link: number, release = older) =>
			made.links.opened[link]?.set({
				kind: "stopped",
				stop: { code: "version_mismatch", host: release, client: RELEASE },
			});
		stop(0);
		return {
			...made,
			updates,
			stop,
			hostId: host.hostId,
			shown: () => made.hosts.state().hosts[1],
		};
	}

	test("another release needs an update; the action asks the host to update and reconnects", async () => {
		const made = await outdated(async () => ({ ok: true, restart: "self" }));
		expect(made.shown()).toMatchObject({
			status: "needs-update",
			mismatch: { host: older, client: RELEASE, update: "host" },
		});
		const updating = made.hosts.update(made.hostId);
		await Bun.sleep(0);
		expect(made.shown()?.updating).toBe(true);
		await Bun.sleep(0);
		made.links.opened[1]?.set({ kind: "waiting", attempt: 1 } as never);
		await Bun.sleep(5);
		expect(made.links.opened).toHaveLength(2);
		made.links.opened[1]?.set({ kind: "open", channel: {} as never });
		await updating;
		expect(made.updates).toEqual(["https://devbox.example"]);
		expect(made.shown()).toMatchObject({ status: "connected" });
		expect(made.shown()?.mismatch).toBeUndefined();
	});

	test("a host that comes back between two checks keeps the page it opened", async () => {
		const ticks: (() => void)[] = [];
		const made = await outdated(async () => ({ ok: true, restart: "self" }), {
			sleep: () => new Promise((resolve) => ticks.push(resolve)),
		});
		const tick = async () => {
			await Bun.sleep(0);
			ticks.shift()?.();
			await Bun.sleep(0);
		};
		const updating = made.hosts.update(made.hostId);
		await tick();
		made.links.opened[1]?.set({ kind: "waiting", attempt: 1 } as never);
		await Bun.sleep(0);
		made.links.opened[1]?.set({ kind: "open", channel: {} as never });
		const shown = made.shown();
		await tick();
		await updating;
		expect(made.links.opened).toHaveLength(2);
		expect(made.shown()).toMatchObject({
			status: "connected",
			surfaceUrl: shown?.surfaceUrl,
			surfaceOrigin: shown?.surfaceOrigin,
		});
	});

	test("checking again after an install only reconnects, and follows the release that answers", async () => {
		const made = await outdated(async () => ({ ok: true, restart: "manual" }));
		await made.hosts.update(made.hostId);
		const still = made.hosts.update(made.hostId);
		made.stop(1);
		await still;
		expect(made.shown()).toMatchObject({ status: "needs-update", updateOutcome: "restart" });
		const down = made.hosts.update(made.hostId);
		made.links.opened[2]?.set({ kind: "waiting", attempt: 1 } as never);
		await down;
		expect(made.shown()).toMatchObject({ status: "unreachable", updateOutcome: "restart" });
		const again = made.hosts.update(made.hostId);
		made.stop(3, { version: "0.6.0", protocolVersion: 153 });
		await again;
		expect(made.updates).toHaveLength(1);
		expect(made.shown()).toMatchObject({
			status: "needs-update",
			mismatch: { host: { version: "0.6.0" }, update: "client" },
		});
		expect(made.shown()?.updateOutcome).toBeUndefined();
		expect(made.shown()?.updating).toBeUndefined();
	});

	test("a host restarted on a release that is still too old can be asked to update again", async () => {
		const made = await outdated(async () => ({ ok: true, restart: "manual" }));
		await made.hosts.update(made.hostId);
		const checking = made.hosts.update(made.hostId);
		made.stop(1, { version: "0.4.10", protocolVersion: 151 });
		await checking;
		expect(made.shown()).toMatchObject({
			status: "needs-update",
			mismatch: { host: { version: "0.4.10" }, update: "host" },
		});
		expect(made.shown()?.updateOutcome).toBeUndefined();
		await made.hosts.update(made.hostId);
		expect(made.updates).toHaveLength(2);
	});

	test.each([
		[{ ok: true, restart: "manual" }, "restart"],
		[{ ok: true, restart: "port" }, "restart-port"],
		[{ ok: false, error: "failed" }, "failed"],
		[{ ok: false, error: "unavailable" }, "unavailable"],
	] as const)(
		"a host that answers %p is not waited for, and the reason is shown",
		async (answer, outcome) => {
			const made = await outdated(async () => answer);
			await made.hosts.update(made.hostId);
			expect(made.shown()).toMatchObject({ status: "needs-update", updateOutcome: outcome });
			expect(made.shown()?.updating).toBeUndefined();
			expect(made.links.opened).toHaveLength(1);
		},
	);

	test("a host that installed a release newer than this app is no failed update", async () => {
		const made = await outdated(async () => ({ ok: true, restart: "self" }));
		const updating = made.hosts.update(made.hostId);
		await Bun.sleep(2);
		made.stop(1, { version: "0.6.0", protocolVersion: 153 });
		await updating;
		expect(made.shown()?.mismatch?.update).toBe("client");
		expect(made.shown()?.updateOutcome).toBeUndefined();
	});

	test("a newer host makes the desktop the side to update", async () => {
		let checked = 0;
		const { host, fetch } = await fakeHost("devbox");
		const made = manager({ fetch, updateClient: () => (checked += 1) });
		await made.hosts.addByLink({
			link: `https://devbox.example/join#k=tok&fp=${host.linkFingerprint}`,
			deviceName: "x",
		});
		const newer: ChannelRelease = { version: "0.6.0-nightly.1", protocolVersion: 153 };
		made.links.opened[0]?.set({
			kind: "stopped",
			stop: { code: "version_mismatch", host: newer, client: RELEASE },
		});
		expect(made.hosts.state().hosts[1]?.mismatch?.update).toBe("client");
		await made.hosts.update(host.hostId);
		expect(checked).toBe(1);
	});

	test("releases order by version, a prerelease before its release, then protocol", () => {
		const release = (version: string, protocolVersion = 1) => ({ version, protocolVersion });
		expect(olderRelease(release("0.4.0"), release("0.5.0"))).toBe(true);
		expect(olderRelease(release("0.5.0-nightly.3"), release("0.5.0"))).toBe(true);
		expect(olderRelease(release("0.5.0-nightly.3"), release("0.5.0-nightly.10"))).toBe(true);
		expect(olderRelease(release("0.5.0"), release("0.4.9"))).toBe(false);
		expect(olderRelease(release("0.0.0-dev", 1), release("0.0.0-dev", 2))).toBe(true);
	});
});

describe("adding by SSH", () => {
	test("tunnels to the port the server's host already uses, and pairs as the owner with its owner token", async () => {
		const { host, fetch } = await fakeHost("gpu-box");
		const looked =
			'service=yes\nhost={"pid":7,"url":"http://127.0.0.1:4777"}\ntoken=owner-token-0123456789abcdef\n';
		const calls: string[][] = [];
		const killed: string[] = [];
		const runner: SshRunner = {
			async run(argv) {
				calls.push([...argv]);
				const words = argv.join(" ");
				return { code: 0, stdout: words.includes("serve.json") ? looked : "", stderr: "" };
			},
			spawn(argv): SshProcess {
				calls.push([...argv]);
				return { exited: new Promise(() => {}), kill: () => killed.push(argv.join(" ")) };
			},
		};
		const { hosts, dir, links } = manager({ fetch, ssh: runner });
		mkdirSync(join(dir, ".ssh"), { recursive: true });
		writeFileSync(join(dir, ".ssh", "config"), "Host gpu-box\n  HostName 203.0.113.9\n");
		expect(hosts.sshHosts()).toEqual(["gpu-box"]);
		expect(await hosts.addBySsh("not-in-config")).toEqual({ ok: false, error: "ssh-failed" });
		const steps: (string | undefined)[] = [];
		const unsubscribe = hosts.subscribe((state) => steps.push(state.adding?.step));
		const result = await hosts.addBySsh("gpu-box");
		unsubscribe();
		expect(steps).toEqual(["connecting", "connecting", "pairing", undefined]);
		expect(result).toEqual({ ok: true, hostId: host.hostId });
		expect(calls.find((argv) => argv.includes("-L"))).toContain("127.0.0.1:51000:127.0.0.1:4777");
		expect(host.ownerTokens).toEqual(["Bearer owner-token-0123456789abcdef"]);
		expect(host.requests).toContain("POST /access/join");
		expect(host.joined).toEqual(["Dana's Mac"]);
		expect(host.proxied).toEqual([]);
		expect(links.opened[0]?.options.route).toBe("http://127.0.0.1:51000");
		const shown = hosts.state().hosts[1];
		expect(shown).toMatchObject({ kind: "ssh", address: "ssh gpu-box", name: "gpu-box" });
		expect(killed).toEqual([]);
		hosts.remove(host.hostId);
		expect(killed).toHaveLength(1);
	});

	test("a server that serves its own certificate is paired through the tunnel's TLS and kept at its public address", async () => {
		const { host, fetch } = await fakeHost("team", { publicUrls: ["https://team.example"] });
		const tls: string[] = [];
		const checked = (async (input: string | URL | Request, init?: BunFetchRequestInit) => {
			tls.push(`${new URL(String(input)).origin} ${init?.tls?.serverName ?? ""}`.trim());
			return fetch(String(input), init);
		}) as typeof fetch;
		const killed: string[] = [];
		const { hosts, dir, links } = manager({
			fetch: checked,
			ssh: {
				run: async () => ({
					code: 0,
					stdout:
						'host={"pid":7,"url":"https://127.0.0.1:443","serverName":"team.example"}\ntoken=owner-token-0123456789abcdef\n',
					stderr: "",
				}),
				spawn: (argv) => ({
					exited: new Promise(() => {}),
					kill: () => killed.push(argv.join(" ")),
				}),
			},
		});
		mkdirSync(join(dir, ".ssh"), { recursive: true });
		writeFileSync(join(dir, ".ssh", "config"), "Host team\n");
		expect(await hosts.addBySsh("team")).toEqual({ ok: true, hostId: host.hostId });
		expect(new Set(tls)).toEqual(
			new Set(["https://127.0.0.1:51000 team.example", "https://team.example"]),
		);
		expect(links.opened[0]?.options.route).toBe("https://team.example");
		expect(hosts.state().hosts[1]).toMatchObject({ kind: "link", address: "https://team.example" });
		expect(killed).toHaveLength(1);
	});

	test("a cancel reaches the running ssh, and another add meanwhile is told one is still going", async () => {
		const signals: (AbortSignal | undefined)[] = [];
		const runner: SshRunner = {
			run: (_argv, _timeoutMs, signal) => {
				signals.push(signal);
				return new Promise((_, reject) => {
					signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
				});
			},
			spawn: () => ({ exited: new Promise(() => {}), kill: () => {} }),
		};
		const { hosts, dir } = manager({ ssh: runner });
		mkdirSync(join(dir, ".ssh"), { recursive: true });
		writeFileSync(join(dir, ".ssh", "config"), "Host box\n");
		const first = hosts.addBySsh("box");
		await Bun.sleep(0);
		expect(await hosts.addBySsh("box")).toEqual({ ok: false, error: "busy" });
		hosts.cancelAdd();
		expect(await first).toMatchObject({ ok: false });
		expect(signals).toHaveLength(1);
		expect(signals[0]?.aborted).toBe(true);
		expect(hosts.state().adding).toBeUndefined();
	});

	/** A server that `look` describes until it serves, then a running host; records the commands it got. */
	function installableServer(look: string) {
		const commands: string[] = [];
		const text = (command: readonly string[]) => command.join(" ");
		const killed: string[] = [];
		const ssh: SshRunner = {
			async run(argv) {
				const command = text(argv.slice(argv.indexOf("--") + 2));
				commands.push(command);
				const served = commands.includes(text(serveCommand(24242)));
				const looked = served
					? 'service=yes\nhost={"pid":7,"url":"http://127.0.0.1:24242"}\ntoken=owner-token-0123456789abcdef\n'
					: look;
				return { code: 0, stdout: command === text(lookCommand()) ? looked : "", stderr: "" };
			},
			spawn: (argv) => ({
				exited: new Promise(() => {}),
				kill: () => killed.push(text(argv)),
			}),
		};
		return { ssh, commands, killed, undone: () => commands.includes(text(undoCommand(true))) };
	}

	/** Adds `box` and cancels as the request to `path` is answered; `fetch` itself ignores the signal. */
	async function cancelDuring(path: string, look: string) {
		const server = installableServer(look);
		const { fetch } = await fakeHost("box");
		const { hosts, dir } = manager({
			ssh: server.ssh,
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				const response = await fetch(String(input), { ...init, signal: null });
				if (new URL(String(input)).pathname === path) hosts.cancelAdd();
				return response;
			}) as typeof globalThis.fetch,
		});
		mkdirSync(join(dir, ".ssh"), { recursive: true });
		writeFileSync(join(dir, ".ssh", "config"), "Host box\n");
		return { server, hosts, result: await hosts.addBySsh("box") };
	}

	test("a cancel while pairing lists no host and undoes the install on a bare server", async () => {
		for (const path of ["/access/whoami", "/access/owner-link", "/access/join"]) {
			const { server, hosts, result } = await cancelDuring(path, "bare=yes\n");
			expect(server.commands).toContain(installCommand(RELEASE.version).join(" "));
			expect(result).toMatchObject({ ok: false });
			expect(hosts.state().hosts).toHaveLength(1);
			expect(hosts.state().adding).toBeUndefined();
			expect(server.killed).toHaveLength(1);
			expect(server.undone()).toBe(true);
		}
	});

	test("a cancel while pairing leaves a server that had ThinkRail as it is", async () => {
		const { server, hosts, result } = await cancelDuring("/access/join", "version=0.5.0\n");
		expect(result).toMatchObject({ ok: false });
		expect(hosts.state().hosts).toHaveLength(1);
		expect(server.undone()).toBe(false);
	});

	test("a cancel does not wait for the answer to a claim over SSH: the owner token gets another link", async () => {
		const server = installableServer("bare=yes\n");
		const { fetch } = await fakeHost("box");
		const { hosts, dir } = manager({
			ssh: server.ssh,
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				const { pathname } = new URL(String(input));
				if (pathname === "/access/claim") {
					queueMicrotask(() => hosts.cancelAdd());
					return new Promise<Response>((_, reject) => {
						init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
					});
				}
				const response = await fetch(String(input), init);
				if (pathname !== "/access/owner-link") return response;
				return Response.json({ ...((await response.json()) as object), kind: "claim" });
			}) as typeof globalThis.fetch,
		});
		mkdirSync(join(dir, ".ssh"), { recursive: true });
		writeFileSync(join(dir, ".ssh", "config"), "Host box\n");
		expect(await hosts.addBySsh("box")).toMatchObject({ ok: false });
		expect(hosts.state().hosts).toHaveLength(1);
		expect(hosts.state().adding).toBeUndefined();
		expect(server.killed).toHaveLength(1);
		expect(server.undone()).toBe(true);
	});

	test("a finished add undoes nothing", async () => {
		const { server, hosts, result } = await cancelDuring("/never", "bare=yes\n");
		expect(result).toMatchObject({ ok: true });
		expect(hosts.state().hosts).toHaveLength(2);
		expect(server.undone()).toBe(false);
	});
});
