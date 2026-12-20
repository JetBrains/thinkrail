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
import {
	DELEGATE_PARALLEL_TOOL,
	isSubagentBatchMessage,
	type SubagentBatch,
	type TranscriptMessage,
} from "@thinkrail/contracts";
import {
	admissionContextFor,
	configurePiRuntime,
	createSession,
	disposeAllSessions,
	getSessionResources,
	promptSession,
	readChildTranscript,
	refreshSubagentTools,
	respondToTool,
	sessionTranscriptMessages,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
	setSubagentBatchViews,
	setSubagentIsolation,
	settleSessionsForShutdown,
} from "../agent";
import { removeWorkspaceDelegation } from "../agent/delegation";
import { loadSubagentBatches, saveSubagentBatches } from "../persistence";
import { resetConfigCache, updateConfig } from "../settings";
import { subagentWorktreeOf } from "../workspaces";
import {
	applyBatchWinner,
	applyParallel,
	batchViews,
	blindTranscript,
	discardBatch,
	getSubagentBatch,
	listSubagentBatches,
	noteParallelPreparing,
	openParallelBatch,
	revealBatch,
	shuffleLabels,
	startBatchNotes,
	startBestOf,
	stopBatch,
	sweepSubagentBatches,
} from "./subagentBatches";
import { subagentIsolation } from "./subagentIsolation";

const modelOf = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
});
const models = [modelOf("bo-a"), modelOf("bo-b")];
const faux = createFauxCore({ provider: "bo", api: "bo", models, tokensPerSecond: 10000 });
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "server-batches-")));
const repo = join(root, "repo");
const CHECK = "test -f done.txt";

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
	removeWorkspaceDelegation("ws1");
	mkdirSync(repo);
	git("init", "-b", "main");
	git("config", "user.email", "t@thinkrail.test");
	git("config", "user.name", "test");
	writeFileSync(join(repo, "a.txt"), "one\n");
	git("add", "-A");
	git("commit", "-m", "init");
	writeFileSync(
		join(root, "data", "projects.json"),
		JSON.stringify([
			{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1, checkCommands: [CHECK] },
		]),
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
	runtime.registerProvider("bo", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: models.map((model) => ({ ...model, api: faux.api })),
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd));
	setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
	setSubagentIsolation(subagentIsolation);
	setSubagentBatchViews(batchViews);
});

afterAll(async () => {
	setSubagentIsolation(null);
	setSubagentBatchViews(null);
	setSkillAdmissionResolver(() => admissionContextFor(undefined));
	await settleSessionsForShutdown();
	disposeAllSessions();
	removeWorkspaceDelegation("ws1");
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

async function waitFor<T>(read: () => T | undefined, timeoutMs = 20_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = read();
		if (value !== undefined) return value;
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

function workingDirectory(context: Parameters<FauxResponseFactory>[0]): string {
	const text = JSON.stringify(context.messages);
	return (
		(/Working directory: ([^\\]+)\\n/.exec(text) ?? /<cwd>\\n([^\\]+)\\n/.exec(text))?.[1] ?? ""
	);
}

/** Each candidate waits until both started, then works by its label: A also writes done.txt. */
function candidates(sessionId: string, batchOf: () => string | undefined): void {
	const turns = new Map<string, number>();
	const route: FauxResponseFactory = async (context) => {
		const cwd = workingDirectory(context);
		const batch = await waitFor(() => {
			const id = batchOf();
			const current = id ? getSubagentBatch("ws1", sessionId, id) : undefined;
			return current?.members.every((member) => member.childSessionId) ? current : undefined;
		});
		const label = batch.members.find(
			(member) =>
				member.childSessionId && subagentWorktreeOf(member.childSessionId)?.worktreePath === cwd,
		)?.label;
		if (JSON.stringify(context.messages).includes("writing notes on one implementation"))
			return fauxAssistantMessage(`NOTES_FOR_${label}`);
		const turn = (turns.get(cwd) ?? 0) + 1;
		turns.set(cwd, turn);
		if (turn === 1)
			return fauxAssistantMessage(
				fauxToolCall("write", { path: "a.txt", content: `one\n${label}\n` }),
			);
		if (turn === 2 && label === "A")
			return fauxAssistantMessage(fauxToolCall("write", { path: "done.txt", content: "yes\n" }));
		return fauxAssistantMessage(`CANDIDATE_${label}_DONE`);
	};
	faux.setResponses(Array.from({ length: 12 }, () => route));
}

async function settledBatch(sessionId: string, id: string): Promise<SubagentBatch> {
	return waitFor(() => {
		const batch = getSubagentBatch("ws1", sessionId, id);
		return batch.state === "settled" &&
			batch.members.every((member) =>
				member.checks.every((check) => check.state !== "queued" && check.state !== "running"),
			) &&
			batch.members.every((member) => member.checks.length > 0)
			? batch
			: undefined;
	});
}

test("labels are a shuffle of A–D drawn from the random source", () => {
	expect(shuffleLabels(2, () => 0)).toEqual(["B", "A"]);
	expect(shuffleLabels(2, () => 0.99)).toEqual(["A", "B"]);
	const seen = new Set<string>();
	for (let draw = 0; draw < 200; draw++) seen.add(shuffleLabels(3).join(""));
	expect(seen.size).toBe(6);
	expect(shuffleLabels(4, () => 0.5).sort()).toEqual(["A", "B", "C", "D"]);
});

test("a best-of batch: one shared base, blind labels, checks per worktree, then the winner lands and the rest is discarded", async () => {
	const { sessionId } = await createSession({ workspaceId: "ws1", cwd: repo });
	let batchId: string | undefined;
	candidates(sessionId, () => batchId);
	const started = await startBestOf(
		"ws1",
		sessionId,
		{
			agent: "worker",
			task: "Mark a.txt with your label.",
			candidates: [{ model: "bo/bo-a" }, { model: "bo/bo-b" }],
			checks: [CHECK],
		},
		repo,
		() => 0,
	);
	batchId = started.id;
	expect(started).toMatchObject({ kind: "best-of", state: "preparing", blind: true });
	expect(started.members.map((member) => [member.label, member.model])).toEqual([
		["A", undefined],
		["B", undefined],
	]);
	const batch = await settledBatch(sessionId, started.id);
	const [a, b] = batch.members;
	expect(a?.checks).toMatchObject([{ command: CHECK, state: "passed" }]);
	expect(b?.checks).toMatchObject([{ command: CHECK, state: "failed" }]);
	expect(a?.changes?.map((change) => change.path).sort()).toEqual(["a.txt", "done.txt"]);
	expect(b?.changes).toEqual([{ path: "a.txt", status: "modified", added: 1, removed: 0 }]);
	expect(a?.isolated?.state).toBe("ready");
	expect(a?.usage?.turns).toBeGreaterThan(0);
	const worktrees = [a, b].map((member) => subagentWorktreeOf(member?.childSessionId ?? ""));
	expect(worktrees[0]?.baseCommit).toBe(worktrees[1]?.baseCommit ?? "");
	expect(batch.baseTree).toBe(worktrees[0]?.baseTree ?? "");

	const resources = await getSessionResources("ws1", sessionId, repo);
	for (const run of resources.subagents) {
		expect(run.batch).toMatchObject({ id: started.id, kind: "best-of" });
		expect(run.model).toBeUndefined();
	}
	const transcript = readChildTranscript("ws1", sessionId, a?.childSessionId ?? "");
	const assistant = blindTranscript(a?.childSessionId ?? "", transcript.messages).find(
		(message) => message.role === "assistant",
	);
	expect(assistant && "model" in assistant ? assistant.model : "missing").toBe("");

	const revealed = revealBatch("ws1", sessionId, started.id);
	expect(revealed.members.map((member) => [member.label, member.model])).toEqual([
		["A", "bo/bo-b"],
		["B", "bo/bo-a"],
	]);
	expect((await getSessionResources("ws1", sessionId, repo)).subagents[0]?.model).toBeDefined();

	const applied = await applyBatchWinner("ws1", sessionId, started.id, "A", "apply", repo);
	expect(applied).toMatchObject({ state: "applied", winner: "A", blind: false });
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\nA\n");
	expect(readFileSync(join(repo, "done.txt"), "utf8")).toBe("yes\n");
	expect(applied.members[0]).toMatchObject({ applied: true, isolated: { state: "applied" } });
	expect(applied.members[1]?.isolated?.state).toBe("discarded");
	expect(subagentWorktreeOf(b?.childSessionId ?? "")).toBeUndefined();
	expect(existsSync(worktrees[1]?.worktreePath ?? "/")).toBe(false);
	const chat: TranscriptMessage[] = sessionTranscriptMessages(sessionId);
	const result = chat.find(isSubagentBatchMessage);
	expect(result?.details).toMatchObject({ batchId: started.id, winner: "A" });
	expect(result?.details.members).toMatchObject([
		{ label: "A", model: "bo/bo-b", checksPassed: 1, checksRun: 1 },
		{ label: "B", model: "bo/bo-a", checksPassed: 0, checksRun: 1 },
	]);
	expect(chat.some((message) => message.role === "assistant")).toBe(false);
	git("checkout", "--", ".");
	rmSync(join(repo, "done.txt"));
});

test("a conflicting winner writes and discards nothing; Discard batch then drops every worktree", async () => {
	const { sessionId } = await createSession({ workspaceId: "ws1", cwd: repo });
	let batchId: string | undefined;
	candidates(sessionId, () => batchId);
	const started = await startBestOf(
		"ws1",
		sessionId,
		{ agent: "worker", task: "Mark a.txt.", candidates: [{}, {}], checks: [CHECK] },
		repo,
		() => 0.99,
	);
	batchId = started.id;
	const batch = await settledBatch(sessionId, started.id);
	const reviewing = await startBatchNotes("ws1", sessionId, started.id);
	expect(reviewing.members.map((member) => member.notes?.state)).toEqual(["running", "running"]);
	const noted = await waitFor(() => {
		const current = getSubagentBatch("ws1", sessionId, started.id);
		return current.members.every((member) => member.notes?.state === "ready") ? current : undefined;
	});
	expect(noted.members.map((member) => member.notes?.text)).toEqual(["NOTES_FOR_A", "NOTES_FOR_B"]);
	writeFileSync(join(repo, "a.txt"), "one\nUSER\n");
	const conflicted = await applyBatchWinner("ws1", sessionId, started.id, "A", "apply", repo);
	expect(conflicted.state).toBe("settled");
	expect(conflicted.blind).toBe(false);
	expect(conflicted.members[0]?.isolated).toMatchObject({
		state: "conflict",
		conflicts: ["a.txt"],
	});
	expect(conflicted.members[1]?.isolated?.state).toBe("ready");
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\nUSER\n");
	const paths = batch.members.map(
		(member) => subagentWorktreeOf(member.childSessionId ?? "")?.worktreePath ?? "",
	);
	expect(paths.every((path) => existsSync(path))).toBe(true);
	const discarded = await discardBatch("ws1", sessionId, started.id, repo);
	expect(discarded.state).toBe("discarded");
	expect(discarded.members.map((member) => member.isolated?.state)).toEqual([
		"discarded",
		"discarded",
	]);
	expect(paths.some((path) => existsSync(path))).toBe(false);
	git("checkout", "--", ".");
});

test("limits: more candidates than the fan-out or the free isolated slots is BATCH_LIMIT; unknown checks are refused", async () => {
	const { sessionId } = await createSession({ workspaceId: "ws1", cwd: repo });
	const request = { agent: "worker", task: "Go.", candidates: [{}, {}, {}], checks: [] };
	updateConfig({ subagentMaxConcurrent: 2 });
	await expect(startBestOf("ws1", sessionId, request, repo)).rejects.toMatchObject({
		code: "BATCH_LIMIT",
		message: "Best of 3 runs 3 subagents at once, but this workspace runs at most 2.",
	});
	updateConfig({ subagentMaxConcurrent: 4, subagentIsolatedMax: 2 });
	await expect(startBestOf("ws1", sessionId, request, repo)).rejects.toMatchObject({
		code: "BATCH_LIMIT",
	});
	updateConfig({ subagentIsolatedMax: 6 });
	await expect(
		startBestOf("ws1", sessionId, { ...request, checks: ["rm -rf /"] }, repo),
	).rejects.toThrow("Not one of the project's check commands: rm -rf /");
	await expect(
		startBestOf("ws1", sessionId, { ...request, candidates: [{}] }, repo),
	).rejects.toThrow("Best of N runs 2–4 candidates.");
});

test("after a restart, running members are interrupted and unstarted ones never start", () => {
	const record: SubagentBatch = {
		id: "b_000000000001",
		kind: "best-of",
		workspaceId: "ws1",
		sessionId: "s",
		task: "t",
		agent: "worker",
		state: "running",
		blind: true,
		checks: [CHECK],
		members: [
			{
				label: "A",
				roleName: "worker",
				status: "running",
				childSessionId: "c-a",
				checks: [{ command: CHECK, state: "running" }],
				notes: { state: "running" },
			},
			{ label: "B", roleName: "worker", status: "pending", checks: [] },
		],
		createdAt: 1,
	};
	saveSubagentBatches([...loadSubagentBatches(), record]);
	sweepSubagentBatches();
	const swept = loadSubagentBatches().find((batch) => batch.id === record.id);
	expect(swept?.state).toBe("settled");
	expect(swept?.members.map((member) => member.status)).toEqual(["interrupted", "aborted"]);
	expect(swept?.members[0]?.checks).toEqual([]);
	expect(swept?.members[0]?.notes).toEqual({ state: "failed" });
});

test("Stop batch aborts a parallel batch's signal, so a part still preparing and the rest end aborted", async () => {
	const handle = openParallelBatch("ws1", {
		id: "p_stopped",
		parentSessionId: "chat-stop",
		toolCallId: "call-stop",
		goal: "Stop it",
		contract: "None.",
		parts: [
			{ label: "A", title: "API", roleName: "worker", owns: ["api/**"] },
			{ label: "B", title: "UI", roleName: "worker", owns: ["ui/**"] },
		],
	});
	noteParallelPreparing("p_stopped", "A");
	expect(handle.signal.aborted).toBe(false);
	await stopBatch("ws1", "chat-stop", "p_stopped", repo);
	expect(handle.signal.aborted).toBe(true);
	handle.refused("A", "The batch was stopped before this part started.");
	handle.refused("B", "The batch was stopped before this part started.");
	const stopped = getSubagentBatch("ws1", "chat-stop", "p_stopped");
	expect(stopped.state).toBe("settled");
	expect(stopped.members.map((member) => [member.status, member.childSessionId])).toEqual([
		["aborted", undefined],
		["aborted", undefined],
	]);
	saveSubagentBatches(loadSubagentBatches().filter((batch) => batch.id !== "p_stopped"));
});

type Step = Parameters<typeof faux.setResponses>[0][number];

/** The chat answers from its queue; each part works by its label, from its own worktree. */
function parallel(chat: Step[], work: Record<string, Step[]>): void {
	const turns = new Map<string, number>();
	const route: FauxResponseFactory = (context, options, state, model) => {
		const text = JSON.stringify(context.messages);
		const label = /You implement part ([A-D])/.exec(text)?.[1];
		const queue = label ? work[label] : chat;
		const key = label ? workingDirectory(context) : "chat";
		const turn = turns.get(key) ?? 0;
		turns.set(key, turn + 1);
		const next = label ? queue?.[turn] : chat.shift();
		if (!next) return fauxAssistantMessage(label ? `PART_${label}_DONE` : "CHAT_IDLE");
		return typeof next === "function" ? next(context, options, state, model) : next;
	};
	faux.setResponses(Array.from({ length: 30 }, () => route));
}

const PROPOSAL = {
	goal: "Add an API and a UI",
	contract: "The API returns `{ ok: true }`; the UI shows it.",
	parts: [
		{ title: "API", task: "Write the API.", owns: ["api/**", "done.txt"] },
		{ title: "UI", task: "Write the UI.", owns: ["ui/**"] },
	],
};

async function approveCall(sessionId: string, toolCallId: string): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try {
			await respondToTool(sessionId, toolCallId, { decision: "approve" });
			return;
		} catch (error) {
			if (attempt > 500 || !/not awaiting|Unknown tool call/.test(String(error))) throw error;
			await Bun.sleep(20);
		}
	}
}

async function settledParallel(sessionId: string): Promise<SubagentBatch> {
	return waitFor(() =>
		listSubagentBatches("ws1", sessionId).find(
			(batch) => batch.kind === "parallel" && batch.state === "settled",
		),
	);
}

test("a parallel batch: approved on its card, parts in their worktrees, ordered apply with out-of-bounds confirmation, integration checks and a waking result", async () => {
	const { sessionId } = await createSession({ workspaceId: "ws1", cwd: repo });
	parallel(
		[
			fauxAssistantMessage(fauxToolCall(DELEGATE_PARALLEL_TOOL, PROPOSAL, { id: "call-par-1" })),
			fauxAssistantMessage("WAITING_FOR_PARTS"),
			fauxAssistantMessage("INTEGRATING"),
		],
		{
			A: [
				fauxAssistantMessage([
					fauxToolCall("write", { path: "api/a.txt", content: "api\n" }),
					fauxToolCall("write", { path: "done.txt", content: "yes\n" }),
				]),
			],
			B: [
				fauxAssistantMessage([
					fauxToolCall("write", { path: "ui/b.txt", content: "ui\n" }),
					fauxToolCall("write", { path: "a.txt", content: "blocked\n" }),
					fauxToolCall("bash", { command: "printf 'stray\\n' > stray.txt" }),
				]),
			],
		},
	);
	const prompted = promptSession(sessionId, "Build it in parallel.");
	await approveCall(sessionId, "call-par-1");
	await prompted;
	const batch = await settledParallel(sessionId);
	expect(batch).toMatchObject({
		kind: "parallel",
		task: PROPOSAL.goal,
		contract: PROPOSAL.contract,
		toolCallId: "call-par-1",
		order: ["A", "B"],
		blind: false,
		checks: [CHECK],
	});
	const [a, b] = batch.members;
	expect(a).toMatchObject({ title: "API", owns: ["api/**", "done.txt"], status: "completed" });
	expect(a?.outOfBounds).toBeUndefined();
	expect(a?.report).toBe("PART_A_DONE");
	expect(b?.outOfBounds).toEqual(["stray.txt"]);
	expect(b?.changes?.map((change) => change.path).sort()).toEqual(["stray.txt", "ui/b.txt"]);
	const worktrees = [a, b].map((member) => subagentWorktreeOf(member?.childSessionId ?? ""));
	expect(worktrees[0]?.baseCommit).toBe(worktrees[1]?.baseCommit ?? "");
	const resources = await getSessionResources("ws1", sessionId, repo);
	expect(
		resources.subagents
			.map((run) => run.batch)
			.sort((x, y) => (x?.label ?? "").localeCompare(y?.label ?? "")),
	).toEqual([
		{ id: batch.id, kind: "parallel", label: "A" },
		{ id: batch.id, kind: "parallel", label: "B" },
	]);
	expect(sessionTranscriptMessages(sessionId).some(isSubagentBatchMessage)).toBe(false);
	expect(existsSync(join(repo, "api", "a.txt"))).toBe(false);

	const first = await applyParallel(
		"ws1",
		sessionId,
		batch.id,
		{ labels: "all", mode: "apply", confirmOutOfBounds: false, by: "user" },
		repo,
	);
	expect(first.applied).toEqual(["A"]);
	expect(first.stopped).toEqual({ label: "B", reason: "out-of-bounds" });
	expect(first.batch.state).toBe("settled");
	expect(readFileSync(join(repo, "api", "a.txt"), "utf8")).toBe("api\n");
	expect(existsSync(join(repo, "ui", "b.txt"))).toBe(false);

	const second = await applyParallel(
		"ws1",
		sessionId,
		batch.id,
		{ labels: "all", mode: "apply", confirmOutOfBounds: true, by: "user" },
		repo,
	);
	expect(second.applied).toEqual(["B"]);
	expect(second.batch.state).toBe("applied");
	expect(readFileSync(join(repo, "stray.txt"), "utf8")).toBe("stray\n");
	const result = await waitFor(() =>
		sessionTranscriptMessages(sessionId).find(isSubagentBatchMessage),
	);
	expect(result.details).toMatchObject({
		batchId: batch.id,
		kind: "parallel",
		applied: ["A", "B"],
		appliedBy: "user",
		integration: [{ command: CHECK, state: "passed" }],
	});
	expect(result.details.members.map((member) => [member.label, member.outOfBounds])).toEqual([
		["A", undefined],
		["B", 1],
	]);
	expect(String(result.content)).toContain('add an "Integrate parts" step');
	expect(String(result.content)).toContain("PART_B_DONE");
	expect(getSubagentBatch("ws1", sessionId, batch.id).integration).toMatchObject([
		{ command: CHECK, state: "passed" },
	]);
	await waitFor(() =>
		sessionTranscriptMessages(sessionId).some(
			(message) =>
				message.role === "assistant" && JSON.stringify(message.content).includes("INTEGRATING"),
		)
			? true
			: undefined,
	);
	git("checkout", "--", ".");
	for (const path of ["api", "ui", "done.txt", "stray.txt"])
		rmSync(join(repo, path), { recursive: true, force: true });
});

test("with the chat allowed to apply, a settled batch wakes it; Apply all stops at the first conflict; the agent applies a batch only by its id", async () => {
	const { sessionId } = await createSession({ workspaceId: "ws1", cwd: repo });
	const proposal = {
		...PROPOSAL,
		parts: [
			{ title: "Text", task: "Change a.txt.", owns: ["a.txt"] },
			{ title: "UI", task: "Write the UI.", owns: ["ui/**"] },
		],
	};
	parallel(
		[
			fauxAssistantMessage(fauxToolCall(DELEGATE_PARALLEL_TOOL, proposal, { id: "call-par-2" })),
			fauxAssistantMessage("WAITING_FOR_PARTS"),
			fauxAssistantMessage("READY_NOTED"),
		],
		{
			A: [fauxAssistantMessage(fauxToolCall("write", { path: "a.txt", content: "one\nA\n" }))],
			B: [fauxAssistantMessage(fauxToolCall("write", { path: "ui/b.txt", content: "ui\n" }))],
		},
	);
	updateConfig({ subagentIsolatedAgentApply: true });
	refreshSubagentTools("ws1");
	const prompted = promptSession(sessionId, "Split it.");
	await approveCall(sessionId, "call-par-2");
	await prompted;
	const batch = await settledParallel(sessionId);
	const ready = await waitFor(() =>
		sessionTranscriptMessages(sessionId).find(isSubagentBatchMessage),
	);
	expect(ready.details).toMatchObject({ batchId: batch.id, kind: "parallel", applied: [] });
	expect(String(ready.content)).toContain(`apply_subagent_changes and session_id "${batch.id}"`);
	writeFileSync(join(repo, "a.txt"), "one\nUSER\n");
	const stopped = await applyParallel(
		"ws1",
		sessionId,
		batch.id,
		{ labels: "all", mode: "apply", confirmOutOfBounds: false, by: "user" },
		repo,
	);
	expect(stopped.applied).toEqual([]);
	expect(stopped.stopped).toEqual({ label: "A", reason: "conflict" });
	expect(stopped.batch.members[0]?.isolated).toMatchObject({
		state: "conflict",
		conflicts: ["a.txt"],
	});
	expect(stopped.batch.members[1]?.applied).toBeUndefined();
	expect(existsSync(join(repo, "ui", "b.txt"))).toBe(false);
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\nUSER\n");

	const member = batch.members[1]?.childSessionId ?? "";
	await expect(
		subagentIsolation.applyForAgent("ws1", { spawnerSessionId: sessionId, childSessionId: member }),
	).rejects.toThrow(`apply the batch with session_id "${batch.id}"`);
	const text = await subagentIsolation.applyForAgent("ws1", {
		spawnerSessionId: sessionId,
		childSessionId: batch.id,
	});
	expect(text).toContain("Stopped at part A: its changes conflict with your workspace in a.txt");
	updateConfig({ subagentIsolatedAgentApply: false });
	refreshSubagentTools("ws1");
	const discarded = await discardBatch("ws1", sessionId, batch.id, repo);
	expect(discarded.state).toBe("discarded");
	git("checkout", "--", ".");
});
