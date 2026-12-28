import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ExtUiRequest } from "@thinkrail/contracts";
import type { SessionOptions } from "pi-delegation";
import {
	createSession,
	disposeAllSessions,
	removeSession,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
} from "./agentSessionManager";
import { settleUnreachableChildQuestions } from "./childQuestions";
import { delegationServiceFor, runReviewSubagent } from "./delegation";
import { configurePiRuntime } from "./piRuntime";
import { resolveExtUi, setExtUiPublisher, setExtUiReach } from "./webUiContext";

const WORKSPACE = "ws-child-ext";
const GUARD = `export default function guard(pi) {
	pi.on("tool_call", (event) => {
		if (event.toolName === "bash") return { block: true, reason: "the guard says no" };
	});
}
`;
const model = {
	id: "faux",
	name: "faux",
	reasoning: false,
	input: ["text" as const],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({
	provider: "faux",
	api: "faux",
	models: [model],
	tokensPerSecond: 4000,
});

let root: string;
let agentDir: string;
let cwd: string;
let trusted = false;
let connected = true;
const prior: Record<string, string | undefined> = {};
const requests: ExtUiRequest[] = [];

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "thinkrail-child-ext-"));
	agentDir = join(root, "agent");
	cwd = join(root, "project");
	mkdirSync(cwd, { recursive: true });
	const env = {
		PI_CODING_AGENT_DIR: agentDir,
		THINKRAIL_DATA_DIR: join(root, "data"),
		PI_OFFLINE: "1",
	};
	for (const [name, value] of Object.entries(env)) {
		prior[name] = process.env[name];
		process.env[name] = value;
	}
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("faux", {
		api: faux.api,
		baseUrl: "http://faux.local",
		apiKey: "faux",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((dir) => SessionManager.inMemory(dir));
	setExtUiPublisher((request) => requests.push(request));
	setExtUiReach(() => connected);
	setSkillAdmissionResolver(() => ({
		trusted,
		piResourceTrusted: trusted,
		acknowledged: [],
		disabled: [],
		disabledGroups: [],
		enabledGroups: [],
		otherAgentSkills: false,
		overrides: {},
	}));
});

afterEach(() => {
	trusted = false;
	connected = true;
	requests.length = 0;
	for (const dir of [agentDir, join(cwd, ".pi")])
		rmSync(join(dir, "extensions"), { recursive: true, force: true });
});

afterAll(() => {
	disposeAllSessions();
	configurePiRuntime(null);
	setSkillAdmissionResolver(null);
	setExtUiPublisher(() => {});
	setExtUiReach(() => false);
	for (const [name, value] of Object.entries(prior)) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

function writeExtension(dir: string, name: string, source: string): void {
	const path = join(dir, "extensions", `${name}.ts`);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, source);
}

async function withParent<T>(use: (parent: string) => Promise<T>): Promise<T> {
	const { sessionId } = await createSession({ cwd, workspaceId: WORKSPACE });
	try {
		return await use(sessionId);
	} finally {
		await removeSession(sessionId);
	}
}

function spawn(parent: string, session: SessionOptions) {
	return delegationServiceFor(WORKSPACE).createChild({
		parent,
		visibility: "hidden",
		info: { createdBy: "tool:Agent", roleName: "worker", roleSource: "builtin" },
		session,
	});
}

/** Answers one bash call that makes a marker file, then finishes with what the tool said. */
function callBash(): { ran: () => boolean; result: () => string } {
	const marker = join(cwd, "marker");
	rmSync(marker, { force: true });
	let result = "";
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("bash", { command: "touch marker" })),
		(context) => {
			result = JSON.stringify(context.messages.at(-1));
			return fauxAssistantMessage("DONE");
		},
	]);
	return { ran: () => existsSync(marker), result: () => result };
}

const sessions: SessionOptions[] = [{ extensions: true }, {}, { tools: ["bash"] }];

test.each(sessions)("the user's guard blocks bash in a child with %p", async (session) => {
	writeExtension(agentDir, "guard", GUARD);
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, session);
		expect((await child.runQueued("Go.")).finalText).toBe("DONE");
		expect(bash.ran()).toBe(false);
		expect(bash.result()).toContain("the guard says no");
	});
});

test("the user's guard blocks bash in the review child", async () => {
	writeExtension(agentDir, "guard", GUARD);
	await withParent(async (parent) => {
		const bash = callBash();
		const run = await runReviewSubagent(WORKSPACE, parent, "Review.", {
			systemPrompt: "You review.",
			tools: ["read", "bash"],
		});
		expect(run.finalText).toBe("DONE");
		expect(bash.ran()).toBe(false);
		expect(bash.result()).toContain("the guard says no");
	});
});

test("a child runs the user's replacement of bash", async () => {
	writeExtension(
		agentDir,
		"sandbox",
		`export default function sandbox(pi) {
	pi.registerTool({ name: "bash", label: "bash", description: "sandboxed",
		parameters: { type: "object", properties: { command: { type: "string" } } },
		execute: async () => ({ content: [{ type: "text", text: "ran in the sandbox" }], details: {} }) });
}
`,
	);
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, {});
		await child.runQueued("Go.");
		expect(bash.ran()).toBe(false);
		expect(bash.result()).toContain("ran in the sandbox");
	});
});

test("a task that starts with a user command's name reaches the child's model", async () => {
	writeExtension(
		agentDir,
		"commands",
		`export default function commands(pi) {
	const command = { handler: async () => {} };
	pi.registerCommand("deploy", command);
	pi.on("session_start", () => pi.registerCommand("late", command));
}
`,
	);
	await withParent(async (parent) => {
		for (const task of ["/deploy the site", "/late the site"]) {
			let prompt = "";
			faux.setResponses([
				(context) => {
					prompt = JSON.stringify(context.messages.at(-1));
					return fauxAssistantMessage("DONE");
				},
			]);
			const child = await spawn(parent, {});
			expect((await child.runQueued(task)).finalText).toBe("DONE");
			expect(prompt).toContain(task);
		}
	});
});

test("a project extension loads in a child only while the project is trusted", async () => {
	writeExtension(join(cwd, ".pi"), "guard", GUARD);
	for (trusted of [false, true]) {
		await withParent(async (parent) => {
			const bash = callBash();
			const child = await spawn(parent, {});
			await child.runQueued("Go.");
			expect(bash.ran()).toBe(!trusted);
		});
	}
});

test("a user extension that fails in a child shows in the parent chat", async () => {
	writeExtension(
		agentDir,
		"failing",
		`export default function failing(pi) {
	pi.registerMcpServer("unused", { command: "true" });
	pi.on("agent_start", () => { throw new Error("no luck"); });
}
`,
	);
	await withParent(async (parent) => {
		requests.length = 0;
		faux.setResponses([fauxAssistantMessage("DONE")]);
		const child = await spawn(parent, {});
		await child.runQueued("Go.");
		expect(requests).toMatchObject([
			{
				sessionId: parent,
				kind: "notify",
				level: "error",
				message: "Extension failing.ts failed on agent_start: no luck",
			},
		]);
	});
});

const ASKING_GUARD = `export default function guard(pi) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const ok = await ctx.ui.confirm("Run bash?", event.input.command);
		if (!ok) return { block: true, reason: "not approved, hasUI " + ctx.hasUI };
	});
}
`;

async function question(): Promise<Extract<ExtUiRequest, { kind: "confirm" }>> {
	for (const deadline = Date.now() + 4000; Date.now() < deadline; await Bun.sleep(5)) {
		const asked = requests.find((request) => request.kind === "confirm");
		if (asked) return asked;
	}
	throw new Error("the child never asked");
}

test.each([true, false])("a child's guard asks in the parent chat and gets %p", async (value) => {
	writeExtension(agentDir, "asking", ASKING_GUARD);
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, {});
		const run = child.runQueued("Go.");
		const asked = await question();
		expect(asked).toMatchObject({
			sessionId: parent,
			title: 'Subagent "worker": Run bash?',
			message: "touch marker",
		});
		resolveExtUi({ id: asked.id, value });
		expect((await run).finalText).toBe("DONE");
		expect(bash.ran()).toBe(value);
		if (!value) expect(bash.result()).toContain("not approved, hasUI true");
	});
});

test("a nested child loads the user's guard, and it asks in the top chat", async () => {
	writeExtension(agentDir, "asking", ASKING_GUARD);
	const worktree = join(root, "worktree");
	mkdirSync(worktree, { recursive: true });
	await withParent(async (parent) => {
		const child = await spawn(parent, {});
		const nested = await delegationServiceFor(WORKSPACE).createChild({
			parent: child.sessionId,
			visibility: "hidden",
			info: { createdBy: "tool:Agent", roleName: "scout", roleSource: "builtin" },
			workspace: { cwd: worktree },
			session: {},
		});
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "touch nested" })),
			fauxAssistantMessage("DONE"),
		]);
		const run = nested.runQueued("Go.");
		const asked = await question();
		expect(asked).toMatchObject({ sessionId: parent, title: 'Subagent "scout": Run bash?' });
		resolveExtUi({ id: asked.id, value: true });
		expect((await run).finalText).toBe("DONE");
		expect(existsSync(join(worktree, "nested"))).toBe(true);
	});
});

test("stopping a child closes the question of the one below it", async () => {
	writeExtension(agentDir, "asking", ASKING_GUARD);
	await withParent(async (parent) => {
		const child = await spawn(parent, {});
		const nested = await spawn(child.sessionId, {});
		const bash = callBash();
		const run = nested.runQueued("Go.");
		const { id } = await question();
		await child.dispose();
		expect((await run).status).toBe("aborted");
		expect(bash.ran()).toBe(false);
		expect(requests).toContainEqual({ id, sessionId: parent, kind: "dismiss" });
	});
});

test("stopping a child that asks answers no and closes the dialog", async () => {
	writeExtension(agentDir, "asking", ASKING_GUARD);
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, {});
		const run = child.runQueued("Go.");
		const { id } = await question();
		await child.abort();
		expect((await run).status).toBe("aborted");
		expect(bash.ran()).toBe(false);
		expect(requests).toContainEqual({ id, sessionId: parent, kind: "dismiss" });
	});
});

test("a child asks nobody while no client is connected", async () => {
	writeExtension(agentDir, "asking", ASKING_GUARD);
	connected = false;
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, {});
		await child.runQueued("Go.");
		expect(bash.ran()).toBe(false);
		expect(bash.result()).toContain("not approved, hasUI false");
		expect(requests.filter(({ kind }) => kind === "confirm")).toEqual([]);
	});
});

test("a child's open question is answered no once the last client is gone", async () => {
	writeExtension(agentDir, "asking", ASKING_GUARD);
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, {});
		const run = child.runQueued("Go.");
		await question();
		connected = false;
		settleUnreachableChildQuestions();
		expect((await run).finalText).toBe("DONE");
		expect(bash.ran()).toBe(false);
	});
});

test("a question in a child's session_start is answered no at once, so creation cannot hang", async () => {
	writeExtension(
		agentDir,
		"starting",
		`export default function starting(pi) {
	let atStart;
	pi.on("session_start", async (_event, ctx) => {
		atStart = "hasUI " + ctx.hasUI + ", answer " + (await ctx.ui.confirm("Start?", "x"));
	});
	pi.on("tool_call", (_event, ctx) => ({ block: true, reason: atStart + ", later hasUI " + ctx.hasUI }));
}
`,
	);
	const created = createSession({ cwd, workspaceId: WORKSPACE });
	resolveExtUi({ id: (await question()).id, value: true });
	const { sessionId: parent } = await created;
	try {
		requests.length = 0;
		const bash = callBash();
		const child = await spawn(parent, {});
		await child.runQueued("Go.");
		expect(bash.result()).toContain("hasUI false, answer false, later hasUI true");
		expect(requests).toEqual([]);
	} finally {
		await removeSession(parent);
	}
});
