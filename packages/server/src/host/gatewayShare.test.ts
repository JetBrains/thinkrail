import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import {
	ACCESS_REQUEST_HEADER,
	type AccessInviteCreated,
	type AccessJoinResult,
	type AccessState,
	type AccessWhoami,
	type ChatCreateResult,
	GATEWAY_GUEST_ROUTE,
	GATEWAY_PRINCIPAL_HEADER,
	type GatewayGuest,
	gatewayJoinTranscript,
	joinCode,
	PROTOCOL_VERSION,
	type ServerWelcome,
	type SessionStateRecord,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { configurePiRuntime, configurePiRuntimeFactory, setSessionManagerFactory } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import {
	type GatewayLink,
	newGatewaySecret,
	OWNER_TOKEN_ENV,
	signGatewayPrincipal,
	tokenIdOf,
} from "../people";
import { resetChatsStoreForTests } from "../persistence";
import { resetConfigCache } from "../settings";
import { resetChatIdCache } from "../workspaces";
import { createServer, type RunningServer } from "./server";
import { CLOSE_OPCODE, sendTextFrame, serverFrames, until } from "./testFixtures";

interface Frame {
	channel?: string;
	data?: unknown;
	id?: string;
	ok?: boolean;
	result?: unknown;
	error?: string;
}

const model = {
	id: "gw-share-model",
	name: "gw-share-model",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({ provider: "gw-share", api: "gw-share", models: [model] });
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-gw-share-")));
const socket = join(root, "host.sock");
const link: GatewayLink = { personId: "gw_ada", name: "Ada", secret: newGatewaySecret() };
const DANA = "gw_dana";
let server: RunningServer;
let shared: ChatCreateResult;
let other: ChatCreateResult;
let nextRequest = 0;

const signed = (method: string, path: string, personId: string) =>
	signGatewayPrincipal(link.secret, { method, path }, personId);

/** One request on the host's socket as the gateway signs it for `personId`. */
function asGateway(personId: string, path: string, init: RequestInit = {}): Promise<Response> {
	const method = init.method ?? "GET";
	return fetch(`http://localhost${path}`, {
		...init,
		unix: socket,
		headers: {
			...(init.body ? { "Content-Type": "application/json" } : {}),
			...(method === "POST" ? { [ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value } : {}),
			[GATEWAY_PRINCIPAL_HEADER]: signed(method, path, personId),
		},
	});
}

/** A wire client on the socket, its upgrade signed for `personId` as the gateway's relay does. */
async function wire(personId: string) {
	const path = `/ws?client=gw-share-${personId}-${++nextRequest}&protocol=${PROTOCOL_VERSION}`;
	const chunks: Buffer[] = [];
	const raw = connect(socket);
	raw.on("data", (chunk: Buffer) => chunks.push(chunk));
	raw.write(
		[
			`GET ${path} HTTP/1.1`,
			"Host: localhost",
			"Upgrade: websocket",
			"Connection: Upgrade",
			`Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
			"Sec-WebSocket-Version: 13",
			`${GATEWAY_PRINCIPAL_HEADER}: ${signed("GET", path, personId)}`,
			"",
			"",
		].join("\r\n"),
	);
	const received = () => Buffer.concat(chunks);
	const frames = (): Frame[] =>
		serverFrames(received())
			.filter((frame) => frame.opcode === 1)
			.map((frame) => JSON.parse(frame.text) as Frame);
	await until(
		() => frames().some((frame) => frame.channel === WS_CHANNELS.serverWelcome),
		`${personId}'s welcome`,
	);
	return {
		welcome: () =>
			frames().find((frame) => frame.channel === WS_CHANNELS.serverWelcome)?.data as ServerWelcome,
		async request<T>(method: string, params: unknown): Promise<T> {
			const id = `r${++nextRequest}`;
			sendTextFrame(raw, JSON.stringify({ id, method, params }));
			await until(() => frames().some((frame) => frame.id === id), `the reply to ${method}`);
			const frame = frames().find((candidate) => candidate.id === id) as Frame;
			if (!frame.ok) throw new Error(frame.error);
			return frame.result as T;
		},
		closed: () =>
			raw.destroyed || serverFrames(received()).some((frame) => frame.opcode === CLOSE_OPCODE),
		close: () => raw.destroy(),
	};
}

const guestOf = async (inviteId?: string): Promise<GatewayGuest> => {
	const query = new URLSearchParams({ person: DANA, ...(inviteId ? { invite: inviteId } : {}) });
	return (await (
		await asGateway(link.personId, `${GATEWAY_GUEST_ROUTE}?${query}`)
	).json()) as GatewayGuest;
};

const whoamiOf = async (personId: string): Promise<AccessWhoami> =>
	(await (await asGateway(personId, "/access/whoami")).json()) as AccessWhoami;

const challengeFor = async (personId: string): Promise<string> =>
	((await (await asGateway(personId, "/access/challenge")).json()) as { challenge: string })
		.challenge;

const macOf = (token: string, transcript: Uint8Array): string =>
	createHmac("sha256", Buffer.from(token, "utf8")).update(transcript).digest("base64url");

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	delete process.env[OWNER_TOKEN_ENV];
	resetConfigCache();
	resetChatIdCache();
	resetChatsStoreForTests();
	await resetJbcentralStateForTests();
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("gw-share", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(null);
	configurePiRuntimeFactory(async () => runtime);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	server = await createServer({
		port: 0,
		host: "127.0.0.1",
		analytics: { mute: true },
		socket,
		gateway: link,
	});
	const ada = await wire(link.personId);
	try {
		shared = await ada.request<ChatCreateResult>("chat.create", {});
		other = await ada.request<ChatCreateResult>("chat.create", {});
	} finally {
		ada.close();
	}
});

afterAll(async () => {
	await server.shutdown();
	resetAnalyticsForTests();
	await resetJbcentralStateForTests();
	configurePiRuntimeFactory();
	configurePiRuntime(null);
	resetConfigCache();
	resetChatIdCache();
	resetChatsStoreForTests();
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

describe("another gateway person joins a chat shared with them", () => {
	test("only the owner may ask the host about a guest, and a guest is nobody until they join", async () => {
		const asked = await asGateway(DANA, `${GATEWAY_GUEST_ROUTE}?person=gw_misha`);
		expect(asked.status).toBe(403);
		expect(await guestOf()).toEqual({ granted: false, invited: false });
		const who = await whoamiOf(DANA);
		expect(who.principal.kind).toBe("anonymous");
		expect(who.gatewayGuest).toBe(true);
		const owner = await whoamiOf(link.personId);
		expect(owner.gatewayGuest).toBeUndefined();
		expect([who.viaGateway, owner.viaGateway]).toEqual([true, true]);
		const unsigned = await fetch("http://localhost/access/gateway-join", {
			unix: socket,
			method: "POST",
			headers: { [ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value },
			body: "{}",
		});
		expect(unsigned.status).toBe(400);
	});

	test("the share link's proof binds the grant to their gateway identity; they see only that chat; a revocation shuts them out", async () => {
		const ada = await wire(link.personId);
		const scope = { kind: "session" as const, id: shared.sessionId };
		const invite = await ada.request<AccessInviteCreated>("access.invite", {
			role: "prompter",
			scope,
		});
		const inviteId = tokenIdOf(invite.token);
		expect(await guestOf(inviteId)).toEqual({ granted: false, invited: true });

		const who = await whoamiOf(DANA);
		const wrong = await challengeFor(DANA);
		const forged = await asGateway(DANA, "/access/gateway-join", {
			method: "POST",
			body: JSON.stringify({
				inviteId,
				challenge: wrong,
				mac: macOf("not-the-token", new Uint8Array(1)),
			}),
		});
		expect(forged.status).toBe(401);

		const challenge = await challengeFor(DANA);
		const transcript = gatewayJoinTranscript(who.hostPublicKey, challenge, inviteId);
		const joined = await asGateway(DANA, "/access/gateway-join", {
			method: "POST",
			body: JSON.stringify({
				inviteId,
				challenge,
				personName: "Dana",
				mac: macOf(invite.token, transcript),
			}),
		});
		expect(joined.status).toBe(200);
		const result = (await joined.json()) as AccessJoinResult;
		if (result.status !== "pending") throw new Error("a share asks for approval by default");
		const pending = (await ada.request<AccessState>("access.state", {})).pending;
		expect(pending).toEqual([
			expect.objectContaining({
				personName: "Dana",
				scope,
				code: joinCode(createHash("sha256").update(transcript).digest()),
			}),
		]);
		expect(await guestOf(inviteId)).toEqual({ granted: false, invited: false });
		await ada.request("access.approveJoin", { joinId: result.joinId });

		const guest = await whoamiOf(DANA);
		expect(guest.gatewayGuest).toBe(true);
		expect(guest.principal).toMatchObject({
			kind: "person",
			name: "Dana",
			role: null,
			grants: [{ role: "prompter", scope }],
		});
		expect(await guestOf()).toEqual({ granted: true, invited: false });

		const dana = await wire(DANA);
		const states = await dana.request<SessionStateRecord[]>("session.stateList", {});
		expect(states.map((record) => record.sessionId)).toEqual([shared.sessionId]);
		expect(dana.welcome().access?.principal).toMatchObject({ kind: "person", name: "Dana" });
		await expect(
			dana.request("session.getMessages", { sessionId: other.sessionId }),
		).rejects.toThrow();

		const person = (await ada.request<AccessState>("access.state", {})).people.find(
			(candidate) => candidate.name === "Dana",
		);
		await ada.request("access.revokeGrant", { personId: person?.id, scope });
		await until(() => dana.closed(), "the guest's socket to close");
		expect((await whoamiOf(DANA)).principal.kind).toBe("anonymous");
		expect(await guestOf()).toEqual({ granted: false, invited: false });
		dana.close();
		ada.close();
	});
});
