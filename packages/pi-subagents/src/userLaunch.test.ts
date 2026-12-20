import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionFactory,
	getAgentDir,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createDelegationService, type DelegationService, type RunOutcome } from "pi-delegation";
import {
	batchTreeBudget,
	type Ceiling,
	createSubagents,
	createSubagentsExtension,
	type IsolationProvider,
	type IsolationRequest,
	type NodeProfile,
	SUBAGENT_COMPLETION_MESSAGE,
	SUBAGENT_USER_RUN_MESSAGE,
	SubagentStartError,
	type Subagents,
	USER_RUN_CREATED_BY,
} from "../index";

function fauxCore(provider: string, id: string) {
	return createFauxCore({
		provider,
		api: provider,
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

const parentFaux = fauxCore("userp", "claude-userp");
const childFaux = fauxCore("userc", "userc");

const tmpDirs: string[] = [];
function tmpDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

let priorAgentDir: string | undefined;
let priorOffline: string | undefined;
let runtime: ModelRuntime;
let cwd: string;
let service: DelegationService;
let ceiling: Ceiling;
const liveParents = new Map<string, AgentSession>();
const sessions: AgentSession[] = [];
const owners: Subagents[] = [];
const outcomes = new Map<string, RunOutcome>();

const DEFAULT_CEILING: Ceiling = { access: "edit", depth: 1, backgroundCommands: false };

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = tmpDir("pi-subagents-user-agentdir-");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	mkdirSync(join(agentDir, "agents"), { recursive: true });
	const define = (name: string, keys: string) =>
		writeFileSync(
			join(agentDir, "agents", `${name}.md`),
			`---\nname: ${name}\ndescription: The ${name} agent\nmodel: userc\ntools: ls\n${keys}---\n\nDo the ${name} work.\n`,
		);
	define("helper", "access: edit\nmax_turns: 30\n");
	define("auditor", "access: read-only\nmodel_invocable: false\n");
	define("forker", "access: read-only\nrelation: auto\n");
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	for (const core of [parentFaux, childFaux])
		runtime.registerProvider(core.provider, {
			api: core.api,
			baseUrl: "http://faux.local",
			apiKey: "faux",
			streamSimple: core.streamSimple,
			models: core.models,
		});
	cwd = tmpDir("pi-subagents-user-cwd-");
	service = createDelegationService({
		resolveParent: (id) => {
			const live = liveParents.get(id);
			return live ? { cwd, model: live.model, thinkingLevel: live.thinkingLevel } : undefined;
		},
		delegationRoot: tmpDir("pi-subagents-user-root-"),
		scope: "ws-user",
		modelRuntime: runtime,
	});
	service.onLifecycle((event) => {
		if (event.type === "run-terminal") outcomes.set(event.sessionId, event.outcome);
	});
});

beforeEach(() => {
	ceiling = DEFAULT_CEILING;
	outcomes.clear();
	for (const core of [parentFaux, childFaux]) core.setResponses([]);
});

afterAll(async () => {
	for (const owner of owners) owner.dispose();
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

async function chatSession(extension: ExtensionFactory): Promise<AgentSession> {
	const settingsManager = SettingsManager.inMemory({});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		extensionFactories: [extension],
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const model = runtime.getModel("userp", "claude-userp");
	if (!model) throw new Error("claude-userp not registered");
	const { session } = await createAgentSession({
		cwd,
		modelRuntime: runtime,
		sessionManager: SessionManager.inMemory(cwd),
		settingsManager,
		resourceLoader,
		model,
	});
	liveParents.set(session.sessionId, session);
	sessions.push(session);
	await session.bindExtensions({ mode: "print" });
	return session;
}

async function ownedChat(): Promise<{ chat: AgentSession; owner: Subagents }> {
	const owner = createSubagents({ service, ceiling: () => ceiling });
	owners.push(owner);
	return { chat: await chatSession(owner.extension), owner };
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(5);
	}
}

function gate() {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

function textOf(context: Parameters<FauxResponseFactory>[0]): string {
	return JSON.stringify(context.messages);
}

function customMessages(session: AgentSession, customType: string) {
	return session.messages.flatMap((message) =>
		message.role === "custom" && message.customType === customType ? [message] : [],
	);
}

function child(childSessionId: string) {
	const found = service.findChild(childSessionId);
	if (!found) throw new Error(`no child ${childSessionId}`);
	return found;
}

test("an idle chat: the run starts with no turn of the chat, clamped to the ceiling, and its report wakes the chat", async () => {
	ceiling = { access: "read-only", depth: 1, backgroundCommands: false, turns: 5 };
	const { chat, owner } = await ownedChat();
	const base = parentFaux.state.callCount;
	const finish = gate();
	let chatSawReport = false;
	childFaux.setResponses([
		async () => {
			await finish.opened;
			return fauxAssistantMessage("HELPER_REPORT");
		},
	]);
	parentFaux.setResponses([
		(context) => {
			chatSawReport = textOf(context).includes("HELPER_REPORT");
			return fauxAssistantMessage("CHAT_ACTED");
		},
	]);
	const { childSessionId } = await owner.startForUser({ agent: "helper", task: "Check the tree." });
	await waitFor(() => child(childSessionId).snapshot?.status === "running");
	expect(parentFaux.state.callCount).toBe(base);
	expect(child(childSessionId).record.info).toMatchObject({
		createdBy: USER_RUN_CREATED_BY,
		roleName: "helper",
		detached: true,
		profile: { access: "read-only", budget: { turns: 5 }, depth: 1 },
	});
	expect(customMessages(chat, SUBAGENT_USER_RUN_MESSAGE)).toMatchObject([
		{
			display: true,
			details: { childSessionId, roleName: "helper", task: "Check the tree." },
		},
	]);
	finish.open();
	await waitFor(() => customMessages(chat, SUBAGENT_COMPLETION_MESSAGE).length === 1);
	await waitFor(() => !chat.isStreaming && parentFaux.state.callCount === base + 1);
	expect(chatSawReport).toBe(true);
	expect(customMessages(chat, SUBAGENT_COMPLETION_MESSAGE)[0]?.details).toMatchObject({
		childSessionId,
		startedBy: "user",
		delivery: "wake",
	});
});

test("a working chat: the run starts at once, and its report is held until the chat's turn ends", async () => {
	const { chat, owner } = await ownedChat();
	const firstTurn = gate();
	const requests: string[] = [];
	let agentStarts = 0;
	chat.subscribe((event) => {
		if (event.type === "agent_start") agentStarts++;
	});
	childFaux.setResponses([fauxAssistantMessage("HELPER_REPORT")]);
	parentFaux.setResponses([
		async (context) => {
			requests.push(textOf(context));
			await firstTurn.opened;
			return fauxAssistantMessage("FIRST_TURN_DONE");
		},
		(context) => {
			requests.push(textOf(context));
			return fauxAssistantMessage("ACTED_ON_REPORT");
		},
	]);
	const prompt = chat.prompt("Keep working.");
	await waitFor(() => requests.length === 1);
	const { childSessionId } = await owner.startForUser({ agent: "helper", task: "Look around." });
	await waitFor(() => outcomes.get(childSessionId)?.finalText === "HELPER_REPORT");
	await Bun.sleep(20);
	expect(requests).toHaveLength(1);
	expect(customMessages(chat, SUBAGENT_COMPLETION_MESSAGE)).toHaveLength(0);
	firstTurn.open();
	await prompt;
	await waitFor(() => !chat.isStreaming);
	expect(agentStarts).toBe(1);
	expect(requests[0]).not.toContain("HELPER_REPORT");
	expect(requests[1]).toContain("HELPER_REPORT");
	expect(requests[1]).toContain('The user started the \\"helper\\" subagent');
	expect(customMessages(chat, SUBAGENT_COMPLETION_MESSAGE)[0]?.details).toMatchObject({
		startedBy: "user",
		delivery: "run",
	});
});

test("an embedder's notice waits for the delivery gate, lands without a turn, and is dropped with the owner", async () => {
	let open = false;
	const owner = createSubagents({
		service,
		ceiling: () => ceiling,
		canDeliverCompletion: () => open,
	});
	owners.push(owner);
	const chat = await chatSession(owner.extension);
	const base = parentFaux.state.callCount;
	owner.notify({ customType: "embedder-notice", content: "DECIDED", details: { n: 1 } });
	await Bun.sleep(20);
	expect(customMessages(chat, "embedder-notice")).toHaveLength(0);
	open = true;
	owner.flushCompletions();
	await waitFor(() => customMessages(chat, "embedder-notice").length === 1);
	expect(customMessages(chat, "embedder-notice")[0]).toMatchObject({
		display: true,
		content: "DECIDED",
		details: { n: 1 },
	});
	expect(chat.isStreaming).toBe(false);
	expect(parentFaux.state.callCount).toBe(base);
	owner.dispose();
	owner.notify({ customType: "embedder-notice", content: "LATE", details: {} });
	owner.flushCompletions();
	await Bun.sleep(20);
	expect(customMessages(chat, "embedder-notice")).toHaveLength(1);
});

test("each user run spends its own ledger, so an exhausted request budget does not refuse it", async () => {
	ceiling = { ...DEFAULT_CEILING, tree: { turns: 2, turnsMax: 2 } };
	const { chat, owner } = await ownedChat();
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "helper", task: "Spend." })),
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "helper", task: "Again." })),
		fauxAssistantMessage("CHAT_DONE"),
	]);
	childFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("ls", {})),
		fauxAssistantMessage(fauxToolCall("ls", {})),
		fauxAssistantMessage("SPENT"),
	]);
	await chat.prompt("Delegate.");
	const results = chat.messages.flatMap((message) =>
		message.role === "toolResult" ? [JSON.stringify(message.content)] : [],
	);
	expect(results[1]).toContain("subagent budget is used up");
	const modelChild = service.childrenOf(chat.sessionId)[0];
	childFaux.setResponses([fauxAssistantMessage("FIRST_USER_RUN"), fauxAssistantMessage("SECOND")]);
	const base = parentFaux.state.callCount;
	parentFaux.setResponses([fauxAssistantMessage("WOKEN"), fauxAssistantMessage("WOKEN_AGAIN")]);
	const first = await owner.startForUser({ agent: "helper", task: "Mine." });
	await waitFor(() => outcomes.has(first.childSessionId));
	await waitFor(() => !chat.isStreaming && parentFaux.state.callCount === base + 1);
	const second = await owner.startForUser({ agent: "helper", task: "Mine too." });
	await waitFor(() => outcomes.has(second.childSessionId));
	const ledgerOf = (id: string | undefined) =>
		Reflect.get(Object(id === undefined ? undefined : child(id).record.info.profile), "ledgerId");
	const ledgers = [modelChild?.sessionId, first.childSessionId, second.childSessionId].map(
		ledgerOf,
	);
	expect(new Set(ledgers).size).toBe(3);
	expect(outcomes.get(first.childSessionId)?.status).toBe("completed");
	expect(outcomes.get(second.childSessionId)?.status).toBe("completed");
});

test("a batch's members share one base and one ledger, start without a notice and deliver nothing to the chat", async () => {
	ceiling = { ...DEFAULT_CEILING, tree: { turns: 10, turnsMax: 50 } };
	const prepared: IsolationRequest[] = [];
	const settled: string[] = [];
	const isolation: IsolationProvider = {
		prepare: async (request) => {
			prepared.push(request);
			let bound = "";
			return {
				cwd: tmpDir("pi-subagents-batch-"),
				bind: (id) => {
					bound = id;
				},
				settle: async () => {
					settled.push(bound);
					return undefined;
				},
				abandon: async () => {},
			};
		},
	};
	const owner = createSubagents({ service, ceiling: () => ceiling, isolation });
	owners.push(owner);
	const chat = await chatSession(owner.extension);
	const base = parentFaux.state.callCount;
	childFaux.setResponses([fauxAssistantMessage("A_DONE"), fauxAssistantMessage("B_DONE")]);
	const batch = { id: "batch-1", kind: "best-of", size: 2 };
	const [a, b] = [
		await owner.startForUser({
			agent: "helper",
			task: "Same task.",
			access: "isolated",
			batch: { ...batch, label: "A" },
		}),
		await owner.startForUser({
			agent: "helper",
			task: "Same task.",
			access: "isolated",
			batch: { ...batch, label: "B" },
		}),
	];
	await waitFor(() => settled.length === 2);
	expect(prepared.map((request) => request.baseKey)).toEqual(["batch-1", "batch-1"]);
	expect(child(a.childSessionId).record.info).toMatchObject({
		createdBy: USER_RUN_CREATED_BY,
		batch: { id: "batch-1", kind: "best-of", label: "A" },
		profile: { access: "isolated" },
	});
	const ledgerOf = (id: string) => Reflect.get(Object(child(id).record.info.profile), "ledgerId");
	expect(ledgerOf(a.childSessionId)).toBe(ledgerOf(b.childSessionId));
	await Bun.sleep(30);
	expect(customMessages(chat, SUBAGENT_USER_RUN_MESSAGE)).toHaveLength(0);
	expect(customMessages(chat, SUBAGENT_COMPLETION_MESSAGE)).toHaveLength(0);
	expect(parentFaux.state.callCount).toBe(base);
	expect(batchTreeBudget({ turns: 10, turnsMax: 50 }, 2, 30)).toEqual({ turns: 50, turnsMax: 50 });
	expect(batchTreeBudget({ turns: 200, turnsMax: 600 }, 3, 80)).toEqual({
		turns: 240,
		turnsMax: 600,
	});
	expect(batchTreeBudget({}, 3, 80)).toEqual({});
});

test("model_invocable: false hides an agent from Agent and refuses it there, while the user may start it", async () => {
	const { chat, owner } = await ownedChat();
	let description = "";
	parentFaux.setResponses([
		(context) => {
			description = textOf(context);
			return fauxAssistantMessage(
				fauxToolCall("Agent", { subagent_type: "auditor", task: "Audit." }),
			);
		},
		fauxAssistantMessage("CHAT_DONE"),
	]);
	await chat.prompt("Audit it.");
	expect(description).toContain('\\"helper\\" (personal)');
	expect(description).not.toContain('\\"auditor\\" (personal)');
	const refusal = chat.messages.findLast((message) => message.role === "toolResult");
	expect(JSON.stringify(refusal?.content)).toContain(
		'Refused: \\"auditor\\" can only be started by the user',
	);
	expect(service.childrenOf(chat.sessionId)).toHaveLength(0);
	childFaux.setResponses([fauxAssistantMessage("AUDITED")]);
	let woke = false;
	parentFaux.setResponses([
		() => {
			woke = true;
			return fauxAssistantMessage("THANKS");
		},
	]);
	const { childSessionId } = await owner.startForUser({ agent: "auditor", task: "Audit." });
	await waitFor(() => outcomes.get(childSessionId)?.finalText === "AUDITED");
	await waitFor(() => woke && !chat.isStreaming);
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { resume: childSessionId, task: "Again." })),
		fauxAssistantMessage("CHAT_DONE"),
	]);
	await chat.prompt("Send it back.");
	const resumed = chat.messages.findLast((message) => message.role === "toolResult");
	expect(JSON.stringify(resumed?.content)).toContain("can only be started by the user");
});

test("checkForUser answers a user run's admission without starting it: the allowance, the isolation provider, the agent", async () => {
	const isolation: IsolationProvider = {
		prepare: async () => {
			throw new Error("never prepared");
		},
	};
	const owner = createSubagents({ service, ceiling: () => ceiling, isolation });
	owners.push(owner);
	const chat = await chatSession(owner.extension);
	const check = (agent: string, access?: "isolated") =>
		owner.checkForUser({ agent, ...(access ? { access } : {}) }).then(
			() => "admitted",
			(error: unknown) =>
				error instanceof SubagentStartError ? `${error.code}: ${error.message}` : "other",
		);
	expect(await check("helper", "isolated")).toBe("admitted");
	ceiling = { ...DEFAULT_CEILING, access: "read-only" };
	expect(await check("helper")).toBe("admitted");
	expect(await check("helper", "isolated")).toBe(
		"refused: Refused: access \"isolated\" exceeds this agent's allowance (read-only, set by the user's settings). Do not retry with a higher value; use read-only or do the step yourself.",
	);
	expect(await check("nobody")).toBe('refused: Unknown subagent type "nobody".');
	ceiling = DEFAULT_CEILING;
	const plain = createSubagents({ service, ceiling: () => ceiling });
	owners.push(plain);
	await chatSession(plain.extension);
	expect(
		await plain.checkForUser({ agent: "helper", access: "isolated" }).then(
			() => "admitted",
			(error: unknown) => (error instanceof Error ? error.message : "other"),
		),
	).toContain('access "isolated" is not available in this host');
	expect(service.childrenOf(chat.sessionId)).toHaveLength(0);
	const closedOwner = createSubagents({ service });
	closedOwner.dispose();
	await expect(closedOwner.checkForUser({ agent: "helper" })).rejects.toMatchObject({
		code: "not-ready",
	});
});

test("unknown, disabled and empty requests are refused before any child exists; a closed owner is not ready", async () => {
	const { chat, owner } = await ownedChat();
	const refusal = (agent: string, task = "Go.") =>
		owner.startForUser({ agent, task }).then(
			() => "started",
			(error: unknown) =>
				error instanceof SubagentStartError ? `${error.code}: ${error.message}` : "other",
		);
	expect(await refusal("nobody")).toBe('refused: Unknown subagent type "nobody".');
	expect(await refusal("helper", "  ")).toBe(
		"refused: Write the task for the subagent after its name.",
	);
	expect(service.childrenOf(chat.sessionId)).toHaveLength(0);
	const closedOwner = createSubagents({ service });
	closedOwner.dispose();
	await expect(closedOwner.startForUser({ agent: "helper", task: "Go." })).rejects.toMatchObject({
		code: "not-ready",
	});
});

test("a peer chat's user run passes its admission: its spawn depth, the live ceiling and its agent list", async () => {
	ceiling = { ...DEFAULT_CEILING, depth: 2 };
	const peerChat = async (profile: Pick<NodeProfile, "depth" | "spawn">) => {
		const owner = createSubagents({
			service,
			ceiling: () => ceiling,
			peer: {
				spawnerSessionId: "chat",
				roleName: "lead",
				profile: {
					relation: "worker",
					access: "edit",
					ask: "none",
					backgroundCommands: false,
					budget: {},
					...profile,
				},
			},
		});
		owners.push(owner);
		return { chat: await chatSession(owner.extension), owner };
	};
	const start = (owner: Subagents, agent: string) =>
		owner.startForUser({ agent, task: "Go." }).then(
			({ childSessionId }) => childSessionId,
			(error: unknown) =>
				error instanceof SubagentStartError ? `${error.code}: ${error.message}` : "other",
		);
	const deep = await peerChat({ depth: 2, spawn: { depth: 0, agents: [] } });
	expect(await start(deep.owner, "helper")).toBe(
		"refused: This chat cannot start subagents: the chat that started it allowed it none.",
	);
	expect(service.childrenOf(deep.chat.sessionId)).toHaveLength(0);

	const listed = await peerChat({ depth: 1, spawn: { depth: 1, agents: ["auditor"] } });
	expect(await start(listed.owner, "helper")).toBe(
		'refused: This chat cannot start "helper": the chat that started it allowed only "auditor".',
	);
	childFaux.setResponses([fauxAssistantMessage("AUDITED")]);
	parentFaux.setResponses([fauxAssistantMessage("NOTED")]);
	const audit = await start(listed.owner, "auditor");
	expect(child(audit).record.info.profile).toMatchObject({ depth: 2, spawn: { depth: 0 } });
	await waitFor(() => outcomes.has(audit));
	await waitFor(() => !listed.chat.isStreaming && parentFaux.getPendingResponseCount() === 0);
	ceiling = { ...DEFAULT_CEILING, depth: 1 };
	expect(await start(listed.owner, "auditor")).toBe(
		"refused: This chat cannot start subagents: a subagent here would sit 2 levels below the main chat, deeper than your settings allow (1).",
	);
	expect(service.childrenOf(listed.chat.sessionId)).toHaveLength(1);
});

test("a fork starts at the last settled leaf: no in-flight turn and no signed thinking", async () => {
	const { chat, owner } = await ownedChat();
	parentFaux.setResponses([
		fauxAssistantMessage([
			{ ...fauxThinking("SIGNED_THOUGHT"), thinkingSignature: "sig-1" },
			fauxText("FIRST_ANSWER"),
		]),
	]);
	await chat.prompt("FIRST_PROMPT");
	expect(JSON.stringify(chat.messages)).toContain("SIGNED_THOUGHT");
	const secondTurn = gate();
	let forkContext = "";
	parentFaux.setResponses([
		async () => {
			await secondTurn.opened;
			return fauxAssistantMessage("SECOND_ANSWER");
		},
		fauxAssistantMessage("AFTER_REPORT"),
	]);
	childFaux.setResponses([
		(context) => {
			forkContext = textOf(context);
			return fauxAssistantMessage("FORK_REPORT");
		},
	]);
	const base = parentFaux.state.callCount;
	const prompt = chat.prompt("IN_FLIGHT_PROMPT");
	await waitFor(() => parentFaux.state.callCount === base + 1);
	const { childSessionId } = await owner.startForUser({ agent: "forker", task: "Weigh in." });
	await waitFor(() => outcomes.get(childSessionId)?.finalText === "FORK_REPORT");
	secondTurn.open();
	await prompt;
	expect(child(childSessionId).record.info.profile).toMatchObject({ relation: "fork" });
	expect(forkContext).toContain("FIRST_PROMPT");
	expect(forkContext).toContain("FIRST_ANSWER");
	expect(forkContext).toContain("Weigh in.");
	expect(forkContext).not.toContain("IN_FLIGHT_PROMPT");
	expect(forkContext).not.toContain("SIGNED_THOUGHT");
});

test("pure pi: /agent <name> <task> starts the same detached run through the command", async () => {
	const chat = await chatSession(createSubagentsExtension());
	const base = parentFaux.state.callCount;
	childFaux.setResponses([fauxAssistantMessage("PURE_REPORT")]);
	parentFaux.setResponses([fauxAssistantMessage("PURE_ACK")]);
	await chat.prompt("/agent helper Do the pure thing.");
	expect(parentFaux.state.callCount).toBe(base);
	expect(customMessages(chat, SUBAGENT_USER_RUN_MESSAGE)).toMatchObject([
		{ details: { roleName: "helper", task: "Do the pure thing." } },
	]);
	await waitFor(() => customMessages(chat, SUBAGENT_COMPLETION_MESSAGE).length === 1);
	await waitFor(() => !chat.isStreaming && parentFaux.state.callCount === base + 1);
	expect(customMessages(chat, SUBAGENT_COMPLETION_MESSAGE)[0]?.details).toMatchObject({
		startedBy: "user",
	});
	expect(JSON.stringify(customMessages(chat, SUBAGENT_COMPLETION_MESSAGE)[0]?.content)).toContain(
		"PURE_REPORT",
	);
	await chat.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
});
