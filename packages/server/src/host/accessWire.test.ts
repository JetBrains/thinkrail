import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AccessScope,
	type AccessState,
	accessCookieNames,
	PROTOCOL_VERSION,
	type ServerWelcome,
	WS_CHANNELS,
	type WsResponse,
} from "@thinkrail/contracts";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { OWNER_TOKEN_ENV, peopleState, viewPrincipal } from "../people";
import { resetConfigCache } from "../settings";
import { createServer, type RunningServer } from "./server";
import { CLOSE_OPCODE, rawSocketClient, sendTextFrame, serverFrames, until } from "./testFixtures";

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-access-wire-")));
let server: RunningServer;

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
		analytics: { mute: true },
		tailscale: {
			status: async () => ({
				selfDnsName: "box.example-tailnet.ts.net",
				tailnet: "example.com",
				magicDnsSuffix: "example-tailnet.ts.net",
				backendState: "Running",
			}),
			whois: async () => null,
		},
	});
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
		[OWNER_TOKEN_ENV, saved.owner],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

interface Client {
	request(id: string, method: string, params: unknown): Promise<WsResponse>;
	welcome(): ServerWelcome;
	pushes(channel: string): unknown[];
	closed(): boolean;
	close(): void;
}

async function connect(
	client: string,
	headers: Record<string, string>,
	query = "",
): Promise<Client> {
	const raw = rawSocketClient(
		server.port,
		`/ws?client=${client}&protocol=${PROTOCOL_VERSION}${query}`,
		headers,
	);
	const frames = () => serverFrames(raw.received());
	const messages = () =>
		frames()
			.filter((frame) => frame.opcode === 1)
			.map((frame) => JSON.parse(frame.text) as { channel?: string; data?: unknown; id?: string });
	await until(
		() => messages().some((message) => message.channel === WS_CHANNELS.serverWelcome),
		`${client}'s welcome`,
	);
	return {
		async request(id, method, params) {
			sendTextFrame(raw.socket, JSON.stringify({ id, method, params }));
			await until(() => messages().some((message) => message.id === id), `the reply to ${id}`);
			return messages().find((message) => message.id === id) as WsResponse;
		},
		welcome: () =>
			messages().find((message) => message.channel === WS_CHANNELS.serverWelcome)
				?.data as ServerWelcome,
		pushes: (channel) =>
			messages()
				.filter((message) => message.channel === channel)
				.map((message) => message.data),
		closed: () => frames().some((frame) => frame.opcode === CLOSE_OPCODE),
		close: () => raw.socket.destroy(),
	};
}

function personSession(role: "prompter" | "owner", name: string, on?: AccessScope) {
	const state = peopleState();
	const person = state.store.addPerson({ name, role, ...(on ? { on } : {}) });
	const device = state.store.addDevice(person.id, {
		name: "Phone",
		publicKey: Buffer.alloc(32, name.charCodeAt(0)).toString("base64url"),
	});
	const session = state.sessions.create(person.id, device.id);
	const cookie = accessCookieNames(server.port).session;
	return { person, device, cookie: { Cookie: `${cookie}=${session.value}` } };
}

test("people are managed by admins only: pushes reach admins, and a revoke closes the device at once", async () => {
	const owner = await connect("owner", {}, `&owner=${server.ownerToken}`);
	const olya = personSession("prompter", "Olya");
	const prompter = await connect("prompter", olya.cookie);
	const admin = personSession("owner", "Ivan");
	const adminDevice = await connect("admin", admin.cookie);
	try {
		const state = await owner.request("s1", "access.state", {});
		expect(state.ok).toBe(true);
		const people = (state.result as AccessState).people;
		expect(people.map((person) => [person.name, person.role, person.owner])).toEqual([
			["Owner", "owner", true],
			["Olya", "prompter", false],
			["Ivan", "owner", false],
		]);

		expect(await prompter.request("p1", "access.state", {})).toMatchObject({
			ok: false,
			errorCode: "ACCESS_DENIED",
		});
		expect(
			await prompter.request("p2", "access.revokeDevice", { deviceId: olya.device.id }),
		).toMatchObject({ ok: false, errorCode: "ACCESS_DENIED" });

		const invite = await owner.request("s2", "access.invite", { role: "viewer", name: "Pat" });
		expect(invite.result).toMatchObject({
			inviteId: expect.any(String),
			token: expect.any(String),
		});
		await until(
			() => owner.pushes(WS_CHANNELS.accessChanged).length > 0,
			"access.changed on the owner's socket",
		);
		await until(
			() => adminDevice.pushes(WS_CHANNELS.accessChanged).length > 0,
			"access.changed on an admin person's socket",
		);
		expect(prompter.pushes(WS_CHANNELS.accessChanged)).toEqual([]);

		expect(
			await owner.request("s3", "access.revokeDevice", { deviceId: olya.device.id }),
		).toMatchObject({ ok: true });
		await until(() => prompter.closed(), "the revoked device's socket to close");
		expect(peopleState().store.findDevice(olya.device.id)).toBeUndefined();
		expect(adminDevice.closed()).toBe(false);

		expect(await owner.request("s4", "access.removePerson", { personId: "p_gone" })).toMatchObject({
			ok: false,
			errorCode: "ACCESS_UNKNOWN",
		});
		expect(
			await owner.request("s5", "access.removePerson", { personId: admin.person.id }),
		).toMatchObject({ ok: true });
		await until(() => adminDevice.closed(), "the removed person's socket to close");
	} finally {
		owner.close();
		prompter.close();
		adminDevice.close();
	}
});

test("approving a share with a lower role takes the higher one from a page that is already open", async () => {
	const owner = await connect("share-owner", {}, `&owner=${server.ownerToken}`);
	const scope = { kind: "session", id: "chat-1" } as const;
	const sam = personSession("prompter", "Sam", scope);
	const open = await connect("share-guest", sam.cookie);
	try {
		expect(open.welcome().access?.principal.grants).toEqual([{ role: "prompter", scope }]);
		const join = peopleState().joins.add({
			kind: "device",
			personName: "Sam",
			deviceName: "Phone",
			devicePublicKey: sam.device.publicKey,
			forPersonId: sam.person.id,
			grantOnly: true,
			role: "viewer",
			scope,
			code: "123456",
		});
		expect(await owner.request("j1", "access.approveJoin", { joinId: join.id })).toMatchObject({
			ok: true,
		});
		await until(() => open.closed(), "the guest's open socket to close");
		const reopened = await connect("share-guest", sam.cookie);
		expect(reopened.welcome().access?.principal.grants).toEqual([{ role: "viewer", scope }]);
		reopened.close();
	} finally {
		owner.close();
		open.close();
	}
});

test("rotating the owner token answers the new one, then signs every old-token socket out", async () => {
	const before = server.ownerToken;
	const owner = await connect("rotating-owner", {}, `&owner=${before}`);
	try {
		const rotated = await owner.request("r1", "access.rotateOwnerToken", {});
		const { token } = rotated.result as { token: string };
		expect(token).not.toBe(before);
		expect(server.ownerToken).toBe(token);
		await until(() => owner.closed(), "the old-token socket to close");
		const refused = await fetch(`http://127.0.0.1:${server.port}/ws?owner=${before}`);
		expect(refused.status).toBe(401);
	} finally {
		owner.close();
	}
});

test("any principal that reads a workspace mints a view token for one of its folders over the wire", async () => {
	const owner = await connect("view-owner", {}, `&owner=${server.ownerToken}`);
	const pat = personSession("prompter", "Pat");
	const prompter = await connect("view-prompter", pat.cookie);
	try {
		for (const [client, id] of [
			[owner, "v1"],
			[prompter, "v2"],
		] as const) {
			const minted = await client.request(id, "access.viewToken", {
				workspaceId: "w1",
				path: "site/index.html",
			});
			expect(minted.ok).toBe(true);
			const { token, expiresAt } = minted.result as { token: string; expiresAt: number };
			expect(typeof token).toBe("string");
			expect(expiresAt).toBeGreaterThan(Date.now());
			expect(viewPrincipal(peopleState(), token, "w1", "site/page.css").kind).not.toBe("anonymous");
			expect(viewPrincipal(peopleState(), token, "w1", "notes.md").kind).toBe("anonymous");
		}
		expect(
			await prompter.request("v3", "access.viewToken", { workspaceId: "w1", path: "../x.html" }),
		).toMatchObject({ ok: false });
	} finally {
		owner.close();
		prompter.close();
	}
});

test("Tailscale mode is set by admins; turning serve trust off ends the tailnet sockets", async () => {
	const owner = await connect("ts-owner", {}, `&owner=${server.ownerToken}`);
	const olya = personSession("prompter", "Olga");
	const prompter = await connect("ts-prompter", olya.cookie);
	try {
		expect(await owner.request("t1", "access.tailscaleStatus", {})).toMatchObject({
			ok: true,
			result: {
				available: true,
				selfDnsName: "box.example-tailnet.ts.net",
				tailnet: "example.com",
			},
		});
		expect(await prompter.request("t2", "access.setTailscale", { enabled: true })).toMatchObject({
			ok: false,
			errorCode: "ACCESS_DENIED",
		});
		expect(
			await owner.request("t3", "access.setTailscale", {
				enabled: true,
				serve: true,
				newPeople: "prompter",
			}),
		).toMatchObject({ ok: true });
		const state = (await owner.request("t4", "access.state", {})).result as AccessState;
		expect(state.tailscale).toEqual({ enabled: true, newPeople: "prompter", serve: true });

		const served = await connect("ts-served", { "Tailscale-User-Login": "dana@example.com" });
		const dana = peopleState().store.findByIdentity("tailscale:dana@example.com");
		expect(dana?.grants).toEqual([{ role: "prompter", on: "host" }]);
		expect(await owner.request("t5", "access.setTailscale", { serve: false })).toMatchObject({
			ok: true,
		});
		await until(() => served.closed(), "the tailnet socket to close");
		expect(owner.closed()).toBe(false);
		expect(prompter.closed()).toBe(false);
		const refused = await fetch(`http://127.0.0.1:${server.port}/ws`, {
			headers: { "Tailscale-User-Login": "dana@example.com" },
		});
		expect(refused.status).toBe(401);
	} finally {
		owner.close();
		prompter.close();
	}
});
