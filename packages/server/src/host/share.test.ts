import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import {
	type AccessRole,
	type AccessScope,
	accessCookieNames,
	type ChatCreateResult,
	type ExtUiRequest,
	GUEST_APPROVAL_OPTIONS,
	PROTOCOL_VERSION,
	type PresenceChanged,
	type Project,
	type ServerWelcome,
	type SessionEventPayload,
	type SessionStateRecord,
	type SessionSummary,
	type TranscriptMessage,
	type Workspace,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { LOCAL_OWNER, type Principal } from "../access";
import { configurePiRuntime, configurePiRuntimeFactory, setSessionManagerFactory } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { createPeopleState, OWNER_TOKEN_ENV, peopleState, revokeGrant } from "../people";
import { resetChatsStoreForTests } from "../persistence";
import { resetConfigCache } from "../settings";
import { setTrashImplementationForTests } from "../trash";
import { resetChatIdCache } from "../workspaces";
import { workspaceFor } from "./accessGate";
import { createServer, type RunningServer } from "./server";
import { CLOSE_OPCODE, rawSocketClient, sendTextFrame, serverFrames, until } from "./testFixtures";

interface Frame {
	channel?: string;
	data?: unknown;
	id?: string;
	ok?: boolean;
	result?: unknown;
	error?: string;
	errorCode?: string;
}

interface Client {
	readonly frames: Frame[];
	welcome(): ServerWelcome;
	call(method: string, params: unknown): Promise<Frame>;
	request(method: string, params: unknown): Promise<unknown>;
	pushes<T>(channel: string): T[];
	closed(): boolean;
	close(): void;
}

const model = {
	id: "share-model",
	name: "share-model",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({
	provider: "share",
	api: "share",
	models: [model],
	tokensPerSecond: 10_000,
});
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-share-")));
let server: RunningServer;
let nextRequest = 0;
let nextClient = 0;

async function connect(headers: Record<string, string>, query = ""): Promise<Client> {
	const client = `share-${++nextClient}`;
	const raw = rawSocketClient(
		server.port,
		`/ws?client=${client}&protocol=${PROTOCOL_VERSION}${query}`,
		headers,
	);
	let closed = false;
	raw.socket.on("close", () => {
		closed = true;
	});
	const frames = (): Frame[] =>
		serverFrames(raw.received())
			.filter((frame) => frame.opcode === 1)
			.map((frame) => JSON.parse(frame.text) as Frame);
	await until(
		() => frames().some((frame) => frame.channel === WS_CHANNELS.serverWelcome),
		`${client}'s welcome`,
	);
	const call = async (method: string, params: unknown) => {
		const id = `r${++nextRequest}`;
		sendTextFrame(raw.socket, JSON.stringify({ id, method, params }));
		await until(() => frames().some((frame) => frame.id === id), `the reply to ${method}`);
		return frames().find((frame) => frame.id === id) as Frame;
	};
	return {
		get frames() {
			return frames();
		},
		welcome: () =>
			frames().find((frame) => frame.channel === WS_CHANNELS.serverWelcome)?.data as ServerWelcome,
		call,
		request: async (method, params) => {
			const frame = await call(method, params);
			if (!frame.ok) throw new Error(frame.error);
			return frame.result;
		},
		pushes: <T>(channel: string) =>
			frames()
				.filter((frame) => frame.channel === channel)
				.map((frame) => frame.data as T),
		closed: () =>
			closed || serverFrames(raw.received()).some((frame) => frame.opcode === CLOSE_OPCODE),
		close: () => raw.socket.destroy(),
	};
}

const owner = () => connect({}, `&owner=${server.ownerToken}`);

function guest(role: AccessRole, scope: AccessScope, name = "Misha") {
	const state = peopleState();
	const person = state.store.addPerson({ name, role, on: scope });
	const device = state.store.addDevice(person.id, {
		name: "Laptop",
		publicKey: randomBytes(32).toString("base64url"),
	});
	const session = state.sessions.create(person.id, device.id);
	const cookie = `${accessCookieNames(server.port).session}=${session.value}`;
	return { person, device, cookie, connect: () => connect({ Cookie: cookie }) };
}

function forget(personId: string): void {
	const state = peopleState();
	if (state.store.person(personId)) state.store.removePerson(personId);
}

let chatA: ChatCreateResult;
let chatB: ChatCreateResult;
let container: string;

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
	runtime.registerProvider("share", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(null);
	configurePiRuntimeFactory(async () => runtime);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	setTrashImplementationForTests(async (input) => {
		for (const path of typeof input === "string" ? [input] : input) {
			rmSync(path, { recursive: true, force: true });
		}
	});
	server = await createServer({ port: 0, host: "127.0.0.1", analytics: { mute: true } });
	const setup = await owner();
	try {
		chatA = (await setup.request("chat.create", {})) as ChatCreateResult;
		chatB = (await setup.request("chat.create", {})) as ChatCreateResult;
		container = chatA.workspace.projectId;
	} finally {
		setup.close();
	}
});

afterAll(async () => {
	await server.shutdown();
	resetAnalyticsForTests();
	await resetJbcentralStateForTests();
	configurePiRuntimeFactory();
	configurePiRuntime(null);
	setTrashImplementationForTests(undefined);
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

describe("filtered catalogs and pushes", () => {
	const scopes = (): { label: string; scope: AccessScope; both: boolean }[] => [
		{ label: "the chat", scope: { kind: "session", id: chatA.sessionId }, both: false },
		{ label: "its workspace", scope: { kind: "workspace", id: chatA.workspace.id }, both: false },
		{ label: "the project", scope: { kind: "project", id: container }, both: true },
	];

	for (const role of ["viewer", "prompter", "full"] as const) {
		test(`a ${role} sees and hears only what a share on the chat, its workspace or its project reaches`, async () => {
			for (const { label, scope, both } of scopes()) {
				const share = guest(role, scope);
				const client = await share.connect();
				const host = await owner();
				try {
					const welcome = client.welcome();
					expect([label, welcome.projects.map((project) => project.id)]).toEqual([
						label,
						[container],
					]);
					expect(welcome.recentProjects).toEqual([]);
					expect(welcome.access?.principal.grants).toEqual([{ role, scope }]);
					const projects = (await client.request("project.list", {})) as Project[];
					expect(projects.map((project) => project.id)).toEqual([container]);
					const workspaces = (await client.request("workspace.list", {
						projectId: container,
						includeDiffStats: false,
					})) as Workspace[];
					expect([label, workspaces.map((workspace) => workspace.id).sort()]).toEqual([
						label,
						(both ? [chatA.workspace.id, chatB.workspace.id] : [chatA.workspace.id]).sort(),
					]);
					const listed = (await client.request("session.list", {
						workspaceId: chatA.workspace.id,
					})) as SessionSummary[];
					expect(listed.map((summary) => summary.sessionId)).toEqual([chatA.sessionId]);
					const other = await client.call("session.list", { workspaceId: chatB.workspace.id });
					expect([label, other.ok]).toEqual([label, both]);
					const states = (await client.request("session.stateList", {})) as SessionStateRecord[];
					expect([label, states.map((record) => record.sessionId).sort()]).toEqual([
						label,
						(both ? [chatA.sessionId, chatB.sessionId] : [chatA.sessionId]).sort(),
					]);
					const prompt = await client.call("session.getMessages", {
						sessionId: chatB.sessionId,
						workspaceId: chatB.workspace.id,
					});
					expect([label, prompt.ok]).toEqual([label, both]);
					const write = await client.call("session.rename", {
						sessionId: chatA.sessionId,
						workspaceId: chatA.workspace.id,
						title: `Renamed by a ${role}`,
					});
					expect([label, write.ok]).toEqual([label, role !== "viewer"]);

					for (const chat of [chatA, chatB]) {
						await host.request("session.rename", {
							sessionId: chat.sessionId,
							workspaceId: chat.workspace.id,
							title: `${label} ${role} ${chat.sessionId}`,
						});
					}
					await until(
						() =>
							host
								.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
								.filter((payload) => payload.event.type === "session_info_changed").length >= 2,
						"both renames on the owner's socket",
					);
					await until(
						() =>
							client
								.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
								.some((payload) => payload.sessionId === chatA.sessionId),
						"chat A's rename on the guest's socket",
					);
					await Bun.sleep(50);
					const heard = new Set(
						[
							...client.pushes<SessionEventPayload>(WS_CHANNELS.piEvent),
							...client.pushes<SessionStateRecord>(WS_CHANNELS.sessionState),
						].map((push) => push.sessionId),
					);
					expect([label, heard.has(chatB.sessionId)]).toEqual([label, both]);
				} finally {
					client.close();
					host.close();
					forget(share.person.id);
				}
			}
		});
	}

	test("a chat guest sees a workspace's settled questions only for chats it reads", () => {
		const question = { runId: null, interactionId: "ask" };
		const workspace: Workspace = {
			...chatA.workspace,
			settledQuestions: { [chatA.sessionId]: question, [chatB.sessionId]: question },
		};
		const reader = (id: string): Principal => ({
			id: "olya",
			kind: "person",
			grants: [{ role: "viewer", on: { kind: "session", id } }],
		});
		expect(workspaceFor(reader(chatA.sessionId), workspace).settledQuestions).toEqual({
			[chatA.sessionId]: question,
		});
		expect(workspaceFor(reader("elsewhere"), workspace)).not.toHaveProperty("settledQuestions");
		expect(workspaceFor(LOCAL_OWNER, workspace)).toBe(workspace);
	});

	test("a chat's images are read by the session they belong to", async () => {
		const share = guest("viewer", { kind: "session", id: chatA.sessionId });
		try {
			const fetchImage = (sessionId: string) =>
				fetch(`http://127.0.0.1:${server.port}/images/${sessionId}/${"a".repeat(64)}`, {
					headers: { Cookie: share.cookie },
				});
			expect((await fetchImage(chatB.sessionId)).status).toBe(403);
			expect((await fetchImage(chatA.sessionId)).status).toBe(404);
		} finally {
			forget(share.person.id);
		}
	});
});

describe("presence and interest", () => {
	test("whoever reads a chat hears who looks at it and who is typing; others hear nothing", async () => {
		const reader = guest("prompter", { kind: "session", id: chatA.sessionId }, "Olya");
		const outsider = guest("prompter", { kind: "session", id: chatB.sessionId }, "Ivan");
		const host = await owner();
		const olya = await reader.connect();
		const ivan = await outsider.connect();
		try {
			await olya.request("presence.update", { sessionId: chatA.sessionId, typing: true });
			await until(
				() =>
					host
						.pushes<PresenceChanged>(WS_CHANNELS.presenceChanged)
						.some((change) =>
							change.viewers.some((viewer) => viewer.name === "Olya" && viewer.typing),
						),
				"Olya typing on the owner's socket",
			);
			expect(await ivan.call("presence.update", { sessionId: chatA.sessionId })).toMatchObject({
				ok: false,
				errorCode: "ACCESS_DENIED",
			});
			await host.request("presence.update", { sessionId: chatA.sessionId });
			await until(
				() =>
					olya
						.pushes<PresenceChanged>(WS_CHANNELS.presenceChanged)
						.some((change) => change.viewers.some((viewer) => viewer.owner)),
				"the owner looking, on Olya's socket",
			);
			expect(ivan.pushes(WS_CHANNELS.presenceChanged)).toEqual([]);
			olya.close();
			await until(
				() =>
					host
						.pushes<PresenceChanged>(WS_CHANNELS.presenceChanged)
						.at(-1)
						?.viewers.every((viewer) => viewer.name !== "Olya") === true,
				"Olya gone when her socket closes",
			);
		} finally {
			host.close();
			ivan.close();
			olya.close();
			forget(reader.person.id);
			forget(outsider.person.id);
		}
	});

	test("a client that subscribes by interest hears pi events only for the chats it names", async () => {
		const host = await owner();
		const phone = await owner();
		try {
			await phone.request("client.subscribe", { sessionIds: [chatB.sessionId] });
			for (const chat of [chatA, chatB]) {
				await host.request("session.rename", {
					sessionId: chat.sessionId,
					workspaceId: chat.workspace.id,
					title: `interest ${chat.sessionId}`,
				});
			}
			await until(
				() =>
					phone
						.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
						.some((payload) => payload.sessionId === chatB.sessionId),
				"chat B's event on the phone",
			);
			await Bun.sleep(50);
			const sessions = phone
				.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
				.map((payload) => payload.sessionId);
			expect(sessions).not.toContain(chatA.sessionId);
			expect(
				phone
					.pushes<SessionStateRecord>(WS_CHANNELS.sessionState)
					.map((record) => record.sessionId),
			).toContain(chatA.sessionId);
			await phone.request("client.subscribe", { sessionIds: null });
			await host.request("session.rename", {
				sessionId: chatA.sessionId,
				workspaceId: chatA.workspace.id,
				title: "interest again",
			});
			await until(
				() =>
					phone
						.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
						.some((payload) => payload.sessionId === chatA.sessionId),
				"chat A's event once the phone wants every chat",
			);
		} finally {
			host.close();
			phone.close();
		}
	});
});

describe("a guest in a shared chat", () => {
	const approvals = (client: Client) =>
		client
			.pushes<ExtUiRequest>(WS_CHANNELS.piExtensionUi)
			.filter(
				(request): request is Extract<ExtUiRequest, { kind: "select" }> =>
					request.kind === "select" && request.guestApproval !== undefined,
			);

	test("a prompter's message carries its author, and its commands wait for the owner alone", async () => {
		const share = guest("prompter", { kind: "session", id: chatA.sessionId }, "Misha");
		const host = await owner();
		const misha = await share.connect();
		try {
			faux.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "echo guest-once" })),
				fauxAssistantMessage(fauxToolCall("bash", { command: "echo guest-denied" })),
				fauxAssistantMessage(fauxToolCall("read", { path: "notes.md" })),
				fauxAssistantMessage(fauxToolCall("bash", { command: "echo guest-always" })),
				fauxAssistantMessage(fauxToolCall("bash", { command: "echo guest-trusted" })),
				fauxAssistantMessage("done"),
			]);
			const prompted = misha.call("session.prompt", {
				sessionId: chatA.sessionId,
				text: "run things",
			});

			await until(() => approvals(host).length === 1, "the first approval on the owner's socket");
			const first = approvals(host)[0];
			if (!first) throw new Error("no approval");
			expect(first).toMatchObject({
				sessionId: chatA.sessionId,
				options: [...GUEST_APPROVAL_OPTIONS],
				answerAccess: "admin",
				guestApproval: { guests: ["Misha"], tool: "bash" },
				toolInput: { command: "echo guest-once" },
			});
			expect(approvals(misha)).toEqual([]);
			await until(
				() =>
					misha
						.pushes<SessionStateRecord>(WS_CHANNELS.sessionState)
						.some((record) => record.state.awaitingOther === true),
				"the guest told the chat waits for someone else",
			);
			expect(
				misha
					.pushes<SessionStateRecord>(WS_CHANNELS.sessionState)
					.some((record) => record.state.needsInput?.kind === "dialog"),
			).toBe(false);
			expect(
				await misha.call("session.extUiReply", { response: { id: first.id, value: "guest" } }),
			).toMatchObject({ ok: false, errorCode: "ACCESS_DENIED" });

			await host.request("session.extUiReply", { response: { id: first.id, value: "once" } });
			await until(() => approvals(host).length === 2, "the second approval");
			const second = approvals(host)[1];
			if (!second) throw new Error("no approval");
			await host.request("session.extUiReply", { response: { id: second.id, value: "deny" } });
			await until(() => approvals(host).length === 3, "the approval after a read inside the chat");
			const third = approvals(host)[2];
			if (!third) throw new Error("no approval");
			expect(third.toolInput).toEqual({ command: "echo guest-always" });
			await host.request("session.extUiReply", { response: { id: third.id, value: "guest" } });
			await until(
				() =>
					host
						.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
						.some(
							(payload) =>
								payload.sessionId === chatA.sessionId && payload.event.type === "agent_settled",
						),
				"the guest's turn to settle",
			);
			expect(approvals(host)).toHaveLength(3);

			const { messages } = (await host.request("session.getMessages", {
				sessionId: chatA.sessionId,
				workspaceId: chatA.workspace.id,
			})) as { messages: TranscriptMessage[] };
			const user = messages.find((message) => message.role === "user");
			expect(user).toMatchObject({
				author: { personId: share.person.id, name: "Misha", deviceId: share.device.id },
			});
			const results = messages.flatMap((message) =>
				message.role === "toolResult" ? [message] : [],
			);
			const outputs = results.map((result) =>
				result.content.map((part) => ("text" in part ? part.text : "")).join(""),
			);
			expect(outputs.some((text) => text.includes("guest-once"))).toBe(true);
			expect(outputs.some((text) => text.includes("guest-trusted"))).toBe(true);
			expect(
				results
					.find((result) => result.isError)
					?.content.some((part) => "text" in part && part.text.includes("did not allow")),
			).toBe(true);
			const started = host
				.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
				.find(
					(payload) =>
						payload.event.type === "message_start" && payload.event.message.role === "user",
				);
			expect(started?.event).toMatchObject({ message: { author: { name: "Misha" } } });
			expect(await prompted).toMatchObject({ ok: true });

			const restarted = () => createPeopleState(join(root, "data", "access"));
			expect(restarted().guestApprovals.has(chatA.sessionId, share.person.id)).toBe(true);
			revokeGrant(peopleState(), share.person.id, { kind: "session", id: chatA.sessionId });
			expect(restarted().guestApprovals.has(chatA.sessionId, share.person.id)).toBe(false);
		} finally {
			host.close();
			misha.close();
			forget(share.person.id);
		}
	});

	test("a guest's steer and follow-up carry their authors, and the owner's turn follows them from when they arrive", async () => {
		const olyaShare = guest("prompter", { kind: "session", id: chatB.sessionId }, "Olya");
		const ivanShare = guest("prompter", { kind: "session", id: chatB.sessionId }, "Ivan");
		const host = await owner();
		const olya = await olyaShare.connect();
		const ivan = await ivanShare.connect();
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		try {
			faux.setResponses([
				async () => {
					await gate;
					return fauxAssistantMessage(fauxToolCall("bash", { command: "echo before-steer" }));
				},
				fauxAssistantMessage(fauxToolCall("bash", { command: "echo after-steer" })),
				fauxAssistantMessage("steered"),
				fauxAssistantMessage(fauxToolCall("bash", { command: "echo after-follow-up" })),
				fauxAssistantMessage("followed up"),
			]);
			const settled = () =>
				host
					.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
					.filter(
						(payload) =>
							payload.sessionId === chatB.sessionId && payload.event.type === "agent_settled",
					).length;
			const before = settled();
			const prompted = host.call("session.prompt", { sessionId: chatB.sessionId, text: "start" });
			await until(
				() =>
					host
						.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
						.some(
							(payload) =>
								payload.sessionId === chatB.sessionId && payload.event.type === "agent_start",
						),
				"the owner's run to start",
			);
			const steered = olya.call("session.steer", { sessionId: chatB.sessionId, text: "from olya" });
			const followed = ivan.call("session.followUp", {
				sessionId: chatB.sessionId,
				text: "from ivan",
			});
			await until(
				() =>
					host
						.pushes<SessionEventPayload>(WS_CHANNELS.piEvent)
						.some(
							(payload) =>
								payload.event.type === "queue_update" && payload.event.followUp.length === 1,
						),
				"both queued",
			);
			release();
			const answered: string[] = [];
			while (settled() === before) {
				for (const request of approvals(host)) {
					if (answered.includes(request.id)) continue;
					answered.push(request.id);
					await host.request("session.extUiReply", { response: { id: request.id, value: "once" } });
				}
				await Bun.sleep(5);
			}
			expect(approvals(host).map((request) => request.toolInput?.command)).toEqual([
				"echo before-steer",
				"echo after-steer",
				"echo after-follow-up",
			]);
			expect(approvals(host).map((request) => request.guestApproval?.guests)).toEqual([
				["Olya", "Ivan"],
				["Olya", "Ivan"],
				["Olya", "Ivan"],
			]);
			const { messages } = (await host.request("session.getMessages", {
				sessionId: chatB.sessionId,
				workspaceId: chatB.workspace.id,
			})) as { messages: TranscriptMessage[] };
			const users = messages.flatMap((message) =>
				message.role === "user" && typeof message.content !== "string"
					? [
							[
								message.content.map((part) => ("text" in part ? part.text : "")).join(""),
								message.author?.name ?? null,
							],
						]
					: message.role === "user"
						? [[message.content, message.author?.name ?? null]]
						: [],
			);
			expect(users.slice(-3)).toEqual([
				["start", null],
				["from olya", "Olya"],
				["from ivan", "Ivan"],
			]);
			for (const sent of [prompted, steered, followed]) {
				expect(await sent).toMatchObject({ ok: true });
			}
		} finally {
			release();
			host.close();
			olya.close();
			ivan.close();
			forget(olyaShare.person.id);
			forget(ivanShare.person.id);
		}
	});

	test("revoking a share closes the guest's connections and removes a person left without grants", async () => {
		const share = guest("prompter", { kind: "session", id: chatA.sessionId }, "Pat");
		const host = await owner();
		const pat = await share.connect();
		try {
			expect(
				await host.request("access.revokeGrant", {
					personId: share.person.id,
					scope: { kind: "session", id: chatA.sessionId },
				}),
			).toEqual({ ok: true });
			await until(() => pat.closed(), "the guest's socket to close");
			expect(peopleState().store.person(share.person.id)).toBeUndefined();
			const refused = await fetch(`http://127.0.0.1:${server.port}/access/whoami`, {
				headers: { Cookie: share.cookie },
			});
			expect(((await refused.json()) as { principal: { kind: string } }).principal.kind).toBe(
				"anonymous",
			);
		} finally {
			host.close();
			pat.close();
			forget(share.person.id);
		}
	});

	test("an owner shares one chat by an invite that names it, and nothing it does not hold", async () => {
		const host = await owner();
		try {
			expect(
				await host.call("access.invite", {
					role: "prompter",
					scope: { kind: "session", id: "no-such-session" },
				}),
			).toMatchObject({ ok: false });
			const created = (await host.request("access.invite", {
				role: "prompter",
				scope: { kind: "session", id: chatA.sessionId },
				grantTtlMinutes: 60,
			})) as { inviteId: string };
			const invite = peopleState()
				.invites.list()
				.find((candidate) => candidate.id === created.inviteId);
			expect(invite).toMatchObject({
				role: "prompter",
				scope: { kind: "session", id: chatA.sessionId },
				grantExpiresAt: expect.any(Number),
			});
			await host.request("access.cancelInvite", { inviteId: created.inviteId });
		} finally {
			host.close();
		}
	});
});
