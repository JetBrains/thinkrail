import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
	APPLY_CHANGES_TOOL,
	type Ceiling,
	createIsolationGuard,
	createReadOnlyBashGuard,
	createSubagentsExtension,
	type IsolatedWorkspace,
	type IsolationProvider,
	type IsolationRequest,
	subagentsChildAttachment,
	writesInside,
} from "../index";

const faux = createFauxCore({
	provider: "isofaux",
	api: "isofaux",
	models: [
		{
			id: "isofaux",
			name: "isofaux",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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

interface Prepared {
	request: IsolationRequest;
	cwd: string;
	bound: string[];
	settled: RunOutcome[];
	abandoned: boolean;
	refusal?: string;
}

let priorAgentDir: string | undefined;
let priorOffline: string | undefined;
let runtime: ModelRuntime;
let cwd: string;
let service: DelegationService;
let ceiling: Ceiling;
let prepared: Prepared[];
let missingCwd: boolean;
let settleFailure: string | undefined;
let mayApply: boolean;
let applied: { spawnerSessionId: string; childSessionId: string }[];
let holds: (Promise<void> | undefined)[];
const liveParents = new Map<string, AgentSession>();
const sessions: AgentSession[] = [];

const provider: IsolationProvider = {
	prepare: async (request) => {
		await holds.shift();
		const dir = missingCwd ? join(tmpDir("pi-iso-gone-"), "gone") : tmpDir("pi-iso-worktree-");
		const record: Prepared = { request, cwd: dir, bound: [], settled: [], abandoned: false };
		prepared.push(record);
		const workspace: IsolatedWorkspace = {
			cwd: dir,
			bind: (id) => record.bound.push(id),
			settle: async (outcome) => {
				record.settled.push(outcome);
				if (settleFailure) throw new Error(settleFailure);
				return "Changes are in its own worktree (1 file, +1 −0), not in your workspace yet.";
			},
			abandon: async () => {
				record.abandoned = true;
			},
			resume: () => record.refusal,
		};
		return workspace;
	},
	agentMayApply: () => mayApply,
	applyForAgent: async (request) => {
		applied.push(request);
		return "Applied 1 file to your workspace.";
	},
};

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = tmpDir("pi-iso-agentdir-");
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider(faux.provider, {
		api: faux.api,
		baseUrl: "http://faux.local",
		apiKey: "faux",
		streamSimple: faux.streamSimple,
		models: faux.models,
	});
	cwd = tmpDir("pi-iso-parent-");
	const created = createDelegationService({
		resolveParent: (id) => {
			const live = liveParents.get(id);
			return live ? { cwd, model: live.model, thinkingLevel: live.thinkingLevel } : undefined;
		},
		delegationRoot: tmpDir("pi-iso-root-"),
		scope: "ws-iso",
		modelRuntime: runtime,
		childBaseExtensionFactories: [
			createReadOnlyBashGuard((sessionId) => created.findChild(sessionId)),
			createIsolationGuard((sessionId) => created.findChild(sessionId)),
		],
		attachChild: (ctx) => {
			const attachment = subagentsChildAttachment({
				service: created,
				ceiling: () => ceiling,
				readOnlyBashGuard: true,
				isolation: provider,
			})(ctx);
			return attachment ? [attachment] : [];
		},
	});
	service = created;
});

beforeEach(() => {
	ceiling = { access: "edit", depth: 2, backgroundCommands: false };
	prepared = [];
	missingCwd = false;
	settleFailure = undefined;
	mayApply = false;
	applied = [];
	holds = [];
	faux.setResponses([]);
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

async function parentSession(isolation: IsolationProvider | null = provider) {
	const settingsManager = SettingsManager.inMemory({});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		extensionFactories: [
			createSubagentsExtension({
				service,
				ceiling: () => ceiling,
				readOnlyBashGuard: true,
				...(isolation ? { isolation } : {}),
			}),
		],
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const model = runtime.getModel("isofaux", "isofaux");
	if (!model) throw new Error("faux model not registered");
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

type FauxContext = Parameters<FauxResponseFactory>[0];

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(5);
	}
}

const isolatedWorker = (task: string) =>
	fauxToolCall("Agent", { subagent_type: "worker", task, access: "isolated" });

test("an isolated worker edits in its own workspace, and its settle note joins the report", async () => {
	const parent = await parentSession();
	let childPrompt = "";
	faux.setResponses([
		fauxAssistantMessage([isolatedWorker("Write a."), isolatedWorker("Write b.")]),
		(context: FauxContext) => {
			childPrompt = JSON.stringify(context.messages.filter((message) => message.role === "system"));
			return fauxAssistantMessage(fauxToolCall("write", { path: "a.txt", content: "A\n" }));
		},
		fauxAssistantMessage(fauxToolCall("write", { path: "b.txt", content: "B\n" })),
		fauxAssistantMessage("WROTE"),
		fauxAssistantMessage("WROTE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Delegate two isolated writes.");
	expect(prepared).toHaveLength(2);
	const [first, second] = prepared;
	if (!first || !second) throw new Error("expected two workspaces");
	expect(first.request).toMatchObject({
		parentSessionId: parent.sessionId,
		parentCwd: cwd,
		roleName: "worker",
	});
	expect(first.request.baseKey).toBeDefined();
	expect(second.request.baseKey).toBe(first.request.baseKey);
	const children = service.childrenOf(parent.sessionId);
	expect(children.map((child) => child.record.info.profile)).toEqual([
		expect.objectContaining({ access: "isolated" }),
		expect.objectContaining({ access: "isolated" }),
	]);
	expect([...first.bound, ...second.bound].sort()).toEqual(
		children.map((child) => child.sessionId).sort(),
	);
	const written = [first, second].flatMap((p) =>
		["a.txt", "b.txt"].filter((name) => existsSync(join(p.cwd, name))),
	);
	expect(written.sort()).toEqual(["a.txt", "b.txt"]);
	expect(existsSync(join(cwd, "a.txt")) || existsSync(join(cwd, "b.txt"))).toBe(false);
	expect(childPrompt).toContain("## Your worktree");
	expect(childPrompt).toMatch(/Working directory: [^\\]*pi-iso-worktree-/);
	expect(first.settled.map((outcome) => outcome.status)).toEqual(["completed"]);
	expect(toolResults(parent).slice(0, 2)).toEqual([
		"WROTE\n\nChanges are in its own worktree (1 file, +1 −0), not in your workspace yet.",
		"WROTE\n\nChanges are in its own worktree (1 file, +1 −0), not in your workspace yet.",
	]);
});

test("a worker whose workspace is ready after the tree budget ran out is refused, disposed and abandoned", async () => {
	ceiling = { ...ceiling, tree: { turns: 1, turnsMax: 1 } };
	holds = [
		undefined,
		(async () => {
			await waitFor(() => prepared[0]?.settled.length === 1);
			await Bun.sleep(20);
		})(),
	];
	const parent = await parentSession();
	faux.setResponses([
		fauxAssistantMessage([isolatedWorker("Write a."), isolatedWorker("Write b.")]),
		fauxAssistantMessage("A_DONE"),
		fauxAssistantMessage("A_WRAPPED"),
		fauxAssistantMessage("PARENT_DONE"),
		fauxAssistantMessage("NEVER"),
	]);
	await parent.prompt("Delegate two isolated writes on a one-turn budget.");
	const [first, second] = prepared;
	expect(first?.settled.map((outcome) => outcome.details.abortReason)).toEqual(["budget"]);
	expect(second).toMatchObject({ bound: [], abandoned: true });
	expect(service.childrenOf(parent.sessionId)).toHaveLength(1);
	expect(toolResults(parent)[1]).toMatch(
		/^Refused: this request's subagent budget is used up \(2 of 1 turns, set by the user's settings\)/,
	);
});

test("a settle that throws is reported, not swallowed", async () => {
	settleFailure = "Could not snapshot the worktree";
	const parent = await parentSession();
	faux.setResponses([
		fauxAssistantMessage(isolatedWorker("Write a.")),
		fauxAssistantMessage(fauxToolCall("write", { path: "a.txt", content: "A\n" })),
		fauxAssistantMessage("WROTE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Delegate an isolated write.");
	expect(prepared[0]?.settled.map((outcome) => outcome.status)).toEqual(["completed"]);
	expect(toolResults(parent)[0]).toBe(
		"WROTE\n\nIts workspace could not be settled: Could not snapshot the worktree",
	);
});

test("the guard refuses an isolated child's write outside its workspace", async () => {
	const parent = await parentSession();
	const outside = join(cwd, "escape.txt");
	faux.setResponses([
		fauxAssistantMessage(isolatedWorker("Escape.")),
		fauxAssistantMessage(fauxToolCall("write", { path: outside, content: "X\n" })),
		fauxAssistantMessage(fauxToolCall("edit", { path: "../outside.txt", edits: [] })),
		fauxAssistantMessage("TRIED"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Escape the worktree.");
	expect(existsSync(outside)).toBe(false);
	const child = service.childrenOf(parent.sessionId)[0];
	if (!child) throw new Error("expected a child");
	const results = childResults(child.record.sessionFile);
	expect(results[0]).toContain("Blocked: you work in your own worktree");
	expect(results[1]).toContain("is outside it");
	expect(writesInside("sub/../a.txt", cwd)).toBe(true);
	expect(writesInside("../a.txt", cwd)).toBe(false);
});

test("a failed creation abandons the prepared workspace; without a provider isolated is refused", async () => {
	missingCwd = true;
	const parent = await parentSession();
	faux.setResponses([
		fauxAssistantMessage(isolatedWorker("Never runs.")),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Isolated, but the workspace is gone.");
	expect(prepared.map((p) => p.abandoned)).toEqual([true]);
	expect(service.childrenOf(parent.sessionId)).toHaveLength(0);
	expect(toolResults(parent)[0]).toContain("must be an existing directory");

	const plain = await parentSession(null);
	faux.setResponses([
		fauxAssistantMessage(isolatedWorker("Refused.")),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await plain.prompt("Isolated without a provider.");
	expect(toolResults(plain)[0]).toBe(
		'Refused: access "isolated" is not available in this host. Do not retry with it; use "read-only", "verify" or "edit".',
	);
	expect(service.childrenOf(plain.sessionId)).toHaveLength(0);
});

test("an isolated child's own children work in its workspace; a settled-away child is not resumed", async () => {
	const parent = await parentSession();
	faux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("Agent", {
				subagent_type: "worker",
				task: "Delegate a write.",
				access: "isolated",
				spawn_depth: 1,
				spawn_agents: ["worker"],
			}),
		),
		fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "worker", task: "Write c." })),
		fauxAssistantMessage(fauxToolCall("write", { path: "c.txt", content: "C\n" })),
		fauxAssistantMessage("GRAND_DONE"),
		fauxAssistantMessage("CHILD_DONE"),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Nest inside the worktree.");
	expect(prepared).toHaveLength(1);
	const workspace = prepared[0];
	if (!workspace) throw new Error("expected a workspace");
	expect(readFileSync(join(workspace.cwd, "c.txt"), "utf8")).toBe("C\n");
	const child = service.childrenOf(parent.sessionId)[0];
	if (!child) throw new Error("expected a child");
	expect(service.childrenOf(child.sessionId)[0]?.record.info.profile).toMatchObject({
		access: "isolated",
	});

	workspace.refusal = "Refused: its changes were applied; start a new subagent.";
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("Agent", { resume: child.sessionId, task: "Again." })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Resume it.");
	expect(toolResults(parent).at(-1)).toBe(workspace.refusal);
});

test("apply_subagent_changes follows the provider's agentMayApply, read at start and after each turn", async () => {
	const off = await parentSession();
	expect(off.getActiveToolNames()).not.toContain(APPLY_CHANGES_TOOL);
	mayApply = true;
	const parent = await parentSession();
	expect(parent.getActiveToolNames()).toContain(APPLY_CHANGES_TOOL);
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall(APPLY_CHANGES_TOOL, { session_id: "child-1" })),
		fauxAssistantMessage("PARENT_DONE"),
	]);
	await parent.prompt("Apply it.");
	expect(applied).toEqual([{ spawnerSessionId: parent.sessionId, childSessionId: "child-1" }]);
	expect(toolResults(parent)[0]).toBe("Applied 1 file to your workspace.");
	mayApply = false;
	faux.setResponses([fauxAssistantMessage("IDLE")]);
	await parent.prompt("Nothing.");
	expect(parent.getActiveToolNames()).not.toContain(APPLY_CHANGES_TOOL);
});
