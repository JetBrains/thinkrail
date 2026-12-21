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
import { createDelegationService, type DelegationService, type RunOutcome } from "pi-delegation";
import {
	type Ceiling,
	createSubagentsExtension,
	SUBAGENT_BUDGET_MESSAGE,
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

const parentFaux = fauxCore("nestp");
const leadFaux = fauxCore("nestc");
const diggerFaux = fauxCore("nestg");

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
const outcomes = new Map<string, RunOutcome>();

const DEFAULT_CEILING: Ceiling = { access: "edit", depth: 2, backgroundCommands: false };

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = tmpDir("pi-subagents-nesting-agentdir-");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	mkdirSync(join(agentDir, "agents"), { recursive: true });
	writeFileSync(
		join(agentDir, "agents", "lead.md"),
		"---\nname: lead\ndescription: Nested lead\nmodel: nestc\ntools: ls\naccess: edit\nspawn_depth: 1\nspawn_agents: digger\n---\n\nLead the work.\n",
	);
	writeFileSync(
		join(agentDir, "agents", "digger.md"),
		"---\nname: digger\ndescription: Nested digger\nmodel: nestg\ntools: ls\naccess: read-only\n---\n\nDig.\n",
	);
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	for (const core of [parentFaux, leadFaux, diggerFaux])
		runtime.registerProvider(core.provider, {
			api: core.api,
			baseUrl: "http://faux.local",
			apiKey: "faux",
			streamSimple: core.streamSimple,
			models: core.models,
		});
	cwd = tmpDir("pi-subagents-nesting-cwd-");
	const created = createDelegationService({
		resolveParent: (id) => {
			const live = liveParents.get(id);
			return live ? { cwd, model: live.model, thinkingLevel: live.thinkingLevel } : undefined;
		},
		delegationRoot: tmpDir("pi-subagents-nesting-root-"),
		scope: "ws-nesting",
		modelRuntime: runtime,
		attachChild: (ctx) => {
			const attachment = subagentsChildAttachment({ service: created, ceiling: () => ceiling })(
				ctx,
			);
			return attachment ? [attachment] : [];
		},
	});
	created.onLifecycle((event) => {
		if (event.type === "run-terminal") outcomes.set(event.sessionId, event.outcome);
	});
	service = created;
});

beforeEach(() => {
	ceiling = DEFAULT_CEILING;
	outcomes.clear();
	for (const core of [parentFaux, leadFaux, diggerFaux]) core.setResponses([]);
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

async function parentSession(): Promise<AgentSession> {
	const settingsManager = SettingsManager.inMemory({});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		extensionFactories: [createSubagentsExtension({ service, ceiling: () => ceiling })],
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const model = runtime.getModel("nestp", "nestp");
	if (!model) throw new Error("nestp not registered");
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

function onlyChild(parentSessionId: string) {
	const child = service.childrenOf(parentSessionId)[0];
	if (!child) throw new Error("expected a child");
	return child;
}

test("a child joins its background subagent before settling: pi awaits the async boundary", async () => {
	const parent = await parentSession();
	const leadReachedSettle = gate();
	let leadSawResult = false;
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Lead it." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "digger", task: "Dig.", run_in_background: true }),
		),
		async () => {
			leadReachedSettle.open();
			return fauxAssistantMessage("LEAD_WAITING");
		},
		(context) => {
			leadSawResult = textOfContext(context).includes("DUG_IT");
			return fauxAssistantMessage("LEAD_FINAL");
		},
	]);
	diggerFaux.setResponses([
		async () => {
			await leadReachedSettle.opened;
			await Bun.sleep(60);
			return fauxAssistantMessage("DUG_IT");
		},
	]);
	await parent.prompt("Go.");
	expect(leadSawResult).toBe(true);
	expect(toolResults(parent).at(-1)).toBe("LEAD_FINAL");
	const lead = onlyChild(parent.sessionId);
	const digger = onlyChild(lead.sessionId);
	expect(digger.record).toMatchObject({ depth: 2, rootSessionId: parent.sessionId });
	expect(digger.record.info.profile).toMatchObject({ depth: 2, spawn: { depth: 0 } });
	expect(outcomes.get(digger.sessionId)?.finalText).toBe("DUG_IT");
	expect(outcomes.get(lead.sessionId)?.finalText).toBe("LEAD_FINAL");
});

test("aborting a child while it joins settles it at once and stops the subtree with the same reason", async () => {
	const parent = await parentSession();
	const leadReachedSettle = gate();
	parentFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "lead", task: "Lead it.", run_in_background: true }),
		),
		fauxAssistantMessage("PARENT_IDLE"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "digger", task: "Dig.", run_in_background: true }),
		),
		async () => {
			leadReachedSettle.open();
			return fauxAssistantMessage("LEAD_WAITING");
		},
	]);
	diggerFaux.setResponses([
		(_context, options) =>
			new Promise((resolve) =>
				options?.signal?.addEventListener("abort", () => resolve(fauxAssistantMessage("NEVER")), {
					once: true,
				}),
			),
	]);
	await parent.prompt("Go.");
	const lead = onlyChild(parent.sessionId);
	await leadReachedSettle.opened;
	await waitFor(() => service.childrenOf(lead.sessionId)[0]?.snapshot?.status === "running");
	await Bun.sleep(30);
	expect(lead.snapshot?.status).toBe("running");
	const digger = onlyChild(lead.sessionId);
	await lead.abort("user");
	await waitFor(() => outcomes.has(lead.sessionId) && outcomes.has(digger.sessionId), 3000);
	expect(outcomes.get(lead.sessionId)?.details.abortReason).toBe("user");
	expect(outcomes.get(digger.sessionId)).toMatchObject({
		status: "aborted",
		details: { abortReason: "user" },
	});
});

test("at 100% the tree wraps up and the top-level chat is told how to continue; 125% stops it", async () => {
	ceiling = { ...DEFAULT_CEILING, tree: { turns: 2, turnsMax: 10 } };
	const parent = await parentSession();
	let leadSawWrapUp = false;
	let parentSawNotice = false;
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Loop." })),
		(context) => {
			parentSawNotice = textOfContext(context).includes("Subagent budget reached");
			return fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "More." }));
		},
		fauxAssistantMessage("PARENT_DONE"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("ls", {})),
		fauxAssistantMessage(fauxToolCall("ls", {})),
		(context) => {
			leadSawWrapUp = textOfContext(context).includes("subagent budget is used up");
			return fauxAssistantMessage(fauxToolCall("ls", {}));
		},
		fauxAssistantMessage(fauxToolCall("ls", {})),
		fauxAssistantMessage("NEVER_REACHED"),
	]);
	await parent.prompt("Go.");
	const lead = onlyChild(parent.sessionId);
	expect(leadSawWrapUp).toBe(true);
	expect(outcomes.get(lead.sessionId)).toMatchObject({
		status: "aborted",
		details: { abortReason: "budget" },
	});
	expect(parentSawNotice).toBe(true);
	const notice = parent.messages.find(
		(message) => message.role === "custom" && message.customType === SUBAGENT_BUDGET_MESSAGE,
	);
	expect(JSON.stringify(notice)).toContain("tree_budget_turns (at most 10)");
	const results = toolResults(parent);
	expect(results[1]).toMatch(
		/^Refused: this request's subagent budget is used up \(\d of 2 turns\)/,
	);
	expect(results[1]).toContain("tree_budget_turns (at most 10)");
	expect(service.childrenOf(parent.sessionId)).toHaveLength(1);
});

test("the top-level chat raises the budget up to its maximum and resumes its own stopped child", async () => {
	ceiling = { ...DEFAULT_CEILING, tree: { turns: 1, turnsMax: 6 } };
	const parent = await parentSession();
	let leadSawFinish = false;
	const resume = (treeBudgetTurns: number) => () =>
		fauxAssistantMessage(
			fauxToolCall("Agent", {
				resume: onlyChild(parent.sessionId).sessionId,
				task: "Finish.",
				tree_budget_turns: treeBudgetTurns,
				max_turns: 3,
			}),
		);
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Loop." })),
		resume(7),
		resume(6),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("ls", {})),
		fauxAssistantMessage(fauxToolCall("ls", {})),
		fauxAssistantMessage(fauxToolCall("ls", {})),
		(context) => {
			leadSawFinish = textOfContext(context).includes("Loop.");
			return fauxAssistantMessage("LEAD_FINISHED");
		},
	]);
	await parent.prompt("Go.");
	const lead = onlyChild(parent.sessionId);
	const results = toolResults(parent);
	expect(results[0]).toBe("Run aborted.");
	expect(results[1]).toContain(
		"Refused: tree_budget_turns 7 exceeds the maximum (6, set by the user's settings)",
	);
	expect(results[2]).toBe("LEAD_FINISHED");
	expect(leadSawFinish).toBe(true);
	expect(outcomes.get(lead.sessionId)?.finalText).toBe("LEAD_FINISHED");
	expect(service.childrenOf(parent.sessionId)).toHaveLength(1);
});

test("only a session's own finished child can be resumed; a child cannot raise the budget", async () => {
	ceiling = { ...DEFAULT_CEILING, tree: { turns: 50, turnsMax: 60 } };
	const parent = await parentSession();
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Lead it." })),
		fauxAssistantMessage("PARENT_NEXT"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "digger", task: "Dig." })),
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "digger", task: "Dig.", tree_budget_turns: 55 }),
		),
		fauxAssistantMessage("LEAD_DONE"),
	]);
	diggerFaux.setResponses([fauxAssistantMessage("DUG")]);
	await parent.prompt("Go.");
	const lead = onlyChild(parent.sessionId);
	const digger = onlyChild(lead.sessionId);
	const leadResults = SessionManager.open(lead.record.sessionFile)
		.buildSessionContext()
		.messages.flatMap((message) =>
			message.role === "toolResult" ? [JSON.stringify(message.content)] : [],
		);
	expect(leadResults[0]).toContain("DUG");
	expect(leadResults[1]).toContain("only the top-level chat can raise the subagent budget");
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { resume: digger.sessionId, task: "Again." })),
		fauxAssistantMessage(
			fauxToolCall("Agent", { resume: lead.sessionId, task: "Again.", access: "read-only" }),
		),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Resume others.");
	const results = toolResults(parent);
	expect(results.at(-2)).toContain(`Unknown subagent session ${digger.sessionId}`);
	expect(results.at(-1)).toContain("resume keeps the subagent's own capabilities");
});

test("a lowered ceiling refuses resuming a child started with more authority, naming the source", async () => {
	const parent = await parentSession();
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Lead it." })),
		fauxAssistantMessage("PARENT_NEXT"),
	]);
	leadFaux.setResponses([fauxAssistantMessage("LEAD_DONE")]);
	await parent.prompt("Go.");
	const lead = onlyChild(parent.sessionId);
	ceiling = { access: "read-only", depth: 2, backgroundCommands: false };
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { resume: lead.sessionId, task: "Again." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Resume.");
	expect(toolResults(parent).at(-1)).toBe(
		"Refused: this subagent was started with access \"edit\", above this agent's allowance now (read-only, set by the user's settings). Do not retry the resume; start a new subagent within the allowance or do the step yourself.",
	);
});

test("a child's spawn is admitted against the live ceiling: lowered mid-run, it is refused before any child exists", async () => {
	const parent = await parentSession();
	let leadSaw = "";
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Lead it." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	leadFaux.setResponses([
		() => {
			ceiling = { ...DEFAULT_CEILING, depth: 1 };
			return fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "digger", task: "Dig." }));
		},
		(context) => {
			leadSaw = textOfContext(context);
			return fauxAssistantMessage("LEAD_DONE");
		},
	]);
	diggerFaux.setResponses([fauxAssistantMessage("NEVER_DUG")]);
	await parent.prompt("Go.");
	const lead = onlyChild(parent.sessionId);
	expect(leadSaw).toContain(
		"Refused: a subagent started here would sit 2 levels below the user's chat, beyond this agent's spawn depth (set by the user's settings). Do not retry; do the step yourself.",
	);
	expect(service.childrenOf(lead.sessionId)).toHaveLength(0);
});

test("a grandchild at the depth limit gets no spawn tools", async () => {
	const parent = await parentSession();
	let diggerTools: string[] = [];
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "lead", task: "Lead it." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "digger", task: "Dig." })),
		fauxAssistantMessage("LEAD_DONE"),
	]);
	diggerFaux.setResponses([
		(context) => {
			diggerTools = context.messages.flatMap((message) =>
				message.role === "system" ? (message.toolsAdded ?? []).map((tool) => tool.name) : [],
			);
			return fauxAssistantMessage("DUG");
		},
	]);
	await parent.prompt("Go.");
	expect(diggerTools).toContain("ls");
	expect(diggerTools).not.toContain("Agent");
	expect(diggerTools).not.toContain("get_subagent_result");
});
