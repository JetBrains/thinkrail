import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import {
	type AccessRole,
	type AccessScope,
	accessCookieNames,
	type ExtUiRequest,
	PROTOCOL_VERSION,
	type Project,
	type SessionEventPayload,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { configurePiRuntime, configurePiRuntimeFactory, setSessionManagerFactory } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { OWNER_TOKEN_ENV, peopleState } from "../people";
import { resetChatsStoreForTests } from "../persistence";
import { resetConfigCache } from "../settings";
import { resetChatIdCache } from "../workspaces";
import { createServer } from "./server";
import { CLOSE_OPCODE, rawSocketClient, sendTextFrame, serverFrames, until } from "./testFixtures";

export interface Frame {
	channel?: string;
	data?: unknown;
	id?: string;
	ok?: boolean;
	result?: unknown;
	error?: string;
	errorCode?: string;
}

const model = {
	id: "guest-model",
	name: "guest-model",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};

export async function startGuestHost() {
	const faux = createFauxCore({
		provider: "guest",
		api: "guest",
		models: [model],
		tokensPerSecond: 10_000,
	});
	const keys = ["PI_CODING_AGENT_DIR", "THINKRAIL_DATA_DIR", "PI_OFFLINE", OWNER_TOKEN_ENV];
	const saved = keys.map((key) => [key, process.env[key]] as const);
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-guest-host-")));
	const data = join(root, "data");
	process.env.THINKRAIL_DATA_DIR = data;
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
	runtime.registerProvider("guest", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(null);
	configurePiRuntimeFactory(async () => runtime);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const serve = () => createServer({ port: 0, host: "127.0.0.1", analytics: { mute: true } });
	let server = await serve();
	let count = 0;
	const sockets: { destroy(): void }[] = [];

	async function connect(
		headers: Record<string, string>,
		query = "",
		clientKey = `guest-${++count}`,
	) {
		const raw = rawSocketClient(
			server.port,
			`/ws?client=${clientKey}&protocol=${PROTOCOL_VERSION}${query}`,
			headers,
		);
		sockets.push(raw.socket);
		const frames = (): Frame[] =>
			serverFrames(raw.received())
				.filter((frame) => frame.opcode === 1)
				.map((frame) => JSON.parse(frame.text) as Frame);
		await until(
			() => frames().some((frame) => frame.channel === WS_CHANNELS.serverWelcome),
			"the welcome",
		);
		const send = (method: string, params: unknown, id = `r${++count}`) => {
			sendTextFrame(raw.socket, JSON.stringify({ id, method, params }));
			return () => frames().find((frame) => frame.id === id);
		};
		const call = async (method: string, params: unknown, id?: string) => {
			const reply = send(method, params, id);
			await until(() => reply() !== undefined, `the reply to ${method}`);
			return reply() as Frame;
		};
		const request = async <T>(method: string, params: unknown) => {
			const frame = await call(method, params);
			if (!frame.ok) throw new Error(`${method}: ${frame.error}`);
			return frame.result as T;
		};
		const pushes = <T>(channel: string) =>
			frames()
				.filter((frame) => frame.channel === channel)
				.map((frame) => frame.data as T);
		const closed = () =>
			serverFrames(raw.received()).some((frame) => frame.opcode === CLOSE_OPCODE);
		const close = () => raw.socket.destroy();
		return { frames, send, call, request, pushes, closed, close };
	}

	const owner = (clientKey?: string) => connect({}, `&owner=${server.ownerToken}`, clientKey);
	type Client = Awaited<ReturnType<typeof connect>>;

	/** A signed-in person; `cookie` is one browser's. */
	function person(role: AccessRole, scope?: AccessScope, expiresAt?: number) {
		const state = peopleState();
		const person = state.store.addPerson({
			name: "Misha",
			role,
			...(scope ? { on: scope } : {}),
			...(expiresAt !== undefined ? { expiresAt } : {}),
		});
		const device = state.store.addDevice(person.id, {
			name: "Laptop",
			publicKey: randomBytes(32).toString("base64url"),
		});
		const signIn = () => {
			const session = peopleState().sessions.create(person.id, device.id);
			return { Cookie: `${accessCookieNames(server.port).session}=${session.value}` };
		};
		const cookie = signIn();
		return {
			id: person.id,
			cookie,
			connect: (clientKey?: string) => connect(cookie, "", clientKey),
			/** The same device signing in again, as it does to a restarted host. */
			connectAgain: (clientKey?: string) => connect(signIn(), "", clientKey),
		};
	}

	const guest = (role: AccessRole, scope?: AccessScope) => person(role, scope).connect();

	const approvals = (client: Client) =>
		client
			.pushes<ExtUiRequest>(WS_CHANNELS.piExtensionUi)
			.filter((request) => request.kind === "select" && request.guestApproval !== undefined);

	const settled = (client: Client, sessionId: string) =>
		client
			.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
			.filter(
				(payload) => payload.sessionId === sessionId && payload.event.type === "agent_settled",
			).length;

	async function project(host: Client, name: string) {
		const path = join(root, name);
		mkdirSync(path);
		writeFileSync(join(path, "hello.txt"), "hello\n");
		return host.request<Project>("project.init", { path });
	}

	/** A new host on the same data; clients connect again. */
	async function restart() {
		await server.shutdown();
		server = await serve();
	}

	async function stop() {
		for (const socket of sockets) socket.destroy();
		await server.shutdown();
		resetAnalyticsForTests();
		await resetJbcentralStateForTests();
		configurePiRuntimeFactory();
		configurePiRuntime(null);
		resetConfigCache();
		resetChatIdCache();
		resetChatsStoreForTests();
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(root, { recursive: true, force: true });
	}

	return { faux, root, owner, person, guest, approvals, settled, project, restart, stop };
}
