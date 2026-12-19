import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import {
	isSubagentCompletionMessage,
	isSubagentUserRunMessage,
	type TranscriptMessage,
} from "@thinkrail/contracts";
import {
	createSession,
	disposeAllSessions,
	promptSession,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
	setSubagentsEnabledResolver,
	settleSessionsForShutdown,
} from "./agentSessionManager";
import { getSessionResources } from "./chatResources";
import { configurePiRuntime } from "./piRuntime";
import { admissionContextFor } from "./skillAdmission";
import { startUserSubagent } from "./userSubagent";

const model = {
	id: "user-run",
	name: "user-run",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({
	provider: "user-run",
	api: "user-run",
	models: [model],
	tokensPerSecond: 10000,
});
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = mkdtempSync(join(tmpdir(), "server-user-subagent-"));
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
	runtime.registerProvider("user-run", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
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
	setSubagentsEnabledResolver(null);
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
	const workspaceId = `user-run-${++sequence}`;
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

function gate() {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

type Step = Parameters<typeof faux.setResponses>[0][number];

function script(roles: { chat?: Step[]; scout?: Step[] }): void {
	const route: FauxResponseFactory = (context, options, state, requestModel) => {
		const prompt = JSON.stringify(
			context.messages.flatMap((message) =>
				message.role === "system" ? [message.content, message.sections] : [],
			),
		);
		const role = prompt.includes("You are a scout") ? "scout" : "chat";
		const next = roles[role]?.shift();
		if (!next) throw new Error(`no scripted response left for the ${role}`);
		return typeof next === "function" ? next(context, options, state, requestModel) : next;
	};
	faux.setResponses(Array.from({ length: 20 }, () => route));
}

function messagesOf(sessionId: string): TranscriptMessage[] {
	const manager = managers.get(sessionId);
	if (!manager) throw new Error(`no manager for ${sessionId}`);
	return manager.buildSessionContext().messages as TranscriptMessage[];
}

const contextText = (context: Parameters<FauxResponseFactory>[0]) =>
	JSON.stringify(context.messages);

test("an idle chat: the user's scout starts without a chat turn, shows as by you, and its report wakes the chat", async () => {
	const p = await chat();
	const release = gate();
	let chatTurns = 0;
	let chatSawReport = false;
	script({
		scout: [
			async () => {
				await release.opened;
				return fauxAssistantMessage("SCOUT_REPORT");
			},
		],
		chat: [
			(context) => {
				chatTurns++;
				chatSawReport = contextText(context).includes("SCOUT_REPORT");
				return fauxAssistantMessage("CHAT_ACTED");
			},
		],
	});
	const { childSessionId } = await startUserSubagent(
		p.workspaceId,
		p.sessionId,
		{ agent: "scout", task: "Map the repo." },
		p.cwd,
	);
	const resources = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
	expect(resources.subagents).toMatchObject([
		{ childSessionId, roleName: "scout", task: "Map the repo.", detached: true, startedBy: "user" },
	]);
	expect(messagesOf(p.sessionId).filter(isSubagentUserRunMessage)).toMatchObject([
		{ details: { childSessionId, roleName: "scout", task: "Map the repo." } },
	]);
	expect(chatTurns).toBe(0);
	release.open();
	await waitFor(() => chatSawReport);
	expect(chatTurns).toBe(1);
	expect(messagesOf(p.sessionId).filter(isSubagentCompletionMessage)).toMatchObject([
		{ details: { childSessionId, startedBy: "user", delivery: "wake" } },
	]);
});

test("a working chat: the user's scout runs alongside and its report waits for the chat's turn to end", async () => {
	const p = await chat();
	const firstTurn = gate();
	const requests: string[] = [];
	script({
		scout: [fauxAssistantMessage("SCOUT_REPORT")],
		chat: [
			async (context) => {
				requests.push(contextText(context));
				await firstTurn.opened;
				return fauxAssistantMessage("FIRST_TURN");
			},
			(context) => {
				requests.push(contextText(context));
				return fauxAssistantMessage("ACTED_ON_REPORT");
			},
		],
	});
	const prompt = promptSession(p.sessionId, "Keep working.");
	await waitFor(() => requests.length === 1);
	const { childSessionId } = await startUserSubagent(
		p.workspaceId,
		p.sessionId,
		{ agent: "scout", task: "Look around." },
		p.cwd,
	);
	const scout = async () =>
		(await getSessionResources(p.workspaceId, p.sessionId, p.cwd)).subagents.find(
			(summary) => summary.childSessionId === childSessionId,
		);
	for (let tries = 0; (await scout())?.status !== "completed"; tries++) {
		if (tries > 200) throw new Error("the scout never finished");
		await Bun.sleep(10);
	}
	expect(await scout()).toMatchObject({ startedBy: "user", detached: true });
	expect(requests).toHaveLength(1);
	firstTurn.open();
	await prompt;
	await waitFor(() => requests.length === 2);
	expect(requests[0]).not.toContain("SCOUT_REPORT");
	expect(requests[1]).toContain("SCOUT_REPORT");
	expect(messagesOf(p.sessionId).filter(isSubagentCompletionMessage)).toMatchObject([
		{ details: { childSessionId, startedBy: "user", delivery: "run" } },
	]);
});

test("refusals carry their text as SUBAGENT_REFUSED; an unknown chat is unavailable", async () => {
	const p = await chat();
	await expect(
		startUserSubagent(p.workspaceId, p.sessionId, { agent: "nobody", task: "Go." }, p.cwd),
	).rejects.toMatchObject({ code: "SUBAGENT_REFUSED", message: 'Unknown subagent type "nobody".' });
	setSubagentsEnabledResolver(() => false);
	try {
		await expect(
			startUserSubagent(p.workspaceId, p.sessionId, { agent: "scout", task: "Go." }, p.cwd),
		).rejects.toMatchObject({
			code: "SUBAGENT_REFUSED",
			message: "Subagents are disabled in this session.",
		});
	} finally {
		setSubagentsEnabledResolver(null);
	}
	await expect(
		startUserSubagent(
			p.workspaceId,
			"0198d5d0-0000-7000-8000-000000000000",
			{ agent: "scout", task: "Go." },
			p.cwd,
		),
	).rejects.toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
});
