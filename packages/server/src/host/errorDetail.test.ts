import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION, WS_CHANNELS, type WsResponse } from "@thinkrail/contracts";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { resetConfigCache } from "../settings";
import { createServer, type RunningServer } from "./server";

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	ceiling: process.env.GIT_CEILING_DIRECTORIES,
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-error-detail-")));
let server: RunningServer;

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	process.env.GIT_CEILING_DIRECTORIES = root;
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	server = await createServer({ port: 0, host: "127.0.0.1" });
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
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

test("a failed request carries the host's reason beside its code and English message", async () => {
	const socket = new WebSocket(
		`ws://127.0.0.1:${server.port}/ws?client=error-detail&protocol=${PROTOCOL_VERSION}&owner=${server.ownerToken}`,
	);
	const replies = new Map<string, WsResponse>();
	const welcomed = new Promise<void>((resolve) => {
		socket.addEventListener("message", (event) => {
			const frame = JSON.parse(String(event.data)) as { channel?: string } & WsResponse;
			if (frame.channel === WS_CHANNELS.serverWelcome) resolve();
			if (frame.id) replies.set(frame.id, frame);
		});
	});
	await welcomed;
	const request = async (id: string, method: string, params: unknown): Promise<WsResponse> => {
		socket.send(JSON.stringify({ id, method, params }));
		const deadline = Date.now() + 10_000;
		while (!replies.has(id) && Date.now() < deadline) await Bun.sleep(10);
		const reply = replies.get(id);
		if (!reply) throw new Error(`no reply to ${id}`);
		return reply;
	};
	const plain = join(root, "plain");
	mkdirSync(plain);

	expect(await request("plain", "project.open", { path: plain })).toEqual({
		id: "plain",
		ok: false,
		error: `Not a git repository: ${plain}`,
		errorCode: "NOT_GIT",
		errorDetail: { reason: "not-repository", params: { path: plain } },
	});
	const uncoded = await request("relative", "project.open", { path: "relative/folder" });
	expect(uncoded.ok).toBe(false);
	expect(uncoded).not.toHaveProperty("errorCode");
	expect(uncoded).not.toHaveProperty("errorDetail");
	socket.close();
});
