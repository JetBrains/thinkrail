import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
	createPlanTool,
	createReadOnlyBashGuard,
	createSubagents,
	createSubagentsExtension,
	type FindingsContract,
	type FindingsReport,
	SUBAGENT_COMPLETION_MESSAGE,
	type Subagents,
	type SubagentsExtensionOptions,
	subagentsChildAttachment,
} from "../index";

const anthropicFaux = createFauxCore({
	provider: "presetanthropic",
	api: "presetanthropic",
	models: [
		{
			id: "claude-opus-9",
			name: "Opus 9",
			reasoning: true,
			input: ["text"],
			cost: { input: 15, output: 75, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100_000,
			maxTokens: 4096,
		},
		{
			id: "claude-haiku-9",
			name: "Haiku 9",
			reasoning: false,
			input: ["text"],
			cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100_000,
			maxTokens: 4096,
		},
	],
	tokensPerSecond: 4000,
});
const openaiFaux = createFauxCore({
	provider: "presetopenai",
	api: "presetopenai",
	models: [
		{
			id: "gpt-9",
			name: "GPT 9",
			reasoning: true,
			input: ["text"],
			cost: { input: 10, output: 40, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100_000,
			maxTokens: 4096,
		},
	],
	tokensPerSecond: 4000,
});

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
let childFindings: FindingsContract | undefined;
const liveParents = new Map<string, AgentSession>();
const sessions: AgentSession[] = [];
const owners: Subagents[] = [];

const DEFAULT_CEILING: Ceiling = { access: "edit", depth: 2, backgroundCommands: false };

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = tmpDir("pi-subagents-presets-agentdir-");
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	for (const core of [anthropicFaux, openaiFaux])
		runtime.registerProvider(core.provider, {
			api: core.api,
			baseUrl: "http://faux.local",
			apiKey: "faux",
			streamSimple: core.streamSimple,
			models: core.models,
		});
	cwd = tmpDir("pi-subagents-presets-cwd-");
	writeFileSync(join(cwd, "check.sh"), "echo CHECK_SCRIPT_OK\n");
	const created = createDelegationService({
		resolveParent: (id) => {
			const live = liveParents.get(id);
			return live ? { cwd, model: live.model, thinkingLevel: live.thinkingLevel } : undefined;
		},
		delegationRoot: tmpDir("pi-subagents-presets-root-"),
		scope: "ws-presets",
		modelRuntime: runtime,
		childBaseExtensionFactories: [
			createReadOnlyBashGuard((sessionId) => created.findChild(sessionId)),
			createPlanTool({ planDir: (ctx) => join(ctx.cwd, "plans") }),
		],
		attachChild: (ctx) => {
			const attachment = subagentsChildAttachment({
				service: created,
				ceiling: () => ceiling,
				readOnlyBashGuard: true,
				findingsContract: () => childFindings,
			})(ctx);
			return attachment ? [attachment] : [];
		},
	});
	service = created;
});

beforeEach(() => {
	ceiling = DEFAULT_CEILING;
	childFindings = undefined;
	for (const core of [anthropicFaux, openaiFaux]) core.setResponses([]);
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

async function parentSession(
	options: Omit<SubagentsExtensionOptions, "service" | "ceiling"> = {},
	extension = createSubagentsExtension({
		service,
		ceiling: () => ceiling,
		readOnlyBashGuard: true,
		...options,
	}),
): Promise<AgentSession> {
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
	const model = runtime.getModel("presetanthropic", "claude-opus-9");
	if (!model) throw new Error("claude-opus-9 not registered");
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

function toolResults(session: AgentSession): string[] {
	return session.messages.flatMap((message) =>
		message.role === "toolResult"
			? [message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n")]
			: [],
	);
}

function childResults(sessionFile: string): string[] {
	return SessionManager.open(sessionFile)
		.buildSessionContext()
		.messages.flatMap((message) =>
			message.role === "toolResult"
				? [message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n")]
				: [],
		);
}

function children(parentSessionId: string) {
	return service.childrenOf(parentSessionId);
}

function onlyChild(parentSessionId: string) {
	const [child] = children(parentSessionId);
	if (!child) throw new Error("expected a child");
	return child;
}

type FauxContext = Parameters<FauxResponseFactory>[0];

function systemText(context: FauxContext): string {
	return JSON.stringify(context.messages.filter((message) => message.role === "system"));
}

function userText(context: FauxContext): string {
	return JSON.stringify(context.messages.filter((message) => message.role === "user"));
}

const reply =
	(text: string): FauxResponseFactory =>
	() =>
		fauxAssistantMessage(text);

test("a fourth advisor in one request is refused before it exists; the next prompt starts over", async () => {
	const parent = await parentSession();
	const advise = (index: number) =>
		fauxToolCall("Agent", { subagent_type: "advisor", task: `Advise ${index}.` });
	anthropicFaux.setResponses([
		fauxAssistantMessage(advise(1)),
		fauxAssistantMessage(advise(2)),
		fauxAssistantMessage(advise(3)),
		fauxAssistantMessage(advise(4)),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	openaiFaux.setResponses([reply("ADVICE_1"), reply("ADVICE_2"), reply("ADVICE_3")]);
	await parent.prompt("Consult the advisor four times.");
	const results = toolResults(parent);
	expect(results.slice(0, 3)).toEqual(["ADVICE_1", "ADVICE_2", "ADVICE_3"]);
	expect(results[3]).toBe(
		'Refused: "advisor" may run at most 3 times per user request, and this request has used them all. Do not retry; continue without it or do the step yourself.',
	);
	expect(children(parent.sessionId)).toHaveLength(3);
	for (const child of children(parent.sessionId)) {
		expect(child.record.info.profile).toMatchObject({ relation: "fork", access: "read-only" });
		expect(child.snapshot?.details.model).toBe("presetopenai/gpt-9");
	}
	anthropicFaux.setResponses([fauxAssistantMessage(advise(5)), fauxAssistantMessage("AGAIN")]);
	openaiFaux.setResponses([reply("ADVICE_5")]);
	await parent.prompt("Once more.");
	expect(toolResults(parent).at(-1)).toBe("ADVICE_5");
	expect(children(parent.sessionId)).toHaveLength(4);
});

test("a reviewer fork is refused: its definition allows only a clean worker", async () => {
	const parent = await parentSession();
	anthropicFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review.", relation: "fork" }),
		),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Review with a fork.");
	expect(toolResults(parent)[0]).toBe(
		'Refused: relation "fork" is not available for "reviewer" (it allows only "worker"; a worker starts with a clean context). Do not retry with relation "fork"; leave relation out or use "worker".',
	);
	expect(children(parent.sessionId)).toHaveLength(0);
});

test("the planner forks from the chat and starts as a worker below it, writing one plan file", async () => {
	const parent = await parentSession();
	let plannerPrompt = "";
	anthropicFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "planner", task: "Plan it." })),
		(context) => {
			plannerPrompt = systemText(context);
			return fauxAssistantMessage(fauxToolCall("write_plan", { content: "# Plan\n\n1. Do it." }));
		},
		fauxAssistantMessage(fauxToolCall("write_plan", { content: "# Plan v2" })),
		fauxAssistantMessage("PLANNED"),
		fauxAssistantMessage(
			fauxToolCall("Agent", {
				subagent_type: "worker",
				task: "Get a plan.",
				spawn_agents: ["planner"],
			}),
		),
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "planner", task: "Plan below." })),
		fauxAssistantMessage("NESTED_PLAN"),
		fauxAssistantMessage("WORKER_DONE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Plan, then have a worker plan.");
	const [planner, worker] = children(parent.sessionId);
	if (!planner || !worker) throw new Error("expected a planner and a worker");
	expect(planner.record.info.profile).toMatchObject({ relation: "fork", depth: 1 });
	expect(plannerPrompt).toContain("copied up to the moment it delegated to");
	const planFile = join(cwd, "plans", `${planner.sessionId}.md`);
	expect(readFileSync(planFile, "utf8")).toBe("# Plan v2\n");
	expect(childResults(planner.record.sessionFile)[0]).toContain(`Plan saved to ${planFile}`);
	const agentResult = parent.messages.find(
		(message) => message.role === "toolResult" && message.toolName === "Agent",
	);
	expect(agentResult?.role === "toolResult" ? agentResult.details : undefined).toMatchObject({
		childSessionId: planner.sessionId,
		plan: { path: planFile, writtenAt: Math.round(statSync(planFile).mtimeMs) },
	});
	const nested = onlyChild(worker.sessionId);
	expect(nested.record.info).toMatchObject({
		roleName: "planner",
		profile: { relation: "worker", depth: 2 },
	});
	expect(childResults(worker.record.sessionFile)[0]).toBe("NESTED_PLAN");
});

test("thoroughness scales the turn cap and adds one line to the task, never to the system prompt", async () => {
	const parent = await parentSession();
	let task = "";
	let system = "";
	anthropicFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "scout", task: "Find it.", thoroughness: "quick" }),
		),
		(context) => {
			task = userText(context);
			system = systemText(context);
			return fauxAssistantMessage("FOUND");
		},
		fauxAssistantMessage(
			fauxToolCall("Agent", {
				subagent_type: "scout",
				task: "Find more.",
				thoroughness: "very thorough",
				max_turns: 7,
			}),
		),
		reply("FOUND_MORE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Scout quickly, then thoroughly.");
	const [quick, thorough] = children(parent.sessionId);
	expect(quick?.record.info.profile).toMatchObject({ budget: { turns: 15, minutes: 5 } });
	expect(thorough?.record.info.profile).toMatchObject({ budget: { turns: 7, minutes: 20 } });
	expect(task).toContain("Find it.\\n\\nThoroughness: quick.");
	expect(system).toContain("You are a scout");
	expect(system).not.toContain("Thoroughness");
});

test("tiers: the scout runs on the spawner's cheapest model, the reviewer on another vendor's strongest", async () => {
	const parent = await parentSession();
	anthropicFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "scout", task: "Look." })),
		reply("LOOKED"),
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review." })),
		fauxAssistantMessage(
			fauxToolCall("Agent", {
				subagent_type: "reviewer",
				task: "Review.",
				model: "claude-haiku-9",
			}),
		),
		reply("REVIEWED_ON_HAIKU"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	openaiFaux.setResponses([reply("REVIEWED")]);
	await parent.prompt("Scout and review.");
	const [scout, reviewer, pinned] = children(parent.sessionId);
	expect(scout?.snapshot?.details.model).toBe("presetanthropic/claude-haiku-9");
	expect(reviewer?.snapshot?.details.model).toBe("presetopenai/gpt-9");
	expect(pinned?.snapshot?.details.model).toBe("presetanthropic/claude-haiku-9");
	expect(toolResults(parent)).toEqual(["LOOKED", "REVIEWED", "REVIEWED_ON_HAIKU"]);
});

test("with one vendor available the advisor stays on it and the spawner gets a note", async () => {
	const parent = await parentSession({
		availableModels: (ctx) =>
			ctx.modelRegistry.getAvailable().filter((model) => model.provider === "presetanthropic"),
	});
	anthropicFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "advisor", task: "Advise." })),
		reply("SAME_VENDOR_ADVICE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Consult.");
	expect(onlyChild(parent.sessionId).snapshot?.details.model).toBe("presetanthropic/claude-opus-9");
	expect(toolResults(parent)[0]).toBe(
		'SAME_VENDOR_ADVICE\n\nNote: No model from a vendor other than anthropic is available, so "advisor" ran on presetanthropic/claude-opus-9.',
	);
});

test("a verify reviewer runs the project's checks, lists them in its prompt and cannot write", async () => {
	const parent = await parentSession({ checks: () => ["sh ./check.sh"] });
	let system = "";
	anthropicFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review.", model: "claude-opus-9" }),
		),
		(context) => {
			system = systemText(context);
			return fauxAssistantMessage(fauxToolCall("bash", { command: "sh ./check.sh" }));
		},
		fauxAssistantMessage(fauxToolCall("bash", { command: "touch blocked.txt" })),
		reply("REVIEW_DONE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Review with checks.");
	const reviewer = onlyChild(parent.sessionId);
	expect(reviewer.record.info.profile).toMatchObject({
		access: "verify",
		checks: ["sh ./check.sh"],
	});
	expect(system).toContain("## Checks you may run");
	expect(system.indexOf("## Checks you may run")).toBeLessThan(system.indexOf("## Environment"));
	const [ran, blocked] = childResults(reviewer.record.sessionFile);
	expect(ran).toContain("CHECK_SCRIPT_OK");
	expect(blocked).toContain("may only read and run the project's checks");
	expect(existsSync(join(cwd, "blocked.txt"))).toBe(false);
});

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(5);
	}
}

function completions(session: AgentSession) {
	return session.messages.flatMap((message) =>
		message.role === "custom" && message.customType === SUBAGENT_COMPLETION_MESSAGE
			? [message]
			: [],
	);
}

test("a user's planner hands its plan to the user without waking the chat; the chat's own planner wakes it", async () => {
	const owner = createSubagents({ service, ceiling: () => ceiling, readOnlyBashGuard: true });
	owners.push(owner);
	const parent = await parentSession({}, owner.extension);
	const base = anthropicFaux.state.callCount;
	anthropicFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("write_plan", { content: "# User plan" })),
		reply("USER_PLAN_READY"),
	]);
	const { childSessionId } = await owner.startForUser({ agent: "planner", task: "Plan it." });
	await waitFor(() => completions(parent).length === 1);
	await Bun.sleep(30);
	const planFile = join(cwd, "plans", `${childSessionId}.md`);
	const [userPlan] = completions(parent);
	expect(anthropicFaux.state.callCount).toBe(base + 2);
	expect(parent.isStreaming).toBe(false);
	expect(userPlan?.details).toMatchObject({
		childSessionId,
		startedBy: "user",
		delivery: "appended",
		plan: { path: planFile, writtenAt: Math.round(statSync(planFile).mtimeMs) },
	});
	expect(JSON.stringify(userPlan?.content)).toContain(
		`The plan is in ${planFile}. The user decides what happens to it`,
	);

	let woke = false;
	const planner = [
		fauxAssistantMessage(fauxToolCall("write_plan", { content: "# Chat plan" })),
		fauxAssistantMessage("CHAT_PLAN_READY"),
	];
	const chat = [
		fauxAssistantMessage(
			fauxToolCall("Agent", {
				subagent_type: "planner",
				task: "Plan in the background.",
				run_in_background: true,
			}),
		),
		fauxAssistantMessage("WAITING"),
		fauxAssistantMessage("ACTING"),
	];
	const route: FauxResponseFactory = (context) => {
		const isPlanner = systemText(context).includes("You are a planner");
		const next = (isPlanner ? planner : chat).shift();
		if (!next) throw new Error("no scripted response left");
		if (
			!isPlanner &&
			next.content.some((block) => block.type === "text" && block.text === "ACTING")
		)
			woke = true;
		return next;
	};
	anthropicFaux.setResponses(Array.from({ length: 5 }, () => route));
	await parent.prompt("Plan it yourself.");
	await waitFor(() => woke && !parent.isStreaming);
	const chatPlan = completions(parent)[1];
	expect(chatPlan?.details).toMatchObject({ delivery: "wake", plan: { path: expect.any(String) } });
	expect(JSON.stringify(chatPlan?.content)).not.toContain("The user decides");
});

test("a user run may name its model", async () => {
	const owner = createSubagents({ service, ceiling: () => ceiling, readOnlyBashGuard: true });
	owners.push(owner);
	const parent = await parentSession({}, owner.extension);
	anthropicFaux.setResponses([reply("CHAT_SAW_IT")]);
	openaiFaux.setResponses([reply("WORKED_ON_GPT")]);
	const { childSessionId } = await owner.startForUser({
		agent: "worker",
		task: "Implement it.",
		model: "presetopenai/gpt-9",
	});
	await waitFor(() => completions(parent).length === 1);
	expect(service.findChild(childSessionId)?.snapshot?.details.model).toBe("presetopenai/gpt-9");
});

function findingsContract(rounds: number) {
	const reports: FindingsReport[] = [];
	const contract: FindingsContract = {
		instruction: "## Findings for the host\n\nEND_WITH_FINDINGS_JSON",
		rounds: () => rounds,
		onReport: async (report) => {
			reports.push(report);
			await Bun.sleep(5);
			return `FILED round ${report.loop.round} of ${report.loop.rounds}`;
		},
	};
	return { contract, reports };
}

function agentDetails(session: AgentSession): unknown[] {
	return session.messages.flatMap((message) =>
		message.role === "toolResult" && message.toolName === "Agent" ? [message.details] : [],
	);
}

test("report: findings: the embedder's instruction joins the reviewer's prompt, its note follows each report, and the rounds cap the loop", async () => {
	const { contract, reports } = findingsContract(2);
	const parent = await parentSession({ findingsContract: () => contract });
	let system = "";
	const resume = (task: string) => () =>
		fauxAssistantMessage(
			fauxToolCall("Agent", { resume: onlyChild(parent.sessionId).sessionId, task }),
		);
	anthropicFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review." })),
		resume("Check the fixes."),
		resume("Once more."),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	openaiFaux.setResponses([
		(context) => {
			system = systemText(context);
			return fauxAssistantMessage("REVIEW_1");
		},
		reply("REVIEW_2"),
	]);
	await parent.prompt("Review, fix, review again.");
	expect(system).toContain("END_WITH_FINDINGS_JSON");
	expect(system.indexOf("END_WITH_FINDINGS_JSON")).toBeLessThan(
		system.indexOf("## Subagent protocol"),
	);
	const reviewer = onlyChild(parent.sessionId);
	expect(toolResults(parent)).toEqual([
		"REVIEW_1\n\nFILED round 1 of 2",
		"REVIEW_2\n\nFILED round 2 of 2",
		'Refused: "reviewer" has run 2 times in this review loop, the limit the user\'s Review fix rounds setting allows. Report the remaining findings to the user; do not retry.',
	]);
	expect(reports).toHaveLength(2);
	expect(reports[0]).toMatchObject({
		spawnerSessionId: parent.sessionId,
		topLevel: true,
		childSessionId: reviewer.sessionId,
		roleName: "reviewer",
		status: "completed",
		finalText: "REVIEW_1",
		loop: { round: 1, rounds: 2 },
	});
	expect(reports[0]?.startedBy).toBeUndefined();
	expect(reports[1]?.loop.id).toBe(reports[0]?.loop.id ?? "");
	expect(reports[1]?.loop.costs).toHaveLength(2);
	const [first, second] = agentDetails(parent);
	expect(first).toMatchObject({ reviewLoop: { id: reports[0]?.loop.id, round: 1, rounds: 2 } });
	expect(second).toMatchObject({ reviewLoop: { round: 2, rounds: 2 } });

	anthropicFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "reviewer", task: "New diff." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	openaiFaux.setResponses([reply("REVIEW_NEW")]);
	await parent.prompt("Review the next change.");
	expect(toolResults(parent).at(-1)).toBe("REVIEW_NEW\n\nFILED round 1 of 2");
	expect(reports[2]?.loop.id).not.toBe(reports[0]?.loop.id);
});

test("without a findings contract the reviewer keeps its prose report: no instruction, no note, no loop", async () => {
	const parent = await parentSession();
	let system = "";
	anthropicFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	openaiFaux.setResponses([
		(context) => {
			system = systemText(context);
			return fauxAssistantMessage("PLAIN_REVIEW");
		},
	]);
	await parent.prompt("Review it.");
	expect(system).toContain("You are a reviewer");
	expect(system).not.toContain("Findings for the host");
	expect(toolResults(parent)).toEqual(["PLAIN_REVIEW"]);
	expect(agentDetails(parent)[0]).not.toHaveProperty("reviewLoop");
});

test("a user's reviewer reports to its chat with the note; a pull of it reads the same note", async () => {
	const { contract, reports } = findingsContract(3);
	const owner = createSubagents({
		service,
		ceiling: () => ceiling,
		readOnlyBashGuard: true,
		findingsContract: () => contract,
	});
	owners.push(owner);
	const parent = await parentSession({}, owner.extension);
	let woke = false;
	const chat: FauxResponseFactory[] = [
		() => {
			woke = true;
			return fauxAssistantMessage(
				fauxToolCall("get_subagent_result", { session_id: onlyChild(parent.sessionId).sessionId }),
			);
		},
		() => fauxAssistantMessage("TRIAGED"),
	];
	openaiFaux.setResponses([reply("USER_REVIEW")]);
	anthropicFaux.setResponses(chat);
	const { childSessionId } = await owner.startForUser({ agent: "reviewer", task: "Review it." });
	await waitFor(() => woke && !parent.isStreaming && completions(parent).length === 1);
	const [completion] = completions(parent);
	expect(completion?.details).toMatchObject({
		childSessionId,
		startedBy: "user",
		delivery: "wake",
		reviewLoop: { round: 1, rounds: 3 },
	});
	expect(JSON.stringify(completion?.content)).toContain("USER_REVIEW\\n\\nFILED round 1 of 3");
	expect(reports[0]).toMatchObject({ startedBy: "user", topLevel: true });
	expect(toolResults(parent)[0]).toBe("USER_REVIEW\n\nFILED round 1 of 3");
});

test("a nested reviewer reports to the worker that spawned it, marked as not top-level", async () => {
	const { contract, reports } = findingsContract(3);
	childFindings = contract;
	const parent = await parentSession({ findingsContract: () => contract });
	anthropicFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", {
				subagent_type: "worker",
				task: "Change it and have it reviewed.",
				spawn_agents: ["reviewer"],
			}),
		),
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review." })),
		fauxAssistantMessage("WORKER_DONE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	openaiFaux.setResponses([reply("NESTED_REVIEW")]);
	await parent.prompt("Delegate the change.");
	const worker = onlyChild(parent.sessionId);
	expect(reports).toHaveLength(1);
	expect(reports[0]).toMatchObject({ topLevel: false, spawnerSessionId: worker.sessionId });
	expect(childResults(worker.record.sessionFile)[0]).toBe("NESTED_REVIEW\n\nFILED round 1 of 3");
});
