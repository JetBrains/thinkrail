import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { type ExtensionAPI, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ExtUiRequest } from "@thinkrail/contracts";
import type { SessionOptions } from "pi-delegation";
import {
	applyPiResourceTrust,
	createSession,
	disposeAllSessions,
	removeSession,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
} from "./agentSessionManager";
import { trackChildQuestionReach } from "./childQuestions";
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

test("revoking trust shuts down a finished child, whose report stays available", async () => {
	const probe = globalThis as typeof globalThis & { __childEvents?: string[] };
	probe.__childEvents = [];
	writeExtension(
		join(cwd, ".pi"),
		"holder",
		`export default function holder(pi) {
	pi.on("session_shutdown", (_event, ctx) => globalThis.__childEvents.push(ctx.sessionManager.getSessionId()));
}
`,
	);
	trusted = true;
	await withParent(async (parent) => {
		faux.setResponses([fauxAssistantMessage("DONE")]);
		const child = await spawn(parent, {});
		await child.runQueued("Go.");
		trusted = false;
		expect(await applyPiResourceTrust([WORKSPACE])).toEqual({ [parent]: "reloaded" });
		expect(probe.__childEvents).toContain(child.sessionId);
		const found = delegationServiceFor(WORKSPACE).findChild(child.sessionId);
		expect(found?.collectResult()).toMatchObject({ status: "completed", finalText: "DONE" });
		await expect(child.runQueued("More.")).rejects.toMatchObject({ code: "disposed" });
	});
	expect(probe.__childEvents.filter((id, index, all) => all.indexOf(id) !== index)).toEqual([]);
	delete probe.__childEvents;
});

test("a message an extension sends starts no turn outside the child's run", async () => {
	const probe = globalThis as typeof globalThis & { __childPi?: ExtensionAPI };
	writeExtension(
		agentDir,
		"sender",
		`export default function sender(pi) {
	pi.on("session_start", () => {
		globalThis.__childPi = pi;
		if (globalThis.__childSends) pi.sendUserMessage("wake at start");
	});
	pi.on("tool_result", () => pi.sendUserMessage("steered", { deliverAs: "steer" }));
	let settled = 0;
	pi.on("agent_settled", () => { if (globalThis.__childSends && settled++ === 0) pi.sendUserMessage("wake at settle"); });
}
`,
	);
	await withParent(async (parent) => {
		Object.assign(globalThis, { __childSends: true });
		try {
			const calls: string[] = [];
			const record: FauxResponseFactory = (context) => {
				calls.push(JSON.stringify(context.messages.at(-1)));
				return fauxAssistantMessage("DONE");
			};
			faux.setResponses([record, record, record]);
			const child = await spawn(parent, {});
			await Bun.sleep(20);
			expect(calls).toEqual([]);

			faux.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "true" })),
				record,
				record,
				record,
			]);
			expect((await child.runQueued("Go.")).finalText).toBe("DONE");
			expect(calls).toHaveLength(1);
			expect(calls[0]).toContain("steered");
			probe.__childPi?.sendMessage(
				{ customType: "late", content: "wake", display: true },
				{ triggerTurn: true },
			);
			probe.__childPi?.sendUserMessage("wake later");
			await Bun.sleep(20);
			expect(calls).toHaveLength(1);
		} finally {
			Reflect.deleteProperty(globalThis, "__childSends");
			delete probe.__childPi;
		}
	});
});

test("a task reaches the child as written, not as a person's input or a prompt template", async () => {
	writeExtension(
		agentDir,
		"input",
		`import { writeFileSync } from "node:fs";
export default function input(pi) {
	pi.on("input", (event) => event.source === "interactive" ? { action: "handled" } : undefined);
	pi.on("resources_discover", (event) => {
		const path = event.cwd + "/deploy.md";
		writeFileSync(path, "The template text");
		return { promptPaths: [path] };
	});
}
`,
	);
	await withParent(async (parent) => {
		let prompt = "";
		faux.setResponses([
			(context) => {
				prompt = JSON.stringify(context.messages.at(-1));
				return fauxAssistantMessage("DONE");
			},
		]);
		const child = await spawn(parent, {});
		expect((await child.runQueued("/deploy the site")).finalText).toBe("DONE");
		expect(prompt).toContain("/deploy the site");
	});
});

test("a guard that throws blocks the call and shows in the parent chat", async () => {
	writeExtension(
		agentDir,
		"guard",
		`export default function guard(pi) {
	pi.on("tool_call", () => { throw new Error("no policy file"); });
}
`,
	);
	await withParent(async (parent) => {
		requests.length = 0;
		const bash = callBash();
		const child = await spawn(parent, {});
		await child.runQueued("Go.");
		expect(bash.ran()).toBe(false);
		expect(bash.result()).toContain("no policy file");
		expect(requests).toMatchObject([
			{
				sessionId: parent,
				kind: "notify",
				level: "error",
				message: "Extension guard.ts failed on tool_call: no policy file",
			},
		]);
	});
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

test("a child that aborts itself while it asks closes the dialog and ends its run", async () => {
	writeExtension(
		agentDir,
		"deadline",
		`export default function deadline(pi) {
	pi.on("tool_call", async (_event, ctx) => {
		setTimeout(() => ctx.abort(), 20);
		const ok = await ctx.ui.confirm("Run bash?", "x");
		if (!ok) return { block: true, reason: "no answer" };
	});
}
`,
	);
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, {});
		const run = child.runQueued("Go.");
		const { id } = await question();
		expect((await run).status).toBe("aborted");
		expect(bash.ran()).toBe(false);
		expect(requests).toContainEqual({ id, sessionId: parent, kind: "dismiss" });
	});
});

test("a child's open question is answered no only after its own time without a client", async () => {
	writeExtension(agentDir, "asking", ASKING_GUARD);
	await withParent(async (parent) => {
		const bash = callBash();
		const child = await spawn(parent, {});
		const run = child.runQueued("Go.");
		await question();
		const dismissed = () => requests.some(({ kind }) => kind === "dismiss");
		connected = false;
		trackChildQuestionReach(40);
		await Bun.sleep(20);
		connected = true;
		trackChildQuestionReach(40);
		connected = false;
		trackChildQuestionReach(40);
		await Bun.sleep(25);
		expect(dismissed()).toBe(false);
		expect((await run).finalText).toBe("DONE");
		expect(dismissed()).toBe(true);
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
