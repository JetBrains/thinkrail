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
	readChildTranscript,
	sessionTranscriptMessages,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
	setSubagentBatchViews,
	setSubagentIsolation,
	settleSessionsForShutdown,
} from "../agent";
import { loadSubagentBatches, saveSubagentBatches } from "../persistence";
import { resetConfigCache, updateConfig } from "../settings";
import { subagentWorktreeOf } from "../workspaces";
import {
	applyBatchWinner,
	batchViews,
	blindTranscript,
	discardBatch,
	getSubagentBatch,
	revealBatch,
	shuffleLabels,
	startBatchNotes,
	startBestOf,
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
	const discarded = await discardBatch("ws1", sessionId, started.id);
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
