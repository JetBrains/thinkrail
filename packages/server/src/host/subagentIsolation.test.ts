import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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
import type { TranscriptMessage } from "@thinkrail/contracts";
import { WORKSPACE_CONTEXT_DIR } from "@thinkrail/shared/paths";
import type { RunOutcome } from "pi-delegation";
import {
	admissionContextFor,
	configurePiRuntime,
	createSession,
	disposeAllSessions,
	getSessionResources,
	promptSession,
	refreshSubagentTools,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
	setSubagentIsolation,
	settleSessionsForShutdown,
} from "../agent";

import { loadSubagentBatches, saveSubagentBatches } from "../persistence";
import { resetConfigCache, updateConfig } from "../settings";
import { subagentWorktreeOf } from "../workspaces";
import {
	applyIsolatedChanges,
	discardIsolatedChanges,
	subagentIsolation,
} from "./subagentIsolation";

const modelOf = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
});
const models = [modelOf("iso-a")];
const faux = createFauxCore({ provider: "iso", api: "iso", models, tokensPerSecond: 10000 });
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "server-isolation-")));
const repo = join(root, "repo");
const managers = new Map<string, SessionManager>();

function git(...args: string[]): string {
	const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
	if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

beforeAll(async () => {
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_OFFLINE = "1";
	mkdirSync(join(root, "data"), { recursive: true });
	mkdirSync(repo);
	git("init", "-b", "main");
	git("config", "user.email", "t@thinkrail.test");
	git("config", "user.name", "test");
	writeFileSync(join(repo, "a.txt"), "one\n");
	git("add", "-A");
	git("commit", "-m", "init");
	writeFileSync(
		join(root, "data", "projects.json"),
		JSON.stringify([{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 }]),
	);
	writeFileSync(
		join(root, "data", "workspaces.json"),
		JSON.stringify([
			{
				id: "ws1",
				projectId: "p1",
				kind: "default",
				name: "Default",
				branch: "main",
				baseBranch: "main",
				worktreePath: repo,
			},
		]),
	);
	resetConfigCache();
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("iso", {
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
	setSubagentIsolation(subagentIsolation);
});

afterAll(async () => {
	setSubagentIsolation(null);
	setSkillAdmissionResolver(() => admissionContextFor(undefined));
	await settleSessionsForShutdown();
	disposeAllSessions();
	configurePiRuntime(null);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	resetConfigCache();
	rmSync(root, { recursive: true, force: true });
});

type Step = Parameters<typeof faux.setResponses>[0][number];

function script(roles: { chat?: Step[]; worker?: Step[]; planner?: Step[] }): void {
	const route: FauxResponseFactory = (context, options, state, requestModel) => {
		const system = JSON.stringify(
			context.messages.flatMap((message) =>
				message.role === "system" ? [message.content, message.sections] : [],
			),
		);
		const queue = system.includes("You are a worker")
			? roles.worker
			: system.includes("You are a planner")
				? roles.planner
				: roles.chat;
		const next = queue?.shift();
		if (!next) throw new Error("no scripted response left");
		return typeof next === "function" ? next(context, options, state, requestModel) : next;
	};
	faux.setResponses(Array.from({ length: 20 }, () => route));
}

function toolResults(sessionId: string): string[] {
	const manager = managers.get(sessionId);
	return ((manager?.buildSessionContext().messages ?? []) as TranscriptMessage[]).flatMap(
		(message) =>
			message.role === "toolResult"
				? [message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n")]
				: [],
	);
}

test("an isolated worker's edit lands only in its worktree; the chat sees the stats; agent apply follows the setting", async () => {
	const { sessionId } = await createSession({ workspaceId: "ws1", cwd: repo });
	let workerCwd = "";
	script({
		chat: [
			fauxAssistantMessage(
				fauxToolCall("Agent", { subagent_type: "worker", task: "Edit a.txt.", access: "isolated" }),
			),
			fauxAssistantMessage("CHAT_DONE"),
		],
		worker: [
			(context) => {
				workerCwd =
					/Working directory: ([^\\]+)\\n/.exec(JSON.stringify(context.messages))?.[1] ?? "";
				return fauxAssistantMessage(
					fauxToolCall("write", { path: "a.txt", content: "one\nTWO\n" }),
				);
			},
			fauxAssistantMessage(fauxToolCall("write", { path: join(repo, "escape.txt"), content: "x" })),
			fauxAssistantMessage("WORKER_DONE"),
		],
	});
	await promptSession(sessionId, "Delegate an isolated edit.");
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
	expect(existsSync(join(repo, "escape.txt"))).toBe(false);
	expect(workerCwd).toContain(join("data", "isolated", "ws1"));
	expect(readFileSync(join(workerCwd, "a.txt"), "utf8")).toBe("one\nTWO\n");
	expect(toolResults(sessionId)[0]).toBe(
		"WORKER_DONE\n\nChanges are in its own worktree (1 file, +1 −0), not in your workspace yet.",
	);
	const resources = await getSessionResources("ws1", sessionId, repo);
	const [run] = resources.subagents;
	expect(run?.isolated).toMatchObject({ state: "ready", files: 1, added: 1, removed: 0 });
	expect(run?.isolated?.baseTree).toMatch(/^[0-9a-f]{40}$/);
	expect(run?.isolated?.headTree).toMatch(/^[0-9a-f]{40}$/);

	updateConfig({ subagentIsolatedAgentApply: true });
	refreshSubagentTools("ws1");
	const childSessionId = run?.childSessionId ?? "";
	script({
		chat: [
			fauxAssistantMessage(fauxToolCall("apply_subagent_changes", { session_id: childSessionId })),
			fauxAssistantMessage("APPLIED"),
		],
	});
	await promptSession(sessionId, "Apply it.");
	expect(toolResults(sessionId).at(-1)).toContain("Applied its changes to your workspace (1 file");
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\nTWO\n");
	const after = await getSessionResources("ws1", sessionId, repo);
	expect(after.subagents[0]?.isolated).toMatchObject({ state: "applied", appliedBy: "agent" });
	const undone = await applyIsolatedChanges("ws1", sessionId, childSessionId, "undo");
	expect(undone.state).toBe("ready");
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");

	updateConfig({ subagentIsolatedAgentApply: false });
	refreshSubagentTools("ws1");
	let declared = "";
	script({
		chat: [
			(context) => {
				declared = JSON.stringify(context.messages.filter((message) => message.role === "system"));
				return fauxAssistantMessage("IDLE");
			},
		],
	});
	await promptSession(sessionId, "Anything else?");
	expect(declared).toContain("get_subagent_result");
	const removed = declared.lastIndexOf('"toolsRemoved":[{"name":"apply_subagent_changes"');
	expect(removed).toBeGreaterThan(
		declared.lastIndexOf('"name":"apply_subagent_changes","description"'),
	);
});

test("an isolated child's plan lands in the chat's workspace, not in its worktree", async () => {
	const { sessionId } = await createSession({ workspaceId: "ws1", cwd: repo });
	script({
		chat: [
			fauxAssistantMessage(
				fauxToolCall("Agent", {
					subagent_type: "planner",
					task: "Plan it.",
					relation: "worker",
					access: "isolated",
				}),
			),
			fauxAssistantMessage("CHAT_DONE"),
		],
		planner: [
			fauxAssistantMessage(fauxToolCall("write_plan", { content: "# Plan\n\n1. Step" })),
			fauxAssistantMessage("PLANNED"),
		],
	});
	await promptSession(sessionId, "Plan in isolation.");
	const resources = await getSessionResources("ws1", sessionId, repo);
	const planner = resources.subagents.find((run) => run.roleName === "planner");
	expect(planner?.isolated?.state).toBe("ready");
	const plan = join(repo, WORKSPACE_CONTEXT_DIR, "plans", `${planner?.childSessionId}.md`);
	expect(readFileSync(plan, "utf8")).toBe("# Plan\n\n1. Step\n");
	expect(planner?.isolated?.files).toBe(0);
});

test("a settle whose snapshot fails keeps the worktree interrupted, settles its batch member and says so in the report", async () => {
	const workspace = await subagentIsolation.prepare({
		workspaceId: "ws1",
		rootSessionId: "chat-unrecorded",
		parentSessionId: "chat-unrecorded",
		parentCwd: repo,
		roleName: "worker",
	});
	const childSessionId = "child-unrecorded";
	workspace.bind(childSessionId);
	saveSubagentBatches([
		...loadSubagentBatches(),
		{
			id: "batch-unrecorded",
			kind: "best-of",
			workspaceId: "ws1",
			sessionId: "chat-unrecorded",
			task: "Edit a.txt.",
			agent: "worker",
			state: "running",
			blind: true,
			checks: [],
			members: [{ label: "A", roleName: "worker", status: "running", childSessionId, checks: [] }],
			createdAt: 1,
		},
	]);
	writeFileSync(join(workspace.cwd, "a.txt"), "one\nKEPT\n");
	writeFileSync(join(workspace.cwd, ".git"), "gitdir: /nowhere/at/all\n");
	const usage = {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		turns: 1,
		contextTokens: 0,
	};
	const outcome: RunOutcome = {
		historyEntryId: null,
		status: "completed",
		finalText: "DONE",
		details: { childSessionId, task: "Edit a.txt.", status: "completed", usage, durationMs: 5 },
	};
	const note = await workspace.settle(outcome);
	expect(note).toContain("Could not record the changes in its worktree");
	expect(note).toContain("resume it to record them again, or the user can discard them.");
	expect(subagentWorktreeOf(childSessionId)?.state).toBe("interrupted");
	expect(readFileSync(join(workspace.cwd, "a.txt"), "utf8")).toBe("one\nKEPT\n");
	const batch = loadSubagentBatches().find((candidate) => candidate.id === "batch-unrecorded");
	expect(batch?.state).toBe("settled");
	expect(batch?.members[0]).toMatchObject({
		status: "completed",
		isolated: { state: "interrupted" },
	});
	expect(batch?.members[0]?.error).toContain("Could not record the changes in its worktree");
	await discardIsolatedChanges("ws1", "chat-unrecorded", childSessionId);
	expect(subagentWorktreeOf(childSessionId)).toBeUndefined();
	expect(existsSync(workspace.cwd)).toBe(false);
});
