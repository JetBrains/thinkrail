import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type ChannelCloseEvent,
	type ChannelKeys,
	type ChannelStream,
	connectChannel,
	createChannelKeys,
	decodeHttpResponseHead,
	encodeHttpRequestHead,
	HTTP_STREAM_KIND,
	type HttpHeaders,
	memoryTransportPair,
	readStreamMessages,
	type SecureChannel,
	verifyBinding,
	writeStreamMessage,
	wsTransport,
} from "@thinkrail/channel";
import {
	type AccessRole,
	type AccessWhoami,
	accessCookieNames,
	base64UrlToBytes,
	CHANNEL_ROUTE,
	type ChannelRelease,
	decodeChannelAdmission,
	decodeHostUpdateAnswer,
	encodeChannelRelease,
	PROTOCOL_VERSION,
	type ServerWelcome,
	SPEECH_PROTOCOL_VERSION,
	SPEECH_STREAM_KIND,
	UPDATE_STREAM_KIND,
	WIRE_STREAM_KIND,
	WS_CHANNELS,
	type WsResponse,
} from "@thinkrail/contracts";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { OWNER_TOKEN_ENV, ownerSignIn, peopleState } from "../people";
import { resetConfigCache } from "../settings";
import { accessWire } from "./accessWire";
import { type ChannelServing, serveChannel } from "./channelEndpoint";
import { createServer, type RunningServer } from "./server";
import { until } from "./testFixtures";

const RELEASE: ChannelRelease = { version: "9.9.9-test", protocolVersion: PROTOCOL_VERSION };
const LIMIT_BYTES = 4 * 1024 * 1024;
const BIG_SETTING = "x".repeat(256 * 1024);
const UPDATES = 48;
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-channel-")));
const open: (SecureChannel | WebSocket)[] = [];
let server: RunningServer;
let updateRuns = 0;
let who: AccessWhoami;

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
		outboundBufferLimitBytes: LIMIT_BYTES,
		hostUpdate: {
			intervalMs: 60 * 60_000,
			check: async () => ({
				currentVersion: RELEASE.version,
				availableVersion: "10.0.0",
				channel: "stable",
			}),
			run: async () => {
				updateRuns += 1;
			},
		},
	});
	who = (await (await fetch(`${origin()}/access/whoami`)).json()) as AccessWhoami;
});

afterAll(async () => {
	for (const item of open) item.close();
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

const origin = (): string => `http://127.0.0.1:${server.port}`;

function bytes(base64Url: string): Uint8Array {
	const decoded = base64UrlToBytes(base64Url);
	if (!decoded) throw new Error(`not base64url: ${base64Url}`);
	return decoded;
}

async function deviceKeys(): Promise<{ publicKey: string; keys: ChannelKeys }> {
	const pair = generateKeyPairSync("ed25519");
	const publicKey = pair.publicKey.export({ format: "jwk" }).x ?? "";
	const keys = await createChannelKeys({
		signingPublicKey: bytes(publicKey),
		sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
	});
	return { publicKey, keys };
}

async function pairedDevice(name: string, role: AccessRole = "prompter") {
	const { publicKey, keys } = await deviceKeys();
	const state = peopleState();
	const person = state.store.addPerson({ name, role });
	const device = state.store.addDevice(person.id, { name: `${name}'s laptop`, publicKey });
	return { keys, person, device };
}

async function connect(keys: ChannelKeys, release: ChannelRelease = RELEASE) {
	const channel = await connectChannel({
		transport: wsTransport(new WebSocket(`ws://127.0.0.1:${server.port}${CHANNEL_ROUTE}`)),
		keys,
		expect: {
			signingPublicKey: bytes(who.hostPublicKey),
			staticPublicKey: bytes(who.channelPublicKey),
		},
		payload: encodeChannelRelease(release),
	});
	open.push(channel);
	return channel;
}

function closed(channel: SecureChannel): Promise<ChannelCloseEvent> {
	return new Promise((resolve) => channel.onClose(resolve));
}

function head(path: string, headers: HttpHeaders = []): Uint8Array {
	return encodeHttpRequestHead({ method: "GET", path, headers });
}

interface WireMessage {
	channel?: string;
	data?: unknown;
	id?: string;
}

function wireStream(channel: SecureChannel, clientKey: string) {
	const stream = channel.openStream(
		WIRE_STREAM_KIND,
		head(`/ws?client=${clientKey}&protocol=${PROTOCOL_VERSION}`),
	);
	const messages: WireMessage[] = [];
	readStreamMessages(stream, 64 * 1024 * 1024, (message) => {
		messages.push(JSON.parse(String(message)) as WireMessage);
	});
	return {
		stream,
		messages,
		async request(id: string, method: string, params: unknown = {}): Promise<WsResponse> {
			const replies = () => messages.filter((message) => message.id === id);
			const before = replies().length;
			await writeStreamMessage(stream, JSON.stringify({ id, method, params }));
			await until(() => replies().length > before, `the reply to ${id}`);
			return replies().at(-1) as WsResponse;
		},
	};
}

async function httpAnswer(stream: ChannelStream) {
	const received = await new Promise<Uint8Array>((resolve, reject) => {
		const chunks: Uint8Array[] = [];
		stream.onData((chunk) => {
			chunks.push(chunk);
		});
		stream.onEnd(() => resolve(Buffer.concat(chunks)));
		stream.onReset((code, reason) => reject(new Error(`reset ${code} ${reason}`)));
	});
	const response = decodeHttpResponseHead(received);
	if (!response) throw new Error("no response head");
	return { ...response.head, text: new TextDecoder().decode(response.body) };
}

async function httpGet(channel: SecureChannel, path: string, headers: HttpHeaders = []) {
	const stream = channel.openStream(HTTP_STREAM_KIND, head(path, headers));
	stream.end();
	return httpAnswer(stream);
}

function resetOf(stream: ChannelStream): Promise<[number, string]> {
	return new Promise((resolve) => stream.onReset((code, reason) => resolve([code, reason])));
}

test("an upload the host refuses unread is dropped, not kept", async () => {
	const { keys } = await pairedDevice("Uploader");
	const channel = await connect(keys);
	const stream = channel.openStream(
		HTTP_STREAM_KIND,
		encodeHttpRequestHead({ method: "POST", path: "/nowhere", headers: [] }),
	);
	const sent = stream.write(new Uint8Array(2 * 1024 * 1024)).then(() => "taken");
	expect((await httpAnswer(stream)).status).toBe(404);
	expect(await Promise.race([sent, Bun.sleep(2000).then(() => "kept waiting")])).toBe("taken");
	stream.end();
});

test("whoami advertises the channel key, bound to the host identity", () => {
	expect(
		verifyBinding(bytes(who.hostPublicKey), bytes(who.channelPublicKey), bytes(who.channelBinding)),
	).toBe(true);
});

test("a paired device gets the welcome and project.list over a wire stream", async () => {
	const { keys } = await pairedDevice("Olya");
	const channel = await connect(keys);
	expect(decodeChannelAdmission(channel.peer.payload)).toEqual({ release: RELEASE });
	const wire = wireStream(channel, "olya-tab");
	await until(
		() => wire.messages.some((message) => message.channel === WS_CHANNELS.serverWelcome),
		"the welcome",
	);
	const welcome = wire.messages[0]?.data as ServerWelcome;
	expect(wire.messages[0]?.channel).toBe(WS_CHANNELS.serverWelcome);
	expect(welcome.access?.principal).toMatchObject({
		kind: "person",
		name: "Olya",
		role: "prompter",
	});
	const list = await wire.request("p1", "project.list");
	expect(list).toMatchObject({ id: "p1", ok: true });
	expect(Array.isArray(list.result)).toBe(true);
});

test("a wire stream under a known client key displaces the older one and replays its requests", async () => {
	const channel = await connect((await pairedDevice("Tab")).keys);
	const first = wireStream(channel, "tab-1");
	const reply = await first.request("q1", "project.list");
	const displaced = new Promise<void>((resolve) => first.stream.onEnd(resolve));
	const second = wireStream(channel, "tab-1");
	await displaced;
	await until(() => second.messages.length > 0, "the second welcome");
	await writeStreamMessage(second.stream, JSON.stringify({ resume: ["q1"] }));
	expect(await second.request("q1", "project.list")).toEqual(reply);
	const mismatch = await second.request("q1", "settings.get");
	expect(mismatch.ok).toBe(false);
});

test("an unknown device is refused", async () => {
	const { keys } = await deviceKeys();
	await expect(connect(keys)).rejects.toMatchObject({ code: "refused" });
});

test("byte routes inside the channel act as the channel's device and never read cookies", async () => {
	const { keys } = await pairedDevice("Ivan", "viewer");
	const channel = await connect(keys);
	const health = await httpGet(channel, "/health");
	expect([health.status, health.text]).toEqual([200, "ok"]);
	const ownerSession = ownerSignIn(peopleState(), server.ownerToken) ?? "";
	const whoami = await httpGet(channel, "/access/whoami", [
		["cookie", `${accessCookieNames(server.port).owner}=${ownerSession}`],
		["authorization", `Bearer ${server.ownerToken}`],
	]);
	expect(JSON.parse(whoami.text).principal).toMatchObject({ kind: "person", name: "Ivan" });
	const upload = channel.openStream(
		HTTP_STREAM_KIND,
		encodeHttpRequestHead({ method: "PUT", path: "/fonts/x.ttf", headers: [] }),
	);
	upload.end();
	const refused = await new Promise<Uint8Array>((resolve) => {
		const chunks: Uint8Array[] = [];
		upload.onData((chunk) => {
			chunks.push(chunk);
		});
		upload.onEnd(() => resolve(Buffer.concat(chunks)));
	});
	expect(decodeHttpResponseHead(refused)?.head.status).toBe(403);
});

test("a speech stream needs a write grant and a speech-capable client", async () => {
	const viewer = await connect((await pairedDevice("Viewer", "viewer")).keys);
	const forbidden = viewer.openStream(
		SPEECH_STREAM_KIND,
		head(`/speech?protocol=${SPEECH_PROTOCOL_VERSION}`),
	);
	expect(await resetOf(forbidden)).toEqual([4403, "forbidden"]);
	const prompter = await connect((await pairedDevice("Prompter")).keys);
	const old = prompter.openStream(SPEECH_STREAM_KIND, head("/speech?protocol=1"));
	expect((await resetOf(old))[0]).toBe(1008);
});

test("a failure while a channel is set up closes that channel and nothing else", async () => {
	const { keys } = await pairedDevice("Unlucky");
	const [device, host] = memoryTransportPair();
	const unused = () => {
		throw new Error("not reached");
	};
	const connections: ChannelServing["connections"] = new Set();
	const served = serveChannel(
		host,
		{
			release: RELEASE,
			outboundLimitBytes: LIMIT_BYTES,
			wire: { open: unused, message: unused, drain: unused, close: unused },
			connections,
			prepareWire: unused,
			handle: unused,
			update: unused,
		},
		() => {
			throw new Error("no space left");
		},
	);
	const channel = await connectChannel({
		transport: device,
		keys,
		expect: {
			signingPublicKey: bytes(who.hostPublicKey),
			staticPublicKey: bytes(who.channelPublicKey),
		},
		payload: encodeChannelRelease(RELEASE),
	});
	expect((await closed(channel)).code).toBe(1011);
	await served;
	await until(() => connections.size === 0, "the connection to go");
});

test("revoking the device closes its channel, and it is refused from then on", async () => {
	const { keys, device } = await pairedDevice("Lena");
	const channel = await connect(keys);
	const wire = wireStream(channel, "lena-tab");
	await until(() => wire.messages.length > 0, "the welcome");
	const ended = closed(channel);
	const owner = new WebSocket(
		`ws://127.0.0.1:${server.port}/ws?client=owner&protocol=${PROTOCOL_VERSION}&owner=${server.ownerToken}`,
	);
	open.push(owner);
	const replies: WsResponse[] = [];
	owner.addEventListener("message", (event) => {
		const message = JSON.parse(String(event.data)) as WsResponse;
		if (message.id) replies.push(message);
	});
	await new Promise((resolve) => owner.addEventListener("open", resolve, { once: true }));
	owner.send(
		JSON.stringify({ id: "r1", method: "access.revokeDevice", params: { deviceId: device.id } }),
	);
	await until(() => replies.length > 0, "the revoke reply");
	expect(replies[0]?.ok).toBe(true);
	expect(await ended).toMatchObject({ code: 4403, reason: "revoked" });
	await expect(connect(keys)).rejects.toMatchObject({ code: "refused" });
});

test("revoking one device cuts it alone: the person's other device keeps its channel and opens new streams", async () => {
	const phone = await pairedDevice("Mira");
	const laptop = await deviceKeys();
	peopleState().store.addDevice(phone.person.id, {
		name: "Mira's other laptop",
		publicKey: laptop.publicKey,
	});
	const phoneChannel = await connect(phone.keys);
	const laptopChannel = await connect(laptop.keys);
	const cut = closed(phoneChannel);
	expect(accessWire.revokeDevice({ deviceId: phone.device.id })).toEqual({ ok: true });
	expect(await cut).toMatchObject({ code: 4403, reason: "revoked" });
	const reloaded = wireStream(laptopChannel, "mira-laptop");
	await until(() => reloaded.messages.length > 0, "the welcome after the revoke");
	expect(await reloaded.request("m1", "project.list")).toMatchObject({ ok: true });

	const reRoled = closed(laptopChannel);
	accessWire.setRole({ personId: phone.person.id, role: "viewer" });
	expect(await reRoled).toMatchObject({ code: 4403, reason: "revoked" });
	const viewer = wireStream(await connect(laptop.keys), "mira-laptop");
	await until(() => viewer.messages.length > 0, "the welcome with the new role");
	expect(viewer.messages[0]?.data).toMatchObject({ access: { principal: { role: "viewer" } } });
});

const OLDER: ChannelRelease = { version: "0.1.0", protocolVersion: PROTOCOL_VERSION - 1 };

async function updateAnswer(channel: SecureChannel) {
	const stream = channel.openStream(UPDATE_STREAM_KIND);
	const answer = Promise.withResolvers<string>();
	stream.onReset((code, reason) => answer.reject(new Error(`reset ${code} ${reason}`)));
	readStreamMessages(stream, 1024, (message) => answer.resolve(String(message)));
	return decodeHostUpdateAnswer(await answer.promise);
}

test("a device of another release is told both versions, and any stream but an update closes it", async () => {
	const { keys } = await pairedDevice("Old", "owner");
	const channel = await connect(keys, OLDER);
	expect(decodeChannelAdmission(channel.peer.payload)).toEqual({
		release: RELEASE,
		refused: "version_mismatch",
	});
	const ended = closed(channel);
	const wire = channel.openStream(
		WIRE_STREAM_KIND,
		head(`/ws?client=old&protocol=${PROTOCOL_VERSION}`),
	);
	const messages: unknown[] = [];
	readStreamMessages(wire, 1 << 20, (message) => {
		messages.push(message);
	});
	expect(await ended).toMatchObject({ code: 4403, reason: "version_mismatch" });
	expect(messages).toEqual([]);
});

test("an admin's device of another release may ask for the host's update once; a prompter's may not", async () => {
	const prompter = await connect((await pairedDevice("Prompter old")).keys, OLDER);
	expect(await updateAnswer(prompter)).toEqual({ ok: false, error: "unavailable" });
	expect(updateRuns).toBe(0);

	const admin = await connect((await pairedDevice("Admin old", "owner")).keys, OLDER);
	expect(await updateAnswer(admin)).toEqual({ ok: true, restart: "manual" });
	expect(updateRuns).toBe(1);
	const ended = closed(admin);
	admin.openStream(UPDATE_STREAM_KIND);
	expect(await ended).toMatchObject({ code: 4403, reason: "version_mismatch" });
	expect(updateRuns).toBe(1);

	const current = await connect((await pairedDevice("Admin current", "owner")).keys);
	expect((await resetOf(current.openStream(UPDATE_STREAM_KIND)))[0]).toBe(1002);
});

test("a wire stream that stops reading past the buffer limit is closed once it drains; a healthy one gets every push", async () => {
	const channel = await connect((await pairedDevice("Admin", "owner")).keys);
	const healthy = wireStream(channel, "healthy");
	await until(() => healthy.messages.length > 0, "the healthy welcome");
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const stalled = channel.openStream(
		WIRE_STREAM_KIND,
		head(`/ws?client=stalled&protocol=${PROTOCOL_VERSION}`),
	);
	let welcomed = false;
	let stalledPushes = 0;
	readStreamMessages(stalled, 64 * 1024 * 1024, async (message) => {
		const frame = JSON.parse(String(message)) as WireMessage;
		if (frame.channel === WS_CHANNELS.serverWelcome) {
			welcomed = true;
			return;
		}
		if (frame.channel === WS_CHANNELS.settingsChanged) stalledPushes += 1;
		await gate;
	});
	const ended = new Promise<void>((resolve) => stalled.onEnd(resolve));
	await until(() => welcomed, "the stalled welcome");
	for (let index = 0; index < UPDATES; index += 1) {
		const reply = await healthy.request(`update-${index}`, "settings.update", {
			config: { extensionSettings: { [BIG_SETTING]: { on: index % 2 === 0 } } },
		});
		expect(reply.ok).toBe(true);
	}
	await until(
		() =>
			healthy.messages.filter((message) => message.channel === WS_CHANNELS.settingsChanged)
				.length === UPDATES,
		"every settings.changed push on the healthy client",
	);
	release();
	await ended;
	expect(stalledPushes).toBeGreaterThan(0);
	expect(stalledPushes).toBeLessThan(UPDATES);
}, 60_000);
