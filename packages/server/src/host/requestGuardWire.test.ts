import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION, SPEECH_SOCKET_ROUTE } from "@thinkrail/contracts";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { resetConfigCache } from "../settings";
import { ALLOWED_HOSTS_ENV } from "./requestGuard";
import { createServer, type RunningServer } from "./server";

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	ceiling: process.env.GIT_CEILING_DIRECTORIES,
	allowed: process.env[ALLOWED_HOSTS_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-request-guard-")));
let server: RunningServer;
let base: string;

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	process.env.GIT_CEILING_DIRECTORIES = root;
	process.env[ALLOWED_HOSTS_ENV] = "box.lan";
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	server = await createServer({ port: 0, host: "127.0.0.1" });
	base = `127.0.0.1:${server.port}`;
});

afterAll(async () => {
	await server.shutdown();
	resetAnalyticsForTests();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	resetConfigCache();
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
		["GIT_CEILING_DIRECTORIES", saved.ceiling],
		[ALLOWED_HOSTS_ENV, saved.allowed],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

async function upgradeStatus(path: string, headers: Record<string, string>): Promise<number> {
	const response = await fetch(`http://${base}${path}?protocol=${PROTOCOL_VERSION}`, {
		headers: {
			Connection: "Upgrade",
			Upgrade: "websocket",
			"Sec-WebSocket-Version": "13",
			"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
			...headers,
		},
	});
	await response.body?.cancel();
	return response.status;
}

async function opens(headers: Record<string, string>): Promise<boolean> {
	const socket = new WebSocket(`ws://${base}/ws?client=guard-${crypto.randomUUID()}`, { headers });
	const opened = await new Promise<boolean>((resolve) => {
		socket.addEventListener("open", () => resolve(true), { once: true });
		socket.addEventListener("error", () => resolve(false), { once: true });
	});
	socket.close();
	return opened;
}

test("the wire refuses an upgrade from a foreign or opaque origin", async () => {
	for (const path of ["/ws", SPEECH_SOCKET_ROUTE]) {
		expect(await upgradeStatus(path, { Origin: "https://evil.example" })).toBe(403);
		expect(await upgradeStatus(path, { Origin: "null" })).toBe(403);
	}
});

test("the wire accepts a same-origin upgrade and one without Origin", async () => {
	expect(await opens({ Origin: `http://${base}` })).toBe(true);
	expect(await opens({})).toBe(true);
});

test("every route refuses a DNS-rebinding Host", async () => {
	const rebind = `rebind.evil.example:${server.port}`;
	expect(await upgradeStatus("/ws", { Host: rebind, Origin: `http://${rebind}` })).toBe(403);
	for (const path of ["/health", "/files/any/file.txt", "/view/any/index.html"]) {
		const response = await fetch(`http://${base}${path}`, { headers: { Host: rebind } });
		expect(response.status).toBe(403);
		expect(await response.text()).toContain("THINKRAIL_ALLOWED_HOSTS=rebind.evil.example");
	}
});

test("loopback, MagicDNS and allow-listed host names reach the routes", async () => {
	for (const host of [base, `localhost:${server.port}`, "box.tail1234.ts.net", "box.lan"]) {
		const response = await fetch(`http://${base}/health`, { headers: { Host: host } });
		expect(response.status).toBe(200);
	}
});
