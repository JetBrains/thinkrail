import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
	type BreakdownOutcome,
	type Ceiling,
	createIsolationGuard,
	createSubagents,
	createSubagentsExtension,
	DELEGATE_PARALLEL_TOOL,
	findOverlaps,
	globProblem,
	type IsolatedBatch,
	type IsolationProvider,
	type IsolationRequest,
	isNodeProfile,
	matchesGlob,
	outOfBounds,
	type ParallelBreakdown,
} from "../index";
import { listBaseFiles } from "./parallel";

const faux = createFauxCore({
	provider: "parfaux",
	api: "parfaux",
	models: [
		{
			id: "parfaux",
			name: "parfaux",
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

let priorAgentDir: string | undefined;
let priorOffline: string | undefined;
let runtime: ModelRuntime;
let cwd: string;
let service: DelegationService;
let ceiling: Ceiling;
let prepared: { request: IsolationRequest; cwd: string }[];
let opened: IsolatedBatch[];
let refused: { label: string; reason: string }[];
let asked: ParallelBreakdown[];
let decide: (breakdown: ParallelBreakdown) => BreakdownOutcome;
let preparing: IsolationRequest[];
let abandoned: string[];
let holdPrepare: Promise<void> | undefined;
let batchStop: AbortController;
const liveParents = new Map<string, AgentSession>();
const sessions: AgentSession[] = [];

const provider: IsolationProvider = {
	prepare: async (request) => {
		preparing.push(request);
		await holdPrepare;
		const dir = tmpDir("pi-par-worktree-");
		mkdirSync(join(dir, "src", "api"), { recursive: true });
		mkdirSync(join(dir, "src", "ui"), { recursive: true });
		prepared.push({ request, cwd: dir });
		return {
			cwd: dir,
			bind: () => {},
			settle: async () => undefined,
			abandon: async () => {
				abandoned.push(dir);
			},
		};
	},
	openBatch: (batch) => {
		opened.push(batch);
		return {
			refused: (label, reason) => refused.push({ label, reason }),
			signal: batchStop.signal,
		};
	},
};

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = tmpDir("pi-par-agentdir-");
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
	cwd = tmpDir("pi-par-parent-");
	mkdirSync(join(cwd, "src", "api"), { recursive: true });
	mkdirSync(join(cwd, "src", "ui"), { recursive: true });
	writeFileSync(join(cwd, "src", "api", "routes.ts"), "export {};\n");
	writeFileSync(join(cwd, "src", "ui", "view.tsx"), "export {};\n");
	writeFileSync(join(cwd, "src", "shared.ts"), "export {};\n");
	execFileSync("git", ["init", "-q"], { cwd });
	const created = createDelegationService({
		resolveParent: (id) => {
			const live = liveParents.get(id);
			return live ? { cwd, model: live.model, thinkingLevel: live.thinkingLevel } : undefined;
		},
		delegationRoot: tmpDir("pi-par-root-"),
		scope: "ws-par",
		modelRuntime: runtime,
		childBaseExtensionFactories: [
			createIsolationGuard((sessionId) => created.findChild(sessionId)),
		],
	});
	service = created;
});

beforeEach(() => {
	ceiling = {
		access: "edit",
		depth: 1,
		backgroundCommands: false,
		tree: { turns: 100, turnsMax: 400 },
	};
	prepared = [];
	opened = [];
	refused = [];
	asked = [];
	preparing = [];
	abandoned = [];
	holdPrepare = undefined;
	batchStop = new AbortController();
	decide = () => ({ kind: "response", response: { decision: "approve" } });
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
				...(isolation ? { isolation } : {}),
				approveBreakdown: async (_ctx, _toolCallId, breakdown) => {
					asked.push(breakdown);
					return decide(breakdown);
				},
			}),
		],
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const model = runtime.getModel("parfaux", "parfaux");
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

const BREAKDOWN = {
	goal: "Add a settings page",
	contract: "Settings are `{ theme: string }`, served at GET /settings.",
	parts: [
		{ title: "API", task: "Serve the settings.", owns: ["src/api/**"] },
		{ title: "UI", task: "Show the settings.", owns: ["src/ui/**"] },
	],
};

const parallelCall = (args: object = BREAKDOWN) =>
	fauxToolCall(DELEGATE_PARALLEL_TOOL, { ...args });

const routed: FauxResponseFactory = (context) => {
	const text = JSON.stringify(context.messages);
	const label = /You implement part ([A-D])/.exec(text)?.[1];
	if (!label) return fauxAssistantMessage("PARENT_DONE");
	if (context.messages.at(-1)?.role === "toolResult") return fauxAssistantMessage(`PART_${label}`);
	const own = label === "A" ? "src/api/routes.ts" : "src/ui/view.tsx";
	return fauxAssistantMessage([
		fauxToolCall("write", { path: own, content: `${label}\n` }),
		fauxToolCall("write", { path: "src/shared.ts", content: `${label}\n` }),
	]);
};

async function settledChildren(parentId: string, count: number): Promise<void> {
	for (let attempt = 0; attempt < 400; attempt++) {
		const children = service.childrenOf(parentId);
		if (
			children.length === count &&
			children.every((child) => {
				const status = child.snapshot?.status;
				return status !== undefined && status !== "queued" && status !== "running";
			})
		)
			return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("parts did not settle");
}

test("the glob matcher: ** spans folders, * and ? stay in one, a literal owns what is below it", () => {
	expect(matchesGlob("src/**", "src/a/b.ts")).toBe(true);
	expect(matchesGlob("src/**", "srcs/a.ts")).toBe(false);
	expect(matchesGlob("**/*.test.ts", "a.test.ts")).toBe(true);
	expect(matchesGlob("**/*.test.ts", "src/deep/a.test.ts")).toBe(true);
	expect(matchesGlob("src/*.ts", "src/a.ts")).toBe(true);
	expect(matchesGlob("src/*.ts", "src/x/a.ts")).toBe(false);
	expect(matchesGlob("src/a?.ts", "src/ab.ts")).toBe(true);
	expect(matchesGlob("src/a?.ts", "src/a/.ts")).toBe(false);
	expect(matchesGlob("a/**/b.ts", "a/b.ts")).toBe(true);
	expect(matchesGlob("a/**/b.ts", "a/x/y/b.ts")).toBe(true);
	expect(matchesGlob("docs/", "docs/api.md")).toBe(true);
	expect(matchesGlob("./docs/api.md", "docs/api.md")).toBe(true);
	expect(matchesGlob("src/api", "src/api/routes.ts")).toBe(true);
	expect(matchesGlob("src/api", "src/apis.ts")).toBe(false);
	expect(matchesGlob("file.(x).ts", "file.(x).ts")).toBe(true);
	expect(globProblem("**")).toContain("whole workspace");
	expect(globProblem("/etc/passwd")).toContain("not relative");
	expect(globProblem("../up/**")).toContain("leaves the workspace");
	expect(globProblem("src/{a,b}.ts")).toContain("braces");
	expect(globProblem("src/**")).toBeUndefined();
	expect(outOfBounds(["src/api/**"], ["src/api/a.ts", "src/shared.ts"])).toEqual(["src/shared.ts"]);
});

test("overlaps come from base files both parts own, the same glob or a literal the other owns", () => {
	const files = ["src/api/a.ts", "src/ui/b.tsx", "src/shared.ts"];
	expect(
		findOverlaps(
			[
				{ label: "A", owns: ["src/api/**"] },
				{ label: "B", owns: ["src/ui/**"] },
			],
			files,
		),
	).toEqual([]);
	expect(
		findOverlaps(
			[
				{ label: "A", owns: ["src/**/*.ts"] },
				{ label: "B", owns: ["src/shared.ts"] },
				{ label: "C", owns: ["src/new/**"] },
				{ label: "D", owns: ["src/new/**"] },
			],
			files,
		),
	).toEqual([
		{ labels: ["A", "B"], files: ["src/shared.ts"], count: 1 },
		{ labels: ["C", "D"], files: ["src/new/**"], count: 1 },
	]);
});

test("overlaps see every base path, and a listing that fails refuses instead of reading as an empty base", async () => {
	const big = tmpDir("pi-par-big-");
	execFileSync("git", ["init", "-q"], { cwd: big });
	const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: big, input: "" })
		.toString()
		.trim();
	const index = Array.from({ length: 200_000 }, (_, i) => `100644 ${blob}\ta/${i}.txt`);
	execFileSync("git", ["update-index", "--index-info"], {
		cwd: big,
		input: [...index, `100644 ${blob}\tz/shared.ts`].join("\n"),
	});
	const files = await listBaseFiles(big);
	expect(files).toHaveLength(200_001);
	const parts = [
		{ label: "A", owns: ["z/**"] },
		{ label: "B", owns: ["**/*.ts"] },
	];
	expect(findOverlaps(parts, files)).toEqual([
		{ labels: ["A", "B"], files: ["z/shared.ts"], count: 1 },
	]);
	await expect(listBaseFiles(tmpDir("pi-par-not-a-repo-"))).rejects.toThrow(
		"Refused: could not list the workspace's files",
	);
}, 60_000);

test("nothing starts before approval; a rejection starts nothing and tells the model why", async () => {
	const parent = await parentSession();
	decide = () => ({ kind: "response", response: { decision: "reject", reason: "Split by layer" } });
	faux.setResponses([fauxAssistantMessage(parallelCall()), fauxAssistantMessage("PARENT_DONE")]);
	await parent.prompt("Build the settings page in parallel.");
	expect(asked).toHaveLength(1);
	expect(asked[0]?.parts.map((part) => [part.label, part.agent, part.owns, part.files])).toEqual([
		["A", "worker", ["src/api/**"], 1],
		["B", "worker", ["src/ui/**"], 1],
	]);
	expect(asked[0]?.budget).toEqual({ turns: 160, used: 0, limit: 100, max: 400 });
	expect(asked[0]?.overlaps).toEqual([]);
	expect(prepared).toHaveLength(0);
	expect(opened).toHaveLength(0);
	expect(service.childrenOf(parent.sessionId)).toHaveLength(0);
	expect(toolResults(parent)[0]).toBe(
		"The user rejected the breakdown: Split by layer Nothing was started. Do not propose the same parts again; address what they said.",
	);
});

test("an overlap is shown to the approver, and an approval that keeps it starts nothing", async () => {
	const parent = await parentSession();
	const overlapping = {
		...BREAKDOWN,
		parts: [
			{ title: "API", task: "Serve.", owns: ["src/api/**", "src/shared.ts"] },
			{ title: "UI", task: "Show.", owns: ["src/**/*.tsx", "src/*.ts"] },
		],
	};
	faux.setResponses([
		fauxAssistantMessage(parallelCall(overlapping)),
		fauxAssistantMessage("DONE"),
	]);
	await parent.prompt("Overlap.");
	expect(asked[0]?.overlaps).toEqual([{ labels: ["A", "B"], files: ["src/shared.ts"], count: 1 }]);
	expect(prepared).toHaveLength(0);
	expect(toolResults(parent)[0]).toContain(
		"Nothing was started: parts still own the same files — A and B (src/shared.ts)",
	);
});

test("approved parts start one at a time in their own worktrees from one base, owns frozen, the contract in every task", async () => {
	const parent = await parentSession();
	decide = () => ({ kind: "response", response: { decision: "approve", raiseTo: 160 } });
	faux.setResponses([
		fauxAssistantMessage(parallelCall()),
		...Array.from({ length: 12 }, () => routed),
	]);
	await parent.prompt("Build it in parallel.");
	await settledChildren(parent.sessionId, 2);
	expect(opened).toHaveLength(1);
	const batch = opened[0];
	if (!batch) throw new Error("expected a batch");
	expect(batch).toMatchObject({
		parentSessionId: parent.sessionId,
		goal: BREAKDOWN.goal,
		contract: BREAKDOWN.contract,
		parts: [
			{ label: "A", title: "API", roleName: "worker", owns: ["src/api/**"] },
			{ label: "B", title: "UI", roleName: "worker", owns: ["src/ui/**"] },
		],
	});
	expect(prepared.map((p) => [p.request.baseKey, p.request.batch])).toEqual([
		[batch.id, { id: batch.id, label: "A" }],
		[batch.id, { id: batch.id, label: "B" }],
	]);
	const children = service.childrenOf(parent.sessionId);
	const profiles = children.map((child) => child.record.info.profile);
	expect(profiles.every(isNodeProfile)).toBe(true);
	expect(profiles).toEqual([
		expect.objectContaining({ access: "isolated", depth: 1, owns: ["src/api/**"] }),
		expect.objectContaining({ access: "isolated", depth: 1, owns: ["src/ui/**"] }),
	]);
	expect(Object.isFrozen((profiles[0] as { owns?: string[] }).owns)).toBe(true);
	expect(children.map((child) => child.record.info.batch)).toEqual([
		{ id: batch.id, kind: "parallel", label: "A" },
		{ id: batch.id, kind: "parallel", label: "B" },
	]);
	for (const child of children) {
		const task = SessionManager.open(child.record.sessionFile)
			.buildSessionContext()
			.messages.find((message) => message.role === "user");
		const body = JSON.stringify(task);
		expect(body).toContain(BREAKDOWN.contract);
		expect(body).toContain(BREAKDOWN.goal);
	}
	const [api, ui] = prepared;
	expect(existsSync(join(api?.cwd ?? "", "src", "api", "routes.ts"))).toBe(true);
	expect(existsSync(join(ui?.cwd ?? "", "src", "ui", "view.tsx"))).toBe(true);
	for (const { cwd: dir } of prepared)
		expect(existsSync(join(dir, "src", "shared.ts"))).toBe(false);
	const blocked = childResults(children[0]?.record.sessionFile ?? "");
	expect(blocked[1]).toContain(
		"Blocked: you own only src/api/**; src/shared.ts belongs to another part",
	);
	expect(toolResults(parent)[0]).toContain(`The user approved 2 parts as batch ${batch.id}`);
	expect(toolResults(parent)[0]).toContain("The request's subagent turn budget is now 160.");
	expect(parent.messages.some((message) => message.role === "custom")).toBe(false);
});

test("Stop batch while a part prepares: its workspace is abandoned, no child starts and the rest are skipped", async () => {
	const parent = await parentSession();
	let release = () => {};
	holdPrepare = new Promise<void>((resolve) => {
		release = resolve;
	});
	faux.setResponses([fauxAssistantMessage(parallelCall()), fauxAssistantMessage("PARENT_DONE")]);
	await parent.prompt("Build it in parallel.");
	for (let attempt = 0; preparing.length === 0 && attempt < 400; attempt++) await Bun.sleep(5);
	expect(preparing[0]?.signal).toBe(batchStop.signal);
	batchStop.abort();
	release();
	for (let attempt = 0; refused.length < 2 && attempt < 400; attempt++) await Bun.sleep(5);
	const stopped = "The batch was stopped before this part started.";
	expect(refused).toEqual([
		{ label: "A", reason: stopped },
		{ label: "B", reason: stopped },
	]);
	expect(preparing).toHaveLength(1);
	expect(abandoned).toEqual(prepared.map((p) => p.cwd));
	expect(service.childrenOf(parent.sessionId)).toHaveLength(0);
});

test("the tool is offered only with an isolation provider and an allowance that spawns isolated work", async () => {
	const plain = await parentSession(null);
	expect(plain.getActiveToolNames()).not.toContain(DELEGATE_PARALLEL_TOOL);
	ceiling = { ...ceiling, access: "verify" };
	const verify = await parentSession();
	expect(verify.getActiveToolNames()).not.toContain(DELEGATE_PARALLEL_TOOL);
	ceiling = { ...ceiling, access: "isolated" };
	const isolated = await parentSession();
	expect(isolated.getActiveToolNames()).toContain(DELEGATE_PARALLEL_TOOL);
	ceiling = { ...ceiling, access: "edit", depth: 0 };
	const flat = await parentSession();
	expect(flat.getActiveToolNames()).not.toContain(DELEGATE_PARALLEL_TOOL);
});

test("checkBreakdown evaluates the user's edits through the live owner", async () => {
	const owner = createSubagents({
		service,
		ceiling: () => ceiling,
		isolation: provider,
	});
	const settingsManager = SettingsManager.inMemory({});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		extensionFactories: [owner.extension],
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const model = runtime.getModel("parfaux", "parfaux");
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
	const three = {
		...BREAKDOWN,
		parts: [...BREAKDOWN.parts, { title: "Shared", task: "Shared types.", owns: ["src/**/*.ts"] }],
	};
	const proposed = await owner.checkBreakdown(three);
	expect(proposed.overlaps.map((overlap) => overlap.labels)).toEqual([["A", "C"]]);
	expect(proposed.budget.turns).toBe(240);
	const edited = await owner.checkBreakdown(three, [
		{ label: "A", owns: ["src/api/**"] },
		{ label: "C", owns: ["src/shared.ts"] },
	]);
	expect(edited.parts.map((part) => [part.label, part.owns, part.files])).toEqual([
		["A", ["src/api/**"], 1],
		["C", ["src/shared.ts"], 1],
	]);
	expect(edited.overlaps).toEqual([]);
	expect(edited.budget.turns).toBe(160);
	await expect(owner.checkBreakdown(three, [{ label: "B", owns: ["src/ui/**"] }])).rejects.toThrow(
		"at least 2 parts",
	);
	await expect(
		owner.checkBreakdown({ ...BREAKDOWN, parts: [{ ...BREAKDOWN.parts[0], owns: ["../x"] }] }),
	).rejects.toThrow("2–4 parts");
	owner.dispose();
});
