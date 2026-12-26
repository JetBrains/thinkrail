import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type ChannelKeys,
	type ChannelStream,
	type ChannelTransport,
	createChannelKeys,
	encodeHttpRequestHead,
	encodeHttpResponseHead,
	HTTP_STREAM_KIND,
	readStreamMessages,
	type StreamMessage,
	writeStreamMessage,
	wsTransport,
} from "@thinkrail/channel";
import { type HostLinkState, openHostLink, pairDevice } from "@thinkrail/channel/link";
import {
	type AccessInviteCreated,
	type AccessRelayLink,
	type AccessState,
	type AccessWhoami,
	accessCookieNames,
	base64UrlToBytes,
	type ChannelRelease,
	PROTOCOL_VERSION,
	parseRelayUrl,
	type ServerWelcome,
	WIRE_STREAM_KIND,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { OWNER_TOKEN_ENV } from "../people";
import {
	openRelayLink,
	type RelayLinkState,
	type RelayListen,
	type RunningRelay,
	startRelay,
} from "../relay";
import { resetConfigCache } from "../settings";
import type { CertificateManager, ServedCertificate } from "../tls";
import { issueTestCertificate } from "../tls/testAcme";
import { certifiedServer } from "./listeners";
import { createRelayHosting } from "./relayHost";
import { createServer, type RunningServer } from "./server";
import { rawSocketClient, sendTextFrame, serverFrames, until } from "./testFixtures";

const HOUR = 60 * 60_000;
const ANONYMOUS_BYTES = 50_000;
const RELEASE: ChannelRelease = { version: "9.9.9-relay", protocolVersion: PROTOCOL_VERSION };
const MARKER = `plaintext-marker-${crypto.randomUUID()}`;
const insecure = { tls: { rejectUnauthorized: false } };
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-relay-")));
const cleanup: (() => void)[] = [];
let server: RunningServer;
let relay: RunningRelay;
let link: AccessRelayLink;
let browserUrl = "";
let clientUrl = "";

function selfSigned(): CertificateManager {
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const now = Math.floor(Date.now() / 1000) * 1000;
	const certificate: ServedCertificate = {
		cert: issueTestCertificate({
			publicKey,
			identifiers: [{ type: "ip", value: "127.0.0.1" }],
			notBefore: now - HOUR,
			notAfter: now + 24 * HOUR,
		}),
		key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
		notAfter: now + 24 * HOUR,
	};
	return {
		start: async () => certificate,
		current: () => certificate,
		onChange: () => () => {},
		http01Handler: () => null,
		stop: () => {},
	};
}

function relayListen(certificates: CertificateManager | null): RelayListen {
	return (port, handlers) => {
		const listener = certifiedServer({
			port,
			hostname: "127.0.0.1",
			certificates,
			...handlers,
		});
		return { port: listener.port ?? port, stop: listener.stop };
	};
}

async function hostPorts(count: number): Promise<{ first: number; last: number }> {
	const first = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	return { first, last: first + count - 1 };
}

/** Bun reads this variable when a WebSocket is made; the DOM types it is checked against take no TLS options. */
function trustingSocket(url: string): WebSocket {
	const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
	process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
	try {
		return new WebSocket(url);
	} finally {
		if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
		else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
	}
}

const trustingTransport = (url: string): ChannelTransport => wsTransport(trustingSocket(url));

async function identity(): Promise<{
	keys: ChannelKeys;
	deviceKey: { publicKey: string; sign(message: Uint8Array): Promise<Uint8Array> };
}> {
	const pair = generateKeyPairSync("ed25519");
	const publicKey = pair.publicKey.export({ format: "jwk" }).x ?? "";
	const signer = async (message: Uint8Array) =>
		new Uint8Array(sign(null, message, pair.privateKey));
	return {
		deviceKey: { publicKey, sign: signer },
		keys: await createChannelKeys({
			signingPublicKey: base64UrlToBytes(publicKey) ?? new Uint8Array(),
			sign: signer,
		}),
	};
}

const insecureFetch = Object.assign(
	(input: string | URL | Request, init?: RequestInit) => fetch(input, { ...init, ...insecure }),
	{ preconnect: fetch.preconnect },
);

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	delete process.env[OWNER_TOKEN_ENV];
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	const staticDir = join(root, "static");
	mkdirSync(staticDir, { recursive: true });
	writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>relayed-app-shell</title>");
	relay = await startRelay({
		dir: join(root, "relay"),
		publicHost: "127.0.0.1",
		port: 0,
		hostPorts: await hostPorts(4),
		secure: true,
		listen: relayListen(selfSigned()),
		limits: { bytesPerMinutePerAddress: ANONYMOUS_BYTES },
	});
	cleanup.push(() => relay.stop());
	server = await createServer({
		port: 0,
		host: "127.0.0.1",
		staticDir,
		appVersion: RELEASE.version,
		analytics: { mute: true },
		relayConnect: trustingTransport,
	});
});

afterAll(async () => {
	for (const close of cleanup.splice(0).reverse()) close();
	await server.shutdown();
	resetAnalyticsForTests();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	resetConfigCache();
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
		[OWNER_TOKEN_ENV, saved.owner],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

type Frame = { channel?: string; data?: unknown; id?: string } & Record<string, unknown>;

async function ownerRequest(method: string, params: unknown): Promise<Frame> {
	const raw = rawSocketClient(
		server.port,
		`/ws?client=owner-${Math.random()}&protocol=${PROTOCOL_VERSION}&owner=${server.ownerToken}`,
		{},
	);
	try {
		await until(() => raw.received().includes("\r\n\r\n"), "the owner socket");
		const frames = (): Frame[] =>
			serverFrames(raw.received())
				.filter((frame) => frame.opcode === 1)
				.map((frame) => JSON.parse(frame.text) as Frame);
		sendTextFrame(raw.socket, JSON.stringify({ id: "r1", method, params }));
		await until(() => frames().some((frame) => frame.id === "r1"), `the reply to ${method}`);
		return frames().find((frame) => frame.id === "r1") as Frame;
	} finally {
		raw.socket.destroy();
	}
}

const relayPort = (): number => Number(new URL(browserUrl).port);

function settledLink(): Promise<AccessRelayLink> {
	return new Promise((resolve) => {
		const check = (next: AccessRelayLink | null) => {
			if (next && next.status !== "connecting" && next.status !== "retrying") resolve(next);
		};
		const stop = server.onRelayLink((next) => {
			check(next);
			if (next && next.status !== "connecting" && next.status !== "retrying") stop();
		});
		check(server.relayLink());
	});
}

function settledRelayLink(opened: ReturnType<typeof openRelayLink>): Promise<RelayLinkState> {
	return new Promise((resolve) => {
		const check = (state: RelayLinkState) => {
			if (state.kind === "open" || state.kind === "stopped") resolve(state);
		};
		check(opened.state);
		opened.onState(check);
	});
}

test("the owner makes the host reachable through the relay with its URL and one-time token", async () => {
	const { token } = relay.mintPairingToken();
	const reply = await ownerRequest("access.relayLink", { url: relay.url, token });
	expect(reply.ok).toBe(true);
	link = await settledLink();
	expect(link).toMatchObject({ url: relay.url, status: "connected" });
	browserUrl = link.browserUrl ?? "";
	clientUrl = link.clientUrl ?? "";
	expect(browserUrl).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/);
	expect(clientUrl).toMatch(/^wss:\/\/127\.0\.0\.1:\d+\/c\/[a-z2-7]{16}$/);
	const state = (await ownerRequest("access.state", {})).result as AccessState;
	expect(state.relay).toEqual(link);
	expect(state.publicUrls).toContain(browserUrl);
	expect(relay.hosts()).toEqual([expect.objectContaining({ browserUrl, online: true })]);
});

test("a browser reaches the host through its relay port and gets the Locked page without a session", async () => {
	const page = await fetch(`${browserUrl}/`, insecure);
	expect(page.status).toBe(200);
	expect(await page.text()).toContain("relayed-app-shell");
	const who = (await (await fetch(`${browserUrl}/access/whoami`, insecure)).json()) as AccessWhoami;
	expect(who.principal.kind).toBe("anonymous");
	expect(who.publicUrls).toContain(browserUrl);
	const anonymous = rawSocketClient(relayPort(), `/ws?protocol=${PROTOCOL_VERSION}`, {}, true);
	cleanup.push(() => anonymous.socket.destroy());
	await until(() => anonymous.received().includes("\r\n\r\n"), "the refused upgrade");
	expect(anonymous.received().toString().startsWith("HTTP/1.1 401")).toBe(true);
	const foreign = await fetch(`${browserUrl}/access/sign-out`, {
		...insecure,
		method: "POST",
		headers: { Origin: "https://evil.example", "X-ThinkRail-Request": "access" },
	});
	expect(foreign.status).toBe(403);
});

test("the owner link signs a browser in through the relay with a Secure cookie named by its port", async () => {
	const landing = await fetch(`${browserUrl}/?owner=${server.ownerToken}`, {
		...insecure,
		redirect: "manual",
	});
	expect(landing.status).toBe(302);
	const setCookie = landing.headers.get("set-cookie") ?? "";
	expect(setCookie.startsWith(`${accessCookieNames(relayPort()).owner}=`)).toBe(true);
	expect(setCookie).toContain("Secure");
	const cookie = setCookie.split(";")[0] ?? "";
	const tab = rawSocketClient(
		relayPort(),
		`/ws?client=relayed-tab&protocol=${PROTOCOL_VERSION}`,
		{ Cookie: cookie, Origin: browserUrl },
		true,
	);
	cleanup.push(() => tab.socket.destroy());
	const frames = (): Frame[] =>
		serverFrames(tab.received())
			.filter((frame) => frame.opcode === 1)
			.map((frame) => JSON.parse(frame.text) as Frame);
	await until(() => frames().length > 0, "the welcome through the relay");
	const [welcome] = frames();
	expect(welcome?.channel).toBe(WS_CHANNELS.serverWelcome);
	expect((welcome?.data as ServerWelcome | undefined)?.access?.principal.kind).toBe("owner");
	expect(welcome?.data).toMatchObject({ pings: true });
	sendTextFrame(tab.socket, JSON.stringify({ ping: true }));
	await until(() => frames().some((frame) => "pong" in frame), "a pong through the relay");
	sendTextFrame(tab.socket, JSON.stringify({ id: "p1", method: "project.list", params: {} }));
	await until(() => frames().some((frame) => frame.id === "p1"), "a reply through the relay");
	expect(frames().find((frame) => frame.id === "p1")?.ok).toBe(true);
	const pad = "x".repeat(ANONYMOUS_BYTES);
	sendTextFrame(tab.socket, JSON.stringify({ id: "p2", method: "project.list", params: {}, pad }));
	await until(() => frames().some((frame) => frame.id === "p2"), "a reply past a stranger's share");
});

test("an installed client's channel crosses the relay end to end; the relay forwards only ciphertext", async () => {
	const invite = (await ownerRequest("access.invite", { role: "full", requireApproval: false }))
		.result as AccessInviteCreated;
	const device = await identity();
	const paired = await pairDevice({
		joinUrl: `${browserUrl}/join#k=${invite.token}&fp=${server.linkFingerprint}`,
		deviceKey: device.deviceKey,
		names: { personName: "Olya", deviceName: "Olya's laptop" },
		fetch: insecureFetch,
	});
	const relayed: Uint8Array[] = [];
	const tapped = (url: string): ChannelTransport => {
		const inner = trustingTransport(url);
		return {
			send: (bytes) => {
				relayed.push(bytes.slice());
				inner.send(bytes);
			},
			close: (code) => inner.close(code),
			onMessage: (cb) =>
				inner.onMessage((bytes) => {
					relayed.push(bytes.slice());
					cb(bytes);
				}),
			onClose: (cb) => inner.onClose(cb),
			bufferedAmount: () => inner.bufferedAmount?.() ?? 0,
		};
	};
	const hostLink = openHostLink({
		route: clientUrl,
		pins: paired.pins,
		deviceKeys: device.keys,
		release: RELEASE,
		connect: tapped,
		backoff: { initialMs: 20, maxMs: 100 },
	});
	cleanup.push(() => hostLink.close());
	const opened = await new Promise<HostLinkState>((resolve) => {
		const check = (state: HostLinkState) => {
			if (state.kind === "open" || state.kind === "stopped") resolve(state);
		};
		check(hostLink.state);
		hostLink.onState(check);
	});
	expect(opened.kind).toBe("open");
	const channel = await hostLink.channel();
	const wire: ChannelStream = channel.openStream(
		WIRE_STREAM_KIND,
		encodeHttpRequestHead({
			method: "GET",
			path: `/ws?client=relayed-cli&protocol=${PROTOCOL_VERSION}`,
			headers: [],
		}),
	);
	const frames: Frame[] = [];
	readStreamMessages(wire, 1 << 24, (message: StreamMessage) => {
		frames.push(
			JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)),
		);
	});
	await writeStreamMessage(
		wire,
		JSON.stringify({ id: MARKER, method: "project.list", params: {} }),
	);
	await until(() => frames.some((frame) => frame.id === MARKER), "the reply through the relay");
	expect(frames.find((frame) => frame.id === MARKER)?.ok).toBe(true);
	expect(frames[0]?.channel).toBe(WS_CHANNELS.serverWelcome);
	expect(relayed.length).toBeGreaterThan(4);
	const needle = new TextEncoder().encode(MARKER);
	const contains = (haystack: Uint8Array): boolean => {
		outer: for (let start = 0; start + needle.length <= haystack.length; start += 1) {
			for (let offset = 0; offset < needle.length; offset += 1) {
				if (haystack[start + offset] !== needle[offset]) continue outer;
			}
			return true;
		}
		return false;
	};
	expect(relayed.some(contains)).toBe(false);
	const pad = "x".repeat(ANONYMOUS_BYTES);
	await writeStreamMessage(
		wire,
		JSON.stringify({ id: "large", method: "project.list", params: {}, pad }),
	);
	await until(
		() => frames.some((frame) => frame.id === "large"),
		"a reply past a stranger's share",
	);
});

test("the relay refuses a host it was not paired with, and a used token", async () => {
	const relayAddress = parseRelayUrl(relay.url);
	if (!relayAddress) throw new Error("the relay URL does not parse");
	const stranger = await identity();
	const attempt = (token?: string) => {
		const opened = openRelayLink({
			relay: relayAddress,
			keys: async () => stranger.keys,
			name: "Stranger",
			...(token ? { token } : {}),
			onStream: (stream) => stream.reset(1002),
			connect: trustingTransport,
		});
		cleanup.push(() => opened.close());
		return settledRelayLink(opened);
	};
	expect(await attempt()).toEqual({ kind: "stopped", reason: "refused" });
	expect(await attempt("not-the-token")).toEqual({ kind: "stopped", reason: "refused" });
	const { token } = relay.mintPairingToken();
	expect((await attempt(token)).kind).toBe("open");
	const second = await identity();
	const reused = openRelayLink({
		relay: relayAddress,
		keys: async () => second.keys,
		name: "Second",
		token,
		onStream: (stream) => stream.reset(1002),
		connect: trustingTransport,
	});
	cleanup.push(() => reused.close());
	expect(await settledRelayLink(reused)).toEqual({ kind: "stopped", reason: "refused" });
	expect(relay.hosts()).toHaveLength(2);
	const impostor = parseRelayUrl(`${relay.url.split("#")[0]}#${stranger.deviceKey.publicKey}`);
	if (!impostor) throw new Error("the impostor URL does not parse");
	const pinned = openRelayLink({
		relay: impostor,
		keys: async () => stranger.keys,
		name: "Pinned",
		onStream: (stream) => stream.reset(1002),
		connect: trustingTransport,
	});
	cleanup.push(() => pinned.close());
	expect(await settledRelayLink(pinned)).toEqual({ kind: "stopped", reason: "identity_mismatch" });
});

test("the owner unpairs the host: the relay forgets its key and port, the link is gone, and coming back needs a new token", async () => {
	const paired = () => relay.hosts().filter((host) => host.browserUrl === browserUrl);
	expect(paired()).toHaveLength(1);
	const reply = await ownerRequest("access.relayUnpair", {});
	expect(reply.ok).toBe(true);
	expect(server.relayLink()).toBeNull();
	expect(((await ownerRequest("access.state", {})).result as AccessState).relay).toBeUndefined();
	expect(paired()).toEqual([]);
	const stored = JSON.parse(readFileSync(join(root, "relay", "hosts.json"), "utf8")) as {
		hosts: { port: number }[];
	};
	expect(stored.hosts.map((host) => host.port)).not.toContain(relayPort());
	const page = await fetch(`${browserUrl}/`, insecure).then(
		() => "answered",
		() => "refused",
	);
	expect(page).toBe("refused");

	const unlinked = await ownerRequest("access.relayUnpair", {});
	expect(unlinked.ok).toBe(false);
	expect(unlinked.errorCode).toBe("RELAY_UNPAIR_FAILED");
	await ownerRequest("access.relayLink", { url: relay.url });
	expect((await settledLink()).status).toBe("refused");
	const { token } = relay.mintPairingToken();
	await ownerRequest("access.relayLink", { url: relay.url, token });
	link = await settledLink();
	expect(link.status).toBe("connected");
	browserUrl = link.browserUrl ?? "";
});

test("two hosts on one data folder do not fight over the relay: the newer keeps the link until it closes or the other takes it back", async () => {
	const { keys } = await identity();
	const dir = join(root, "shared-folder");
	const open = (standbyMs?: number) => {
		let dials = 0;
		const hosting = createRelayHosting({
			name: () => "Shared",
			keys: async () => keys,
			onStream: (stream) => stream.reset(1002),
			onChange: () => {},
			dir,
			connect: (url) => {
				dials += 1;
				return trustingTransport(url);
			},
			...(standbyMs ? { standbyMs } : {}),
		});
		cleanup.push(() => hosting.stop());
		return { hosting, dials: () => dials, status: () => hosting.status()?.status };
	};
	const older = open();
	older.hosting.link(relay.url, relay.mintPairingToken().token);
	await until(() => older.status() === "connected", "the first host's link");
	const newer = open();
	await until(() => older.status() === "replaced", "the first host to let go");
	await Bun.sleep(1500);
	expect([older.status(), newer.status()]).toEqual(["replaced", "connected"]);
	expect([older.dials(), newer.dials()]).toEqual([1, 1]);

	older.hosting.link(relay.url);
	await until(() => newer.status() === "replaced", "the second host to let go");
	expect(older.status()).toBe("connected");

	const last = open(100);
	await until(() => older.status() === "replaced", "the first host to let go again");
	older.hosting.stop();
	newer.hosting.stop();
	const waiting = open(100);
	await until(() => last.status() === "replaced", "the third host to let go");
	await until(() => last.dials() > 2, "the replaced host to ask the relay");
	expect([last.status(), waiting.status()]).toEqual(["replaced", "connected"]);
	waiting.hosting.stop();
	await until(() => last.status() === "connected", "the replaced host to come back");
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"a host that cannot write its link record still keeps the link",
	async () => {
		const { keys } = await identity();
		const dir = join(root, "unwritable");
		mkdirSync(dir, { mode: 0o500 });
		const hosting = createRelayHosting({
			name: () => "Full disk",
			keys: async () => keys,
			onStream: (stream) => stream.reset(1002),
			onChange: () => {},
			dir,
			connect: trustingTransport,
		});
		cleanup.push(() => hosting.stop());
		hosting.link(relay.url, relay.mintPairingToken().token);
		await until(() => hosting.status()?.status === "connected", "the link");
		await Bun.sleep(50);
		expect(hosting.status()?.status).toBe("connected");
	},
);

test("the relay bounds a host's streams, its bytes per minute and handshakes per address", async () => {
	let clock = Date.now();
	const limited = await startRelay({
		dir: join(root, "limited-relay"),
		publicHost: "127.0.0.1",
		port: 0,
		hostPorts: await hostPorts(2),
		secure: false,
		listen: relayListen(null),
		now: () => clock,
		limits: {
			streamsPerAddress: 1,
			bytesPerMinutePerAddress: 100_000,
			handshakesPerMinute: 4,
			pendingHandshakes: 2,
		},
	});
	cleanup.push(() => limited.stop());
	const address = parseRelayUrl(limited.url);
	if (!address) throw new Error("the relay URL does not parse");
	const fake = await identity();
	const answer = (stream: ChannelStream) => {
		if (stream.kind !== HTTP_STREAM_KIND) return;
		const big = new TextDecoder().decode(stream.header).includes("/big");
		stream.onData(() => {});
		void (async () => {
			await stream.write(encodeHttpResponseHead({ status: 200, headers: [] }));
			await stream.write(new Uint8Array(big ? 150_000 : 10));
			stream.end();
		})().catch(() => {});
	};
	const hostLink = openRelayLink({
		relay: address,
		keys: async () => fake.keys,
		name: "Fake",
		token: limited.mintPairingToken().token,
		onStream: (stream) => answer(stream),
	});
	cleanup.push(() => hostLink.close());
	const opened = await settledRelayLink(hostLink);
	if (opened.kind !== "open") throw new Error(`the fake host did not link: ${opened.kind}`);
	const { browserUrl, clientUrl } = opened.assignment;

	clock += 60_000;
	const connect = (): Promise<{ socket: WebSocket; opened: boolean }> =>
		new Promise((resolve) => {
			const socket = new WebSocket(clientUrl);
			socket.addEventListener("open", () => resolve({ socket, opened: true }));
			socket.addEventListener("error", () => resolve({ socket, opened: false }));
		});
	const first = await connect();
	expect(first.opened).toBe(true);
	expect((await connect()).opened).toBe(false);
	first.socket.close();
	let freed = 0;
	for (let tries = 0; freed !== 200 && tries < 100; tries += 1) {
		freed = (await fetch(`${browserUrl}/small`)).status;
		if (freed !== 200) await Bun.sleep(10);
	}
	expect(freed).toBe(200);

	clock += 60_000;
	const big = await fetch(`${browserUrl}/big`);
	expect(big.status).toBe(200);
	expect(
		await big.arrayBuffer().then(
			() => "read",
			() => "cut",
		),
	).toBe("cut");
	expect((await fetch(`${browserUrl}/again`)).status).toBe(503);
	clock += 60_000;
	expect((await fetch(`${browserUrl}/again`)).status).toBe(200);

	clock += 60_000;
	const statuses: number[] = [];
	for (let index = 0; index < 6; index += 1) {
		statuses.push(
			(await fetch(`${limited.url.replace("ws://", "http://").split("#")[0]}/relay/link`)).status,
		);
	}
	expect(statuses).toEqual([400, 400, 400, 400, 429, 429]);
});

test("the host's /channel endpoint refuses past 30 handshakes a minute from one address", async () => {
	const statuses: number[] = [];
	for (let index = 0; index < 32; index += 1) {
		statuses.push((await fetch(`http://127.0.0.1:${server.port}/channel`)).status);
	}
	expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
	expect(statuses.at(-1)).toBe(429);
});
