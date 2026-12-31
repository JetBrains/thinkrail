import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import {
	isPlanDecisionMessage,
	isSubagentCompletionMessage,
	isSubagentUserRunMessage,
	type SubagentPlan,
	type TranscriptMessage,
} from "@thinkrail/contracts";
import {
	createSession,
	disposeAllSessions,
	getSessionState,
	promptSession,
	respondToTool,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
	settleSessionsForShutdown,
} from "./agentSessionManager";
import { getSessionResources } from "./chatResources";
import { PLAN_DIR, type SubagentIsolation, setSubagentIsolation } from "./delegation";
import { configurePiRuntime } from "./piRuntime";
import { admissionContextFor } from "./skillAdmission";
import { decidePlan } from "./subagentPlans";
import { startUserSubagent } from "./userSubagent";

const modelOf = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
});
const models = [modelOf("plans-a"), modelOf("plans-b")];
const faux = createFauxCore({ provider: "plans", api: "plans", models, tokensPerSecond: 10000 });
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = mkdtempSync(join(tmpdir(), "server-subagent-plans-"));
const managers = new Map<string, SessionManager>();
let sequence = 0;

beforeAll(async () => {
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_OFFLINE = "1";
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("plans", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: models.map((model) => ({ ...model, api: faux.api })),
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((cwd) => {
		const manager = SessionManager.inMemory(cwd);
		managers.set(manager.getSessionId(), manager);
		return manager;
	});
	setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
});

afterAll(async () => {
	setSkillAdmissionResolver(() => admissionContextFor(undefined));
	await settleSessionsForShutdown();
	disposeAllSessions();
	configurePiRuntime(null);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	if (saved.agent === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = saved.agent;
	if (saved.data === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = saved.data;
	if (saved.offline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = saved.offline;
	rmSync(root, { recursive: true, force: true });
});

type Step = Parameters<typeof faux.setResponses>[0][number];
type Role = "chat" | "planner" | "worker";

function script(roles: Partial<Record<Role, Step[]>>): void {
	const route: FauxResponseFactory = (context, options, state, requestModel) => {
		const prompt = JSON.stringify(
			context.messages.flatMap((message) =>
				message.role === "system" ? [message.content, message.sections] : [],
			),
		);
		const role: Role = prompt.includes("You are a worker")
			? "worker"
			: prompt.includes("You are a planner")
				? "planner"
				: "chat";
		const next = roles[role]?.shift();
		if (!next) throw new Error(`no scripted response left for the ${role}`);
		return typeof next === "function" ? next(context, options, state, requestModel) : next;
	};
	faux.setResponses(Array.from({ length: 20 }, () => route));
}

async function waitFor(read: () => boolean, timeoutMs = 5000): Promise<void> {
	const until = Date.now() + timeoutMs;
	while (!read()) {
		if (Date.now() > until) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

function messagesOf(sessionId: string): TranscriptMessage[] {
	const manager = managers.get(sessionId);
	if (!manager) throw new Error(`no manager for ${sessionId}`);
	return manager.buildSessionContext().messages as TranscriptMessage[];
}

const contextText = (context: Parameters<FauxResponseFactory>[0]) =>
	JSON.stringify(context.messages);

async function plannedChat(): Promise<{
	workspaceId: string;
	cwd: string;
	sessionId: string;
	childSessionId: string;
	plan: SubagentPlan;
}> {
	const workspaceId = `plans-${++sequence}`;
	const cwd = mkdtempSync(join(root, "cwd-"));
	const { sessionId } = await createSession({ workspaceId, cwd });
	script({
		planner: [
			fauxAssistantMessage(fauxToolCall("write_plan", { content: "# Plan\n\n1. WRITTEN_STEP" })),
			fauxAssistantMessage("PLAN_READY"),
		],
	});
	const { childSessionId } = await startUserSubagent(
		workspaceId,
		sessionId,
		{ agent: "planner", task: "Plan the feature." },
		cwd,
	);
	await waitFor(() => messagesOf(sessionId).some(isSubagentCompletionMessage));
	const completion = messagesOf(sessionId).find(isSubagentCompletionMessage);
	const plan = completion?.details.plan;
	if (!plan) throw new Error("the completion carries no plan");
	return { workspaceId, cwd, sessionId, childSessionId, plan };
}

const decisions = (sessionId: string) => messagesOf(sessionId).filter(isPlanDecisionMessage);

test("a user's plan waits for the user; Implement here sends the plan as it is now, once", async () => {
	const p = await plannedChat();
	expect(p.plan.path).toBe(join(p.cwd, PLAN_DIR, `${p.childSessionId}.md`));
	expect(messagesOf(p.sessionId).find(isSubagentCompletionMessage)?.details).toMatchObject({
		startedBy: "user",
		delivery: "appended",
	});
	writeFileSync(p.plan.path, "# Plan\n\n1. EDITED_STEP\n");
	let chatSaw = "";
	script({
		chat: [
			(context) => {
				chatSaw = contextText(context);
				return fauxAssistantMessage("IMPLEMENTING");
			},
		],
	});
	const decided = await decidePlan(
		p.workspaceId,
		p.sessionId,
		{ childSessionId: p.childSessionId, planPath: p.plan.path, decision: "here" },
		p.cwd,
	);
	expect(decided).toEqual({
		childSessionId: p.childSessionId,
		planPath: p.plan.path,
		writtenAt: p.plan.writtenAt,
		decision: "here",
	});
	await waitFor(() => chatSaw !== "");
	expect(chatSaw).toContain("EDITED_STEP");
	expect(chatSaw).not.toContain("WRITTEN_STEP");
	expect(chatSaw).toContain("todo_write");
	expect(decisions(p.sessionId)).toMatchObject([{ display: true, details: decided }]);
	await expect(
		decidePlan(
			p.workspaceId,
			p.sessionId,
			{ childSessionId: p.childSessionId, planPath: p.plan.path, decision: "aside" },
			p.cwd,
		),
	).rejects.toMatchObject({ code: "PLAN_DECIDED" });
});

test("With worker starts the worker as the user's run with the plan inline; the decision does not wake the chat", async () => {
	const p = await plannedChat();
	let workerTask = "";
	let chatTurns = 0;
	const release = Promise.withResolvers<void>();
	script({
		worker: [
			async (context) => {
				workerTask = contextText(context);
				await release.promise;
				return fauxAssistantMessage("WORKER_DONE");
			},
		],
		chat: [
			() => {
				chatTurns++;
				return fauxAssistantMessage("SAW_WORKER_REPORT");
			},
		],
	});
	const decided = await decidePlan(
		p.workspaceId,
		p.sessionId,
		{
			childSessionId: p.childSessionId,
			planPath: p.plan.path,
			decision: "worker",
			model: "plans/plans-b",
		},
		p.cwd,
	);
	const { workerSessionId } = decided;
	expect(decided).toMatchObject({ decision: "worker", model: "plans/plans-b" });
	if (!workerSessionId) throw new Error("no worker started");
	await waitFor(() => workerTask !== "");
	expect(workerTask).toContain("Implement this approved plan.");
	expect(workerTask).toContain("WRITTEN_STEP");
	const resources = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
	expect(resources.subagents.find((run) => run.childSessionId === workerSessionId)).toMatchObject({
		roleName: "worker",
		startedBy: "user",
		model: "plans/plans-b",
	});
	expect(messagesOf(p.sessionId).filter(isSubagentUserRunMessage)).toHaveLength(2);
	expect(decisions(p.sessionId)).toMatchObject([{ details: decided }]);
	expect(chatTurns).toBe(0);
	release.resolve();
	await waitFor(() => chatTurns === 1);
});

test("Set aside records the decision without a turn; an unknown plan or a deleted file is not found", async () => {
	const p = await plannedChat();
	await expect(
		decidePlan(
			p.workspaceId,
			p.sessionId,
			{ childSessionId: p.childSessionId, planPath: join(p.cwd, "README.md"), decision: "here" },
			p.cwd,
		),
	).rejects.toMatchObject({ code: "PLAN_NOT_FOUND" });
	const aside = await decidePlan(
		p.workspaceId,
		p.sessionId,
		{ childSessionId: p.childSessionId, planPath: p.plan.path, decision: "aside" },
		p.cwd,
	);
	expect(decisions(p.sessionId)).toMatchObject([{ details: aside }]);
	expect(messagesOf(p.sessionId).filter((message) => message.role === "assistant")).toHaveLength(0);

	const gone = await plannedChat();
	rmSync(gone.plan.path);
	await expect(
		decidePlan(
			gone.workspaceId,
			gone.sessionId,
			{ childSessionId: gone.childSessionId, planPath: gone.plan.path, decision: "aside" },
			gone.cwd,
		),
	).rejects.toMatchObject({ code: "PLAN_NOT_FOUND" });
	script({ chat: [fauxAssistantMessage("OK")] });
	await promptSession(gone.sessionId, "Carry on.");
	expect(decisions(gone.sessionId)).toHaveLength(0);
});

const QUESTION = {
	questions: [
		{
			question: "Keep going?",
			header: "Go on",
			options: [
				{ label: "Yes", description: "Keep going" },
				{ label: "No", description: "Stop here" },
			],
		},
	],
};
const ANSWER = {
	cancelled: false,
	answers: [{ questionIndex: 0, question: "Keep going?", kind: "option", answer: "Yes" }],
};

async function askUser(sessionId: string): Promise<void> {
	const prompting = promptSession(sessionId, "Ask me first.");
	prompting.catch(() => {});
	await waitFor(() => getSessionState(sessionId).needsInput !== null);
}

test("With worker while the chat waits on its question refuses before any worker starts, and the plan stays open", async () => {
	const p = await plannedChat();
	const toolCallId = "plan-question-before";
	script({
		chat: [
			fauxAssistantMessage(fauxToolCall("ask_user_question", QUESTION, { id: toolCallId })),
			fauxAssistantMessage("ANSWERED"),
		],
		worker: [fauxAssistantMessage("WORKER_DONE")],
	});
	await askUser(p.sessionId);
	const request = {
		childSessionId: p.childSessionId,
		planPath: p.plan.path,
		decision: "worker" as const,
	};
	await expect(decidePlan(p.workspaceId, p.sessionId, request, p.cwd)).rejects.toThrow(
		"Answer the chat's open question first",
	);
	const workers = async () =>
		(await getSessionResources(p.workspaceId, p.sessionId, p.cwd)).subagents.filter(
			(run) => run.roleName === "worker",
		);
	expect(await workers()).toHaveLength(0);
	expect(messagesOf(p.sessionId).filter(isSubagentUserRunMessage)).toHaveLength(1);
	await respondToTool(p.sessionId, toolCallId, ANSWER);
	await waitFor(() => getSessionState(p.sessionId).needsInput === null);
	const decided = await decidePlan(p.workspaceId, p.sessionId, request, p.cwd);
	expect(decided.workerSessionId).toBeDefined();
	expect(await workers()).toHaveLength(1);
	await waitFor(() => decisions(p.sessionId).length === 1);
	expect(decisions(p.sessionId)[0]?.details).toEqual(decided);
});

test("a question the chat opens while the worktree is prepared delays the decision's notice, never the handoff", async () => {
	const prepared = Promise.withResolvers<void>();
	const preparing = Promise.withResolvers<void>();
	const isolation: SubagentIsolation = {
		prepare: async () => {
			preparing.resolve();
			await prepared.promise;
			return {
				cwd: mkdtempSync(join(root, "isolated-")),
				bind: () => {},
				settle: async () => undefined,
				abandon: async () => {},
			};
		},
		agentMayApply: () => false,
		applyForAgent: async () => "",
		batchRefusal: () => undefined,
		openBatch: () => {
			throw new Error("no batches here");
		},
		summaries: () => new Map(),
	};
	setSubagentIsolation(isolation);
	try {
		const p = await plannedChat();
		const toolCallId = "plan-question-during";
		script({
			chat: [
				fauxAssistantMessage(fauxToolCall("ask_user_question", QUESTION, { id: toolCallId })),
				fauxAssistantMessage("ANSWERED"),
				fauxAssistantMessage("SAW_WORKER_REPORT"),
			],
			worker: [fauxAssistantMessage("WORKER_DONE")],
		});
		const request = {
			childSessionId: p.childSessionId,
			planPath: p.plan.path,
			decision: "isolated" as const,
		};
		const deciding = decidePlan(p.workspaceId, p.sessionId, request, p.cwd);
		deciding.catch(() => {});
		await preparing.promise;
		await askUser(p.sessionId);
		prepared.resolve();
		const decided = await deciding;
		expect(decided).toMatchObject({ decision: "isolated" });
		expect(decided.workerSessionId).toBeDefined();
		expect(decisions(p.sessionId)).toHaveLength(0);
		await expect(
			decidePlan(p.workspaceId, p.sessionId, { ...request, decision: "aside" }, p.cwd),
		).rejects.toMatchObject({ code: "PLAN_DECIDED" });
		await respondToTool(p.sessionId, toolCallId, ANSWER);
		await waitFor(() => decisions(p.sessionId).length === 1);
		expect(decisions(p.sessionId)[0]?.details).toEqual(decided);
	} finally {
		setSubagentIsolation(null);
	}
});
