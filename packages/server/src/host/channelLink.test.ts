import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChannelKeys, createChannelKeys, wsTransport } from "@thinkrail/channel";
import {
	type DeviceKey,
	type EntryPoint,
	type HostLink,
	type HostLinkState,
	openHostLink,
	type PairedHost,
	pairDevice,
	requestHostUpdate,
	serveEntryPoint,
} from "@thinkrail/channel/link";
import {
	ACCESS_REQUEST_HEADER,
	type AccessInviteCreated,
	type AccessOwnerLink,
	type AccessState,
	accessCookieNames,
	base64UrlToBytes,
	CHAT_ATTACHMENT_UPLOAD_HEADER,
	type ChannelRelease,
	PROTOCOL_VERSION,
	type ServerWelcome,
	SPEECH_PROTOCOL_VERSION,
	WS_CHANNELS,
	type WsResponse,
} from "@thinkrail/contracts";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { mintClaimToken, OWNER_TOKEN_ENV, ownerSignIn, peopleState } from "../people";
import { saveProjects } from "../persistence";
import { resetConfigCache } from "../settings";
import { createServer, type RunningServer } from "./server";
import { rawSocketClient, sendTextFrame, serverFrames, until } from "./testFixtures";

const RELEASE: ChannelRelease = { version: "9.9.9-link", protocolVersion: PROTOCOL_VERSION };
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-channel-link-")));
const cleanup: (() => void)[] = [];
let server: RunningServer;
let origin: string;
let updateRuns = 0;
let newerRelease: string | null = null;
let installFails = false;
let endedForRestart = 0;

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	delete process.env[OWNER_TOKEN_ENV];
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	server = await createServer({
		port: 0,
		host: "127.0.0.1",
		appVersion: RELEASE.version,
		analytics: { mute: true },
		hostUpdate: {
			intervalMs: 60 * 60_000,
			check: async () =>
				newerRelease === null
					? null
					: {
							currentVersion: RELEASE.version,
							availableVersion: newerRelease,
							channel: "stable",
						},
			run: async () => {
				updateRuns += 1;
				if (installFails) throw new Error("no space left");
			},
			restart: {
				by: "self",
				end: () => {
					endedForRestart += 1;
				},
			},
		},
	});
	origin = `http://127.0.0.1:${server.port}`;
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

interface Device {
	readonly deviceKey: DeviceKey;
	readonly channelKeys: ChannelKeys;
}

async function device(): Promise<Device> {
	const pair = generateKeyPairSync("ed25519");
	const publicKey = pair.publicKey.export({ format: "jwk" }).x ?? "";
	const signer = async (message: Uint8Array) =>
		new Uint8Array(sign(null, message, pair.privateKey));
	return {
		deviceKey: { publicKey, sign: signer },
		channelKeys: await createChannelKeys({
			signingPublicKey: base64UrlToBytes(publicKey) ?? new Uint8Array(),
			sign: signer,
		}),
	};
}

/** `fetch`, keeping every cookie an answer sets. */
function cookieJar() {
	const cookies: string[] = [];
	const jarred = async (input: string | URL | Request, init?: RequestInit) => {
		const response = await fetch(input, init);
		cookies.push(...response.headers.getSetCookie());
		return response;
	};
	return { cookies, fetch: Object.assign(jarred, { preconnect: fetch.preconnect }) };
}

function hostLink(paired: PairedHost, keys: ChannelKeys, release = RELEASE): HostLink {
	const opened = openHostLink({
		route: paired.origin,
		pins: paired.pins,
		deviceKeys: keys,
		release,
		backoff: { initialMs: 20, maxMs: 100 },
	});
	cleanup.push(() => opened.close());
	return opened;
}

function settled(hostLink: HostLink): Promise<HostLinkState> {
	return new Promise((resolve) => {
		const check = (state: HostLinkState) => {
			if (state.kind === "open" || state.kind === "stopped") resolve(state);
		};
		check(hostLink.state);
		hostLink.onState(check);
	});
}

type Frame = { channel?: string; data?: unknown; id?: string } & Record<string, unknown>;

interface Socket {
	frames(): Frame[];
	send(text: string): void;
	request(id: string, method: string, params?: unknown): Promise<WsResponse>;
}

/** A browser's WebSocket as the wire sees it: an upgrade carrying the page's cookie. */
async function socket(
	port: number,
	path: string,
	headers: Record<string, string>,
): Promise<Socket> {
	const raw = rawSocketClient(port, path, headers);
	cleanup.push(() => raw.socket.destroy());
	const frames = (): Frame[] =>
		serverFrames(raw.received())
			.filter((frame) => frame.opcode === 1)
			.map((frame) => JSON.parse(frame.text) as Frame);
	await until(() => raw.received().includes("\r\n\r\n"), `the upgrade of ${path}`);
	return {
		frames,
		send: (text) => sendTextFrame(raw.socket, text),
		async request(id, method, params = {}) {
			sendTextFrame(raw.socket, JSON.stringify({ id, method, params }));
			await until(() => frames().some((frame) => frame.id === id), `the reply to ${id}`);
			return frames().find((frame) => frame.id === id) as unknown as WsResponse;
		},
	};
}

const ownerSocket = () =>
	socket(
		server.port,
		`/ws?client=owner-${Math.random()}&protocol=${PROTOCOL_VERSION}&owner=${server.ownerToken}`,
		{},
	);

/** Opens the entry point as a browser would: the credential link, whose redirect sets the cookie. */
async function browse(entry: EntryPoint): Promise<Record<string, string>> {
	const landing = await fetch(entry.url, { redirect: "manual" });
	expect(landing.status).toBe(302);
	expect(landing.headers.get("location")).toBe("/");
	const cookie = (landing.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	return { cookie };
}

test("a link pins only the host it names: another fingerprint or none pairs nothing", async () => {
	const claim = mintClaimToken(peopleState());
	if (!claim) throw new Error("the fresh host has an owner");
	const stranger = await device();
	const pair = (fragment: string) =>
		pairDevice({
			claimUrl: `${origin}/claim#${fragment}`,
			deviceKey: stranger.deviceKey,
			names: { personName: "Eve", deviceName: "Eve's CLI" },
		});
	await expect(pair(`k=${claim.token}&fp=${"A".repeat(43)}`)).rejects.toMatchObject({
		code: "identity_mismatch",
	});
	await expect(pair(`k=${claim.token}`)).rejects.toMatchObject({ code: "invalid-link" });
	expect(peopleState().store.hasOwner()).toBe(false);
});

test("a claimed device gets no cookie and runs the web app's wire and byte routes through its entry point", async () => {
	const claim = mintClaimToken(peopleState());
	if (!claim) throw new Error("the fresh host has an owner");
	const owner = await device();
	const claiming = cookieJar();
	const paired = await pairDevice({
		claimUrl: `${origin}/claim#k=${claim.token}&fp=${server.linkFingerprint}`,
		deviceKey: owner.deviceKey,
		names: { personName: "Olya", deviceName: "Olya's CLI" },
		fetch: claiming.fetch,
	});
	expect(claiming.cookies).toEqual([]);
	const who = await (await fetch(`${origin}/access/whoami`)).json();
	expect(paired.pins).toEqual({
		signingPublicKey: who.hostPublicKey,
		channelPublicKey: who.channelPublicKey,
	});
	const ownerLink = hostLink(paired, owner.channelKeys);
	expect((await settled(ownerLink)).kind).toBe("open");
	const entry = serveEntryPoint(ownerLink);
	cleanup.push(() => entry.stop());

	expect((await fetch(`${entry.origin}/access/whoami`)).status).toBe(401);
	const headers = await browse(entry);
	const ownerCookie = `${accessCookieNames(server.port).owner}=${ownerSignIn(peopleState(), server.ownerToken)}`;
	const whoami = await fetch(`${entry.origin}/access/whoami`, {
		headers: { cookie: `${headers.cookie}; ${ownerCookie}` },
	});
	expect((await whoami.json()).principal).toMatchObject({
		kind: "person",
		name: "Olya",
		role: "owner",
	});
	expect(await (await fetch(`${entry.origin}/health`, { headers })).text()).toBe("ok");

	const tooLarge = await fetch(`${entry.origin}/access/claim`, {
		method: "POST",
		headers: { ...headers, [ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value },
		body: "x".repeat(20_000),
	});
	expect([tooLarge.status, await tooLarge.json()]).toEqual([413, { error: "too-large" }]);

	const tab = await socket(entry.port, `/ws?client=tab-1&protocol=${PROTOCOL_VERSION}`, headers);
	await until(() => tab.frames().length > 0, "the welcome");
	const [welcome] = tab.frames();
	expect(welcome?.channel).toBe(WS_CHANNELS.serverWelcome);
	expect((welcome?.data as ServerWelcome | undefined)?.access?.principal.name).toBe("Olya");
	expect(welcome?.data).not.toHaveProperty("pings");
	const projects = await tab.request("p1", "project.list");
	saveProjects([
		{
			id: "large",
			path: root,
			slug: "large",
			name: "large",
			lastOpened: 1,
			acknowledgedSkills: Array.from({ length: 10_000 }, (_, index) => `${index}`.padEnd(40, "x")),
		},
	]);
	const later = await socket(entry.port, `/ws?client=tab-2&protocol=${PROTOCOL_VERSION}`, headers);
	await until(() => later.frames().length > 1, "the large welcome");
	expect(later.frames()[0]).toEqual({ incoming: expect.any(Number) });
	expect(later.frames()[1]).toMatchObject({ channel: WS_CHANNELS.serverWelcome });
	saveProjects([]);
	expect(projects.ok).toBe(true);

	const body = "x".repeat(300_000);
	const upload = await fetch(`${entry.origin}/attachments/notes.txt`, {
		method: "PUT",
		headers: {
			...headers,
			[CHAT_ATTACHMENT_UPLOAD_HEADER.name]: CHAT_ATTACHMENT_UPLOAD_HEADER.value,
		},
		body,
	});
	expect(upload.status).toBe(200);
	const stored = (await upload.json()) as { path: string };
	expect(await Bun.file(stored.path).text()).toBe(body);

	const speech = await socket(entry.port, `/speech?protocol=${SPEECH_PROTOCOL_VERSION}`, headers);
	speech.send("not a speech message");
	await until(() => speech.frames().length > 0, "the speech relay's answer");
	expect(speech.frames()[0]).toEqual({ type: "error", code: "SPEECH_PROTOCOL" });
});

test("an invited device pairs once the owner approves, and revoking it stops its link", async () => {
	const owner = await ownerSocket();
	const invite = (await owner.request("i1", "access.invite", { role: "prompter" }))
		.result as AccessInviteCreated;
	const invited = await device();
	const codes: string[] = [];
	const pairing = pairDevice({
		joinUrl: `${origin}/join#k=${invite.token}&fp=${server.linkFingerprint}`,
		deviceKey: invited.deviceKey,
		names: { personName: "Ivan", deviceName: "Ivan's desktop" },
		onPending: ({ code }) => codes.push(code),
		pollMs: 20,
	});
	await until(() => codes.length > 0, "the pending join");
	const state = (await owner.request("s1", "access.state")).result as AccessState;
	const pending = state.pending.find((join) => join.personName === "Ivan");
	expect(pending?.code).toBe(codes[0]);
	await owner.request("a1", "access.approveJoin", { joinId: pending?.id });
	const invitedLink = hostLink(await pairing, invited.channelKeys);
	expect((await settled(invitedLink)).kind).toBe("open");

	const ivan = ((await owner.request("s2", "access.state")).result as AccessState).people.find(
		(person) => person.name === "Ivan",
	);
	const stopped = new Promise<HostLinkState>((resolve) =>
		invitedLink.onState((next) => {
			if (next.kind === "stopped") resolve(next);
		}),
	);
	await owner.request("r1", "access.revokeDevice", { deviceId: ivan?.devices[0]?.id });
	expect(await stopped).toEqual({ kind: "stopped", stop: { code: "refused" } });
});

test("the owner token's owner link adds a device to the owner person without approval", async () => {
	const minted = await fetch(`${origin}/access/owner-link`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${server.ownerToken}`,
			"Content-Type": "application/json",
			"X-ThinkRail-Request": "access",
		},
		body: "{}",
	});
	const link = (await minted.json()) as AccessOwnerLink;
	expect(link).toMatchObject({ kind: "join", linkFingerprint: server.linkFingerprint });
	const laptop = await device();
	const joining = cookieJar();
	const paired = await pairDevice({
		joinUrl: `${origin}/join#k=${link.token}&fp=${link.linkFingerprint}`,
		deviceKey: laptop.deviceKey,
		names: { deviceName: "Desktop over SSH" },
		onPending: () => {
			throw new Error("an owner link never waits for approval");
		},
		fetch: joining.fetch,
	});
	expect(joining.cookies).toEqual([]);
	expect((await settled(hostLink(paired, laptop.channelKeys))).kind).toBe("open");
	const ownerPerson = peopleState().store.ownerPerson();
	expect(ownerPerson.devices.map((one) => one.name)).toContain("Desktop over SSH");
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"a device is served when its last visit cannot be stored",
	async () => {
		const { store } = peopleState();
		const dir = join(root, "data", "access");
		const known = await device();
		const person = store.addPerson({ name: "Zoe", role: "full" });
		const added = store.addDevice(person.id, {
			name: "Desktop",
			publicKey: known.deviceKey.publicKey,
		});
		const who = await (await fetch(`${origin}/access/whoami`)).json();
		chmodSync(dir, 0o500);
		try {
			const opened = openHostLink({
				route: origin,
				pins: { signingPublicKey: who.hostPublicKey, channelPublicKey: who.channelPublicKey },
				deviceKeys: known.channelKeys,
				release: RELEASE,
			});
			cleanup.push(() => opened.close());
			const entry = serveEntryPoint(opened);
			cleanup.push(() => entry.stop());
			const headers = await browse(entry);
			expect((await fetch(`${entry.origin}/health`, { headers })).status).toBe(200);
			expect(store.findDevice(added.id)?.device.lastSeenAt).toBeUndefined();
		} finally {
			chmodSync(dir, 0o700);
		}
	},
);

test("a link of another release stops with both versions; an unknown device is refused", async () => {
	const claimed = peopleState().store.people()[0];
	if (!claimed) throw new Error("no owner person");
	const paired: PairedHost = {
		origin,
		hostId: "",
		hostName: "",
		fingerprint: "",
		pins: await (await fetch(`${origin}/access/whoami`)).json().then((who) => ({
			signingPublicKey: who.hostPublicKey,
			channelPublicKey: who.channelPublicKey,
		})),
	};
	const known = await device();
	peopleState().store.addDevice(claimed.id, { name: "Old", publicKey: known.deviceKey.publicKey });
	const older: ChannelRelease = { version: "0.0.1", protocolVersion: PROTOCOL_VERSION };
	expect(await settled(hostLink(paired, known.channelKeys, older))).toEqual({
		kind: "stopped",
		stop: { code: "version_mismatch", host: RELEASE, client: older },
	});
	expect(await settled(hostLink(paired, (await device()).channelKeys))).toEqual({
		kind: "stopped",
		stop: { code: "refused" },
	});
});

test("a client of another release has the host look for it, install it and end for its restart, over the channel alone", async () => {
	const state = peopleState();
	const who = await (await fetch(`${origin}/access/whoami`)).json();
	const dialed: string[] = [];
	const ask = async (role: "owner" | "viewer", release: ChannelRelease) => {
		const { deviceKey, channelKeys } = await device();
		const person = state.store.addPerson({ name: role, role });
		state.store.addDevice(person.id, { name: "Desktop", publicKey: deviceKey.publicKey });
		return requestHostUpdate({
			route: origin,
			pins: { signingPublicKey: who.hostPublicKey, channelPublicKey: who.channelPublicKey },
			deviceKeys: channelKeys,
			release,
			connect: (url) => {
				dialed.push(url);
				return wsTransport(new WebSocket(url));
			},
		});
	};
	const newer: ChannelRelease = { version: "10.0.0", protocolVersion: PROTOCOL_VERSION };
	const unavailable = { ok: false, error: "unavailable" } as const;
	expect(await ask("owner", newer)).toEqual(unavailable);
	newerRelease = newer.version;
	expect(await ask("viewer", newer)).toEqual(unavailable);
	expect(await ask("owner", RELEASE)).toBeNull();
	expect(updateRuns).toBe(0);

	installFails = true;
	expect(await ask("owner", newer)).toEqual({ ok: false, error: "failed" });
	installFails = false;
	await Bun.sleep(1_200);
	expect({ updateRuns, endedForRestart }).toEqual({ updateRuns: 1, endedForRestart: 0 });

	const restarts = { ok: true, restart: "self" } as const;
	expect(await Promise.all([ask("owner", newer), ask("owner", newer)])).toEqual([
		restarts,
		restarts,
	]);
	expect(endedForRestart).toBe(0);
	await Bun.sleep(1_200);
	expect({ updateRuns, endedForRestart }).toEqual({ updateRuns: 2, endedForRestart: 1 });
	expect(new Set(dialed)).toEqual(new Set([`ws://127.0.0.1:${server.port}/channel`]));
});
