import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createDelegationService, type DelegationService } from "pi-delegation";
import {
	type Ceiling,
	createSubagentsExtension,
	type NodeProfile,
	PEER_REPORT_MESSAGE,
	type PeerHost,
	type PeerNode,
	type PeerReport,
	type PeerStart,
	type PeerStatus,
	type PeerTask,
	questionBookFor,
	subagentsChildAttachment,
} from "../index";

function fauxCore(id: string) {
	return createFauxCore({
		provider: id,
		api: id,
		models: [
			{
				id,
				name: id,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 4096,
			},
		],
		tokensPerSecond: 4000,
	});
}

const chatFaux = fauxCore("peerp");
const leadFaux = fauxCore("peerc");

const tmpDirs: string[] = [];
function tmpDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

const CEILING: Ceiling = { access: "edit", depth: 2, backgroundCommands: false, peers: true };

class FakePeerHost implements PeerHost {
	readonly started: PeerStart[] = [];
	readonly sent: { spawner: string; peer: string; task: PeerTask }[] = [];
	readonly listeners = new Map<string, (report: PeerReport) => void>();
	readonly peers = new Map<string, PeerStatus & { spawner: string }>();
	failNext = false;

	async start(request: PeerStart): Promise<{ sessionId: string; title: string }> {
		if (this.failNext) {
			this.failNext = false;
			throw new Error("PEER_HOST_DOWN");
		}
		this.started.push(request);
		const sessionId = `peer-${this.started.length}`;
		this.peers.set(sessionId, {
			spawner: request.spawnerSessionId,
			sessionId,
			roleName: request.roleName,
			title: request.title,
			state: "working",
			notify: request.notify,
		});
		return { sessionId, title: request.title };
	}

	async send(spawner: string, peer: string, task: PeerTask): Promise<{ queued: boolean }> {
		this.sent.push({ spawner, peer, task });
		return { queued: false };
	}

	async status(spawner: string, peer: string): Promise<PeerStatus | undefined> {
		const found = this.peers.get(peer);
		if (!found || found.spawner !== spawner) return undefined;
		const { spawner: _spawner, ...status } = found;
		return status;
	}

	onOutcome(spawner: string, listener: (report: PeerReport) => void): () => void {
		this.listeners.set(spawner, listener);
		return () => this.listeners.delete(spawner);
	}

	report(spawner: string, report: PeerReport): void {
		const listener = this.listeners.get(spawner);
		if (!listener) throw new Error(`no listener for ${spawner}`);
		listener(report);
	}
}

let priorAgentDir: string | undefined;
let priorOffline: string | undefined;
let runtime: ModelRuntime;
let cwd: string;
let service: DelegationService;
let ceiling: Ceiling;
let host: FakePeerHost;
const liveParents = new Map<string, AgentSession>();
const sessions: AgentSession[] = [];

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = tmpDir("pi-subagents-peers-agentdir-");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	mkdirSync(join(agentDir, "agents"), { recursive: true });
	writeFileSync(
		join(agentDir, "agents", "lead.md"),
		"---\nname: lead\ndescription: Peer lead\nmodel: peerc\ntools: ls\naccess: edit\nask: parent\nspawn_depth: 1\nmax_turns: 12\n---\n\nLead the work.\n",
	);
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	for (const core of [chatFaux, leadFaux])
		runtime.registerProvider(core.provider, {
			api: core.api,
			baseUrl: "http://faux.local",
			apiKey: "faux",
			streamSimple: core.streamSimple,
			models: core.models,
		});
	cwd = tmpDir("pi-subagents-peers-cwd-");
	const created = createDelegationService({
		resolveParent: (id) => {
			const live = liveParents.get(id);
			return live ? { cwd, model: live.model, thinkingLevel: live.thinkingLevel } : undefined;
		},
		delegationRoot: tmpDir("pi-subagents-peers-root-"),
		scope: "ws-peers",
		modelRuntime: runtime,
		attachChild: (ctx) => {
			const attachment = subagentsChildAttachment({
				service: created,
				ceiling: () => ceiling,
				peerHost: host,
			})(ctx);
			return attachment ? [attachment] : [];
		},
	});
	service = created;
});

beforeEach(() => {
	ceiling = CEILING;
	host = new FakePeerHost();
	for (const core of [chatFaux, leadFaux]) core.setResponses([]);
});

afterAll(async () => {
	for (const session of sessions) {
		await service.disposeChildrenOf(session.sessionId);
		session.dispose();
	}
	if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	if (priorOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = priorOffline;
	for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

async function chatSession(
	options: { peerHost?: PeerHost; peer?: PeerNode; name?: string; model?: string } = {
		peerHost: host,
	},
): Promise<AgentSession> {
	const settingsManager = SettingsManager.inMemory({});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		extensionFactories: [
			createSubagentsExtension({
				service,
				ceiling: () => ceiling,
				...(options.peerHost ? { peerHost: options.peerHost } : {}),
				...(options.peer ? { peer: options.peer } : {}),
			}),
		],
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const id = options.model ?? "peerp";
	const model = runtime.getModel(id, id);
	if (!model) throw new Error(`${id} not registered`);
	const sessionManager = SessionManager.inMemory(cwd);
	if (options.name) sessionManager.appendSessionInfo(options.name);
	const { session } = await createAgentSession({
		cwd,
		modelRuntime: runtime,
		sessionManager,
		settingsManager,
		resourceLoader,
		model,
	});
	liveParents.set(session.sessionId, session);
	sessions.push(session);
	await session.bindExtensions({ mode: "print" });
	return session;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(5);
	}
}

function textOfContext(context: Parameters<FauxResponseFactory>[0]): string {
	return JSON.stringify(context.messages);
}

function toolResults(session: AgentSession): string[] {
	return session.messages.flatMap((message) =>
		message.role === "toolResult"
			? [message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n")]
			: [],
	);
}

async function callAgent(
	session: AgentSession,
	args: Parameters<typeof fauxToolCall>[1],
): Promise<string> {
	chatFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", args)),
		fauxAssistantMessage("CHAT_DONE"),
	]);
	await session.prompt("Go.");
	return toolResults(session).at(-1) ?? "";
}

function peerProfile(overrides: Partial<NodeProfile> = {}): NodeProfile {
	return {
		relation: "worker",
		access: "edit",
		ask: "parent",
		spawn: { depth: 1, agents: "all" },
		backgroundCommands: false,
		budget: { turns: 12 },
		depth: 1,
		...overrides,
	};
}

test("without the embedder's peer host a peer request is refused as unavailable", async () => {
	const chat = await chatSession({});
	expect(await callAgent(chat, { subagent_type: "lead", task: "Fix it.", relation: "peer" })).toBe(
		'Refused: relation "peer" is not available in this host. Do not retry with it; use relation "worker" or "fork".',
	);
	expect(service.childrenOf(chat.sessionId)).toEqual([]);
});

test("a chat starts a peer with a frozen profile within its allowance and the brief as the first task", async () => {
	ceiling = { ...CEILING, access: "verify" };
	const chat = await chatSession({ peerHost: host, name: "Release prep" });
	const text = await callAgent(chat, {
		subagent_type: "lead",
		task: "Audit the release notes.\nThen list gaps.",
		relation: "peer",
		notify_parent: "stuck",
	});
	expect(text).toContain('Started peer chat "Lead: Audit the release notes." ("lead", peer-1)');
	expect(text).toContain('notify "stuck"');
	const [started] = host.started;
	expect(started).toMatchObject({
		spawnerSessionId: chat.sessionId,
		roleName: "lead",
		task: "Audit the release notes.\nThen list gaps.",
		notify: "stuck",
		model: { provider: "peerc", id: "peerc" },
		profile: {
			relation: "worker",
			access: "verify",
			ask: "parent",
			spawn: { depth: 1 },
			backgroundCommands: false,
			budget: { turns: 12 },
			depth: 1,
		},
	});
	expect(Object.isFrozen(started?.profile)).toBe(true);
	expect(started?.brief).toStartWith('Task from "Release prep":\n\nAudit the release notes.');
	expect(started?.brief).toContain("## Your role: lead\n\nLead the work.");
	expect(service.childrenOf(chat.sessionId)).toEqual([]);
	expect(
		await callAgent(chat, {
			subagent_type: "lead",
			task: "Edit it.",
			relation: "peer",
			access: "edit",
		}),
	).toContain('Refused: access "edit" exceeds this agent\'s allowance (verify');
	expect(host.started).toHaveLength(1);
});

test("peers off in the ceiling refuse a peer; the description advertises relation peer as off", async () => {
	ceiling = { ...CEILING, peers: false };
	const chat = await chatSession();
	expect(await callAgent(chat, { subagent_type: "lead", task: "x", relation: "peer" })).toContain(
		"peer chats are off, set by the user's settings",
	);
	expect(chat.getToolDefinition("Agent")?.description).toContain("; relation peer off.");
	expect(host.started).toEqual([]);
	ceiling = CEILING;
	await callAgent(chat, { subagent_type: "lead", task: "x", relation: "peer" });
	expect(chat.getToolDefinition("Agent")?.description).toContain("; relation peer allowed.");
	const plain = await chatSession({});
	expect(plain.getToolDefinition("Agent")?.description).not.toContain("relation peer");
});

test("reports follow the wake rules: an idle spawner wakes, a user stop is shown without waking", async () => {
	const chat = await chatSession();
	await callAgent(chat, { subagent_type: "lead", task: "Work.", relation: "peer" });
	let sawReport = false;
	chatFaux.setResponses([
		(context) => {
			sawReport = textOfContext(context).includes("PEER_FINDINGS");
			return fauxAssistantMessage("CHAT_READ_REPORT");
		},
	]);
	host.report(chat.sessionId, {
		peerSessionId: "peer-1",
		roleName: "lead",
		title: "Lead: Work.",
		outcome: "completed",
		text: "PEER_FINDINGS",
		wakes: true,
	});
	await waitFor(() => sawReport);
	await chat.agent.waitForIdle();
	const report = chat.messages.find(
		(message) => message.role === "custom" && message.customType === PEER_REPORT_MESSAGE,
	);
	expect(report).toMatchObject({
		details: { peerSessionId: "peer-1", outcome: "completed", delivery: "wake" },
	});
	const before = chat.messages.length;
	host.report(chat.sessionId, {
		peerSessionId: "peer-1",
		roleName: "lead",
		title: "Lead: Work.",
		outcome: "stopped",
		text: "",
		wakes: false,
	});
	await waitFor(() => chat.messages.length > before);
	await Bun.sleep(30);
	expect(chat.messages.at(-1)).toMatchObject({
		role: "custom",
		customType: PEER_REPORT_MESSAGE,
		details: { outcome: "stopped", delivery: "appended" },
	});
	expect(chat.messages.length).toBe(before + 1);
});

test("resume sends the peer another task; a pull reads its state and last message", async () => {
	const chat = await chatSession({ peerHost: host, name: "Main" });
	await callAgent(chat, { subagent_type: "lead", task: "Work.", relation: "peer" });
	expect(await callAgent(chat, { resume: "peer-1", task: "Also check the docs." })).toContain(
		'Sent the task to peer chat "Lead: Work." (peer-1)',
	);
	expect(host.sent).toEqual([
		{
			spawner: chat.sessionId,
			peer: "peer-1",
			task: {
				task: "Also check the docs.",
				text: 'Task from "Main":\n\nAlso check the docs.',
				spawnerTitle: "Main",
			},
		},
	]);
	expect(await callAgent(chat, { resume: "peer-1", task: "x", max_turns: 3 })).toContain(
		"resume keeps a peer chat's own budget",
	);
	const peer = host.peers.get("peer-1");
	if (peer) Object.assign(peer, { state: "idle", lastText: "ALL_CHECKED" });
	chatFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("get_subagent_result", { session_id: "peer-1" })),
		fauxAssistantMessage("CHAT_DONE"),
	]);
	await chat.prompt("Check.");
	expect(toolResults(chat).at(-1)).toBe(
		'Peer chat "Lead: Work." ("lead", peer-1) is idle; it reports to you with notify "auto".\n\nIts last message:\n\nALL_CHECKED',
	);
	expect(await callAgent(chat, { resume: "peer-9", task: "x" })).toContain(
		"Unknown subagent session peer-9",
	);
});

test("peer starts and resumes count toward the preset's per-request cap; a failed start gives its claim back", async () => {
	const chat = await chatSession();
	const advisor = (task: string) =>
		fauxToolCall("Agent", { subagent_type: "advisor", task, relation: "peer" });
	const capped =
		'Refused: "advisor" may run at most 3 times per user request, and this request has used them all.';
	chatFaux.setResponses([
		fauxAssistantMessage([advisor("One."), advisor("Two."), advisor("Three."), advisor("Four.")]),
		fauxAssistantMessage(fauxToolCall("Agent", { resume: "peer-1", task: "Again." })),
		fauxAssistantMessage("CHAT_DONE"),
	]);
	await chat.prompt("Ask the advisors.");
	const first = toolResults(chat);
	expect(first.filter((text) => text.startsWith("Started peer chat"))).toHaveLength(3);
	expect(first.filter((text) => text.startsWith(capped))).toHaveLength(2);
	expect(host.started).toHaveLength(3);
	expect(host.sent).toEqual([]);

	host.failNext = true;
	chatFaux.setResponses([
		fauxAssistantMessage(advisor("Fails.")),
		fauxAssistantMessage([advisor("One."), advisor("Two."), advisor("Three.")]),
		fauxAssistantMessage("CHAT_DONE"),
	]);
	await chat.prompt("Ask again.");
	const second = toolResults(chat).slice(first.length);
	expect(second[0]).toContain("PEER_HOST_DOWN");
	expect(second.slice(1).every((text) => text.startsWith("Started peer chat"))).toBe(true);
	expect(host.started).toHaveLength(6);
});

test("a peer starts a peer one level deeper with no spawns left; at the depth limit it is refused", async () => {
	const peerOne = await chatSession({
		peerHost: host,
		peer: { spawnerSessionId: "chat", roleName: "lead", profile: peerProfile() },
	});
	await callAgent(peerOne, { subagent_type: "lead", task: "Deeper.", relation: "peer" });
	expect(host.started[0]?.profile).toMatchObject({ depth: 2, spawn: { depth: 0 } });
	const peerTwo = await chatSession({
		peerHost: host,
		peer: {
			spawnerSessionId: peerOne.sessionId,
			roleName: "lead",
			profile: peerProfile({ depth: 2, spawn: { depth: 0, agents: "all" } }),
		},
	});
	expect(await callAgent(peerTwo, { subagent_type: "lead", task: "x", relation: "peer" })).toBe(
		"Refused: a peer chat started here would sit 3 levels below the user's chat, beyond this agent's spawn depth (set by your parent). Do not retry with relation \"peer\"; do the step yourself.",
	);
	ceiling = { ...CEILING, depth: 1 };
	expect(
		await callAgent(peerOne, { subagent_type: "lead", task: "x", relation: "peer" }),
	).toContain("(set by the user's settings)");
	expect(host.started).toHaveLength(1);
});

test("a peer's own subagents sit below it: the peer's depth counts toward the ceiling", async () => {
	const peer = await chatSession({
		peerHost: host,
		peer: { spawnerSessionId: "chat", roleName: "lead", profile: peerProfile() },
	});
	leadFaux.setResponses([fauxAssistantMessage("CHILD_DONE")]);
	expect(await callAgent(peer, { subagent_type: "lead", task: "Below the peer." })).toBe(
		"CHILD_DONE",
	);
	expect(service.childrenOf(peer.sessionId)[0]?.record.info.profile).toMatchObject({
		depth: 2,
		spawn: { depth: 0 },
	});
	expect(peer.getToolDefinition("Agent")?.description).toContain("spawn_depth up to 0");
});

test("a subagent cannot start a peer, even with spawns left", async () => {
	const chat = await chatSession();
	let leadSawRefusal = false;
	chatFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Lead." })),
		fauxAssistantMessage("CHAT_DONE"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "lead", task: "Peer.", relation: "peer" }),
		),
		(context) => {
			leadSawRefusal = textOfContext(context).includes(
				"Refused: a subagent cannot start a peer chat; only a chat can.",
			);
			return fauxAssistantMessage("LEAD_DONE");
		},
	]);
	await chat.prompt("Go.");
	expect(service.childrenOf(chat.sessionId)[0]?.record.info.profile).toMatchObject({
		spawn: { depth: 1 },
	});
	expect(leadSawRefusal).toBe(true);
	expect(host.started).toEqual([]);
});

test("a peer asks its spawner with ask_parent; the spawner's answer reaches it", async () => {
	const chat = await chatSession();
	const peer = await chatSession({
		peerHost: host,
		peer: { spawnerSessionId: chat.sessionId, roleName: "lead", profile: peerProfile() },
		model: "peerc",
	});
	let questionId = "";
	chatFaux.setResponses([
		(context) => {
			questionId = /question_id (q_[\w-]+)/.exec(textOfContext(context))?.[1] ?? "";
			return fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId, answer: "Use Postgres" }),
			);
		},
		fauxAssistantMessage("CHAT_ANSWERED"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("ask_parent", { question: "Which database?" })),
		fauxAssistantMessage("PEER_DONE"),
	]);
	await peer.prompt("Pick a database.");
	expect(toolResults(peer).at(-1)).toBe("Your parent answered: Use Postgres");
	expect(questionBookFor(service).get(questionId)).toMatchObject({
		childSessionId: peer.sessionId,
		path: ["lead"],
		rootSessionId: chat.sessionId,
		answeredBy: "parent",
	});
	await chat.agent.waitForIdle();
});
