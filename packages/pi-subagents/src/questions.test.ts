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
	createSubagents,
	createSubagentsExtension,
	NO_ANSWER_TEXT,
	questionBookFor,
	SUBAGENT_COMPLETION_MESSAGE,
	SUBAGENT_QUESTION_MESSAGE,
	type SubagentQuestion,
	SubagentQuestionError,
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

const parentFaux = fauxCore("askp");
const askerFaux = fauxCore("askc");
const leadFaux = fauxCore("askl");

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
let userAsked: SubagentQuestion[] = [];
let channelOpen = true;

const CEILING: Ceiling = { access: "edit", depth: 2, backgroundCommands: false };

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = tmpDir("pi-subagents-questions-agentdir-");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	mkdirSync(join(agentDir, "agents"), { recursive: true });
	const agent = (name: string, body: string) =>
		writeFileSync(join(agentDir, "agents", `${name}.md`), `---\n${body}\n---\n\nWork.\n`);
	agent("asker", "name: asker\ndescription: Asks its parent\nmodel: askc\ntools: ls\nask: parent");
	agent("quiet", "name: quiet\ndescription: Never asks\nmodel: askc\ntools: ls\nask: none");
	agent(
		"timed",
		"name: timed\ndescription: Asks within a time limit\nmodel: askc\ntools: ls\nask: parent\nmax_minutes: 1",
	);
	agent(
		"lead",
		"name: lead\ndescription: Nested lead\nmodel: askl\ntools: ls\naccess: edit\nask: parent\nspawn_depth: 1\nspawn_agents: asker",
	);
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	for (const core of [parentFaux, askerFaux, leadFaux])
		runtime.registerProvider(core.provider, {
			api: core.api,
			baseUrl: "http://faux.local",
			apiKey: "faux",
			streamSimple: core.streamSimple,
			models: core.models,
		});
	cwd = tmpDir("pi-subagents-questions-cwd-");
	const created = createDelegationService({
		resolveParent: (id) => {
			const live = liveParents.get(id);
			return live ? { cwd, model: live.model, thinkingLevel: live.thinkingLevel } : undefined;
		},
		delegationRoot: tmpDir("pi-subagents-questions-root-"),
		scope: "ws-questions",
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
	questionBookFor(service).setUserChannel({
		ask: (question) => {
			if (!channelOpen) return false;
			userAsked.push(question);
			return true;
		},
	});
});

beforeEach(() => {
	ceiling = CEILING;
	outcomes.clear();
	userAsked = [];
	channelOpen = true;
	for (const core of [parentFaux, askerFaux, leadFaux]) core.setResponses([]);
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

async function parentSession(
	factory = createSubagentsExtension({ service, ceiling: () => ceiling }),
): Promise<AgentSession> {
	const settingsManager = SettingsManager.inMemory({});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		extensionFactories: [factory],
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const model = runtime.getModel("askp", "askp");
	if (!model) throw new Error("askp not registered");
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

function textOf(context: Parameters<FauxResponseFactory>[0]): string {
	return JSON.stringify(context.messages);
}

function questionId(context: Parameters<FauxResponseFactory>[0]): string {
	const id = [...textOf(context).matchAll(/question_id (q_[0-9a-f-]+)/g)].at(-1)?.[1];
	if (!id) throw new Error("no question id in context");
	return id;
}

function lastToolResult(context: Parameters<FauxResponseFactory>[0]): string {
	const result = context.messages.findLast((message) => message.role === "toolResult");
	return result?.role === "toolResult"
		? result.content.map((block) => (block.type === "text" ? block.text : "")).join("")
		: "";
}

function assistantTexts(session: AgentSession): string[] {
	return session.messages.flatMap((message) =>
		message.role === "assistant"
			? message.content.flatMap((block) => (block.type === "text" ? [block.text] : []))
			: [],
	);
}

async function quiet(session: AgentSession): Promise<void> {
	await waitFor(
		() =>
			!session.isStreaming &&
			service
				.childrenOf(session.sessionId)
				.every(
					(child) => child.snapshot?.status !== "running" && child.snapshot?.status !== "queued",
				),
		15_000,
	);
	await Bun.sleep(30);
	await waitFor(() => !session.isStreaming);
}

function onlyChild(parentSessionId: string) {
	const child = service.childrenOf(parentSessionId)[0];
	if (!child) throw new Error("expected a child");
	return child;
}

function customMessages(session: AgentSession, customType: string) {
	return session.messages.filter(
		(message) => message.role === "custom" && message.customType === customType,
	);
}

const askCall = (args: Record<string, unknown>) =>
	fauxAssistantMessage(fauxToolCall("ask_parent", { question: "Which database?", ...args }));

test("a background child's question wakes its idle parent, whose answer reaches the child at once", async () => {
	const parent = await parentSession();
	const parentSettled = gate();
	let childRead = "";
	parentFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "asker", task: "Pick.", run_in_background: true }),
		),
		async () => {
			parentSettled.open();
			return fauxAssistantMessage("PARENT_IDLE");
		},
		(context) =>
			fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), answer: "Postgres" }),
			),
		fauxAssistantMessage("PARENT_ANSWERED"),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	askerFaux.setResponses([
		async () => {
			await parentSettled.opened;
			await Bun.sleep(20);
			return askCall({ options: ["Postgres", "SQLite"], context: "Both fit." });
		},
		(context) => {
			childRead = lastToolResult(context);
			return fauxAssistantMessage("CHILD_DONE");
		},
	]);
	await parent.prompt("Go.");
	const child = onlyChild(parent.sessionId);
	await waitFor(() => outcomes.has(child.sessionId));
	expect(childRead).toBe("Your parent answered: Postgres");
	const [question] = questionBookFor(service).questionsOf(child.sessionId);
	expect(question).toMatchObject({
		state: "answered",
		answeredBy: "parent",
		answer: "Postgres",
		path: ["asker"],
		options: ["Postgres", "SQLite"],
	});
	const delivered = customMessages(parent, SUBAGENT_QUESTION_MESSAGE);
	expect(delivered).toHaveLength(1);
	expect(JSON.stringify(delivered[0])).toContain('"delivery":"wake"');
	await waitFor(() => assistantTexts(parent).includes("PARENT_SAW_REPORT"));
	expect(customMessages(parent, SUBAGENT_COMPLETION_MESSAGE)).toHaveLength(1);
	await quiet(parent);
});

test("a foreground child that asks yields its Agent call and finishes in the background", async () => {
	const parent = await parentSession();
	let yielded = "";
	let childRead = "";
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "asker", task: "Pick." })),
		(context) => {
			yielded = lastToolResult(context);
			return fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), answer: "SQLite" }),
			);
		},
		fauxAssistantMessage("PARENT_ANSWERED"),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	askerFaux.setResponses([
		askCall({}),
		(context) => {
			childRead = lastToolResult(context);
			return fauxAssistantMessage("CHILD_DONE");
		},
	]);
	await parent.prompt("Go.");
	const child = onlyChild(parent.sessionId);
	expect(yielded).toContain("stopped to ask you a question");
	expect(yielded).toContain("Which database?");
	await waitFor(() => outcomes.has(child.sessionId));
	expect(childRead).toBe("Your parent answered: SQLite");
	expect(customMessages(parent, SUBAGENT_QUESTION_MESSAGE)).toHaveLength(0);
	await waitFor(() => assistantTexts(parent).includes("PARENT_SAW_REPORT"));
	await quiet(parent);
});

test("a parent Stop after a yield keeps the yielded child; its question goes to the user", async () => {
	const parent = await parentSession();
	const parentStuck = gate();
	let childRead = "";
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "asker", task: "Pick." })),
		(_context, options) =>
			new Promise((resolve) => {
				parentStuck.open();
				options?.signal?.addEventListener(
					"abort",
					() => resolve(fauxAssistantMessage("", { stopReason: "aborted" })),
					{ once: true },
				);
			}),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	askerFaux.setResponses([
		askCall({}),
		(context) => {
			childRead = lastToolResult(context);
			return fauxAssistantMessage("CHILD_DONE");
		},
	]);
	const prompt = parent.prompt("Go.");
	await parentStuck.opened;
	const child = onlyChild(parent.sessionId);
	await parent.abort();
	await prompt;
	await waitFor(() => userAsked.length === 1);
	expect(child.snapshot?.status).toBe("running");
	const [question] = userAsked;
	if (!question) throw new Error("no question");
	expect(questionBookFor(service).get(question.id)).toMatchObject({ route: "user", state: "open" });
	questionBookFor(service).respond(question.id, { answer: "Redis" });
	await waitFor(() => outcomes.has(child.sessionId));
	expect(outcomes.get(child.sessionId)?.status).toBe("completed");
	expect(childRead).toBe("The user answered: Redis");
	await quiet(parent);
});

test("an approval question cannot be answered by the parent; forwarded, the user grants it", async () => {
	const parent = await parentSession();
	const results: string[] = [];
	let childRead = "";
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "asker", task: "Deploy." })),
		(context) =>
			fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), answer: "Yes" }),
			),
		(context) => {
			results.push(lastToolResult(context));
			return fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), forward: true }),
			);
		},
		(context) => {
			results.push(lastToolResult(context));
			return fauxAssistantMessage("PARENT_FORWARDED");
		},
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	askerFaux.setResponses([
		askCall({ question: "May I deploy to production?", approval: true }),
		(context) => {
			childRead = lastToolResult(context);
			return fauxAssistantMessage("CHILD_DONE");
		},
	]);
	await parent.prompt("Go.");
	expect(results[0]).toContain("Refused: this question asks for the user's approval");
	expect(results[1]).toContain("Forwarded to the user");
	await waitFor(() => userAsked.length === 1);
	const child = onlyChild(parent.sessionId);
	const [question] = userAsked;
	if (!question) throw new Error("no question");
	expect(question).toMatchObject({ approval: true, route: "user", path: ["asker"] });
	questionBookFor(service).respond(question.id, { answer: "Approved" });
	await waitFor(() => outcomes.has(child.sessionId));
	expect(childRead).toBe("The user answered: Approved");
	await quiet(parent);
});

test("a parent that settles without answering forwards the question; with no route the child proceeds", async () => {
	const parent = await parentSession();
	let firstRead = "";
	let secondRead = "";
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "asker", task: "Pick." })),
		fauxAssistantMessage("PARENT_IGNORES"),
		fauxAssistantMessage("PARENT_IGNORES_AGAIN"),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	askerFaux.setResponses([
		askCall({}),
		(context) => {
			firstRead = lastToolResult(context);
			return askCall({ question: "And the cache?" });
		},
		(context) => {
			secondRead = lastToolResult(context);
			return fauxAssistantMessage("CHILD_DONE");
		},
	]);
	await parent.prompt("Go.");
	await waitFor(() => userAsked.length === 1);
	const child = onlyChild(parent.sessionId);
	channelOpen = false;
	const [question] = userAsked;
	if (!question) throw new Error("no question");
	questionBookFor(service).respond(question.id, { decline: true });
	await waitFor(() => outcomes.has(child.sessionId));
	expect(firstRead).toContain("The user declined to answer");
	expect(secondRead).toBe(NO_ANSWER_TEXT);
	await quiet(parent);
});

test("a user override steers a running child, or tells the parent when the child has finished", async () => {
	const parent = await parentSession();
	const answered = gate();
	const release = gate();
	let steered = false;
	parentFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "asker", task: "Pick.", run_in_background: true }),
		),
		fauxAssistantMessage("PARENT_IDLE"),
		(context) =>
			fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), answer: "MySQL" }),
			),
		fauxAssistantMessage("PARENT_ANSWERED"),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	askerFaux.setResponses([
		async () => {
			await Bun.sleep(30);
			return askCall({});
		},
		async () => {
			answered.open();
			await release.opened;
			return fauxAssistantMessage(fauxToolCall("ls", {}));
		},
		(context) => {
			steered = textOf(context).includes("The user overrides your parent's answer");
			return fauxAssistantMessage("CHILD_DONE");
		},
	]);
	await parent.prompt("Go.");
	await answered.opened;
	const child = onlyChild(parent.sessionId);
	const book = questionBookFor(service);
	const [question] = book.questionsOf(child.sessionId);
	if (!question) throw new Error("no question");
	book.respond(question.id, { answer: "Postgres" }, { override: true });
	release.open();
	await waitFor(() => outcomes.has(child.sessionId));
	expect(steered).toBe(true);
	expect(book.get(question.id)).toMatchObject({
		answeredBy: "user",
		answer: "Postgres",
		overridden: true,
	});
	expect(() => book.respond(question.id, { answer: "Again" })).toThrow(SubagentQuestionError);
	await waitFor(() => assistantTexts(parent).includes("PARENT_SAW_REPORT"));
	await quiet(parent);

	let parentSawOverride = false;
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "asker", task: "Again." })),
		(context) =>
			fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), answer: "MySQL" }),
			),
		fauxAssistantMessage("PARENT_ANSWERED"),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
		(context) => {
			parentSawOverride = textOf(context).includes("The user overrode your answer");
			return fauxAssistantMessage("PARENT_WILL_RESUME");
		},
	]);
	askerFaux.setResponses([askCall({}), fauxAssistantMessage("CHILD_DONE")]);
	outcomes.clear();
	await parent.prompt("Again.");
	const second = service.childrenOf(parent.sessionId)[1];
	if (!second) throw new Error("no second child");
	await waitFor(() => outcomes.has(second.sessionId));
	await waitFor(
		() => assistantTexts(parent).filter((text) => text === "PARENT_SAW_REPORT").length === 2,
	);
	await quiet(parent);
	const [finished] = book.questionsOf(second.sessionId);
	if (!finished) throw new Error("no question");
	book.respond(finished.id, { answer: "Postgres" }, { override: true });
	await waitFor(() => parentSawOverride);
	await quiet(parent);
});

test.each(["user", "budget"])(
	"stopping a waiting child (%s) cancels its question",
	async (reason) => {
		const parent = await parentSession();
		parentFaux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("Agent", { subagent_type: "asker", task: "Pick.", run_in_background: true }),
			),
			fauxAssistantMessage("PARENT_IDLE"),
			fauxAssistantMessage("PARENT_WOKEN"),
			fauxAssistantMessage("PARENT_SAW_STOP"),
		]);
		askerFaux.setResponses([askCall({})]);
		await parent.prompt("Go.");
		const child = onlyChild(parent.sessionId);
		const book = questionBookFor(service);
		await waitFor(() => book.questionsOf(child.sessionId).length === 1);
		await waitFor(() => userAsked.length === 1);
		await child.abort(reason);
		await waitFor(() => outcomes.has(child.sessionId));
		expect(book.questionsOf(child.sessionId)[0]?.state).toBe("cancelled");
		expect(() => book.respond(userAsked[0]?.id ?? "", { answer: "late" })).toThrow(
			SubagentQuestionError,
		);
		await quiet(parent);
	},
);

test("a grandchild's question reaches its parent while it joins, and a forward climbs with the path", async () => {
	const parent = await parentSession();
	const leadAtSettle = gate();
	let askerRead = "";
	let parentSawPath = false;
	parentFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "lead", task: "Lead.", run_in_background: true }),
		),
		fauxAssistantMessage("PARENT_IDLE"),
		(context) => {
			parentSawPath = textOf(context).includes("lead › asker");
			return fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), answer: "Blue" }),
			);
		},
		fauxAssistantMessage("PARENT_ANSWERED"),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	leadFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "asker", task: "Ask.", run_in_background: true }),
		),
		async () => {
			leadAtSettle.open();
			return fauxAssistantMessage("LEAD_WAITING");
		},
		(context) =>
			fauxAssistantMessage(
				fauxToolCall("answer_subagent", { question_id: questionId(context), forward: true }),
			),
		fauxAssistantMessage("LEAD_FORWARDED"),
		fauxAssistantMessage("LEAD_DONE"),
	]);
	askerFaux.setResponses([
		async () => {
			await leadAtSettle.opened;
			await Bun.sleep(40);
			return askCall({ question: "Which colour?" });
		},
		(context) => {
			askerRead = lastToolResult(context);
			return fauxAssistantMessage("ASKER_DONE");
		},
	]);
	await parent.prompt("Go.");
	const lead = onlyChild(parent.sessionId);
	await waitFor(() => outcomes.has(lead.sessionId), 15_000);
	const asker = onlyChild(lead.sessionId);
	expect(askerRead).toBe("Your parent answered: Blue");
	expect(questionBookFor(service).questionsOf(asker.sessionId)[0]).toMatchObject({
		path: ["lead", "asker"],
		answeredBy: "parent",
		state: "answered",
	});
	expect(outcomes.get(lead.sessionId)?.finalText).toBe("LEAD_DONE");
	expect(parentSawPath).toBe(true);
	await quiet(parent);
});

test("the question tool is cache-stable and only a child that may ask gets it", async () => {
	const parent = await parentSession();
	const seen: string[] = [];
	const quietTools: string[] = [];
	parentFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "asker", task: "Look." })),
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "quiet", task: "Look." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	const announced = (context: Parameters<FauxResponseFactory>[0]) =>
		context.messages.flatMap((message) =>
			message.role === "system" ? (message.toolsAdded ?? []) : [],
		);
	const toolsOf = (context: Parameters<FauxResponseFactory>[0]) =>
		JSON.stringify(announced(context).filter((tool) => tool.name.startsWith("ask_")));
	askerFaux.setResponses([
		(context) => {
			seen.push(toolsOf(context));
			return fauxAssistantMessage(fauxToolCall("ls", {}));
		},
		(context) => {
			seen.push(toolsOf(context));
			return fauxAssistantMessage("ASKER_DONE");
		},
		(context) => {
			quietTools.push(...announced(context).map((tool) => tool.name));
			return fauxAssistantMessage("QUIET_DONE");
		},
	]);
	await parent.prompt("Go.");
	expect(seen[0]).toContain('"name":"ask_parent"');
	expect(seen[1]).toBe(seen[0]);
	expect(quietTools).toContain("ls");
	expect(quietTools).not.toContain("ask_parent");
	expect(quietTools).not.toContain("ask_user");
	expect(parent.getToolDefinition("answer_subagent")).toBeDefined();
	await quiet(parent);
});

test("a user-started agent whose preset asks its parent asks the user instead", async () => {
	const owner = createSubagents({ service, ceiling: () => ceiling });
	const parent = await parentSession(owner.extension);
	let childRead = "";
	askerFaux.setResponses([
		fauxAssistantMessage(fauxToolCall("ask_user", { question: "Which colour?" })),
		(context) => {
			childRead = lastToolResult(context);
			return fauxAssistantMessage("CHILD_DONE");
		},
	]);
	parentFaux.setResponses([fauxAssistantMessage("PARENT_SAW_REPORT")]);
	const { childSessionId } = await owner.startForUser({ agent: "asker", task: "Pick." });
	await waitFor(() => userAsked.length === 1);
	expect(service.findChild(childSessionId)?.record.info.profile).toMatchObject({ ask: "user" });
	const [question] = userAsked;
	if (!question) throw new Error("no question");
	questionBookFor(service).respond(question.id, { answer: "Green" });
	await waitFor(() => outcomes.has(childSessionId));
	expect(childRead).toBe("The user answered: Green");
	await quiet(parent);
	owner.dispose();
});

test("the time limit stands still while a child waits for its answer", async () => {
	const parent = await parentSession();
	parentFaux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", { subagent_type: "timed", task: "Pick.", run_in_background: true }),
		),
		fauxAssistantMessage("PARENT_IDLE"),
		fauxAssistantMessage("PARENT_WOKEN"),
		fauxAssistantMessage("PARENT_SAW_REPORT"),
	]);
	askerFaux.setResponses([askCall({}), fauxAssistantMessage("CHILD_DONE")]);
	await parent.prompt("Go.");
	const child = onlyChild(parent.sessionId);
	const book = questionBookFor(service);
	await waitFor(() => userAsked.length === 1);
	const changes: boolean[] = [];
	const stop = book.watchWaiting(child.sessionId, (waiting) => changes.push(waiting));
	expect(changes).toEqual([true]);
	const [question] = userAsked;
	if (!question) throw new Error("no question");
	book.respond(question.id, { answer: "ok" });
	expect(changes).toEqual([true, false]);
	stop();
	await waitFor(() => outcomes.has(child.sessionId));
	expect(outcomes.get(child.sessionId)?.status).toBe("completed");
	await quiet(parent);
});
