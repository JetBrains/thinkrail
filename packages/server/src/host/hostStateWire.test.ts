import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AccessRole,
	accessCookieNames,
	PROTOCOL_VERSION,
	type Project,
	type Workspace,
	WS_CHANNELS,
	type WsResponse,
} from "@thinkrail/contracts";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { OWNER_TOKEN_ENV, peopleState } from "../people";
import { resetConfigCache } from "../settings";
import { createServer, type RunningServer } from "./server";
import { rawSocketClient, sendTextFrame, serverFrames, until } from "./testFixtures";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-host-state-wire-")));
const data = join(root, "data");
const agent = join(root, "agent");
const env: Record<string, string | undefined> = {
	THINKRAIL_DATA_DIR: data,
	PI_CODING_AGENT_DIR: agent,
	PI_OFFLINE: "1",
	[OWNER_TOKEN_ENV]: undefined,
};
const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
const sockets: { destroy(): void }[] = [];
let server: RunningServer;

function setEnv(values: Record<string, string | undefined>): void {
	for (const [key, value] of Object.entries(values)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

beforeAll(async () => {
	setEnv(env);
	mkdirSync(agent);
	writeFileSync(join(agent, "auth.json"), "{}\n");
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	server = await createServer({ port: 0, host: "127.0.0.1", analytics: { mute: true } });
});

afterAll(async () => {
	for (const socket of sockets) socket.destroy();
	await server.shutdown();
	resetAnalyticsForTests();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	resetConfigCache();
	setEnv(saved);
	rmSync(root, { recursive: true, force: true });
});

async function connect(name: string, headers: Record<string, string>, query = "") {
	const raw = rawSocketClient(
		server.port,
		`/ws?client=${name}&protocol=${PROTOCOL_VERSION}${query}`,
		headers,
	);
	sockets.push(raw.socket);
	const messages = () =>
		serverFrames(raw.received())
			.filter((frame) => frame.opcode === 1)
			.map((frame) => JSON.parse(frame.text) as WsResponse & { channel?: string });
	await until(
		() => messages().some((message) => message.channel === WS_CHANNELS.serverWelcome),
		"the welcome",
	);
	let count = 0;
	return {
		received: () => raw.received().toString(),
		async call(method: string, params: unknown): Promise<WsResponse> {
			const id = `${name}-${++count}`;
			sendTextFrame(raw.socket, JSON.stringify({ id, method, params }));
			await until(() => messages().some((message) => message.id === id), `the reply to ${method}`);
			return messages().find((message) => message.id === id) as WsResponse;
		},
	};
}

const owner = (name: string) => connect(name, {}, `&owner=${server.ownerToken}`);

function guest(role: AccessRole) {
	const state = peopleState();
	const person = state.store.addPerson({ name: role, role });
	const device = state.store.addDevice(person.id, {
		name: "Laptop",
		publicKey: randomBytes(32).toString("base64url"),
	});
	const session = state.sessions.create(person.id, device.id);
	return connect(`${role}-${person.id}`, {
		Cookie: `${accessCookieNames(server.port).session}=${session.value}`,
	});
}

function folder(name: string): string {
	const path = join(root, name);
	mkdirSync(path);
	writeFileSync(join(path, "hello.txt"), "hello from the project\n");
	return path;
}

test("a prompter cannot reach the owner token by making the access folder a project", async () => {
	const host = await owner("owner-setup");
	const ordinary = await host.call("project.init", { path: folder("ordinary") });
	const misha = await guest("prompter");
	const read = async (projectId: string, path: string) => {
		const listed = await misha.call("workspace.list", { projectId, includeDiffStats: false });
		for (const workspace of (listed.result ?? []) as Workspace[])
			await misha.call("fs.readFile", { workspaceId: workspace.id, path });
	};
	await read((ordinary.result as Project).id, "hello.txt");
	expect(misha.received()).toContain("hello from the project");

	const opened = await misha.call("project.init", { path: join(data, "access") });
	if (opened.ok) await read((opened.result as Project).id, "owner-token");
	expect(misha.received().includes(server.ownerToken), "the guest holds the owner token").toBe(
		false,
	);
	expect(opened.errorCode).toBe("ACCESS_DENIED");
});

test("only a role that runs commands names a host folder", async () => {
	const path = folder("named");
	const calls: [string, unknown][] = [
		["project.inspect", { path }],
		["project.init", { path }],
		["project.open", { path }],
		["project.create", { parentPath: root, name: "made" }],
		["project.cloneDestination", { parentPath: root, name: "cloned" }],
		[
			"project.clone",
			{ operationId: "op", url: `file://${path}`, parentPath: root, name: "cloned" },
		],
		["dialog.selectDirectory", {}],
	];
	const writer = await guest("prompter");
	for (const [method, params] of calls)
		expect([method, (await writer.call(method, params)).errorCode]).toEqual([
			method,
			"ACCESS_DENIED",
		]);
	const full = await guest("full");
	for (const [method, params] of calls.slice(0, -1))
		expect([method, (await full.call(method, params)).ok]).toEqual([method, true]);
});

test("not even the owner opens ThinkRail's or pi's own data as a project", async () => {
	const host = await owner("owner-state");
	const alias = join(root, "alias");
	symlinkSync(join(data, "access"), alias);
	for (const path of [data, join(data, "access"), alias, agent, root]) {
		for (const method of ["project.open", "project.init", "project.inspect"])
			expect([method, path, (await host.call(method, { path })).errorCode]).toEqual([
				method,
				path,
				"HOST_STATE",
			]);
	}
	for (const method of ["project.create", "project.cloneDestination"])
		expect((await host.call(method, { parentPath: alias, name: "new" })).errorCode).toBe(
			"HOST_STATE",
		);
});
