import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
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
	createSession,
	disposeAllSessions,
	getSessionState,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
	settleSessionsForShutdown,
} from "./agentSessionManager";
import { getSessionResources } from "./chatResources";
import { setDisabledExtensionsResolver } from "./extensions";
import { configurePiRuntime } from "./piRuntime";
import { admissionContextFor } from "./skillAdmission";
import { readUserReply, respondToSubagentQuestion } from "./subagentQuestions";
import { startUserSubagent } from "./userSubagent";
import { pendingExtUiDialog, resolveExtUi } from "./webUiContext";

const model = {
	id: "subq",
	name: "subq",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({
	provider: "subq",
	api: "subq",
	models: [model],
	tokensPerSecond: 10000,
});
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = mkdtempSync(join(tmpdir(), "server-subagent-questions-"));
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
	runtime.registerProvider("subq", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd));
	setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
});

afterAll(async () => {
	setDisabledExtensionsResolver(null);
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

async function chat() {
	const workspaceId = `subq-${++sequence}`;
	const cwd = mkdtempSync(join(root, "cwd-"));
	const { sessionId } = await createSession({ workspaceId, cwd });
	return { workspaceId, cwd, sessionId };
}

async function waitFor(read: () => boolean, timeoutMs = 5000): Promise<void> {
	const until = Date.now() + timeoutMs;
	while (!read()) {
		if (Date.now() > until) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

type Step = Parameters<typeof faux.setResponses>[0][number];

function script(roles: { chat?: Step[]; worker?: Step[] }): void {
	const route: FauxResponseFactory = (context, options, state, requestModel) => {
		const prompt = JSON.stringify(
			context.messages.flatMap((message) =>
				message.role === "system" ? [message.content, message.sections] : [],
			),
		);
		const role = prompt.includes("You are a worker") ? "worker" : "chat";
		const next = roles[role]?.shift();
		if (!next) throw new Error(`no scripted response left for the ${role}`);
		return typeof next === "function" ? next(context, options, state, requestModel) : next;
	};
	faux.setResponses(Array.from({ length: 20 }, () => route));
}

function lastToolResult(context: Parameters<FauxResponseFactory>[0]): string {
	const result = context.messages.findLast((message) => message.role === "toolResult");
	return result?.role === "toolResult"
		? result.content.map((block) => (block.type === "text" ? block.text : "")).join("")
		: "";
}

test("a user-routed question is the chat's needs-input with the card's args, and the card's answer reaches the child", async () => {
	const p = await chat();
	let workerRead = "";
	script({
		worker: [
			fauxAssistantMessage(
				fauxToolCall("ask_user", {
					question: "Which database?",
					options: ["Postgres", "SQLite"],
					context: "Both fit the load.",
				}),
			),
			(context) => {
				workerRead = lastToolResult(context);
				return fauxAssistantMessage("WORKER_DONE");
			},
		],
		chat: [fauxAssistantMessage("CHAT_SAW_REPORT")],
	});
	const { childSessionId } = await startUserSubagent(
		p.workspaceId,
		p.sessionId,
		{ agent: "worker", task: "Set up storage." },
		p.cwd,
	);
	await waitFor(() => getSessionState(p.sessionId).needsInput?.kind === "subagent-question");
	const input = getSessionState(p.sessionId).needsInput;
	if (input?.kind !== "subagent-question") throw new Error("no question");
	expect(input).toMatchObject({
		interactionId: `subq:${input.questionId}`,
		childSessionId,
		path: ["worker"],
		question: "Which database?",
		options: ["Postgres", "SQLite"],
		toolName: "ask_user_question",
		args: {
			questions: [
				{
					question: "Which database?",
					header: "worker",
					preview: "Both fit the load.",
					options: [
						{ label: "Postgres", description: "" },
						{ label: "SQLite", description: "" },
					],
					multiSelect: false,
				},
			],
		},
	});
	const live = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
	expect(live.subagents[0]?.questions).toMatchObject([
		{ questionId: input.questionId, route: "user", state: "open", path: ["worker"] },
	]);
	await expect(
		respondToSubagentQuestion(p.workspaceId, "0198d5d0-0000-7000-8000-000000000000", p.cwd, {
			questionId: input.questionId,
			response: "x",
		}),
	).rejects.toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
	await respondToSubagentQuestion(p.workspaceId, p.sessionId, p.cwd, {
		questionId: input.questionId,
		response: {
			answers: [
				{ questionIndex: 0, question: "Which database?", kind: "option", answer: "Postgres" },
			],
			cancelled: false,
		},
	});
	await waitFor(() => workerRead !== "");
	expect(workerRead).toBe("The user answered: Postgres");
	await expect(
		respondToSubagentQuestion(p.workspaceId, p.sessionId, p.cwd, {
			questionId: input.questionId,
			response: "SQLite",
		}),
	).rejects.toMatchObject({ code: "QUESTION_CLOSED" });
	await waitFor(() => getSessionState(p.sessionId).needsInput === null);
	const after = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
	expect(after.subagents[0]?.questions?.[0]).toMatchObject({
		state: "answered",
		answeredBy: "user",
		answer: "Postgres",
	});
});

test("long options keep one distinct card label each, and the picked label answers with the whole option", async () => {
	const p = await chat();
	const dir = "packages/server/src/agent/questions/fixtures/long/directory/";
	const first = `${dir}first-candidate.ts`;
	const second = `${dir}second-candidate.ts`;
	let workerRead = "";
	script({
		worker: [
			fauxAssistantMessage(
				fauxToolCall("ask_user", { question: "Which file?", options: [first, second, first] }),
			),
			(context) => {
				workerRead = lastToolResult(context);
				return fauxAssistantMessage("WORKER_DONE");
			},
		],
		chat: [fauxAssistantMessage("CHAT_SAW_REPORT")],
	});
	await startUserSubagent(p.workspaceId, p.sessionId, { agent: "worker", task: "Pick." }, p.cwd);
	await waitFor(() => getSessionState(p.sessionId).needsInput?.kind === "subagent-question");
	const input = getSessionState(p.sessionId).needsInput;
	if (input?.kind !== "subagent-question") throw new Error("no question");
	const card = input.args as { questions: { options: { label: string }[] }[] };
	const labels = card.questions[0]?.options.map((option) => option.label) ?? [];
	expect(labels).toHaveLength(2);
	expect(new Set(labels).size).toBe(2);
	for (const label of labels) expect(label.length).toBeLessThanOrEqual(60);
	await respondToSubagentQuestion(p.workspaceId, p.sessionId, p.cwd, {
		questionId: input.questionId,
		response: {
			answers: [{ questionIndex: 0, question: "Which file?", kind: "option", answer: labels[1] }],
			cancelled: false,
		},
	});
	await waitFor(() => workerRead !== "");
	expect(workerRead).toBe(`The user answered: ${second}`);
});

test("with the ask-user-question extension off the question asks through the chat's extension prompt", async () => {
	setDisabledExtensionsResolver(() => new Set(["ask-user-question"]));
	try {
		const p = await chat();
		let workerRead = "";
		script({
			worker: [
				fauxAssistantMessage(
					fauxToolCall("ask_user", { question: "Ship it?", options: ["Yes", "No"] }),
				),
				(context) => {
					workerRead = lastToolResult(context);
					return fauxAssistantMessage("WORKER_DONE");
				},
			],
			chat: [fauxAssistantMessage("CHAT_SAW_REPORT")],
		});
		await startUserSubagent(p.workspaceId, p.sessionId, { agent: "worker", task: "Ship." }, p.cwd);
		await waitFor(() => pendingExtUiDialog(p.sessionId) !== null);
		const dialog = pendingExtUiDialog(p.sessionId);
		expect(dialog).toMatchObject({ kind: "select", options: ["Yes", "No"] });
		expect(dialog?.title).toContain("worker asks:");
		expect(getSessionState(p.sessionId).needsInput?.kind).toBe("dialog");
		resolveExtUi({ id: dialog?.id ?? "", value: "Yes" });
		await waitFor(() => workerRead !== "");
		expect(workerRead).toBe("The user answered: Yes");
	} finally {
		setDisabledExtensionsResolver(null);
	}
});

test("readUserReply takes a plain answer, a card answer with notes, a multi-select, and a skip as a decline", () => {
	expect(readUserReply("  Blue ")).toEqual({ answer: "Blue" });
	expect(readUserReply("   ")).toBeUndefined();
	expect(
		readUserReply({
			answers: [{ kind: "custom", answer: "Teal", notes: "brand colour" }],
			cancelled: false,
		}),
	).toEqual({ answer: "Teal (brand colour)" });
	expect(
		readUserReply({
			answers: [{ kind: "multi", selected: ["A", "B"], answer: null }],
			cancelled: false,
		}),
	).toEqual({ answer: "A, B" });
	const long = ["a", "b"].map((end) => `${"x".repeat(70)}${end}`);
	const [first, second] = [`${"x".repeat(59)}…`, `${"x".repeat(55)}… (2)`];
	expect(
		readUserReply(
			{ answers: [{ kind: "multi", selected: [second, first], answer: first }], cancelled: false },
			long,
		),
	).toEqual({ answer: `${long[1]}, ${long[0]}, ${first}` });
	expect(readUserReply({ answers: [], cancelled: true })).toEqual({ decline: true });
	expect(readUserReply(null)).toEqual({ decline: true });
	expect(readUserReply({ nope: true })).toBeUndefined();
});
