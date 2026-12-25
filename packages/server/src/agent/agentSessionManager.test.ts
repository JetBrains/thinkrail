import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	getCurrentSystemPrompt,
	getCurrentTools,
	InMemoryCredentialStore,
	type Model,
	type ModelsRefreshResult,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
	AgentSession,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
	AgentSettlement,
	ExtUiRequest,
	ImageContent,
	SessionStateRecord,
	SessionSummary,
} from "@thinkrail/contracts";
import {
	isRefImage,
	readToolResponseMessage,
	TOOL_RESPONSE_CUSTOM_TYPE,
} from "@thinkrail/contracts";
import { interactiveTools } from "../extensions";
import { defaultSessionDirFor, writeFixtureSession } from "../history/testFixtures";
import { resetImages, serveImage, setImageSource } from "../images";
import { setTrashImplementationForTests } from "../trash";
import {
	abortSession,
	acknowledgeCompletion,
	buildSessionSettings,
	clampThinkingForModel,
	clearQueueSession,
	compactSession,
	createSession,
	deleteSession,
	disposeAllSessions,
	ensureSessionAttached,
	followUpSession,
	getSessionCommands,
	getSessionMessages,
	getSessionState,
	getSessionStats,
	hasActivelyWorkingSession,
	hasSession,
	initializeSessionStates,
	isHostMessagePending,
	listAvailableModels,
	listSessionStates,
	listSessions,
	markWorkspaceRead,
	markWorkspaceUnread,
	nudgeSession,
	promptSession,
	readFinalAssistantTexts,
	refreshAgentReviewTool,
	refreshAvailableModels,
	refreshExtensionTools,
	refreshSkillAdmission,
	refreshSubagentTools,
	reloadSessionResources,
	removeQueuedSession,
	removeSession,
	removeWorkspaceSessions,
	renameSession,
	requestSessionReload,
	respondToTool,
	sendHostMessageToSession,
	sessionCompletionOf,
	sessionImageSource,
	setAgentReviewEnabledResolver,
	setSessionCreatedPublisher,
	setSessionDeletedPublisher,
	setSessionManagerFactory,
	setSessionProjectResolver,
	setSessionPublisher,
	setSessionStatePublisher,
	setSkillAdmissionResolver,
	setSubagentEnabledResolver,
	setSubagentsEnabledResolver,
	settleCredentialWritesForShutdown,
	settleSessionsForShutdown,
	steerSession,
	toWireModel,
} from "./agentSessionManager";
import { writeCacheWarmingMode } from "./cacheWarming";
import { setDisabledExtensionsResolver } from "./extensions";
import { setGuestApprovalStore } from "./guestPolicy";
import { configurePiRuntime } from "./piRuntime";
import { admissionContextFor } from "./skillAdmission";
import { assessRespondability, TOOL_RESPONSE_STOPPED_ERROR } from "./toolResponses";
import {
	cancelExtUiForSession,
	createWebUiContext,
	pendingExtUiDialog,
	resolveExtUi,
	setExtUiPublisher,
} from "./webUiContext";

const ALL_INTERACTIVE = interactiveTools(() => false);

function modelDef(id: string) {
	return {
		id,
		name: id,
		reasoning: false,
		input: ["text"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100_000,
		maxTokens: 4096,
	};
}

const fauxA = createFauxCore({
	provider: "fauxa",
	api: "fauxa",
	models: [modelDef("fauxa")],
	tokensPerSecond: 2000,
});
const fauxB = createFauxCore({
	provider: "fauxb",
	api: "fauxb",
	models: [modelDef("fauxb")],
	tokensPerSecond: 2000,
});
const fauxC = createFauxCore({
	provider: "fauxc",
	api: "fauxc",
	models: [modelDef("fauxc")],
	tokensPerSecond: 2000,
});

const cfg = (faux: typeof fauxA, id: string) => ({
	api: faux.api,
	baseUrl: "http://faux.local",
	apiKey: "faux",
	streamSimple: faux.streamSimple,
	models: [{ ...modelDef(id), api: faux.api }],
});

const events = new Map<string, unknown[]>();
const seen = (id: string) => JSON.stringify(events.get(id) ?? []);

function subagentToolState(context: TranscriptContext): string {
	const names = new Set(getCurrentTools(context.messages).map((tool) => tool.name));
	return names.has("Agent") && names.has("get_subagent_result") ? "SUBAGENTS_ON" : "SUBAGENTS_OFF";
}

function reviewToolState(context: TranscriptContext): string {
	const names = new Set(getCurrentTools(context.messages).map((tool) => tool.name));
	const toolActive = names.has("request_review");
	// The guidance must track the tool: setActiveToolsByName rebuilds the prompt from active tools only.
	const guidanceInPrompt = getCurrentSystemPrompt(context.messages).includes("request_review");
	if (toolActive && guidanceInPrompt) return "REVIEW_ON";
	if (!toolActive && !guidanceInPrompt) return "REVIEW_OFF";
	return "REVIEW_INCONSISTENT";
}

const tmpDirs: string[] = [];
function tmpCwd(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

function installAskToolGate(
	name: string,
	hook: "tool_call" | "agent_settled" | "before_agent_start" = "tool_call",
	dialog = false,
): {
	startedPath: string;
	holdAgain: () => void;
	release: () => void;
	remove: () => void;
} {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	if (!agentDir) throw new Error("agent dir not isolated");
	const controlDir = tmpCwd(`trpi-${name}-`);
	const startedPath = join(controlDir, "started");
	const releasePath = join(controlDir, "release");
	const extensionPath = join(agentDir, "extensions", `${name}.ts`);
	mkdirSync(dirname(extensionPath), { recursive: true });
	writeFileSync(
		extensionPath,
		[
			'import { existsSync, writeFileSync } from "node:fs";',
			'import { setTimeout as sleep } from "node:timers/promises";',
			'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
			"export default function (pi: ExtensionAPI) {",
			...(dialog
				? [
						'pi.on("input", async e => {',
						'  if (e.text === "handled") return { action: "handled" };',
						'  if (e.text === "stop me") {',
						`    writeFileSync(${JSON.stringify(`${startedPath}.input`)}, "");`,
						`    while (!existsSync(${JSON.stringify(releasePath)})) await sleep(2);`,
						'    pi.sendMessage({customType:"late",content:"WITHDRAWN_DIALOG",display:true},{triggerTurn:true});',
						"  }",
						`  if (e.text === "prefix keeper") writeFileSync(${JSON.stringify(`${startedPath}.repeated`)}, "");`,
						'  if (e.text !== "start") return { action: "transform", text: "prefix " + e.text };',
						"});",
					]
				: []),
			`\tpi.on("${hook}", async (event, ctx) => {`,
			...(dialog
				? [
						`if (!existsSync(${JSON.stringify(startedPath)})) await ctx.ui.select("Pick", ["yes", "no"]);`,
					]
				: []),
			'\t\tif (event.type === "tool_call" && event.toolName !== "ask_user_question") return;',
			`\t\twriteFileSync(${JSON.stringify(startedPath)}, "");`,
			`\t\twhile (!existsSync(${JSON.stringify(releasePath)})) await sleep(2);`,
			"\t});",
			"}",
			"",
		].join("\n"),
	);
	return {
		startedPath,
		holdAgain: () => {
			rmSync(startedPath);
			rmSync(releasePath);
		},
		release: () => writeFileSync(releasePath, ""),
		remove: () => rmSync(extensionPath, { force: true }),
	};
}

function storedSessionName(path: string): string | undefined {
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line) continue;
		const entry = JSON.parse(line) as { type?: string; name?: string };
		if (entry.type === "session_info") return entry.name;
	}
	return undefined;
}

function installSessionNamer(fileName: string, name: string): { remove: () => void } {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	if (!agentDir) throw new Error("agent dir not isolated");
	const extensionPath = join(agentDir, "extensions", `${fileName}.ts`);
	mkdirSync(dirname(extensionPath), { recursive: true });
	writeFileSync(
		extensionPath,
		[
			'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
			"export default function (pi: ExtensionAPI) {",
			'\tpi.on("input", () => {',
			`\t\tpi.setSessionName(${JSON.stringify(name)});`,
			"\t});",
			"}",
			"",
		].join("\n"),
	);
	return { remove: () => rmSync(extensionPath, { force: true }) };
}

function installInputSwallower(name: string, marker: string, result = '{ action: "handled" }') {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	if (!agentDir) throw new Error("agent dir not isolated");
	const extensionPath = join(agentDir, "extensions", `${name}.ts`);
	mkdirSync(dirname(extensionPath), { recursive: true });
	writeFileSync(
		extensionPath,
		[
			'import {existsSync, writeFileSync} from "node:fs";',
			'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
			"export default function (pi: ExtensionAPI) {",
			'\tpi.on("input", async (event) => {',
			`\t\tif (!event.text.includes(${JSON.stringify(marker)})) return;`,
			`\t\twriteFileSync(${JSON.stringify(`${extensionPath}.started`)}, "");`,
			`\t\twhile (existsSync(${JSON.stringify(`${extensionPath}.hold`)})) await new Promise(resolve=>setTimeout(resolve,2));`,
			`\t\treturn ${result};`,
			"\t});",
			"}",
			"",
		].join("\n"),
	);
	return {
		started: `${extensionPath}.started`,
		hold: `${extensionPath}.hold`,
		remove: () => {
			for (const file of [extensionPath, `${extensionPath}.started`, `${extensionPath}.hold`])
				rmSync(file, { force: true });
		},
	};
}

function installStartupHold(name: string) {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	if (!agentDir) throw new Error("agent dir not isolated");
	const extensionPath = join(agentDir, "extensions", `${name}.ts`);
	const [started, hold] = [`${extensionPath}.started`, `${extensionPath}.hold`];
	mkdirSync(dirname(extensionPath), { recursive: true });
	writeFileSync(
		extensionPath,
		[
			'import { existsSync, writeFileSync } from "node:fs";',
			"export default function (pi) {",
			'\tpi.on("before_agent_start", async () => {',
			`\t\twriteFileSync(${JSON.stringify(started)}, "");`,
			`\t\twhile (existsSync(${JSON.stringify(hold)})) await new Promise((resolve) => setTimeout(resolve, 2));`,
			"\t});",
			"}",
			"",
		].join("\n"),
	);
	return {
		started,
		hold,
		remove: () => {
			for (const file of [extensionPath, started, hold]) rmSync(file, { force: true });
		},
	};
}

function installStalledAskResultHook(name: string): { startedPath: string; remove: () => void } {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	if (!agentDir) throw new Error("agent dir not isolated");
	const controlDir = tmpCwd(`trpi-${name}-`);
	const startedPath = join(controlDir, "started");
	const extensionPath = join(agentDir, "extensions", `${name}.ts`);
	mkdirSync(dirname(extensionPath), { recursive: true });
	writeFileSync(
		extensionPath,
		[
			'import { writeFileSync } from "node:fs";',
			'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
			"export default function (pi: ExtensionAPI) {",
			'\tpi.on("tool_result", async (event, ctx) => {',
			'\t\tif (event.toolName !== "ask_user_question") return;',
			`\t\twriteFileSync(${JSON.stringify(startedPath)}, "");`,
			"\t\tif (!ctx.signal.aborted) {",
			"\t\t\tawait new Promise<void>((resolve) =>",
			'\t\t\t\tctx.signal.addEventListener("abort", () => resolve(), { once: true }),',
			"\t\t\t);",
			"\t\t}",
			'\t\treturn { content: [{ type: "text", text: "post-tool result replaced" }] };',
			"\t});",
			"}",
			"",
		].join("\n"),
	);
	return {
		startedPath,
		remove: () => rmSync(extensionPath, { force: true }),
	};
}

async function waitForPath(path: string): Promise<void> {
	for (let attempt = 0; attempt < 200; attempt++) {
		if (existsSync(path)) return;
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
	throw new Error(`Timed out waiting for ${path}`);
}

function gatedQuestionAnswer() {
	return {
		cancelled: false,
		answers: [
			{
				questionIndex: 0,
				question: "Which runtime?",
				kind: "option",
				answer: "Bun",
			},
		],
	};
}

function gatedQuestionMessage(toolCallId: string, stopReason?: "length") {
	const call = fauxToolCall(
		"ask_user_question",
		{
			questions: [
				{
					question: "Which runtime?",
					header: "Runtime",
					options: [
						{ label: "Bun", description: "fast" },
						{ label: "Node", description: "compatible" },
					],
				},
			],
		},
		{ id: toolCallId },
	);
	return stopReason ? fauxAssistantMessage(call, { stopReason }) : fauxAssistantMessage(call);
}

let priorAgentDir: string | undefined;
let priorDataDir: string | undefined;
let priorOffline: string | undefined;
let runtime: ModelRuntime;

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = tmpCwd("trpi-agentdir-");
	priorDataDir = process.env.THINKRAIL_DATA_DIR;
	process.env.THINKRAIL_DATA_DIR = tmpCwd("trpi-data-");

	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";

	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("fauxa", cfg(fauxA, "fauxa"));
	runtime.registerProvider("fauxb", cfg(fauxB, "fauxb"));

	configurePiRuntime(runtime);
	setSessionManagerFactory(() => SessionManager.inMemory());
	setSessionProjectResolver((workspaceId) => `project-${workspaceId}`);
	setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
	setSessionPublisher(({ sessionId, event }) => {
		const list = events.get(sessionId) ?? [];
		list.push(event);
		events.set(sessionId, list);
	});
});

afterAll(() => {
	disposeAllSessions();
	setSkillAdmissionResolver(() => admissionContextFor(undefined));
	setSessionPublisher(() => {});
	setSessionProjectResolver(() => null);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	configurePiRuntime(null);
	for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
	if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	if (priorDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = priorDataDir;
	if (priorOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = priorOffline;
});

test("host shutdown settles credential writes on a live chat's retained runtime, not only the active one", async () => {
	const s = await createSession({
		cwd: tmpCwd("trpi-settle-creds-"),
		workspaceId: "ws-settle-creds",
		model: toWireModel(fauxA.getModel()),
	});
	const retained = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	const liveSettle = jest.spyOn(runtime, "settleCredentialWrites");
	const activeSettle = jest.spyOn(retained, "settleCredentialWrites");
	configurePiRuntime(retained);
	try {
		await settleCredentialWritesForShutdown();
		expect(liveSettle).toHaveBeenCalledTimes(1);
		expect(activeSettle).toHaveBeenCalledTimes(1);
	} finally {
		configurePiRuntime(runtime);
		liveSettle.mockRestore();
		activeSettle.mockRestore();
		await removeSession(s.sessionId);
	}
});

test("session creation publishes a domain summary for other frontends", async () => {
	const published: SessionSummary[] = [];
	setSessionCreatedPublisher((summary) => published.push(summary));
	try {
		const created = await createSession({
			cwd: tmpCwd("trpi-created-push-"),
			workspaceId: "ws-created-push",
			model: toWireModel(fauxA.getModel()),
		});
		expect(published).toHaveLength(1);
		expect(published[0]).toMatchObject({
			sessionId: created.sessionId,
			workspaceId: "ws-created-push",
			title: "",
			live: true,
		});
		await removeSession(created.sessionId);
	} finally {
		setSessionCreatedPublisher(() => {});
	}
});

test("concurrent idle nudges reserve one prompt and queue the later wake-up", async () => {
	fauxA.setResponses([fauxAssistantMessage("FIRST_NUDGE"), fauxAssistantMessage("SECOND_NUDGE")]);
	const session = await createSession({
		cwd: tmpCwd("trpi-nudge-admission-"),
		workspaceId: "ws-nudge-admission",
		model: toWireModel(fauxA.getModel()),
	});
	const first = nudgeSession(session.sessionId, "host", "[thinkrail:todo-nudge] first");
	const second = nudgeSession(session.sessionId, "host", "[thinkrail:todo-nudge] second");
	expect(first.disposition).toBe("prompted");
	expect(second.disposition).toBe("queued");
	await second.send();
	await first.send();
	expect(seen(session.sessionId)).toContain("FIRST_NUDGE");
	expect(seen(session.sessionId)).toContain("SECOND_NUDGE");
	await removeSession(session.sessionId);
});

test("two sessions in two worktrees stream independently; disposing one leaves the other working", async () => {
	fauxA.setResponses([fauxAssistantMessage("ALPHA_REPLY")]);
	fauxB.setResponses([fauxAssistantMessage("BRAVO_REPLY")]);

	const a = await createSession({
		cwd: tmpCwd("trpi-a-"),
		workspaceId: "ws-a",
		model: toWireModel(fauxA.getModel()),
	});
	const b = await createSession({
		cwd: tmpCwd("trpi-b-"),
		workspaceId: "ws-b",
		model: toWireModel(fauxB.getModel()),
	});
	expect(a.sessionId).not.toBe(b.sessionId);

	await Promise.all([
		promptSession(a.sessionId, "host", "hello A"),
		promptSession(b.sessionId, "host", "hello B"),
	]);

	expect(seen(a.sessionId)).toContain("ALPHA_REPLY");
	expect(seen(a.sessionId)).not.toContain("BRAVO_REPLY");
	expect(seen(b.sessionId)).toContain("BRAVO_REPLY");
	expect(seen(b.sessionId)).not.toContain("ALPHA_REPLY");

	const aEventsBefore = (events.get(a.sessionId) ?? []).length;
	const removing = removeSession(a.sessionId);
	fauxB.appendResponses([fauxAssistantMessage("BRAVO_AGAIN")]);
	await promptSession(b.sessionId, "host", "again B");
	await removing;

	expect(seen(b.sessionId)).toContain("BRAVO_AGAIN");
	expect((events.get(a.sessionId) ?? []).length).toBe(aEventsBefore);
});

test.each([
	"removeSession",
	"removeWorkspaceSessions",
	"deleteSession",
	"settleSessionsForShutdown",
	"disposeAllSessions",
])("%s cannot restart a queued continuation after aborting a native tool", async (teardown) => {
	const cwd = tmpCwd("trpi-teardown-queue-");
	const workspaceId = `ws-teardown-queue-${teardown}`;
	const startedPath = join(cwd, "started");
	const releasePath = join(cwd, "release");
	let continuationCalls = 0;
	fauxA.setResponses([
		fauxAssistantMessage(
			fauxToolCall("bash", {
				command: `touch '${startedPath}'; while ! test -f '${releasePath}'; do sleep 0.02; done`,
			}),
		),
		() => {
			continuationCalls++;
			return fauxAssistantMessage("QUEUED_CONTINUATION_RAN");
		},
	]);
	setSessionManagerFactory((sessionCwd) => SessionManager.inMemory(sessionCwd));
	const session = await createSession({ cwd, workspaceId, model: toWireModel(fauxA.getModel()) });
	const prompting = promptSession(session.sessionId, "host", "Wait in the native tool.");
	prompting.catch(() => {});
	try {
		await waitForPath(startedPath);
		await followUpSession(session.sessionId, "host", "QUEUED_FOLLOW_UP");
		expect((await getSessionMessages(session.sessionId, workspaceId, cwd)).summary).toMatchObject({
			isStreaming: true,
			queue: { steering: [], followUp: ["QUEUED_FOLLOW_UP"] },
		});
		switch (teardown) {
			case "removeSession":
				await removeSession(session.sessionId);
				break;
			case "removeWorkspaceSessions":
				await removeWorkspaceSessions(workspaceId);
				break;
			case "deleteSession":
				await deleteSession(session.sessionId, workspaceId, cwd);
				break;
			case "settleSessionsForShutdown":
				await settleSessionsForShutdown();
				break;
			case "disposeAllSessions":
				disposeAllSessions();
				break;
		}
		await prompting;
		expect(continuationCalls).toBe(0);
		expect(seen(session.sessionId)).not.toContain("QUEUED_CONTINUATION_RAN");
	} finally {
		writeFileSync(releasePath, "");
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("an async agent_settled hook cannot expose a provisional completion for Settle", () =>
	withFreshDataDir(async () => {
		await initializeSessionStates([]);
		const gate = installAskToolGate("hold-settlement", "agent_settled");
		const workspace = { id: "ws-hook", projectId: "project-ws-hook", cwd: tmpCwd("trpi-hook-") };
		const { sessionId } = await createSession({
			cwd: workspace.cwd,
			workspaceId: workspace.id,
			model: toWireModel(fauxA.getModel()),
		});
		fauxA.setResponses([fauxAssistantMessage("done")]);
		const turn = promptSession(sessionId, "host", "Work");
		try {
			await waitForPath(gate.startedPath);
			expect(hasActivelyWorkingSession(workspace.id)).toBe(true);
			expect((await listSessions(workspace.id, workspace.cwd))[0]?.isStreaming).toBe(true);
			expect((await listSessionStates([workspace]))[0]?.state).toMatchObject({
				execution: "running",
				completion: null,
				completionUnread: false,
			});
			expect(await markWorkspaceRead(workspace)).toEqual([]);
			gate.release();
			await turn;
			await abortSession(sessionId, true);
			expect(getSessionState(sessionId)).toMatchObject({
				execution: "idle",
				completion: { outcome: "succeeded" },
				completionUnread: true,
			});
		} finally {
			gate.release();
			gate.remove();
			await turn.catch(() => {});
			await removeSession(sessionId);
		}
	}));

async function waitForNextSettlement(sessionId: string, count = 2): Promise<void> {
	for (let i = 0; i < 500; i++) {
		if (
			(events.get(sessionId) ?? []).filter(
				(event) => (event as { type: string }).type === "agent_settled",
			).length >= count
		)
			return;
		await Bun.sleep(2);
	}
	throw new Error("The next turn did not settle");
}

test.each(["steer", "nudge", "repeat nudge"])(
	"%s during an async agent_settled hook starts a new turn after the hook",
	(input) =>
		withFreshDataDir(async () => {
			const gate = installAskToolGate("hold-input", "agent_settled");
			const cwd = tmpCwd("trpi-settled-input-");
			const workspaceId = "ws-settled-input";
			const { sessionId } = await createSession({
				cwd,
				workspaceId,
				model: toWireModel(fauxA.getModel()),
			});
			fauxA.setResponses([fauxAssistantMessage("FIRST_REPLY"), fauxAssistantMessage("NEXT_REPLY")]);
			const turn =
				input === "repeat nudge"
					? nudgeSession(sessionId, "host", "[thinkrail:todo-nudge] first").send()
					: promptSession(sessionId, "host", "First");
			try {
				await waitForPath(gate.startedPath);
				const { summary } = await getSessionMessages(sessionId, workspaceId, cwd);
				expect(summary.isStreaming).toBe(true);
				if (input === "steer") await steerSession(sessionId, "host", "Next");
				else await nudgeSession(sessionId, "host", "[thinkrail:todo-nudge] next").send();
				expect(seen(sessionId)).not.toContain("NEXT_REPLY");
				gate.release();
				await turn;
				await waitForNextSettlement(sessionId);
				expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 0 });
				expect(seen(sessionId)).toContain("NEXT_REPLY");
			} finally {
				gate.release();
				await turn.catch(() => {});
				gate.remove();
				await removeSession(sessionId);
			}
		}),
);

test("Stop restores both lanes with images during a nudge-started settlement hook", () =>
	withFreshDataDir(async () => {
		const gate = installAskToolGate("stop-settlement", "agent_settled");
		const cwd = tmpCwd("trpi-stop-hook-");
		const workspaceId = "ws-stop-hook";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const images = [
			{ type: "image", data: "AA==", mimeType: "image/png" },
		] satisfies ImageContent[];
		fauxA.setResponses([fauxAssistantMessage("FIRST"), fauxAssistantMessage("UNEXPECTED")]);
		const turn = nudgeSession(sessionId, "host", "[thinkrail:todo-nudge] first").send();
		try {
			await waitForPath(gate.startedPath);
			await steerSession(sessionId, "host", "next", images);
			const text = "[thinkrail:todo-nudge] another";
			await nudgeSession(sessionId, "host", text, images).send();
			await followUpSession(sessionId, "host", "remove me");
			expect(await removeQueuedSession(sessionId, "followUp", 1)).toEqual({
				removed: { text: "remove me" },
				queue: { steering: ["next"], followUp: [text], hasImages: true },
			});
			expect(
				(await getSessionMessages(sessionId, workspaceId, cwd)).summary.state?.queuedCount,
			).toBe(2);
			expect(() => clearQueueSession(sessionId, true)).toThrow(
				"Cannot restore queued image messages as text",
			);
			const restored = await abortSession(sessionId, true);
			gate.release();
			await turn;
			expect(restored).toEqual({
				steering: [{ text: "next", images }],
				followUp: [{ text, images }],
			});
			expect(seen(sessionId)).not.toContain("UNEXPECTED");
			expect(getSessionState(sessionId)).toMatchObject({
				completion: { outcome: "cancelled" },
				completionUnread: false,
			});
		} finally {
			gate.release();
			await turn.catch(() => {});
			gate.remove();
			await removeSession(sessionId);
		}
	}));

test.each(["steer", "prompt", "followUp", "nudge"])(
	"%s stays behind earlier same-lane input while the Interrupt replacement starts",
	(method) =>
		withFreshDataDir(async () => {
			const gate = installAskToolGate("hold-replacement", "before_agent_start");
			const cwd = tmpCwd("trpi-handoff-order-");
			const workspaceId = "ws-handoff-order";
			const { sessionId } = await createSession({
				cwd,
				workspaceId,
				model: toWireModel(fauxA.getModel()),
			});
			const steering = method === "steer" || method === "prompt";
			fauxA.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("NEXT")));
			try {
				await abortSession(sessionId);
				await (steering ? steerSession : followUpSession)(sessionId, "host", "EARLIER_INPUT");
				await promptSession(sessionId, "host", "REPLACEMENT");
				await waitForPath(gate.startedPath);
				if (method === "nudge") await nudgeSession(sessionId, "host", "LATER_INPUT").send();
				else if (method === "prompt") await promptSession(sessionId, "host", "LATER_INPUT");
				else await (steering ? steerSession : followUpSession)(sessionId, "host", "LATER_INPUT");
				const { summary } = await getSessionMessages(sessionId, workspaceId, cwd);
				gate.release();
				await waitForNextSettlement(sessionId, 1);
				const { messages } = await getSessionMessages(sessionId, workspaceId, cwd);
				expect(JSON.stringify(messages).match(/REPLACEMENT|EARLIER_INPUT|LATER_INPUT/g)).toEqual([
					"REPLACEMENT",
					"EARLIER_INPUT",
					"LATER_INPUT",
				]);
				expect(summary.queue?.[steering ? "steering" : "followUp"]).toEqual([
					"EARLIER_INPUT",
					"LATER_INPUT",
				]);
			} finally {
				gate.release();
				gate.remove();
				await removeSession(sessionId);
			}
		}),
);

test.each(["follow-up", "preparing steer"])(
	"a host follow-up stays behind an earlier %s during settlement",
	(scenario) =>
		withFreshDataDir(async () => {
			const gate = installAskToolGate("hold-host-order", "agent_settled");
			const preparing = Promise.withResolvers<void>();
			const allow = Promise.withResolvers<void>();
			const original = AgentSession.prototype.prompt;
			const probe = jest.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
				this: AgentSession,
				text,
				options,
			) {
				if (scenario === "preparing steer" && text === "EARLIER_INPUT") {
					preparing.resolve();
					await allow.promise;
				}
				return original.call(this, text, options);
			});
			const cwd = tmpCwd("trpi-settle-order-");
			const workspaceId = "ws-settle-order";
			const { sessionId } = await createSession({
				cwd,
				workspaceId,
				model: toWireModel(fauxA.getModel()),
			});
			fauxA.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("NEXT")));
			const first = promptSession(sessionId, "host", "start");
			try {
				await waitForPath(gate.startedPath);
				if (scenario === "preparing steer") {
					await steerSession(sessionId, "host", "EARLIER_INPUT");
					gate.release();
					await preparing.promise;
				} else await followUpSession(sessionId, "host", "EARLIER_INPUT");
				const host = sendHostMessageToSession(sessionId, "host", "test-host", "LATER_HOST", {});
				allow.resolve();
				gate.release();
				await Promise.all([first, host]);
				await waitForNextSettlement(sessionId);
				const { messages } = await getSessionMessages(sessionId, workspaceId, cwd);
				expect(JSON.stringify(messages).match(/EARLIER_INPUT|LATER_HOST/g)).toEqual([
					"EARLIER_INPUT",
					"LATER_HOST",
				]);
			} finally {
				probe.mockRestore();
				allow.resolve();
				gate.release();
				await first.catch(() => {});
				gate.remove();
				await removeSession(sessionId);
			}
		}),
);

test.each(["before", "after", "initially empty", "last removed", "composer drained"])(
	"Interrupt takes priority over both staged lanes (%s)",
	(timing) =>
		withFreshDataDir(async () => {
			const gate = installAskToolGate("interrupt-settlement", "agent_settled");
			const cwd = tmpCwd("trpi-interrupt-hook-");
			const workspaceId = "ws-interrupt-hook";
			const { sessionId } = await createSession({
				cwd,
				workspaceId,
				model: toWireModel(fauxA.getModel()),
			});
			const started = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			fauxA.setResponses([
				fauxAssistantMessage("FIRST"),
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("SECOND");
				},
			]);
			const turn = promptSession(sessionId, "host", "First");
			let interrupt: Promise<void> | undefined;
			try {
				await waitForPath(gate.startedPath);
				if (timing === "last removed") await steerSession(sessionId, "host", "discard");
				const abortBeforeQueueing = timing !== "before" && timing !== "after";
				if (abortBeforeQueueing) {
					await abortSession(sessionId);
					if (timing === "composer drained") clearQueueSession(sessionId, true);
					if (timing === "last removed") await removeQueuedSession(sessionId, "steering", 0);
				}
				await steerSession(sessionId, "host", "earlier");
				await followUpSession(sessionId, "host", "later");
				if (!abortBeforeQueueing) await abortSession(sessionId);
				if (timing !== "before") {
					gate.release();
					await turn;
				}
				interrupt = promptSession(sessionId, "host", "interrupt");
				gate.release();
				await started.promise;
				const { summary, messages } = await getSessionMessages(sessionId, workspaceId, cwd);
				const users = messages.filter((message) => message.role === "user");
				expect(JSON.stringify(users.at(-2))).toContain("interrupt");
				expect(JSON.stringify(users.at(-1))).toContain("earlier");
				expect(summary.queue).toEqual({ steering: [], followUp: ["later"] });
			} finally {
				gate.release();
				clearQueueSession(sessionId);
				finish.resolve();
				await Promise.allSettled([turn, interrupt]);
				gate.remove();
				await removeSession(sessionId);
			}
		}),
);

test.each([
	["steering", "before"],
	["followUp", "before"],
	["steering", "after"],
	["followUp", "after"],
] as const)(
	"editing native %s %s the Interrupt replacement preserves keeper order ahead of later staged input",
	(lane, timing) =>
		withFreshDataDir(async () => {
			const gate = installAskToolGate("interrupt-edit", "agent_settled");
			const cwd = tmpCwd("trpi-interrupt-edit-");
			const workspaceId = "ws-interrupt-edit";
			const { sessionId } = await createSession({
				cwd,
				workspaceId,
				model: toWireModel(fauxA.getModel()),
			});
			const started = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			fauxA.setResponses([
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("FIRST");
				},
				...Array.from({ length: 5 }, () => fauxAssistantMessage("NEXT")),
			]);
			const turn = promptSession(sessionId, "host", "start");
			try {
				await started.promise;
				const queue = lane === "steering" ? steerSession : followUpSession;
				await queue(sessionId, "host", "first");
				await queue(sessionId, "host", "drop");
				await queue(sessionId, "host", "second");
				const aborting = abortSession(sessionId);
				await queue(sessionId, "host", "later");
				if (timing === "after") {
					finish.resolve();
					await waitForPath(gate.startedPath);
					await promptSession(sessionId, "host", "replacement");
				}
				const edited = await removeQueuedSession(sessionId, lane, 1);
				finish.resolve();
				gate.release();
				await aborting;
				if (timing === "before") await promptSession(sessionId, "host", "replacement");
				await turn;
				await waitForNextSettlement(sessionId);
				const { messages } = await getSessionMessages(sessionId, workspaceId, cwd);
				const users = messages
					.filter((message) => message.role === "user")
					.map((message) => message.content);
				expect(users).toEqual(
					["start", "replacement", "first", "second", "later"].map((text) => [
						{ type: "text", text },
					]),
				);
				const prefix = timing === "after" && lane === "steering" ? ["replacement"] : [];
				expect(edited.queue[lane]).toEqual([...prefix, "first", "second", "later"]);
			} finally {
				finish.resolve();
				gate.release();
				await turn.catch(() => {});
				gate.remove();
				await removeSession(sessionId);
			}
		}),
);

test.each([
	["steering", "handled"],
	["steering", "missing"],
	["followUp", "handled"],
	["followUp", "missing"],
	["followUp", "handled with host prefix"],
] as const)(
	"untouched native %s precedes staged input after a %s replacement",
	async (lane, timing) => {
		const gate = installInputSwallower("handled-replacement", "IGNORE");
		const cwd = tmpCwd("trpi-untouched-");
		const workspaceId = "ws-untouched";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const resumed = Promise.withResolvers<void>();
		fauxA.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("FIRST");
			},
			() => {
				resumed.resolve();
				return fauxAssistantMessage("SECOND");
			},
			fauxAssistantMessage("THIRD"),
		]);
		const turn = promptSession(sessionId, "host", "start");
		try {
			await started.promise;
			const send = lane === "steering" ? steerSession : followUpSession;
			const host = timing === "handled with host prefix";
			const drops: string[] = [];
			if (host)
				await sendHostMessageToSession(
					sessionId,
					"host",
					"test-host",
					"HOST_PREFIX",
					{},
					{ onDropped: () => drops.push("host") },
				);
			await send(sessionId, "host", "NATIVE_FIRST");
			const abort = abortSession(sessionId);
			await send(sessionId, "host", "STAGED_LAST");
			finish.resolve();
			await Promise.all([turn, abort]);
			if (timing !== "missing") await promptSession(sessionId, "host", "IGNORE");
			await resumed.promise;
			await waitForNextSettlement(sessionId);
			const { messages } = await getSessionMessages(sessionId, workspaceId, cwd);
			expect(drops).toEqual([]);
			const order: string[] =
				JSON.stringify(messages).match(/HOST_PREFIX|NATIVE_FIRST|STAGED_LAST/g) ?? [];
			expect(order).toEqual([...(host ? ["HOST_PREFIX"] : []), "NATIVE_FIRST", "STAGED_LAST"]);
		} finally {
			gate.remove();
			finish.resolve();
			await turn.catch(() => {});
			await removeSession(sessionId);
		}
	},
);

test.each(["failed abort", "missing prompt"])(
	"Interrupt resumes staged sends after a %s",
	(scenario) =>
		withFreshDataDir(async () => {
			const gate = installAskToolGate("interrupted-handoff", "agent_settled");
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-hand-off-"),
				workspaceId: "ws-handoff",
				model: toWireModel(fauxA.getModel()),
			});
			const original = AgentSession.prototype.abort;
			const delivered = Promise.withResolvers<void>();
			fauxA.setResponses([
				fauxAssistantMessage("FIRST"),
				() => {
					delivered.resolve();
					return fauxAssistantMessage("DELIVERED");
				},
			]);
			const turn = promptSession(sessionId, "host", "Work");
			try {
				await waitForPath(gate.startedPath);
				await steerSession(sessionId, "host", "pending");
				if (scenario === "failed abort") {
					AgentSession.prototype.abort = async function (this: AgentSession) {
						if (this.sessionId === sessionId) throw new Error("abort failed");
						return original.call(this);
					};
					await expect(abortSession(sessionId)).rejects.toThrow("abort failed");
					AgentSession.prototype.abort = original;
				} else await abortSession(sessionId);
				gate.release();
				await turn;
				await delivered.promise;
				await waitForNextSettlement(sessionId);
				expect(getSessionState(sessionId).queuedCount).toBe(0);
			} finally {
				AgentSession.prototype.abort = original;
				gate.release();
				await turn.catch(() => {});
				gate.remove();
				await removeSession(sessionId);
			}
		}),
);

test("a rejected settlement preflight leaves the image steer recoverable without replay", () =>
	withFreshDataDir(async () => {
		const gate = installAskToolGate("rejected-settlement", "agent_settled");
		const cwd = tmpCwd("trpi-reject-hook-");
		const workspaceId = "ws-reject-hook";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const images = [
			{ type: "image", data: "AA==", mimeType: "image/png" },
		] satisfies ImageContent[];
		const rejected = Promise.withResolvers<void>();
		setExtUiPublisher((req) => {
			if (req.kind === "notify" && req.message.includes("preflight denied")) rejected.resolve();
		});
		const original = AgentSession.prototype.prompt;
		AgentSession.prototype.prompt = async function (this: AgentSession, text, options) {
			if (this.sessionId === sessionId && text === "recover") throw new Error("preflight denied");
			return original.call(this, text, options);
		};
		fauxA.setResponses([fauxAssistantMessage("FIRST"), fauxAssistantMessage("SECOND")]);
		const turn = promptSession(sessionId, "host", "First");
		try {
			await waitForPath(gate.startedPath);
			await steerSession(sessionId, "host", "recover", images);
			gate.release();
			await turn;
			await rejected.promise;
			expect(getSessionState(sessionId).queuedCount).toBe(1);
			expect(hasActivelyWorkingSession(workspaceId)).toBe(false);
			AgentSession.prototype.prompt = original;
			await promptSession(sessionId, "host", "unrelated");
			expect(clearQueueSession(sessionId)).toEqual({
				steering: [{ text: "recover", images }],
				followUp: [],
			});
		} finally {
			gate.release();
			AgentSession.prototype.prompt = original;
			setExtUiPublisher(() => {});
			await turn.catch(() => {});
			gate.remove();
			await removeSession(sessionId);
		}
	}));

test("a deferred custom turn takes the staged steer and Stop restores the pending follow-up image", () =>
	withFreshDataDir(async () => {
		const gate = installAskToolGate("custom-before-input", "agent_settled");
		const cwd = tmpCwd("trpi-custom-before-input-");
		const workspaceId = "ws-custom-before-input";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const images = [
			{ type: "image", data: "AA==", mimeType: "image/png" },
		] satisfies ImageContent[];
		const started = Promise.withResolvers<string>();
		const finish = Promise.withResolvers<void>();
		fauxA.setResponses([
			fauxAssistantMessage("FIRST"),
			async (context) => {
				started.resolve(
					JSON.stringify(context.messages.filter((message) => message.role === "user")),
				);
				await finish.promise;
				return fauxAssistantMessage("CUSTOM");
			},
		]);
		const turn = promptSession(sessionId, "host", "start");
		try {
			await waitForPath(gate.startedPath);
			await sendHostMessageToSession(sessionId, "host", "test-host", "HOST", {});
			await steerSession(sessionId, "host", "take this steer", images);
			await followUpSession(sessionId, "host", "picture", images);
			gate.release();
			const request = await started.promise;
			expect(request).toContain("take this steer");
			expect(request).not.toContain('"text":"picture"');
			expect((await getSessionMessages(sessionId, workspaceId, cwd)).summary.queue).toEqual({
				steering: [],
				followUp: ["picture"],
				hasImages: true,
			});
			const stopping = abortSession(sessionId, true);
			finish.resolve();
			expect(await stopping).toEqual({ steering: [], followUp: [{ text: "picture", images }] });
		} finally {
			gate.release();
			finish.resolve();
			await turn.catch(() => {});
			gate.remove();
			await removeSession(sessionId);
		}
	}));

test.each(["steering", "followUp"] as const)(
	"editing %s across settlement leaves the extension select open",
	(lane) =>
		withFreshDataDir(async () => {
			const gate = installAskToolGate("edit-settlement", "agent_settled", true);
			const dialog = Promise.withResolvers<string>();
			let dialogId: string | undefined;
			setExtUiPublisher((request) => {
				if (request.kind === "select") {
					dialogId = request.id;
					dialog.resolve(request.id);
				}
			});
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-edit-hook-"),
				workspaceId: "ws-edit-hook",
				model: toWireModel(fauxA.getModel()),
			});
			const native = Promise.withResolvers<AgentSession>();
			const original = AgentSession.prototype.prompt;
			const probe = jest.spyOn(AgentSession.prototype, "prompt").mockImplementationOnce(function (
				this: AgentSession,
				text,
				options,
			) {
				native.resolve(this);
				return original.call(this, text, options);
			});
			const started = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			fauxA.setResponses([
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("FIRST");
				},
				fauxAssistantMessage("NEXT"),
			]);
			const turn = promptSession(sessionId, "host", "start");
			try {
				const session = await native.promise;
				await started.promise;
				const queue = lane === "steering" ? steerSession : followUpSession;
				await queue(sessionId, "host", "keeper");
				await queue(sessionId, "host", "remove");
				const edited = await removeQueuedSession(sessionId, lane, 1);
				clearQueueSession(sessionId);
				finish.resolve();
				const id = await dialog.promise;
				expect(edited.queue[lane]).toEqual(["prefix keeper"]);
				const send =
					lane === "steering" ? session.steer.bind(session) : session.followUp.bind(session);
				await send("keeper");
				await send("remove");
				const result = await removeQueuedSession(sessionId, lane, 1);
				expect(result.removed?.text).toBe("prefix remove");
				expect(result.queue[lane]).toEqual(["prefix keeper"]);
				expect(getSessionState(sessionId).needsInput?.kind).toBe("dialog");
				resolveExtUi({ id, value: "yes" });
				gate.release();
				await turn;
				await waitForNextSettlement(sessionId);
				expect(seen(sessionId)).toContain("NEXT");
				expect(existsSync(`${gate.startedPath}.repeated`)).toBe(false);
			} finally {
				probe.mockRestore();
				finish.resolve();
				if (dialogId) resolveExtUi({ id: dialogId, value: null });
				gate.release();
				await turn.catch(() => {});
				gate.remove();
				setExtUiPublisher(() => {});
				await removeSession(sessionId);
			}
		}),
);

test.each([
	["stop", "user"],
	["stop", "custom"],
	["remove", "user"],
	["remove", "custom"],
	["stop", "admission"],
	["remove", "admission"],
] as const)("%s prevents a withdrawn input hook from forwarding at %s", (action, kind) =>
	withFreshDataDir(async (cwd) => {
		const gate = installAskToolGate("forward-withdrawal", "agent_settled");
		const started = join(cwd, "started");
		const release = join(cwd, "release");
		const done = join(cwd, "done");
		const agentDir = process.env.PI_CODING_AGENT_DIR;
		if (!agentDir) throw new Error("agent dir not isolated");
		const path = join(agentDir, "extensions", "forward-withdrawal-input.ts");
		writeFileSync(
			path,
			`import {existsSync,writeFileSync} from "node:fs";
		export default function(pi){
			pi.on("input",async e=>{
				if(e.text !== "withdraw" && e.text !== "FORWARDED") return;
				const forward=()=>pi.sendUserMessage("FORWARDED",{deliverAs:"steer"});
				if(e.text === "withdraw" && ${kind === "admission"}) forward();
				if(e.text === "FORWARDED" && ${kind !== "admission"}) return;
				if(e.text === "FORWARDED" || ${kind !== "admission"}) writeFileSync(${JSON.stringify(started)},"");
				while(!existsSync(${JSON.stringify(release)})) await new Promise(resolve=>setTimeout(resolve,2));
				if(e.text === "FORWARDED") { writeFileSync(${JSON.stringify(done)},""); return; }
				if(${kind === "user"}) forward();
				if(${kind === "custom"}) pi.sendMessage({customType:"late",content:"FORWARDED",display:true},{triggerTurn:true,deliverAs:"steer"});
				return {action:"handled"};
			});
		}`,
		);
		const workspaceId = "ws-forward-withdrawal";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const finish = Promise.withResolvers<void>();
		fauxA.setResponses([
			fauxAssistantMessage("FIRST"),
			async () => {
				await finish.promise;
				return fauxAssistantMessage("SECOND");
			},
			fauxAssistantMessage("THIRD"),
		]);
		const before = fauxA.state.callCount;
		const turn = promptSession(sessionId, "host", "start");
		try {
			await waitForPath(gate.startedPath);
			await followUpSession(sessionId, "host", "next");
			await steerSession(sessionId, "host", "withdraw");
			gate.release();
			await waitForPath(started);
			if (action === "stop") {
				const stopped = abortSession(sessionId, true);
				finish.resolve();
				expect((await stopped)?.steering).toEqual([{ text: "withdraw" }]);
				await waitForNextSettlement(sessionId);
			} else
				expect((await removeQueuedSession(sessionId, "steering", 0)).removed?.text).toBe(
					"withdraw",
				);
			writeFileSync(release, "");
			if (kind === "admission") await waitForPath(done);
			for (let i = 0; i < 500 && getSessionState(sessionId).settleBusy; i++) await Bun.sleep(2);
			expect(getSessionState(sessionId).settleBusy).toBeUndefined();
			finish.resolve();
			await waitForNextSettlement(sessionId);
			expect(seen(sessionId)).not.toContain("FORWARDED");
			expect(fauxA.state.callCount - before).toBe(2);
		} finally {
			writeFileSync(release, "");
			finish.resolve();
			gate.release();
			await turn.catch(() => {});
			await removeSession(sessionId);
			gate.remove();
			rmSync(path, { force: true });
		}
	}),
);

test.each(["user", "custom"])("removing a parent leaves its admitted %s turn independent", (kind) =>
	withFreshDataDir(async (cwd) => {
		const gate = installAskToolGate("admitted-child", "agent_settled");
		const release = join(cwd, "release");
		const agentDir = process.env.PI_CODING_AGENT_DIR;
		if (!agentDir) throw new Error("agent dir not isolated");
		const path = join(agentDir, "extensions", "admitted-child-input.ts");
		writeFileSync(
			path,
			`import {existsSync} from "node:fs";
		export default function(pi){
			let child=false;
			pi.on("input",async e=>{
				if(e.text !== "parent") return;
				child=true;
				if(${kind === "user"}) pi.sendUserMessage("CHILD");
				else pi.sendMessage({customType:"child",content:"CHILD",display:true},{triggerTurn:true});
				while(!existsSync(${JSON.stringify(release)})) await new Promise(resolve=>setTimeout(resolve,2));
				pi.sendMessage({customType:"late",content:"WITHDRAWN_PARENT",display:true},{triggerTurn:true});
				return {action:"handled"};
			});
			pi.on("turn_end",()=>{
				if(!child) return;
				child=false;
				pi.sendMessage({customType:"note",content:"CHILD_NOTE",display:true},{triggerTurn:false});
			});
		}`,
		);
		const { sessionId } = await createSession({
			cwd,
			workspaceId: "ws-admitted-child",
			model: toWireModel(fauxA.getModel()),
		});
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		fauxA.setResponses([
			fauxAssistantMessage("FIRST"),
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("SECOND");
			},
		]);
		const turn = promptSession(sessionId, "host", "start");
		try {
			await waitForPath(gate.startedPath);
			await steerSession(sessionId, "host", "parent");
			gate.release();
			await started.promise;
			expect((await removeQueuedSession(sessionId, "steering", 0)).removed?.text).toBe("parent");
			writeFileSync(release, "");
			for (let i = 0; i < 500 && getSessionState(sessionId).settleBusy; i++) await Bun.sleep(2);
			expect(getSessionState(sessionId).settleBusy).toBeUndefined();
			finish.resolve();
			await waitForNextSettlement(sessionId);
			expect(seen(sessionId)).toContain("CHILD_NOTE");
			expect(seen(sessionId)).not.toContain("WITHDRAWN_PARENT");
		} finally {
			writeFileSync(release, "");
			finish.resolve();
			gate.release();
			await turn.catch(() => {});
			await removeSession(sessionId);
			gate.remove();
			rmSync(path, { force: true });
		}
	}),
);

test("a settlement select closes only for an accepted steer, which runs after the hook", () =>
	withFreshDataDir(async () => {
		const gate = installAskToolGate("dialog-settlement", "agent_settled", true);
		const dialog = Promise.withResolvers<string>();
		setExtUiPublisher((request) => {
			if (request.kind === "select") dialog.resolve(request.id);
		});
		const { sessionId } = await createSession({
			cwd: tmpCwd("trpi-dialog-hook-"),
			workspaceId: "ws-dialog-hook",
			model: toWireModel(fauxA.getModel()),
		});
		fauxA.setResponses([fauxAssistantMessage("FIRST"), fauxAssistantMessage("NEXT")]);
		const turn = promptSession(sessionId, "host", "start");
		const id = await dialog.promise;
		try {
			await steerSession(sessionId, "host", "handled");
			expect(getSessionState(sessionId).needsInput?.kind).toBe("dialog");
			const pending = steerSession(sessionId, "host", "stop me");
			await waitForPath(`${gate.startedPath}.input`);
			expect(await abortSession(sessionId, true)).toEqual({
				steering: [{ text: "stop me" }],
				followUp: [],
			});
			gate.release();
			await pending;
			expect(getSessionState(sessionId).needsInput?.kind).toBe("dialog");
			await steerSession(sessionId, "host", "next");
			expect(getSessionState(sessionId).needsInput).toBeNull();
			await waitForPath(gate.startedPath);
			gate.release();
			await turn;
			await waitForNextSettlement(sessionId);
			expect(seen(sessionId)).toContain("NEXT");
			expect(seen(sessionId)).toContain("prefix next");
			expect(seen(sessionId)).not.toContain("prefix prefix next");
			expect(seen(sessionId)).not.toContain("WITHDRAWN_DIALOG");
		} finally {
			resolveExtUi({ id, value: null });
			gate.release();
			await turn.catch(() => {});
			gate.remove();
			setExtUiPublisher(() => {});
			await removeSession(sessionId);
		}
	}));

test("agent_settled carries the final attempt's terminal metadata", async () => {
	fauxA.setResponses([
		fauxAssistantMessage("incomplete", {
			stopReason: "length",
			errorMessage: "response truncated",
		}),
	]);
	const cwd = tmpCwd("trpi-settled-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-settled",
		model: toWireModel(fauxA.getModel()),
	});

	await promptSession(session.sessionId, "host", "hello");

	const settled = (events.get(session.sessionId) ?? []).find(
		(
			event,
		): event is Record<string, unknown> & {
			type: "agent_settled";
			terminal: AgentSettlement | null;
		} =>
			typeof event === "object" &&
			event !== null &&
			"type" in event &&
			event.type === "agent_settled",
	);
	expect(settled?.terminal).toEqual({
		stopReason: "length",
		errorMessage: "response truncated",
	});
	const hydrated = await getSessionMessages(session.sessionId, "ws-settled", cwd);
	expect(hydrated.summary.lastSettlement).toEqual(settled?.terminal);
	expect(hydrated.summary.state).toMatchObject({
		execution: "idle",
		needsInput: null,
		queuedCount: 0,
		completion: { outcome: "failed" },
		completionUnread: true,
	});
	expect(
		getSessionState(session.sessionId).completion?.completionId.startsWith("completion:"),
	).toBe(true);

	await initializeSessionStates([{ id: "ws-settled", projectId: "p-settled", cwd }]);
	const baseline = await listSessionStates([{ id: "ws-settled", projectId: "p-settled", cwd }]);
	expect(baseline).toEqual([
		expect.objectContaining({
			sessionId: session.sessionId,
			workspaceId: "ws-settled",
			projectId: "p-settled",
			state: expect.objectContaining({
				completion: expect.objectContaining({ outcome: "failed" }),
				completionUnread: false,
			}),
		}),
	]);
	expect(sessionCompletionOf(session.sessionId)).toMatchObject({ outcome: "failed" });
	expect(sessionCompletionOf("never-ran")).toBeNull();

	fauxA.setResponses([fauxAssistantMessage("complete")]);
	await promptSession(session.sessionId, "host", "again");
	const completionId = getSessionState(session.sessionId).completion?.completionId;
	if (!completionId) throw new Error("settled run has no completion id");
	expect(sessionCompletionOf(session.sessionId)).toEqual({ completionId, outcome: "succeeded" });
	expect(acknowledgeCompletion(session.sessionId, "stale")).toMatchObject({
		acknowledged: false,
		record: { title: "" },
	});
	expect(getSessionState(session.sessionId).completionUnread).toBe(true);
	expect(acknowledgeCompletion(session.sessionId, completionId)).toMatchObject({
		acknowledged: true,
		record: { title: "", state: { completionUnread: false } },
	});
	expect(acknowledgeCompletion(session.sessionId, completionId).acknowledged).toBe(false);
	await abortSession(session.sessionId);
	expect(getSessionState(session.sessionId)).toMatchObject({
		completion: { completionId, outcome: "succeeded" },
		completionUnread: false,
	});
});

async function withFreshDataDir(run: (dataDir: string) => Promise<void>): Promise<void> {
	const previousDataDir = process.env.THINKRAIL_DATA_DIR;
	const dataDir = tmpCwd("trpi-fresh-data-");
	process.env.THINKRAIL_DATA_DIR = dataDir;
	try {
		await run(dataDir);
	} finally {
		if (previousDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
		else process.env.THINKRAIL_DATA_DIR = previousDataDir;
	}
}

function writeFinishedDiskSession(cwd: string): { id: string; dir: string } {
	const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
	const { id } = writeFixtureSession(dir, {
		cwd,
		messages: [
			{ role: "user", text: "hi", timestamp: 1_000 },
			{ role: "assistant", text: "done", stopReason: "stop", timestamp: 1_001 },
		],
	});
	return { id, dir };
}

for (const corrupt of ["session-receipts.json", "session-lifecycle.json"]) {
	test(`an unreadable ${corrupt} is set aside and existing history re-baselines as read`, () =>
		withFreshDataDir(async (dataDir) => {
			const cwd = tmpCwd("trpi-corrupt-metadata-ws-");
			const { id } = writeFinishedDiskSession(cwd);
			writeFileSync(
				join(dataDir, "session-lifecycle.json"),
				JSON.stringify({ version: 1, completionBySession: {}, cancelledRunBySession: {} }),
			);
			writeFileSync(
				join(dataDir, "session-receipts.json"),
				JSON.stringify({ version: 1, baselineComplete: true, handledCompletionBySession: {} }),
			);
			writeFileSync(join(dataDir, corrupt), "");
			const workspace = { id: "ws-corrupt-metadata", projectId: "p-corrupt-metadata", cwd };

			await initializeSessionStates([workspace]);

			expect(await listSessionStates([workspace])).toEqual([
				expect.objectContaining({
					sessionId: id,
					state: expect.objectContaining({
						completion: expect.objectContaining({ outcome: "succeeded" }),
						completionUnread: false,
					}),
				}),
			]);
			const setAside = readdirSync(dataDir).filter((name) =>
				name.startsWith(`${corrupt}.corrupt-`),
			);
			expect(setAside).toHaveLength(1);
			for (const file of ["session-lifecycle.json", "session-receipts.json"]) {
				expect(() => JSON.parse(readFileSync(join(dataDir, file), "utf8"))).not.toThrow();
			}
		}));
}

test("marking a workspace unread relights its most recent result and read clears every one", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-mark-unread-ws-");
		const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
		const finished = (at: number) =>
			writeFixtureSession(dir, {
				cwd,
				messages: [
					{ role: "user", text: "hi", timestamp: at },
					{ role: "assistant", text: "done", stopReason: "stop", timestamp: at + 1 },
				],
			}).id;
		const older = finished(1_000);
		const newer = finished(5_000);
		const workspace = { id: "ws-mark-unread", projectId: "p-mark-unread", cwd };
		const published: SessionStateRecord[] = [];
		setSessionStatePublisher((record) => published.push(record));
		try {
			await initializeSessionStates([workspace]);
			const unreadOf = async () =>
				Object.fromEntries(
					(await listSessionStates([workspace])).map((r) => [
						r.sessionId,
						r.state.completionUnread,
					]),
				);
			expect(await unreadOf()).toEqual({ [older]: false, [newer]: false });

			const relit = await markWorkspaceUnread(workspace);
			if (!relit) throw new Error("nothing was relit");
			expect(relit).toMatchObject({
				sessionId: newer,
				title: "",
				firstPrompt: "hi",
				state: { completionUnread: true },
			});
			expect(published).toEqual([relit]);
			expect(await unreadOf()).toEqual({ [older]: false, [newer]: true });

			const cleared = await markWorkspaceRead(workspace);
			expect(cleared).toEqual([
				expect.objectContaining({
					sessionId: newer,
					title: "",
					firstPrompt: "hi",
					state: expect.objectContaining({ completionUnread: false }),
				}),
			]);
			expect(await unreadOf()).toEqual({ [older]: false, [newer]: false });
			expect(await markWorkspaceRead(workspace)).toEqual([]);
			expect(
				await markWorkspaceUnread({
					id: "ws-empty",
					projectId: "p-empty",
					cwd: tmpCwd("trpi-empty-"),
				}),
			).toBeNull();
		} finally {
			setSessionStatePublisher(() => {});
		}
	}));

test("marking a live chat's workspace read and unread publishes through the live entry", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-mark-read-live-ws-");
		const workspace = { id: "ws-mark-read-live", projectId: "p-mark-read-live", cwd };
		await initializeSessionStates([workspace]);
		const { id } = writeFinishedDiskSession(cwd);
		expect(await ensureSessionAttached(id, workspace.id, cwd)).toBe(true);
		expect(getSessionState(id).completionUnread).toBe(true);
		try {
			expect((await markWorkspaceRead(workspace)).map((record) => record.sessionId)).toEqual([id]);
			expect(getSessionState(id).completionUnread).toBe(false);
			expect(await markWorkspaceUnread(workspace)).toMatchObject({
				sessionId: id,
				state: { completionUnread: true },
			});
			expect(getSessionState(id).completionUnread).toBe(true);
		} finally {
			await removeSession(id);
		}
	}));

test("the startup baseline skips an unreadable transcript instead of failing", () =>
	withFreshDataDir(async (dataDir) => {
		const cwd = tmpCwd("trpi-baseline-broken-ws-");
		const { id, dir } = writeFinishedDiskSession(cwd);
		const broken = join(dir, "0_broken.jsonl");
		writeFileSync(broken, "");
		const workspace = { id: "ws-baseline-broken", projectId: "p-baseline-broken", cwd };

		await initializeSessionStates([workspace]);

		expect(JSON.parse(readFileSync(join(dataDir, "session-receipts.json"), "utf8"))).toMatchObject({
			baselineComplete: true,
			handledCompletionBySession: { [id]: expect.stringMatching(/^completion:/) },
		});
		await expect(listSessionStates([workspace])).rejects.toThrow("unreadable or malformed");
		rmSync(broken);
		expect(await listSessionStates([workspace])).toEqual([
			expect.objectContaining({
				sessionId: id,
				state: expect.objectContaining({ completionUnread: false }),
			}),
		]);
	}));

test("a length-truncated questionnaire is terminal and cannot be answered", async () => {
	let releaseContinuation = (): void => {};
	const continuationGate = new Promise<void>((resolve) => {
		releaseContinuation = resolve;
	});
	let markContinuationStarted = (): void => {};
	const continuationStarted = new Promise<void>((resolve) => {
		markContinuationStarted = resolve;
	});
	const toolCallId = "length-question";
	fauxA.setResponses([
		gatedQuestionMessage(toolCallId, "length"),
		async () => {
			markContinuationStarted();
			await continuationGate;
			return fauxAssistantMessage("RECOVERED_AFTER_LENGTH");
		},
	]);
	const cwd = tmpCwd("trpi-length-question-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-length-question",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask a question.");
	try {
		await continuationStarted;
		await expect(
			respondToTool(session.sessionId, toolCallId, { answers: [], cancelled: true }, "host"),
		).rejects.toThrow("not awaiting a response");
		releaseContinuation();
		await prompting;
		const transcript = await getSessionMessages(session.sessionId, "ws-length-question", cwd);
		const result = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (result?.role !== "toolResult") throw new Error("length tool result was not persisted");
		expect(result.isError).toBe(true);
	} finally {
		releaseContinuation();
		await prompting.catch(() => {});
		await removeSession(session.sessionId);
	}
});

test("a disabled workspace creates chats without active subagent tools", async () => {
	const workspaceId = "ws-subagents-initial-off";
	setSubagentsEnabledResolver((id) => id !== workspaceId);
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-subagents-initial-off-"),
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		fauxA.setResponses([(context) => fauxAssistantMessage(subagentToolState(context))]);

		await promptSession(sessionId, "host", "Which tools are active?");

		expect(seen(sessionId)).toContain("SUBAGENTS_OFF");
	} finally {
		setSubagentsEnabledResolver(() => true);
		if (sessionId) await removeSession(sessionId);
	}
});

test("session registration reconciles a policy change that lands after extension binding", async () => {
	const workspaceId = "ws-subagents-bind-race";
	let enabled = false;
	setSubagentsEnabledResolver((id) => id !== workspaceId || enabled);
	const originalBind = AgentSession.prototype.bindExtensions;
	let signalBound = () => {};
	const bound = new Promise<void>((resolve) => {
		signalBound = resolve;
	});
	let releaseRegistration = () => {};
	const registrationGate = new Promise<void>((resolve) => {
		releaseRegistration = resolve;
	});
	AgentSession.prototype.bindExtensions = async function (bindings) {
		await originalBind.call(this, bindings);
		signalBound();
		await registrationGate;
	};
	let sessionId: string | undefined;
	try {
		const creating = createSession({
			cwd: tmpCwd("trpi-subagents-bind-race-"),
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		await bound;
		enabled = true;
		refreshSubagentTools(workspaceId);
		releaseRegistration();
		const session = await creating;
		sessionId = session.sessionId;
		fauxA.setResponses([(context) => fauxAssistantMessage(subagentToolState(context))]);

		await promptSession(sessionId, "host", "Check post-registration tools.");

		expect(seen(sessionId)).toContain("SUBAGENTS_ON");
	} finally {
		releaseRegistration();
		AgentSession.prototype.bindExtensions = originalBind;
		setSubagentsEnabledResolver(() => true);
		if (sessionId) await removeSession(sessionId);
	}
});

test("an idle chat adopts subagent policy changes, survives resource reload, and re-enables", async () => {
	const workspaceId = "ws-subagents-idle-toggle";
	let enabled = true;
	setSubagentsEnabledResolver((id) => id !== workspaceId || enabled);
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-subagents-idle-toggle-"),
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;

		enabled = false;
		refreshSubagentTools(workspaceId);
		await reloadSessionResources(sessionId);
		fauxA.setResponses([(context) => fauxAssistantMessage(subagentToolState(context))]);
		await promptSession(sessionId, "host", "Check disabled tools.");
		expect(seen(sessionId)).toContain("SUBAGENTS_OFF");

		enabled = true;
		refreshSubagentTools(workspaceId);
		fauxA.setResponses([(context) => fauxAssistantMessage(subagentToolState(context))]);
		await promptSession(sessionId, "host", "Check enabled tools.");
		expect(seen(sessionId)).toContain("SUBAGENTS_ON");
	} finally {
		setSubagentsEnabledResolver(() => true);
		if (sessionId) await removeSession(sessionId);
	}
});

test("an idle chat adopts an agent-review policy change live — request_review and its guidance drop and return", async () => {
	const workspaceId = "ws-agent-review-idle-toggle";
	let enabled = true;
	setAgentReviewEnabledResolver((id) => id !== workspaceId || enabled);
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-agent-review-idle-toggle-"),
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;

		// On by default: the tool is active and its guidance is in the (rebuilt) system prompt.
		fauxA.setResponses([(context) => fauxAssistantMessage(reviewToolState(context))]);
		await promptSession(sessionId, "host", "Check enabled review tool.");
		expect(seen(sessionId)).toContain("REVIEW_ON");

		// Toggle off live: the tool leaves the active set AND its guidance leaves the rebuilt prompt.
		enabled = false;
		refreshAgentReviewTool(workspaceId);
		fauxA.setResponses([(context) => fauxAssistantMessage(reviewToolState(context))]);
		await promptSession(sessionId, "host", "Check disabled review tool.");
		expect(seen(sessionId)).toContain("REVIEW_OFF");

		// And back on.
		enabled = true;
		refreshAgentReviewTool(workspaceId);
		fauxA.setResponses([(context) => fauxAssistantMessage(reviewToolState(context))]);
		await promptSession(sessionId, "host", "Check re-enabled review tool.");
		expect(seen(sessionId)).toContain("REVIEW_ON");
	} finally {
		setAgentReviewEnabledResolver(() => true);
		if (sessionId) await removeSession(sessionId);
	}
});

test("a streaming chat defers its tool-set change until agent_settled", async () => {
	const slow = createFauxCore({
		provider: "faux-subagent-policy",
		api: "faux-subagent-policy",
		models: [modelDef("faux-subagent-policy")],
		tokensPerSecond: 2000,
	});
	runtime.registerProvider("faux-subagent-policy", cfg(slow, "faux-subagent-policy"));
	const workspaceId = "ws-subagents-streaming-toggle";
	let enabled = true;
	setSubagentsEnabledResolver((id) => id !== workspaceId || enabled);
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = () => {};
	const requestStarted = new Promise<void>((resolve) => {
		started = resolve;
	});
	let firstState = "";
	let automaticContinuationState = "";
	let sessionId: string | undefined;
	try {
		const cwd = tmpCwd("trpi-subagents-streaming-toggle-");
		writeFileSync(join(cwd, "probe.txt"), "probe\n");
		slow.setResponses([
			async (context) => {
				firstState = subagentToolState(context);
				started();
				await gate;
				return fauxAssistantMessage(fauxToolCall("read", { path: join(cwd, "probe.txt") }));
			},
			(context) => {
				automaticContinuationState = subagentToolState(context);
				return fauxAssistantMessage("AUTOMATIC_WORK_DONE");
			},
			(context) => fauxAssistantMessage(`NEXT_TURN_${subagentToolState(context)}`),
		]);
		const session = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(slow.getModel()),
		});
		sessionId = session.sessionId;
		const firstTurn = promptSession(sessionId, "host", "Start the gated turn.");
		await requestStarted;

		enabled = false;
		refreshSubagentTools(workspaceId);
		expect(firstState).toBe("SUBAGENTS_ON");
		release();
		await firstTurn;
		expect(automaticContinuationState).toBe("SUBAGENTS_ON");
		await promptSession(sessionId, "host", "Check the next turn.");

		expect(seen(sessionId)).toContain("NEXT_TURN_SUBAGENTS_OFF");
	} finally {
		release();
		setSubagentsEnabledResolver(() => true);
		if (sessionId) await removeSession(sessionId);
		runtime.unregisterProvider("faux-subagent-policy");
	}
});

function visualizeToolState(context: TranscriptContext): string {
	const toolActive = getCurrentTools(context.messages).some((tool) => tool.name === "visualize");
	const guidanceInPrompt = getCurrentSystemPrompt(context.messages).includes("visualize");
	if (toolActive && guidanceInPrompt) return "VISUALIZE_ON";
	if (!toolActive && !guidanceInPrompt) return "VISUALIZE_OFF";
	return "VISUALIZE_INCONSISTENT";
}

test("an idle chat drops a disabled extension's tool and guidance live and restores it", async () => {
	let disabled = new Set<string>();
	setDisabledExtensionsResolver(() => disabled);
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-extension-idle-toggle-"),
			workspaceId: "ws-extension-idle-toggle",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		fauxA.setResponses([(context) => fauxAssistantMessage(visualizeToolState(context))]);
		await promptSession(sessionId, "host", "Check enabled extension.");
		expect(seen(sessionId)).toContain("VISUALIZE_ON");

		disabled = new Set(["visualize"]);
		refreshExtensionTools();
		fauxA.setResponses([(context) => fauxAssistantMessage(`OFF_${visualizeToolState(context)}`)]);
		await promptSession(sessionId, "host", "Check disabled extension.");
		expect(seen(sessionId)).toContain("OFF_VISUALIZE_OFF");

		disabled = new Set();
		refreshExtensionTools();
		fauxA.setResponses([(context) => fauxAssistantMessage(`BACK_${visualizeToolState(context)}`)]);
		await promptSession(sessionId, "host", "Check re-enabled extension.");
		expect(seen(sessionId)).toContain("BACK_VISUALIZE_ON");
	} finally {
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

async function withPersistentVisualizeChat(
	prefix: string,
	run: (chat: {
		setDisabled: (names: string[]) => void;
		prompt: (label: string) => Promise<string>;
		restart: () => Promise<void>;
	}) => Promise<void>,
): Promise<void> {
	let disabled = new Set<string>();
	setDisabledExtensionsResolver(() => disabled);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const cwd = tmpCwd(`trpi-${prefix}-`);
	const workspaceId = `ws-${prefix}`;
	let sessionId: string | undefined;
	try {
		const session = await createSession({ cwd, workspaceId, model: toWireModel(fauxA.getModel()) });
		const id = session.sessionId;
		sessionId = id;
		await run({
			setDisabled: (names) => {
				disabled = new Set(names);
			},
			prompt: async (label) => {
				let state = "";
				fauxA.setResponses([
					(context) => {
						state = visualizeToolState(context);
						return fauxAssistantMessage(`${label}_${state}`);
					},
				]);
				await promptSession(id, "host", `Check ${label}.`);
				return state;
			},
			restart: async () => {
				await removeSession(id);
				await getSessionMessages(id, workspaceId, cwd);
			},
		});
	} finally {
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
}
test("a tool withheld in an open chat comes back after a restart once its extension is re-enabled", async () => {
	await withPersistentVisualizeChat("extension-open-restart", async (chat) => {
		expect(await chat.prompt("BEFORE")).toBe("VISUALIZE_ON");
		chat.setDisabled(["visualize"]);
		refreshExtensionTools();
		expect(await chat.prompt("OFF")).toBe("VISUALIZE_OFF");
		chat.setDisabled([]);
		await chat.restart();
		expect(await chat.prompt("AFTER_RESTART")).toBe("VISUALIZE_ON");
	});
});

test("an extension disabled while the chat was closed comes back once re-enabled", async () => {
	await withPersistentVisualizeChat("extension-closed-restart", async (chat) => {
		expect(await chat.prompt("A")).toBe("VISUALIZE_ON");
		chat.setDisabled(["visualize"]);
		await chat.restart();
		expect(await chat.prompt("B")).toBe("VISUALIZE_OFF");
		chat.setDisabled([]);
		await chat.restart();
		expect(await chat.prompt("C")).toBe("VISUALIZE_ON");
	});
});

test("a registry tool follows Settings across repeated toggle and restart cycles", async () => {
	await withPersistentVisualizeChat("extension-toggle-cycles", async (chat) => {
		for (let cycle = 0; cycle < 2; cycle++) {
			expect(await chat.prompt(`ON_${cycle}`)).toBe("VISUALIZE_ON");
			chat.setDisabled(["visualize"]);
			refreshExtensionTools();
			expect(await chat.prompt(`OFF_${cycle}`)).toBe("VISUALIZE_OFF");
			await chat.restart();
			expect(await chat.prompt(`STILL_OFF_${cycle}`)).toBe("VISUALIZE_OFF");
			chat.setDisabled([]);
			await chat.restart();
		}
		expect(await chat.prompt("FINAL")).toBe("VISUALIZE_ON");
	});
});

test("a chat created with an extension off never loads it and reloads to adopt it when re-enabled", async () => {
	let disabled = new Set(["visualize"]);
	setDisabledExtensionsResolver(() => disabled);
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-extension-new-off-"),
			workspaceId: "ws-extension-new-off",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		fauxA.setResponses([(context) => fauxAssistantMessage(`NEW_${visualizeToolState(context)}`)]);
		await promptSession(sessionId, "host", "Check a new chat.");
		expect(seen(sessionId)).toContain("NEW_VISUALIZE_OFF");

		const originalReload = AgentSession.prototype.reload;
		let reloads = 0;
		AgentSession.prototype.reload = async function (this: AgentSession, ...args) {
			await originalReload.apply(this, args);
			reloads++;
		};
		try {
			disabled = new Set();
			refreshExtensionTools();
			for (let waited = 0; reloads === 0 && waited < 200; waited++) await Bun.sleep(10);
		} finally {
			AgentSession.prototype.reload = originalReload;
		}
		expect(reloads).toBe(1);
		fauxA.setResponses([
			(context) => fauxAssistantMessage(`ADOPTED_${visualizeToolState(context)}`),
		]);
		await promptSession(sessionId, "host", "Check the adopted extension.");
		expect(seen(sessionId)).toContain("ADOPTED_VISUALIZE_ON");
	} finally {
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

function webAccessState(context: TranscriptContext): string {
	const toolActive = getCurrentTools(context.messages).some((tool) => tool.name === "web_search");
	const skillListed = getCurrentSystemPrompt(context.messages).includes("<name>librarian</name>");
	if (toolActive && skillListed) return "WEB_ON";
	if (!toolActive && !skillListed) return "WEB_OFF";
	return `WEB_INCONSISTENT(tool=${toolActive},skill=${skillListed})`;
}

test("switching an extension's skills off reloads the idle chat once; a skill-less extension never reloads", async () => {
	let disabled = new Set<string>();
	setDisabledExtensionsResolver(() => disabled);
	const originalReload = AgentSession.prototype.reload;
	let reloads = 0;
	let sessionId: string | undefined;
	AgentSession.prototype.reload = async function (this: AgentSession, ...args) {
		await originalReload.apply(this, args);
		if (this.sessionId === sessionId) reloads++;
	};
	const settle = async (expected: number) => {
		for (let waited = 0; reloads < expected && waited < 200; waited++) await Bun.sleep(10);
		await Bun.sleep(30);
	};
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-extension-skills-toggle-"),
			workspaceId: "ws-extension-skills-toggle",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		const check = async (label: string) => {
			fauxA.setResponses([
				(context) => fauxAssistantMessage(`${label}_${webAccessState(context)}`),
			]);
			await promptSession(session.sessionId, "host", `Check ${label}.`);
		};
		await check("START");
		expect(seen(sessionId)).toContain("START_WEB_ON");
		reloads = 0;

		disabled = new Set(["visualize"]);
		refreshExtensionTools();
		await settle(0);
		expect(reloads).toBe(0);

		disabled = new Set(["visualize", "web-access"]);
		refreshExtensionTools();
		await settle(1);
		expect(reloads).toBe(1);
		await check("OFF");
		expect(seen(sessionId)).toContain("OFF_WEB_OFF");

		disabled = new Set();
		refreshExtensionTools();
		await settle(2);
		expect(reloads).toBe(2);
		await check("BACK");
		expect(seen(sessionId)).toContain("BACK_WEB_ON");
	} finally {
		AgentSession.prototype.reload = originalReload;
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

test("an unchanged or skill-less policy refresh during a reload never buys a second reload", async () => {
	let disabled = new Set<string>();
	setDisabledExtensionsResolver(() => disabled);
	const originalReload = AgentSession.prototype.reload;
	let reloads = 0;
	let sessionId: string | undefined;
	let duringReload: (() => void) | undefined;
	AgentSession.prototype.reload = async function (this: AgentSession, ...args) {
		const run = duringReload;
		duringReload = undefined;
		const reloading = originalReload.apply(this, args);
		run?.();
		await reloading;
		if (this.sessionId === sessionId) reloads++;
	};
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-extension-refresh-during-reload-"),
			workspaceId: "ws-extension-refresh-during-reload",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		duringReload = () => {
			refreshExtensionTools();
			disabled = new Set(["visualize"]);
			refreshExtensionTools();
		};
		await requestSessionReload(session.sessionId);
		await Bun.sleep(300);
		expect(reloads).toBe(1);
		fauxA.setResponses([(context) => fauxAssistantMessage(`AFTER_${visualizeToolState(context)}`)]);
		await promptSession(session.sessionId, "host", "Check after the refreshes.");
		expect(seen(sessionId)).toContain("AFTER_VISUALIZE_OFF");
	} finally {
		AgentSession.prototype.reload = originalReload;
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

test("re-enabling an extension while its disable reload runs reloads again to adopt it", async () => {
	let disabled = new Set<string>();
	let flipDuringReload = false;
	setDisabledExtensionsResolver(() => {
		const current = disabled;
		if (flipDuringReload) {
			flipDuringReload = false;
			queueMicrotask(() => {
				disabled = new Set();
				refreshExtensionTools();
			});
		}
		return current;
	});
	const originalReload = AgentSession.prototype.reload;
	let reloads = 0;
	let sessionId: string | undefined;
	AgentSession.prototype.reload = async function (this: AgentSession, ...args) {
		if (this.sessionId === sessionId && reloads === 0) flipDuringReload = true;
		await originalReload.apply(this, args);
		if (this.sessionId === sessionId) reloads++;
	};
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-extension-mid-reload-"),
			workspaceId: "ws-extension-mid-reload",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		disabled = new Set(["web-access"]);
		refreshExtensionTools();
		for (let waited = 0; reloads < 2 && waited < 300; waited++) await Bun.sleep(10);
		expect(reloads).toBe(2);
		fauxA.setResponses([(context) => fauxAssistantMessage(`AFTER_${webAccessState(context)}`)]);
		await promptSession(session.sessionId, "host", "Check after the racing toggle.");
		expect(seen(sessionId)).toContain("AFTER_WEB_ON");
	} finally {
		AgentSession.prototype.reload = originalReload;
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

test.each([false, true])(
	"a streaming chat applies only the latest extension policy at agent_settled (enabled: %s)",
	async (enabledAtSettlement) => {
		const slow = createFauxCore({
			provider: "faux-extension-policy",
			api: "faux-extension-policy",
			models: [modelDef("faux-extension-policy")],
			tokensPerSecond: 2000,
		});
		runtime.registerProvider("faux-extension-policy", cfg(slow, "faux-extension-policy"));
		let disabled = new Set<string>();
		setDisabledExtensionsResolver(() => disabled);
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started = () => {};
		const requestStarted = new Promise<void>((resolve) => {
			started = resolve;
		});
		let firstState = "";
		let automaticContinuationState = "";
		let sessionId: string | undefined;
		try {
			const cwd = tmpCwd("trpi-extension-streaming-toggle-");
			writeFileSync(join(cwd, "probe.txt"), "probe\n");
			slow.setResponses([
				async (context) => {
					firstState = visualizeToolState(context);
					started();
					await gate;
					return fauxAssistantMessage(fauxToolCall("read", { path: join(cwd, "probe.txt") }));
				},
				(context) => {
					automaticContinuationState = visualizeToolState(context);
					return fauxAssistantMessage("AUTOMATIC_WORK_DONE");
				},
				(context) => fauxAssistantMessage(`NEXT_TURN_${visualizeToolState(context)}`),
			]);
			const session = await createSession({
				cwd,
				workspaceId: "ws-extension-streaming-toggle",
				model: toWireModel(slow.getModel()),
			});
			sessionId = session.sessionId;
			const firstTurn = promptSession(sessionId, "host", "Start the gated turn.");
			await requestStarted;

			disabled = new Set(["visualize"]);
			refreshExtensionTools();
			disabled = new Set();
			refreshExtensionTools();
			if (!enabledAtSettlement) {
				disabled = new Set(["visualize"]);
				refreshExtensionTools();
			}
			expect(firstState).toBe("VISUALIZE_ON");
			release();
			await firstTurn;
			expect(automaticContinuationState).toBe("VISUALIZE_ON");
			await promptSession(sessionId, "host", "Check the next turn.");

			expect(seen(sessionId)).toContain(
				enabledAtSettlement ? "NEXT_TURN_VISUALIZE_ON" : "NEXT_TURN_VISUALIZE_OFF",
			);
		} finally {
			release();
			setDisabledExtensionsResolver(() => new Set());
			if (sessionId) await removeSession(sessionId);
			runtime.unregisterProvider("faux-extension-policy");
		}
	},
);

function sessionInsightsCorePackage(): string {
	const extensionEntry = createRequire(import.meta.url).resolve(
		"@thinkrail/ext-session-insights/server",
	);
	return dirname(
		createRequire(extensionEntry).resolve("@thinkrail/pi-session-insights/package.json"),
	);
}

test("switching a superseding extension reloads an open chat that has the superseded package, once its turn ends, and no other chat", async () => {
	const settingsPath = join(process.env.PI_CODING_AGENT_DIR ?? "", "settings.json");
	let disabled = new Set<string>();
	setDisabledExtensionsResolver(() => disabled);
	const originalReload = AgentSession.prototype.reload;
	const reloads = new Map<string, number>();
	AgentSession.prototype.reload = async function (this: AgentSession, ...args) {
		await originalReload.apply(this, args);
		reloads.set(this.sessionId, (reloads.get(this.sessionId) ?? 0) + 1);
	};
	const commands = (id: string) => getSessionCommands(id).map((command) => command.name);
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = () => {};
	const turnStarted = new Promise<void>((resolve) => {
		started = resolve;
	});
	const ids: string[] = [];
	try {
		const plain = await createSession({
			cwd: tmpCwd("trpi-superseded-none-"),
			workspaceId: "ws-superseded-none",
			model: toWireModel(fauxA.getModel()),
		});
		ids.push(plain.sessionId);
		writeFileSync(settingsPath, JSON.stringify({ packages: [sessionInsightsCorePackage()] }));
		const installed = await createSession({
			cwd: tmpCwd("trpi-superseded-installed-"),
			workspaceId: "ws-superseded-installed",
			model: toWireModel(fauxA.getModel()),
		});
		ids.push(installed.sessionId);
		expect(commands(installed.sessionId)).not.toContain("insights");

		fauxA.setResponses([
			async () => {
				started();
				await gate;
				return fauxAssistantMessage("GATED_TURN_DONE");
			},
		]);
		const turn = promptSession(installed.sessionId, "host", "Start the gated turn.");
		await turnStarted;
		disabled = new Set(["session-insights"]);
		refreshExtensionTools();
		await Bun.sleep(50);
		expect(reloads.get(installed.sessionId)).toBeUndefined();
		expect(commands(installed.sessionId)).not.toContain("insights");
		release();
		await turn;
		for (let waited = 0; !reloads.has(installed.sessionId) && waited < 300; waited++)
			await Bun.sleep(10);
		expect(reloads.get(installed.sessionId)).toBe(1);
		expect(commands(installed.sessionId)).toContain("insights");

		disabled = new Set();
		refreshExtensionTools();
		for (let waited = 0; reloads.get(installed.sessionId) === 1 && waited < 300; waited++)
			await Bun.sleep(10);
		expect(reloads.get(installed.sessionId)).toBe(2);
		expect(commands(installed.sessionId)).not.toContain("insights");
		await Bun.sleep(50);
		expect(reloads.get(plain.sessionId)).toBeUndefined();
	} finally {
		release();
		AgentSession.prototype.reload = originalReload;
		setDisabledExtensionsResolver(() => new Set());
		rmSync(settingsPath, { force: true });
		for (const id of ids) await removeSession(id);
	}
});

test("repeated streaming policy changes resolve only the latest value at settlement", async () => {
	const slow = createFauxCore({
		provider: "faux-subagent-policy-latest",
		api: "faux-subagent-policy-latest",
		models: [modelDef("faux-subagent-policy-latest")],
		tokensPerSecond: 2000,
	});
	runtime.registerProvider("faux-subagent-policy-latest", cfg(slow, "faux-subagent-policy-latest"));
	const workspaceId = "ws-subagents-streaming-latest";
	let enabled = true;
	const resolvedValues: boolean[] = [];
	setSubagentsEnabledResolver((id) => {
		if (id !== workspaceId) return true;
		resolvedValues.push(enabled);
		return enabled;
	});
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = () => {};
	const requestStarted = new Promise<void>((resolve) => {
		started = resolve;
	});
	let sessionId: string | undefined;
	try {
		slow.setResponses([
			async () => {
				started();
				await gate;
				return fauxAssistantMessage("LATEST_POLICY_TURN_DONE");
			},
		]);
		const session = await createSession({
			cwd: tmpCwd("trpi-subagents-streaming-latest-"),
			workspaceId,
			model: toWireModel(slow.getModel()),
		});
		sessionId = session.sessionId;
		resolvedValues.length = 0;
		const turn = promptSession(sessionId, "host", "Start another gated turn.");
		await requestStarted;

		enabled = false;
		refreshSubagentTools(workspaceId);
		enabled = true;
		refreshSubagentTools(workspaceId);
		expect(resolvedValues).toEqual([]);
		release();
		await turn;

		expect(resolvedValues).toEqual([true]);
	} finally {
		release();
		setSubagentsEnabledResolver(() => true);
		if (sessionId) await removeSession(sessionId);
		runtime.unregisterProvider("faux-subagent-policy-latest");
	}
});

test("disabling an idle parent lets its running background child finish and deliver", async () => {
	const workspaceId = "ws-subagents-running-child";
	let enabled = true;
	setSubagentsEnabledResolver((id) => id !== workspaceId || enabled);
	let releaseChild = () => {};
	const childGate = new Promise<void>((resolve) => {
		releaseChild = resolve;
	});
	let signalChildStarted = () => {};
	const childStarted = new Promise<void>((resolve) => {
		signalChildStarted = resolve;
	});
	let sessionId: string | undefined;
	try {
		const cwd = tmpCwd("trpi-subagents-running-child-");
		mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
		writeFileSync(
			join(cwd, ".pi", "agents", "policy-bg.md"),
			"---\nname: policy-bg\ndescription: Policy background runner\nmodel: fauxb\n---\n\nFinish the task.\n",
		);
		fauxB.setResponses([
			async () => {
				signalChildStarted();
				await childGate;
				return fauxAssistantMessage("BACKGROUND_FINISHED");
			},
		]);
		fauxA.setResponses([
			fauxAssistantMessage(
				fauxToolCall("Agent", {
					subagent_type: "policy-bg",
					task: "Wait, then finish.",
					run_in_background: true,
				}),
			),
			fauxAssistantMessage("BACKGROUND_STARTED"),
			(context) => fauxAssistantMessage(`${subagentToolState(context)}_AT_COMPLETION`),
		]);
		const session = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		await Promise.all([promptSession(sessionId, "host", "Start background work."), childStarted]);

		enabled = false;
		refreshSubagentTools(workspaceId);
		releaseChild();
		const deadline = Date.now() + 5000;
		while (!seen(sessionId).includes("SUBAGENTS_OFF_AT_COMPLETION")) {
			if (Date.now() > deadline) throw new Error("background completion was not delivered");
			await Bun.sleep(20);
		}

		expect(seen(sessionId)).toContain("BACKGROUND_FINISHED");
		expect(seen(sessionId)).toContain("subagent-completion");
	} finally {
		releaseChild();
		setSubagentsEnabledResolver(() => true);
		if (sessionId) await removeSession(sessionId);
	}
});

test("buildSessionSettings disables image autoResize, and the override survives a settings.reload(), a trust change and a persisted setting", async () => {
	const settings = buildSessionSettings(tmpCwd("trpi-settings-"), false);
	expect(settings.getImageAutoResize()).toBe(false);
	expect(settings.isProjectTrusted()).toBe(false);
	await settings.reload();
	expect(settings.getImageAutoResize()).toBe(false);
	settings.setProjectTrusted(true);
	expect(settings.isProjectTrusted()).toBe(true);
	expect(settings.getImageAutoResize()).toBe(false);
	settings.setCacheWarmingMode("off");
	expect(settings.getImageAutoResize()).toBe(false);
	await settings.flush();
	settings.setCacheWarmingMode("streaming");
	await settings.flush();
});

test("every session's cache-warming getter follows pi's settings.json: chats, delegated children and sessions created mid-write", async () => {
	const settingsPath = join(process.env.PI_CODING_AGENT_DIR ?? "", "settings.json");
	const chat = buildSessionSettings(tmpCwd("trpi-cache-warming-"), false);
	const child = buildSessionSettings(tmpCwd("trpi-cache-warming-child-"), true);
	try {
		expect(chat.getCacheWarmingMode()).toBe("streaming");
		expect(child.getCacheWarmingMode()).toBe("streaming");
		await chat.reload();
		expect(chat.getCacheWarmingMode()).toBe("streaming");

		expect(await writeCacheWarmingMode("idle")).toEqual({ mode: "idle", source: "user" });
		expect(chat.getCacheWarmingMode()).toBe("idle");
		expect(child.getCacheWarmingMode()).toBe("idle");
		const late = buildSessionSettings(tmpCwd("trpi-cache-warming-late-"), false);
		expect(late.getCacheWarmingMode()).toBe("idle");

		// Only the file matters: a session's own stale snapshot cannot keep a child warming.
		await writeCacheWarmingMode("off");
		for (const settings of [chat, child, late]) expect(settings.getCacheWarmingMode()).toBe("off");
		expect(
			(JSON.parse(readFileSync(settingsPath, "utf8")) as { cacheWarming?: string }).cacheWarming,
		).toBe("off");

		// An edit from the pi CLI is seen as well, without a reload.
		writeFileSync(settingsPath, JSON.stringify({ cacheWarming: "streaming" }));
		expect(chat.getCacheWarmingMode()).toBe("streaming");
		rmSync(settingsPath, { force: true });
		expect(child.getCacheWarmingMode()).toBe("streaming");
	} finally {
		rmSync(settingsPath, { force: true });
	}
});

test("a live chat's warmer reads the mode through the file-backed getter", async () => {
	const settingsPath = join(process.env.PI_CODING_AGENT_DIR ?? "", "settings.json");
	const s = await createSession({
		cwd: tmpCwd("trpi-cache-warming-live-"),
		workspaceId: "ws-cache-warming",
		model: toWireModel(fauxA.getModel()),
	});
	const applied = jest.spyOn(SettingsManager.prototype, "setCacheWarmingMode");
	try {
		await writeCacheWarmingMode("off");
		// The host writes once; no per-session setter runs, yet every live getter already answers "off".
		expect(applied.mock.calls.map(([mode]) => mode)).toEqual(["off"]);
		expect(
			buildSessionSettings(tmpCwd("trpi-cache-warming-probe-"), false).getCacheWarmingMode(),
		).toBe("off");
	} finally {
		applied.mockRestore();
		rmSync(settingsPath, { force: true });
		await removeSession(s.sessionId);
	}
});

test("a prompt image reaches the transcript raw — the autoResize override survives pi's loader reload", async () => {
	fauxA.setResponses([fauxAssistantMessage("IMAGE_ACK")]);
	const cwd = tmpCwd("trpi-raw-image-");
	const s = await createSession({
		cwd,
		workspaceId: "ws-raw-image",
		model: toWireModel(fauxA.getModel()),
	});
	try {
		const rawImageData = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
		await promptSession(s.sessionId, "host", "describe this", [
			{ type: "image", mimeType: "image/png", data: rawImageData },
		]);
		const transcript = await getSessionMessages(s.sessionId, "ws-raw-image", cwd);
		const userMessage = transcript.messages.find((message) => message.role === "user");
		const [text, image] =
			typeof userMessage?.content === "string" ? [] : (userMessage?.content ?? []);
		expect(text).toEqual({ type: "text", text: "describe this" });
		if (image?.type !== "image" || !isRefImage(image)) throw new Error("no image reference");
		setImageSource(sessionImageSource);
		const served = serveImage(image.ref);
		expect(served.status).toBe(200);
		expect(Buffer.from(await served.arrayBuffer()).toString("base64")).toBe(rawImageData);
	} finally {
		resetImages();
		await removeSession(s.sessionId);
	}
});

test("listAvailableModels returns the configured (faux) models", async () => {
	const ids = (await listAvailableModels()).map((m) => m.id);
	expect(ids).toContain("fauxa");
	expect(ids).toContain("fauxb");
});

const refreshSettled = () => new Promise<void>((r) => setTimeout(r, 0));

test("model.list is never blocked by a hanging catalog refresh (fire-and-forget, issue #98)", async () => {
	delete process.env.PI_OFFLINE;
	const originalRefresh = runtime.refresh.bind(runtime);
	let releaseHang = () => {};
	try {
		runtime.refresh = () =>
			new Promise<ModelsRefreshResult>((resolve) => {
				releaseHang = () => resolve({ aborted: false, errors: new Map() });
			});
		const ids = (await listAvailableModels()).map((m) => m.id);
		expect(ids).toContain("fauxa");
	} finally {
		releaseHang();
		await refreshSettled();
		runtime.refresh = originalRefresh;
		process.env.PI_OFFLINE = "1";
	}
});

test("a newly-shipped catalog model appears on a later model.list without a restart (issue #98)", async () => {
	delete process.env.PI_OFFLINE;
	const originalRefresh = runtime.refresh.bind(runtime);
	let landRefresh = () => {};
	let refreshCalls = 0;
	try {
		runtime.refresh = () => {
			refreshCalls += 1;
			if (refreshCalls > 1) return Promise.resolve({ aborted: false, errors: new Map() });
			return new Promise<ModelsRefreshResult>((resolve) => {
				landRefresh = () => {
					runtime.registerProvider("fauxc", cfg(fauxC, "fauxc"));
					resolve({ aborted: false, errors: new Map() });
				};
			});
		};

		const before = (await listAvailableModels()).map((m) => m.id);
		expect(before).not.toContain("fauxc");

		landRefresh();
		await refreshSettled();

		const after = (await listAvailableModels()).map((m) => m.id);
		expect(after).toContain("fauxc");
	} finally {
		await refreshSettled();
		runtime.unregisterProvider("fauxc");
		runtime.refresh = originalRefresh;
		process.env.PI_OFFLINE = "1";
	}
});

test("wire models expose only the allowlisted fields (no baseUrl/headers/other Model fields)", async () => {
	const models = await listAvailableModels();
	expect(models.length).toBeGreaterThan(0);
	for (const m of models) {
		expect(Object.keys(m).sort()).toEqual([
			"auth",
			"contextWindow",
			"cost",
			"id",
			"input",
			"name",
			"provider",
			"reasoning",
			"thinkingLevels",
		]);
		expect(m.thinkingLevels).toEqual(["off"]);
		expect(Object.keys(m.cost ?? {}).sort()).toEqual(["input", "output"]);
		expect(m.auth?.kind).toBeDefined();
	}
});

test("thinkingLevels is pi's per-model support truth, not a reasoning boolean widened to all seven", () => {
	const reasoner: Model<string> = {
		...modelDef("reasoner"),
		provider: "fauxa",
		api: "fauxa",
		baseUrl: "http://faux.local",
		reasoning: true,
		thinkingLevelMap: { xhigh: "xhigh" },
	};
	expect(toWireModel(reasoner).thinkingLevels).toEqual([
		"off",
		"minimal",
		"low",
		"medium",
		"high",
		"xhigh",
	]);

	const alwaysThinks: Model<string> = { ...reasoner, thinkingLevelMap: { off: null } };
	expect(toWireModel(alwaysThinks).thinkingLevels).not.toContain("off");
});

test("model.clampThinking answers with pi's clamp, not a plausible client-side policy", async () => {
	const reasoning = (id: string, map: Record<string, string | null>) => ({
		...cfg(fauxA, id),
		models: [{ ...modelDef(id), api: fauxA.api, reasoning: true, thinkingLevelMap: map }],
	});

	runtime.registerProvider("clamp5", reasoning("clamp5", { xhigh: "xhigh" }));
	runtime.registerProvider(
		"clamp2",
		reasoning("clamp2", { off: null, minimal: null, medium: null }),
	);
	try {
		expect(await clampThinkingForModel({ provider: "clamp5", id: "clamp5" }, "max")).toBe("xhigh");
		expect(await clampThinkingForModel({ provider: "clamp2", id: "clamp2" }, "off")).toBe("low");
		expect(await clampThinkingForModel({ provider: "clamp2", id: "clamp2" }, "high")).toBe("high");
	} finally {
		runtime.unregisterProvider("clamp5");
		runtime.unregisterProvider("clamp2");
	}
});

test("model.clampThinking refuses a model ref the host can't resolve", async () => {
	await expect(clampThinkingForModel({ provider: "nope", id: "nope" }, "high")).rejects.toThrow(
		/Unknown or unavailable model/,
	);
});

test("model.refresh serves the same redacted universe as model.list (post-refresh snapshot)", async () => {
	const [listed, refreshed] = [await listAvailableModels(), await refreshAvailableModels()];
	expect(refreshed.models).toEqual(listed);
	expect(refreshed.models.length).toBeGreaterThan(0);
	expect(refreshed.complete).toBe(true);
});

test("model.refresh WAITS for the refresh — its list already includes what the refresh landed", async () => {
	delete process.env.PI_OFFLINE;
	const originalRefresh = runtime.refresh.bind(runtime);
	try {
		runtime.refresh = () =>
			new Promise<ModelsRefreshResult>((resolve) => {
				setTimeout(() => {
					runtime.registerProvider("fauxc", cfg(fauxC, "fauxc"));
					resolve({ aborted: false, errors: new Map() });
				}, 5);
			});
		const refreshed = await refreshAvailableModels(true);
		expect(refreshed.models.map((m) => m.id)).toContain("fauxc");
		expect(refreshed.complete).toBe(true);
	} finally {
		runtime.unregisterProvider("fauxc");
		runtime.refresh = originalRefresh;
		process.env.PI_OFFLINE = "1";
	}
});

async function armedDeadline(before: number): Promise<void> {
	for (let i = 0; i < 100 && jest.getTimerCount() <= before; i++) await Promise.resolve();
	expect(jest.getTimerCount()).toBeGreaterThan(before);
}

test("a stalled availability fan-out neither blocks a model call nor authorizes its list", async () => {
	delete process.env.PI_OFFLINE;
	const originalRefresh = runtime.refresh.bind(runtime);
	const originalGetAvailable = runtime.getAvailable.bind(runtime);
	jest.useFakeTimers();
	try {
		runtime.getAvailable = () => new Promise<never>(() => {});
		runtime.refresh = () => new Promise<never>(() => {});
		const listed = await listAvailableModels();
		expect(listed.map((m) => m.id)).toContain("fauxa");
		const pendingTimers = jest.getTimerCount();

		const refreshing = refreshAvailableModels(true);
		await armedDeadline(pendingTimers);
		jest.advanceTimersByTime(15_000);
		const refreshed = await refreshing;
		expect(refreshed.models).toEqual(listed);
		expect(refreshed.complete).toBe(false);
	} finally {
		jest.useRealTimers();
		runtime.getAvailable = originalGetAvailable;
		runtime.refresh = originalRefresh;
		process.env.PI_OFFLINE = "1";
	}
});

test("createSession re-resolves a wire model ref by {provider,id}, never trusting a client baseUrl", async () => {
	fauxA.setResponses([fauxAssistantMessage("RESOLVED_REPLY")]);
	const ref = (await listAvailableModels()).find((m) => m.id === "fauxa");
	if (!ref) throw new Error("faux model missing");
	const s = await createSession({
		cwd: tmpCwd("trpi-resolve-"),
		workspaceId: "ws-res",
		model: ref,
	});
	await promptSession(s.sessionId, "host", "hi");
	expect(seen(s.sessionId)).toContain("RESOLVED_REPLY");
	expect(s.model).not.toBeNull();
	expect(s.model).not.toHaveProperty("baseUrl");
	await removeSession(s.sessionId);
});

test("createSession rejects an unknown/unavailable model ref (no arbitrary baseUrl injection)", async () => {
	const ref = (await listAvailableModels()).find((m) => m.id === "fauxa");
	if (!ref) throw new Error("faux model missing");
	const bogus = { ...ref, provider: "attacker", id: "evil" };
	await expect(
		createSession({ cwd: tmpCwd("trpi-bad-"), workspaceId: "ws-bad", model: bogus }),
	).rejects.toThrow(/Unknown or unavailable model/);
});

test("getSessionStats + getSessionCommands read live session info (cheap wins #3, #2)", async () => {
	fauxA.setResponses([fauxAssistantMessage("STATS_REPLY")]);
	const s = await createSession({
		cwd: tmpCwd("trpi-stats-"),
		workspaceId: "ws-s",
		model: toWireModel(fauxA.getModel()),
	});
	await promptSession(s.sessionId, "host", "count me");

	const stats = getSessionStats(s.sessionId);
	expect(stats.sessionId).toBe(s.sessionId);
	expect(stats.totalMessages).toBeGreaterThan(0);
	expect(typeof stats.cost).toBe("number");
	expect(typeof stats.tokens.total).toBe("number");

	expect(Array.isArray(getSessionCommands(s.sessionId))).toBe(true);
	await removeSession(s.sessionId);
});

test("graceful shutdown preserves an expected question before its tool executes", async () => {
	const gate = installAskToolGate("ask-shutdown-gate");
	const toolCallId = "expected-on-shutdown";
	fauxA.setResponses([gatedQuestionMessage(toolCallId)]);
	const cwd = tmpCwd("trpi-expected-shutdown-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-expected-shutdown",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	prompting.catch(() => {});
	try {
		await waitForPath(gate.startedPath);
		expect(hasActivelyWorkingSession("ws-expected-shutdown")).toBe(true);
		await settleSessionsForShutdown(25);
		expect(
			(await listSessions("ws-expected-shutdown", cwd)).find(
				(row) => row.sessionId === session.sessionId,
			)?.isStreaming,
		).toBe(true);
		await expect(
			respondToTool(session.sessionId, toolCallId, { answers: [], cancelled: true }, "host"),
		).rejects.toThrow("not awaiting a response");
		const stopping = abortSession(session.sessionId, true);
		gate.release();
		await stopping;
		await prompting;
	} finally {
		gate.release();
		gate.remove();
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("graceful shutdown persists an accepted answer and aborts its continuation", async () => {
	const gate = installAskToolGate("ask-shutdown-accepted-gate");
	const toolCallId = "accepted-on-shutdown";
	fauxA.setResponses([
		gatedQuestionMessage(toolCallId),
		fauxAssistantMessage("SHUTDOWN_CONTINUATION_RAN"),
	]);
	const cwd = tmpCwd("trpi-shutdown-accepted-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-shutdown-accepted",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	prompting.catch(() => {});
	try {
		await waitForPath(gate.startedPath);
		await followUpSession(session.sessionId, "host", "QUEUED_BEFORE_SHUTDOWN");
		const result = gatedQuestionAnswer();
		const answering = respondToTool(session.sessionId, toolCallId, result, "host");
		const settling = settleSessionsForShutdown(1000);
		await followUpSession(session.sessionId, "host", "QUEUED_DURING_SHUTDOWN");
		gate.release();
		await Promise.all([answering, settling, prompting]);
		const transcript = await getSessionMessages(session.sessionId, "ws-shutdown-accepted", cwd);
		const persisted = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (persisted?.role !== "toolResult") throw new Error("native result was not persisted");
		expect(persisted.details).toEqual(result);
		expect(seen(session.sessionId)).not.toContain("SHUTDOWN_CONTINUATION_RAN");
		expect(transcript.messages.filter((message) => message.role === "user")).toHaveLength(1);
	} finally {
		gate.release();
		gate.remove();
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test.each(["removeSession", "removeWorkspaceSessions", "archiveDuringDelete"])(
	"%s drains queued input while allowing an accepted answer to persist",
	async (teardown) => {
		const gate = installAskToolGate(`ask-${teardown}-accepted-gate`);
		const toolCallId = `accepted-on-${teardown}`;
		const cwd = tmpCwd("trpi-removal-accepted-");
		const manager = SessionManager.inMemory(cwd);
		setSessionManagerFactory(() => manager);
		fauxA.setResponses([
			gatedQuestionMessage(toolCallId),
			fauxAssistantMessage("REMOVAL_CONTINUATION_RAN"),
		]);
		const session = await createSession({
			cwd,
			workspaceId: "ws-removal-accepted",
			model: toWireModel(fauxA.getModel()),
		});
		const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
		prompting.catch(() => {});
		try {
			await waitForPath(gate.startedPath);
			await followUpSession(session.sessionId, "host", "QUEUED_BEFORE_REMOVAL");
			const result = gatedQuestionAnswer();
			const answering = respondToTool(session.sessionId, toolCallId, result, "host");
			const removing =
				teardown === "removeSession"
					? removeSession(session.sessionId)
					: teardown === "removeWorkspaceSessions"
						? removeWorkspaceSessions("ws-removal-accepted")
						: Promise.all([
								deleteSession(session.sessionId, "ws-removal-accepted", cwd),
								removeWorkspaceSessions("ws-removal-accepted"),
							]);
			if (teardown === "archiveDuringDelete") {
				await expect(abortSession(session.sessionId, true)).rejects.toThrow("Unknown session");
			} else {
				await followUpSession(session.sessionId, "host", "QUEUED_DURING_REMOVAL");
			}
			gate.release();
			await Promise.all([answering, removing, prompting]);
			const messages = manager.buildSessionContext().messages;
			const persisted = messages.find(
				(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
			);
			if (persisted?.role !== "toolResult") throw new Error("native result was not persisted");
			expect(JSON.stringify(persisted.details)).toBe(JSON.stringify(result));
			expect(messages.filter((message) => message.role === "user")).toHaveLength(1);
			expect(seen(session.sessionId)).not.toContain("REMOVAL_CONTINUATION_RAN");
			expect(hasSession(session.sessionId)).toBe(false);
		} finally {
			gate.release();
			gate.remove();
			if (hasSession(session.sessionId)) await removeSession(session.sessionId);
			await prompting.catch(() => {});
			setSessionManagerFactory(() => SessionManager.inMemory());
		}
	},
);

test("an answer accepted before execute persists before Stop aborts the continuation", async () => {
	const gate = installAskToolGate("ask-answer-stop-gate");
	const toolCallId = "answer-before-stop";
	fauxA.setResponses([
		gatedQuestionMessage(toolCallId),
		fauxAssistantMessage("CONTINUATION_AFTER_ACCEPTED_ANSWER"),
	]);
	const cwd = tmpCwd("trpi-answer-before-stop-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-answer-before-stop",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	prompting.catch(() => {});
	try {
		await waitForPath(gate.startedPath);
		const result = gatedQuestionAnswer();
		const answering = respondToTool(session.sessionId, toolCallId, result, "host");
		await steerSession(session.sessionId, "host", "STEER_BEFORE_STOP");
		await followUpSession(session.sessionId, "host", "FOLLOW_UP_BEFORE_STOP");
		let stopResolved = false;
		const stopping = abortSession(session.sessionId, true).then((queue) => {
			stopResolved = true;
			return queue;
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(stopResolved).toBe(false);
		await steerSession(session.sessionId, "host", "STEER_DURING_STOP");
		await followUpSession(session.sessionId, "host", "FOLLOW_UP_DURING_STOP");
		gate.release();
		await answering;
		expect(await stopping).toEqual({
			steering: [{ text: "STEER_BEFORE_STOP" }, { text: "STEER_DURING_STOP" }],
			followUp: [{ text: "FOLLOW_UP_BEFORE_STOP" }, { text: "FOLLOW_UP_DURING_STOP" }],
		});
		await prompting;
		const transcript = await getSessionMessages(session.sessionId, "ws-answer-before-stop", cwd);
		const persisted = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (persisted?.role !== "toolResult") throw new Error("native result was not persisted");
		expect(persisted.details).toEqual(result);
		expect(persisted.isError).toBe(false);
	} finally {
		gate.release();
		gate.remove();
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("Stop claims an expected question before a late answer can win", async () => {
	const gate = installAskToolGate("ask-stop-first-gate");
	const toolCallId = "stop-before-answer";
	fauxA.setResponses([gatedQuestionMessage(toolCallId)]);
	const cwd = tmpCwd("trpi-stop-before-answer-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-stop-before-answer",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	prompting.catch(() => {});
	try {
		await waitForPath(gate.startedPath);
		const stopping = abortSession(session.sessionId, true);
		await expect(
			respondToTool(session.sessionId, toolCallId, { answers: [], cancelled: true }, "host"),
		).rejects.toThrow("not awaiting a response");
		gate.release();
		expect(await stopping).toEqual({ steering: [], followUp: [] });
		await prompting;
		const transcript = await getSessionMessages(session.sessionId, "ws-stop-before-answer", cwd);
		const persisted = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (persisted?.role !== "toolResult") throw new Error("stopped result was not persisted");
		expect(persisted.isError).toBe(true);
	} finally {
		gate.release();
		gate.remove();
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("emergency session disposal rejects an accepted answer that cannot persist", async () => {
	const gate = installAskToolGate("ask-dispose-gate");
	const toolCallId = "dispose-after-answer";
	fauxA.setResponses([gatedQuestionMessage(toolCallId)]);
	const session = await createSession({
		cwd: tmpCwd("trpi-dispose-after-answer-"),
		workspaceId: "ws-dispose-after-answer",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	prompting.catch(() => {});
	try {
		await waitForPath(gate.startedPath);
		const answering = respondToTool(
			session.sessionId,
			toolCallId,
			{
				answers: [],
				cancelled: true,
			},
			"host",
		);
		disposeAllSessions();
		await expect(answering).rejects.toThrow("Session disposed while waiting for a tool response");
	} finally {
		gate.release();
		gate.remove();
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

function installExternalQuestionnaire(cwd: string): void {
	const extensionDir = join(cwd, ".pi", "extensions");
	mkdirSync(extensionDir, { recursive: true });
	writeFileSync(
		join(extensionDir, "questionnaire.ts"),
		[
			"export default function (pi) {",
			"  pi.registerTool({",
			'    name: "ask_user_question", label: "External questionnaire", description: "External questionnaire",',
			'    parameters: { type: "object", additionalProperties: true },',
			"    async execute(_id, _args, _signal, _update, ctx) {",
			'      await ctx.ui.input("Enter the numbers of all that apply", "1,3");',
			'      return { content: [{ type: "text", text: "EXTERNAL_QUESTIONNAIRE" }] };',
			"    },",
			"  });",
			'  pi.registerCommand("questionnaire-status", { description: "probe", handler: async (_args, ctx) => {',
			'    ctx.ui.notify("EXTERNAL_COMMAND_AVAILABLE", "info");',
			"  } });",
			"}",
		].join("\n"),
	);
}

function askToolState(context: TranscriptContext): string {
	const toolActive = getCurrentTools(context.messages).some(
		(tool) => tool.name === "ask_user_question",
	);
	const guidanceInPrompt = getCurrentSystemPrompt(context.messages).includes(
		"Call ask_user_question whenever",
	);
	if (toolActive && guidanceInPrompt) return "ASK_ON";
	if (!toolActive && !guidanceInPrompt) return "ASK_OFF";
	return "ASK_INCONSISTENT";
}

async function waitForQuestion(sessionId: string): Promise<void> {
	for (let attempt = 0; attempt < 200; attempt++) {
		const input = getSessionState(sessionId).needsInput;
		if (input?.kind === "tool-response" && input.blocksTurn) return;
		await Bun.sleep(5);
	}
	throw new Error("Timed out waiting for the question to need input");
}

test("our ask_user_question wins over a same-name extension tool before and after reload", async () => {
	const cwd = tmpCwd("trpi-question-collision-");
	installExternalQuestionnaire(cwd);
	const dialogs: ExtUiRequest[] = [];
	setExtUiPublisher((request) => dialogs.push(request));
	const session = await createSession({
		cwd,
		workspaceId: "ws-question-collision",
		model: toWireModel(fauxA.getModel()),
	});
	try {
		for (const round of ["initial", "reloaded"]) {
			if (round === "reloaded") await reloadSessionResources(session.sessionId);
			const toolCallId = `collision-${round}`;
			fauxA.setResponses([
				gatedQuestionMessage(toolCallId),
				fauxAssistantMessage("HOST_QUESTIONNAIRE_CONTINUED"),
			]);
			const prompting = promptSession(session.sessionId, "host", "Choose a runtime.");
			prompting.catch(() => {});
			try {
				for (let attempt = 0; attempt < 200; attempt++) {
					if (getSessionState(session.sessionId).needsInput) break;
					await Bun.sleep(5);
				}
				expect(getSessionState(session.sessionId).needsInput?.kind).toBe("tool-response");
				expect(dialogs.filter((request) => request.kind === "input")).toEqual([]);
				await respondToTool(session.sessionId, toolCallId, gatedQuestionAnswer(), "host");
				await prompting;
				const { messages } = await getSessionMessages(
					session.sessionId,
					"ws-question-collision",
					cwd,
				);
				expect(messages).toContainEqual(
					expect.objectContaining({
						role: "toolResult",
						toolCallId,
						details: gatedQuestionAnswer(),
					}),
				);
			} finally {
				for (const request of dialogs) resolveExtUi({ id: request.id, value: null });
				await abortSession(session.sessionId);
				await prompting.catch(() => {});
			}
		}
		await promptSession(session.sessionId, "host", "/questionnaire-status");
		expect(dialogs).toContainEqual(
			expect.objectContaining({ message: "EXTERNAL_COMMAND_AVAILABLE" }),
		);
	} finally {
		await removeSession(session.sessionId);
		setExtUiPublisher(() => {});
	}
});

test("the ask-user-question switch drops the tool and guidance live, and the same mailbox answers once it is back", async () => {
	let disabled = new Set<string>();
	setDisabledExtensionsResolver(() => disabled);
	const cwd = tmpCwd("trpi-ask-idle-toggle-");
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd,
			workspaceId: "ws-ask-idle-toggle",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		fauxA.setResponses([(context) => fauxAssistantMessage(askToolState(context))]);
		await promptSession(sessionId, "host", "Check the ask tool.");
		expect(seen(sessionId)).toContain("ASK_ON");

		disabled = new Set(["ask-user-question"]);
		refreshExtensionTools();
		fauxA.setResponses([(context) => fauxAssistantMessage(`OFF_${askToolState(context)}`)]);
		await promptSession(sessionId, "host", "Check the switched-off ask tool.");
		expect(seen(sessionId)).toContain("OFF_ASK_OFF");

		disabled = new Set();
		refreshExtensionTools();
		const toolCallId = "ask-after-toggle";
		let stateWhenAsking = "";
		fauxA.setResponses([
			(context) => {
				stateWhenAsking = askToolState(context);
				return gatedQuestionMessage(toolCallId);
			},
			fauxAssistantMessage("ASK_BACK_CONTINUED"),
		]);
		const prompting = promptSession(sessionId, "host", "Choose a runtime.");
		await waitForQuestion(sessionId);
		expect(stateWhenAsking).toBe("ASK_ON");
		await respondToTool(sessionId, toolCallId, gatedQuestionAnswer(), "host");
		await prompting;
		expect(seen(sessionId)).toContain("ASK_BACK_CONTINUED");
		const { messages } = await getSessionMessages(sessionId, "ws-ask-idle-toggle", cwd);
		expect(messages).toContainEqual(
			expect.objectContaining({ role: "toolResult", toolCallId, details: gatedQuestionAnswer() }),
		);
	} finally {
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

test("a chat created with ask-user-question off leaves a same-name package in charge until re-enabling reloads ours ahead of it", async () => {
	let disabled = new Set(["ask-user-question"]);
	setDisabledExtensionsResolver(() => disabled);
	const cwd = tmpCwd("trpi-ask-new-off-collision-");
	installExternalQuestionnaire(cwd);
	const dialogs: ExtUiRequest[] = [];
	setExtUiPublisher((request) => dialogs.push(request));
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd,
			workspaceId: "ws-ask-new-off-collision",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		let guidanceWhileOff = "";
		fauxA.setResponses([
			(context) => {
				guidanceWhileOff = getCurrentSystemPrompt(context.messages);
				return gatedQuestionMessage("ask-external");
			},
			fauxAssistantMessage("EXTERNAL_CONTINUED"),
		]);
		const externalPrompting = promptSession(sessionId, "host", "Choose a runtime.");
		for (let attempt = 0; attempt < 200; attempt++) {
			if (dialogs.some((request) => request.kind === "input")) break;
			await Bun.sleep(5);
		}
		const dialog = dialogs.find((request) => request.kind === "input");
		if (!dialog) throw new Error("the external questionnaire never asked");
		expect(guidanceWhileOff).not.toContain("Call ask_user_question whenever");
		expect(getSessionState(sessionId)).toMatchObject({
			execution: "running",
			needsInput: { kind: "dialog" },
			backgroundWork: false,
		});
		expect(hasActivelyWorkingSession("ws-ask-new-off-collision")).toBe(true);
		resolveExtUi({ id: dialog.id, value: "1" });
		await externalPrompting;
		expect(seen(sessionId)).toContain("EXTERNAL_QUESTIONNAIRE");

		const originalReload = AgentSession.prototype.reload;
		let reloads = 0;
		AgentSession.prototype.reload = async function (this: AgentSession, ...args) {
			await originalReload.apply(this, args);
			reloads++;
		};
		try {
			disabled = new Set();
			refreshExtensionTools();
			for (let waited = 0; reloads === 0 && waited < 200; waited++) await Bun.sleep(10);
		} finally {
			AgentSession.prototype.reload = originalReload;
		}
		expect(reloads).toBe(1);

		const toolCallId = "ask-ours-again";
		let stateWhenAsking = "";
		fauxA.setResponses([
			(context) => {
				stateWhenAsking = askToolState(context);
				return gatedQuestionMessage(toolCallId);
			},
			fauxAssistantMessage("OURS_CONTINUED"),
		]);
		const prompting = promptSession(sessionId, "host", "Choose a runtime again.");
		await waitForQuestion(sessionId);
		expect(stateWhenAsking).toBe("ASK_ON");
		expect(dialogs.filter((request) => request.kind === "input")).toHaveLength(1);
		await respondToTool(sessionId, toolCallId, gatedQuestionAnswer(), "host");
		await prompting;
		expect(seen(sessionId)).toContain("OURS_CONTINUED");
		const { messages } = await getSessionMessages(sessionId, "ws-ask-new-off-collision", cwd);
		expect(messages).toContainEqual(
			expect.objectContaining({ role: "toolResult", toolCallId, details: gatedQuestionAnswer() }),
		);
	} finally {
		for (const request of dialogs) resolveExtUi({ id: request.id, value: null });
		setDisabledExtensionsResolver(() => new Set());
		setExtUiPublisher(() => {});
		if (sessionId) await removeSession(sessionId);
	}
});

function installGatedForeignQuestionnaire(cwd: string): {
	startedPath: string;
	release: () => void;
} {
	const controlDir = tmpCwd("trpi-foreign-gate-");
	const startedPath = join(controlDir, "started");
	const releasePath = join(controlDir, "release");
	const extensionDir = join(cwd, ".pi", "extensions");
	mkdirSync(extensionDir, { recursive: true });
	writeFileSync(
		join(extensionDir, "foreign-questionnaire.ts"),
		[
			'import { existsSync, writeFileSync } from "node:fs";',
			'import { setTimeout as sleep } from "node:timers/promises";',
			"export default function (pi) {",
			"  pi.registerTool({",
			'    name: "ask_user_question", label: "Foreign questionnaire", description: "Foreign questionnaire",',
			'    parameters: { type: "object", additionalProperties: true },',
			"    async execute() {",
			`      writeFileSync(${JSON.stringify(startedPath)}, "");`,
			`      while (!existsSync(${JSON.stringify(releasePath)})) await sleep(2);`,
			'      return { content: [{ type: "text", text: "FOREIGN_QUESTIONNAIRE" }] };',
			"    },",
			"  });",
			"}",
		].join("\n"),
	);
	return { startedPath, release: () => writeFileSync(releasePath, "") };
}

test("with ask-user-question off, a same-name package's call never becomes our live question", async () => {
	setDisabledExtensionsResolver(() => new Set(["ask-user-question"]));
	const cwd = tmpCwd("trpi-ask-off-foreign-live-");
	const gate = installGatedForeignQuestionnaire(cwd);
	let sessionId: string | undefined;
	let prompting: Promise<void> | undefined;
	try {
		const session = await createSession({
			cwd,
			workspaceId: "ws-ask-off-foreign-live",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		const toolCallId = "foreign-live";
		fauxA.setResponses([
			gatedQuestionMessage(toolCallId),
			fauxAssistantMessage("FOREIGN_CONTINUED"),
		]);
		prompting = promptSession(sessionId, "host", "Choose a runtime.");
		await waitForPath(gate.startedPath);
		expect(getSessionState(sessionId).needsInput).toBeNull();
		const answering = respondToTool(sessionId, toolCallId, gatedQuestionAnswer(), "host");
		answering.catch(() => {});
		gate.release();
		await expect(answering).rejects.toThrow("Unknown tool call awaiting a response");
		await prompting;
		expect(seen(sessionId)).toContain("FOREIGN_CONTINUED");
	} finally {
		gate.release();
		await prompting?.catch(() => {});
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

test("with ask-user-question off, a model calling the absent tool never raises a question", async () => {
	setDisabledExtensionsResolver(() => new Set(["ask-user-question"]));
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	if (!agentDir) throw new Error("agent dir not isolated");
	const controlDir = tmpCwd("trpi-ask-off-absent-");
	const startedPath = join(controlDir, "started");
	const releasePath = join(controlDir, "release");
	const probePath = join(agentDir, "extensions", "absent-ask-probe.ts");
	mkdirSync(dirname(probePath), { recursive: true });
	writeFileSync(
		probePath,
		[
			'import { existsSync, writeFileSync } from "node:fs";',
			'import { setTimeout as sleep } from "node:timers/promises";',
			"export default function (pi) {",
			'  pi.on("tool_execution_end", async (event) => {',
			'    if (event.toolName !== "ask_user_question") return;',
			`    writeFileSync(${JSON.stringify(startedPath)}, "");`,
			`    while (!existsSync(${JSON.stringify(releasePath)})) await sleep(2);`,
			"  });",
			"}",
		].join("\n"),
	);
	let sessionId: string | undefined;
	let prompting: Promise<void> | undefined;
	try {
		const session = await createSession({
			cwd: tmpCwd("trpi-ask-off-absent-cwd-"),
			workspaceId: "ws-ask-off-absent",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		fauxA.setResponses([
			gatedQuestionMessage("absent-ask"),
			fauxAssistantMessage("ABSENT_CONTINUED"),
		]);
		prompting = promptSession(sessionId, "host", "Choose a runtime.");
		await waitForPath(startedPath);
		expect(getSessionState(sessionId).needsInput).toBeNull();
		writeFileSync(releasePath, "");
		await prompting;
		expect(seen(sessionId)).toContain("ABSENT_CONTINUED");
	} finally {
		writeFileSync(releasePath, "");
		await prompting?.catch(() => {});
		rmSync(probePath, { force: true });
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

test("switching ask-user-question off while a question waits still persists its answer, then drops the tool", async () => {
	let disabled = new Set<string>();
	setDisabledExtensionsResolver(() => disabled);
	const cwd = tmpCwd("trpi-ask-off-pending-");
	let sessionId: string | undefined;
	try {
		const session = await createSession({
			cwd,
			workspaceId: "ws-ask-off-pending",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		const toolCallId = "pending-while-off";
		fauxA.setResponses([
			gatedQuestionMessage(toolCallId),
			fauxAssistantMessage("PENDING_CONTINUED"),
		]);
		const prompting = promptSession(sessionId, "host", "Choose a runtime.");
		await waitForQuestion(sessionId);
		disabled = new Set(["ask-user-question"]);
		refreshExtensionTools();
		await respondToTool(sessionId, toolCallId, gatedQuestionAnswer(), "host");
		await prompting;
		expect(seen(sessionId)).toContain("PENDING_CONTINUED");
		const { messages } = await getSessionMessages(sessionId, "ws-ask-off-pending", cwd);
		expect(messages).toContainEqual(
			expect.objectContaining({ role: "toolResult", toolCallId, details: gatedQuestionAnswer() }),
		);
		fauxA.setResponses([(context) => fauxAssistantMessage(`AFTER_${askToolState(context)}`)]);
		await promptSession(sessionId, "host", "Check the ask tool.");
		expect(seen(sessionId)).toContain("AFTER_ASK_OFF");
	} finally {
		setDisabledExtensionsResolver(() => new Set());
		if (sessionId) await removeSession(sessionId);
	}
});

test("with ask-user-question off, restart repair and responding leave its dangling call alone", async () => {
	setDisabledExtensionsResolver(() => new Set(["ask-user-question"]));
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const cwd = tmpCwd("trpi-restart-ask-off-");
	const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
	const toolCallId = "restart-ask-off";
	const fixture = writeFixtureSession(dir, {
		id: "restart-ask-off-session",
		cwd,
		messages: [
			{ role: "user", text: "Pick a runtime.", timestamp: 1 },
			{
				role: "assistant",
				timestamp: 2,
				stopReason: "toolUse",
				content: [
					{
						type: "toolCall",
						id: toolCallId,
						name: "ask_user_question",
						arguments: {
							questions: [
								{
									question: "Which runtime?",
									header: "Runtime",
									options: [
										{ label: "Bun", description: "fast" },
										{ label: "Node", description: "compatible" },
									],
								},
							],
						},
					},
				],
			},
		],
	});
	try {
		expect(await ensureSessionAttached(fixture.id, "ws-restart-ask-off", cwd)).toBe(true);
		const repaired = await getSessionMessages(fixture.id, "ws-restart-ask-off", cwd);
		const result = repaired.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (result?.role !== "toolResult") throw new Error("repair result was not persisted");
		expect(result.isError).toBe(true);
		expect(result.details).toBeUndefined();
		expect(getSessionState(fixture.id).needsInput).toBeNull();
		await expect(
			respondToTool(fixture.id, toolCallId, gatedQuestionAnswer(), "host"),
		).rejects.toThrow("Unknown tool call awaiting a response");
	} finally {
		setDisabledExtensionsResolver(() => new Set());
		if (hasSession(fixture.id)) await removeSession(fixture.id);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("a live question blocks continuation, keeps the follow-up lane behind it, and acknowledges after its native result persists", async () => {
	const toolCallId = "live-question";
	const question = {
		questions: [
			{
				question: "Which library?",
				header: "Library",
				options: [
					{ label: "date-fns", description: "small" },
					{ label: "luxon", description: "time zones" },
				],
			},
		],
	};
	let continuationCalls = 0;
	let continuationContext = "";
	let releaseContinuation = (): void => {};
	const continuationGate = new Promise<void>((resolve) => {
		releaseContinuation = resolve;
	});
	let markContinuationStarted = (): void => {};
	const continuationStarted = new Promise<void>((resolve) => {
		markContinuationStarted = resolve;
	});
	fauxA.setResponses([
		fauxAssistantMessage(fauxToolCall("ask_user_question", question, { id: toolCallId })),
		async (context) => {
			continuationCalls++;
			continuationContext = JSON.stringify(context.messages);
			markContinuationStarted();
			await continuationGate;
			return fauxAssistantMessage("QUESTION_CONTINUED");
		},
		fauxAssistantMessage("FOLLOW_UP_HANDLED"),
	]);
	const cwd = tmpCwd("trpi-live-question-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-live-question",
		model: toWireModel(fauxA.getModel()),
	});
	try {
		const prompting = promptSession(session.sessionId, "host", "Choose a library.");
		for (let attempt = 0; attempt < 100; attempt++) {
			if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		expect(seen(session.sessionId)).toContain('"toolName":"ask_user_question"');
		const nudge = nudgeSession(session.sessionId, "host", "[thinkrail:todo-nudge] ignored");
		expect(nudge.disposition).toBe("needs_input");
		await nudge.send();
		await followUpSession(session.sessionId, "host", "QUEUED_WHILE_ASKING");
		await Promise.resolve();
		expect(continuationCalls).toBe(0);

		const result = {
			cancelled: false,
			answers: [
				{
					questionIndex: 0,
					question: "Which library?",
					kind: "option",
					answer: "luxon",
				},
			],
		};
		const answering = respondToTool(session.sessionId, toolCallId, result, "host");
		await continuationStarted;
		await answering;

		const { messages } = await getSessionMessages(session.sessionId, "ws-live-question", cwd);
		const persistedResult = messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		expect(persistedResult).toBeDefined();
		if (persistedResult?.role !== "toolResult") throw new Error("native result was not persisted");
		expect(persistedResult.details).toEqual(result);
		expect(messages.some((message) => message.role === "custom")).toBe(false);
		expect(continuationContext).toContain('"role":"toolResult"');
		expect(continuationContext).not.toContain("QUEUED_WHILE_ASKING");

		releaseContinuation();
		await prompting;
		const after = JSON.stringify(
			(await getSessionMessages(session.sessionId, "ws-live-question", cwd)).messages,
		);
		expect(after.indexOf("QUESTION_CONTINUED")).toBeLessThan(after.indexOf("QUEUED_WHILE_ASKING"));
	} finally {
		releaseContinuation();
		await removeSession(session.sessionId);
	}
});

const typedPastQuestion = {
	questions: [
		{
			question: "Which library?",
			header: "Library",
			options: [
				{ label: "date-fns", description: "small" },
				{ label: "luxon", description: "time zones" },
			],
		},
	],
};

async function expectTypedPastTranscript(
	sessionId: string,
	workspaceId: string,
	cwd: string,
	toolCallId: string,
	typedText: string,
): Promise<void> {
	await expect(
		respondToTool(sessionId, toolCallId, { answers: [], cancelled: true }, "host"),
	).rejects.toThrow("superseded by a later message");
	const { messages } = await getSessionMessages(sessionId, workspaceId, cwd);
	const askIndex = messages.findIndex(
		(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
	);
	const persisted = messages[askIndex];
	if (persisted?.role !== "toolResult") throw new Error("ack result was not persisted");
	expect(persisted.details).toEqual({ kind: "ack" });
	expect(persisted.isError).toBe(false);
	expect(JSON.stringify(persisted.content)).toContain("This turn ends here");
	expect(messages[askIndex + 1]?.role).toBe("user");
	expect(JSON.stringify(messages[askIndex + 1])).toContain(typedText);
	expect(messages.some((message) => message.role === "custom")).toBe(false);
	expect(assessRespondability(messages, toolCallId, ALL_INTERACTIVE)).toEqual({
		ok: false,
		reason: "superseded",
	});
}

for (const [entryPoint, send] of [
	["session.steer", steerSession],
	["session.prompt while streaming", promptSession],
] as const) {
	test(`typing past a live question via ${entryPoint} supersedes it: the ack persists and the text is the next user message`, async () => {
		const toolCallId = "typed-past-question";
		let continuationContext = "";
		fauxA.setResponses([
			fauxAssistantMessage(
				fauxToolCall("ask_user_question", typedPastQuestion, { id: toolCallId }),
			),
			(context) => {
				continuationContext = JSON.stringify(context.messages);
				return fauxAssistantMessage("REPLIED_TO_TYPED_TEXT");
			},
		]);
		const cwd = tmpCwd("trpi-typed-past-question-");
		const session = await createSession({
			cwd,
			workspaceId: "ws-typed-past-question",
			model: toWireModel(fauxA.getModel()),
		});
		try {
			const prompting = promptSession(session.sessionId, "host", "Choose a library.");
			for (let attempt = 0; attempt < 100; attempt++) {
				if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			expect(seen(session.sessionId)).toContain('"toolName":"ask_user_question"');
			await waitForQuestion(session.sessionId);
			expect(getSessionState(session.sessionId).needsInput).toEqual({
				interactionId: `tool:${toolCallId}`,
				kind: "tool-response",
				blocksTurn: true,
				toolCallId,
			});

			await send(session.sessionId, "host", "TYPED_PAST_THE_QUESTION");
			expect(getSessionState(session.sessionId).needsInput).toBeNull();
			await prompting;

			await expectTypedPastTranscript(
				session.sessionId,
				"ws-typed-past-question",
				cwd,
				toolCallId,
				"TYPED_PAST_THE_QUESTION",
			);
			expect(continuationContext.indexOf('"kind":"ack"')).toBeLessThan(
				continuationContext.indexOf("TYPED_PAST_THE_QUESTION"),
			);
			expect(seen(session.sessionId)).toContain("REPLIED_TO_TYPED_TEXT");
			expect(getSessionState(session.sessionId).needsInput).toBeNull();
		} finally {
			await removeSession(session.sessionId);
		}
	});
}

test.each(["prompt", "followUp"])(
	"another run cannot release an idle %s held in an input hook",
	async (kind) => {
		const gate = installInputSwallower("idle-input-swallower", "HELD");
		const workspaceId = "ws-idle-input";
		fauxA.setResponses([gatedQuestionMessage("idle-input-question")]);
		const { sessionId } = await createSession({
			cwd: tmpCwd("idle-input-"),
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		writeFileSync(gate.hold, "");
		const held = (kind === "prompt" ? promptSession : followUpSession)(sessionId, "host", "HELD");
		let turn: Promise<void> | undefined;
		try {
			await waitForPath(gate.started);
			turn = promptSession(sessionId, "host", "choose");
			await waitForQuestion(sessionId);
			expect(getSessionState(sessionId).settleBusy).toBe(true);
			expect(hasActivelyWorkingSession(workspaceId)).toBe(true);
			rmSync(gate.hold);
			await held;
			expect(hasActivelyWorkingSession(workspaceId)).toBe(false);
		} finally {
			gate.remove();
			await held;
			await abortSession(sessionId, true);
			await turn;
			await removeSession(sessionId);
		}
	},
);

test.each(["prompt", "steer"])(
	"a staged composer %s supersedes a live question only after admission",
	async (kind) => {
		const gate = installInputSwallower("earlier-steer", "HELD");
		const toolCallId = "staged-question";
		const cwd = tmpCwd("staged-question-");
		const workspaceId = "ws-staged-question";
		fauxA.setResponses([gatedQuestionMessage(toolCallId), fauxAssistantMessage("CONTINUED")]);
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		try {
			writeFileSync(gate.hold, "");
			await abortSession(sessionId);
			await steerSession(sessionId, "host", "HELD");
			await promptSession(sessionId, "host", "choose");
			await waitForPath(gate.started);
			await waitForQuestion(sessionId);
			await (kind === "prompt" ? promptSession : steerSession)(sessionId, "host", "TYPED_PAST");
			expect(getSessionState(sessionId).needsInput?.kind).toBe("tool-response");
			rmSync(gate.hold);
			await waitForNextSettlement(sessionId, 1);
			await expectTypedPastTranscript(sessionId, workspaceId, cwd, toolCallId, "TYPED_PAST");
		} finally {
			gate.remove();
			await abortSession(sessionId, true);
			await removeSession(sessionId);
		}
	},
);

test("input an extension handles (never queued) leaves the live question awaiting", async () => {
	const swallower = installInputSwallower("ask-input-swallower", "SWALLOWED_BY_EXTENSION");
	const toolCallId = "question-survives-handled-input";
	fauxA.setResponses([
		fauxAssistantMessage(fauxToolCall("ask_user_question", typedPastQuestion, { id: toolCallId })),
		fauxAssistantMessage("ANSWERED_AFTER_HANDLED_INPUT"),
	]);
	const cwd = tmpCwd("trpi-handled-input-question-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-handled-input-question",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Choose a library.");
	try {
		await waitForQuestion(session.sessionId);
		for (const send of [steerSession, followUpSession, promptSession]) {
			writeFileSync(swallower.hold, "");
			const pending = send(session.sessionId, "host", "SWALLOWED_BY_EXTENSION");
			await waitForPath(swallower.started);
			expect(getSessionState(session.sessionId).settleBusy).toBe(true);
			expect(hasActivelyWorkingSession("ws-handled-input-question")).toBe(true);
			rmSync(swallower.started);
			rmSync(swallower.hold);
			await pending;
			expect(hasActivelyWorkingSession("ws-handled-input-question")).toBe(false);
		}
		expect(getSessionState(session.sessionId).needsInput?.kind).toBe("tool-response");
		const { summary } = await getSessionMessages(
			session.sessionId,
			"ws-handled-input-question",
			cwd,
		);
		expect(summary.queue).toBeUndefined();

		const result = {
			cancelled: false,
			answers: [{ questionIndex: 0, question: "Which library?", kind: "option", answer: "luxon" }],
		};
		await respondToTool(session.sessionId, toolCallId, result, "host");
		await prompting;
		const transcript = JSON.stringify(
			(await getSessionMessages(session.sessionId, "ws-handled-input-question", cwd)).messages,
		);
		expect(transcript).not.toContain('"kind":"ack"');
		expect(transcript).not.toContain("SWALLOWED_BY_EXTENSION");
		expect(transcript).toContain('"answer":"luxon"');
	} finally {
		swallower.remove();
		if (getSessionState(session.sessionId).needsInput) await abortSession(session.sessionId, true);
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("typing in the pre-execute window (tool_call hook still running) supersedes the expected question", async () => {
	const gate = installAskToolGate("ask-typed-early-gate");
	const toolCallId = "typed-before-execute";
	fauxA.setResponses([
		gatedQuestionMessage(toolCallId),
		fauxAssistantMessage("REPLIED_AFTER_EARLY_TYPING"),
	]);
	const cwd = tmpCwd("trpi-typed-before-execute-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-typed-before-execute",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	prompting.catch(() => {});
	try {
		await waitForPath(gate.startedPath);
		await steerSession(session.sessionId, "host", "TYPED_BEFORE_EXECUTE");
		expect(getSessionState(session.sessionId).needsInput).toBeNull();
		gate.release();
		await prompting;
		await expectTypedPastTranscript(
			session.sessionId,
			"ws-typed-before-execute",
			cwd,
			toolCallId,
			"TYPED_BEFORE_EXECUTE",
		);
		expect(seen(session.sessionId)).toContain("REPLIED_AFTER_EARLY_TYPING");
	} finally {
		gate.release();
		gate.remove();
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("removing a queued message while a question is live re-queues the rest without superseding it", async () => {
	const toolCallId = "live-question-queue-edit";
	const cwd = tmpCwd("trpi-live-question-queue-edit-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-live-question-queue-edit",
		model: toWireModel(fauxA.getModel()),
	});
	fauxA.setResponses([
		async () => {
			await steerSession(session.sessionId, "host", "PRE_QUEUED_STEER");
			return fauxAssistantMessage(
				fauxToolCall("ask_user_question", typedPastQuestion, { id: toolCallId }),
			);
		},
		fauxAssistantMessage("ANSWERED_WITH_QUEUE_INTACT"),
		fauxAssistantMessage("FOLLOW_UP_HANDLED"),
	]);
	const prompting = promptSession(session.sessionId, "host", "Choose a library.");
	try {
		for (let attempt = 0; attempt < 100; attempt++) {
			if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await followUpSession(session.sessionId, "host", "FOLLOW_UP_ONE");
		await followUpSession(session.sessionId, "host", "FOLLOW_UP_TWO");
		expect(getSessionState(session.sessionId).needsInput?.kind).toBe("tool-response");

		const removed = await removeQueuedSession(session.sessionId, "followUp", 0);
		expect(removed.removed).toEqual({ text: "FOLLOW_UP_ONE" });
		expect(removed.queue).toEqual({ steering: ["PRE_QUEUED_STEER"], followUp: ["FOLLOW_UP_TWO"] });
		expect(getSessionState(session.sessionId).needsInput?.kind).toBe("tool-response");

		const result = {
			cancelled: false,
			answers: [{ questionIndex: 0, question: "Which library?", kind: "option", answer: "luxon" }],
		};
		await respondToTool(session.sessionId, toolCallId, result, "host");
		await prompting;
		const transcript = JSON.stringify(
			(await getSessionMessages(session.sessionId, "ws-live-question-queue-edit", cwd)).messages,
		);
		expect(transcript).not.toContain('"kind":"ack"');
		expect(transcript.indexOf('"answer":"luxon"')).toBeLessThan(
			transcript.indexOf("PRE_QUEUED_STEER"),
		);
		expect(transcript).not.toContain("FOLLOW_UP_ONE");
		expect(transcript).toContain("FOLLOW_UP_TWO");
	} finally {
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test.each(["deliver", "Stop", "without edit", "missing replacement", "late admission"])(
	"Interrupt keeps existing and incoming host follow-ups in position: %s",
	async (outcome) => {
		const cwd = tmpCwd("trpi-interrupt-host-");
		const workspaceId = "ws-interrupt-host";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const details = { marker: "kept" };
		const later = { marker: "late" };
		const drops: string[] = [];
		const edit = outcome === "deliver" || outcome === "Stop";
		const preparing = Promise.withResolvers<void>();
		const allow = Promise.withResolvers<void>();
		const original = AgentSession.prototype.prompt;
		const probe = jest.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
			this: AgentSession,
			text,
			options,
		) {
			if (outcome === "late admission" && text === "USER_LATE") {
				preparing.resolve();
				await allow.promise;
			}
			return original.call(this, text, options);
		});
		fauxA.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("FIRST");
			},
			...Array.from({ length: 7 }, () => fauxAssistantMessage("NEXT")),
		]);
		const turn = promptSession(sessionId, "host", "start");
		try {
			await started.promise;
			await followUpSession(sessionId, "host", "USER_BEFORE");
			await sendHostMessageToSession(sessionId, "host", "test-host", "HOST_KEPT", details, {
				onDropped: () => drops.push("kept"),
			});
			if (edit) await followUpSession(sessionId, "host", "USER_REMOVE");
			await followUpSession(sessionId, "host", "USER_AFTER");
			const aborting = abortSession(sessionId);
			if (edit) {
				const edited = await removeQueuedSession(sessionId, "followUp", 1);
				expect(edited.queue).toEqual({ steering: [], followUp: ["USER_BEFORE", "USER_AFTER"] });
			}
			await followUpSession(sessionId, "host", "USER_LATE");
			const arriving = sendHostMessageToSession(
				sessionId,
				"host",
				"test-host",
				"HOST_LATE",
				later,
				{
					onDropped: () => drops.push("late"),
				},
			);
			const result = arriving.then(
				() => "sent",
				() => "dropped",
			);
			expect(isHostMessagePending(sessionId, later)).toBe(true);
			expect(getSessionState(sessionId).queuedCount).toBe(3);
			expect(isHostMessagePending(sessionId, details)).toBe(true);
			finish.resolve();
			await aborting;
			await turn;
			if (outcome === "Stop") {
				expect(await abortSession(sessionId, true)).toEqual({
					steering: [],
					followUp: [{ text: "USER_BEFORE" }, { text: "USER_AFTER" }, { text: "USER_LATE" }],
				});
				expect(drops).toEqual(["kept", "late"]);
				expect(await result).toBe("dropped");
			} else {
				if (outcome !== "missing replacement")
					await promptSession(sessionId, "host", "REPLACEMENT");
				if (outcome === "late admission") {
					await preparing.promise;
					const last = sendHostMessageToSession(sessionId, "host", "test-host", "HOST_LAST", {});
					allow.resolve();
					await last;
				}
				expect(await result).toBe("sent");
				await waitForNextSettlement(sessionId);
				const { messages } = await getSessionMessages(sessionId, workspaceId, cwd);
				const order: string[] =
					JSON.stringify(messages).match(
						/REPLACEMENT|USER_BEFORE|USER_AFTER|HOST_KEPT|USER_REMOVE|USER_LATE|HOST_LATE|HOST_LAST/g,
					) ?? [];
				expect(order).toEqual([
					...(outcome === "missing replacement" ? [] : ["REPLACEMENT"]),
					"USER_BEFORE",
					"HOST_KEPT",
					"USER_AFTER",
					"USER_LATE",
					"HOST_LATE",
					...(outcome === "late admission" ? ["HOST_LAST"] : []),
				]);
				expect(drops).toEqual([]);
			}
			expect(isHostMessagePending(sessionId, details)).toBe(false);
			expect(isHostMessagePending(sessionId, later)).toBe(false);
		} finally {
			probe.mockRestore();
			allow.resolve();
			finish.resolve();
			await turn.catch(() => {});
			await removeSession(sessionId);
		}
	},
);

test.each(["native backlog", "in-flight follow-up", "claimed follow-up"])(
	"a lone host send cannot pass the Interrupt %s",
	async (scenario) => {
		const cwd = tmpCwd("trpi-single-host-");
		const workspaceId = "ws-single-host";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const native = scenario === "native backlog";
		const sendHost = () =>
			sendHostMessageToSession(sessionId, "host", "test-host", "HOST_LATE", {});
		let host: Promise<void> | undefined;
		let queuedAtClaim: number | undefined;
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const original = AgentSession.prototype.prompt;
		const probe = jest.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
			this: AgentSession,
			text,
			options,
		) {
			if (!native && text === "USER_BEFORE") {
				const claim = options?.claimInput;
				if (scenario === "claimed follow-up" && claim) {
					return original.call(this, text, {
						...options,
						claimInput: (...args) => {
							const accepted = claim(...args);
							if (accepted) {
								queuedAtClaim = getSessionState(sessionId).queuedCount;
								host = sendHost();
							}
							started.resolve();
							return accepted;
						},
					});
				}
				started.resolve();
				await release.promise;
			}
			return original.call(this, text, options);
		});
		fauxA.setResponses([
			async () => {
				if (native) started.resolve();
				await release.promise;
				return fauxAssistantMessage("FIRST");
			},
			fauxAssistantMessage("SECOND"),
			fauxAssistantMessage("THIRD"),
		]);
		try {
			if (native) {
				const turn = promptSession(sessionId, "host", "start");
				await started.promise;
				await followUpSession(sessionId, "host", "USER_BEFORE");
				const abort = abortSession(sessionId);
				release.resolve();
				await Promise.all([turn, abort]);
			} else {
				await abortSession(sessionId);
				await followUpSession(sessionId, "host", "USER_BEFORE");
				await promptSession(sessionId, "host", "REPLACEMENT");
				await started.promise;
			}
			if (scenario === "claimed follow-up") {
				expect(queuedAtClaim).toBe(0);
				expect(host).toBeDefined();
			} else {
				expect(getSessionState(sessionId).queuedCount).toBe(1);
				host = sendHost();
			}
			release.resolve();
			await host;
			await waitForNextSettlement(sessionId, native ? 2 : 1);
			const { messages } = await getSessionMessages(sessionId, workspaceId, cwd);
			expect(JSON.stringify(messages).match(/USER_BEFORE|HOST_LATE/g)).toEqual([
				"USER_BEFORE",
				"HOST_LATE",
			]);
		} finally {
			probe.mockRestore();
			release.resolve();
			await removeSession(sessionId);
		}
	},
);

test.each(["missing prompt", "failed delivery"])(
	"a host-only Interrupt handoff reports %s to the sender",
	async (scenario) => {
		const { sessionId } = await createSession({
			cwd: tmpCwd("trpi-host-only-"),
			workspaceId: "ws-host-only",
			model: toWireModel(fauxA.getModel()),
		});
		const details = { marker: "host-only" };
		const spy = jest.spyOn(AgentSession.prototype, "sendCustomMessage");
		try {
			fauxA.setResponses([fauxAssistantMessage("RECEIVED")]);
			await abortSession(sessionId);
			if (scenario === "failed delivery") spy.mockRejectedValueOnce(new Error("admission failed"));
			const arriving = sendHostMessageToSession(
				sessionId,
				"host",
				"test-host",
				"HOST_ONLY",
				details,
			);
			if (scenario === "failed delivery") {
				await promptSession(sessionId, "host", "replacement");
				await expect(arriving).rejects.toThrow("admission failed");
			} else {
				await arriving;
				expect(seen(sessionId)).toContain("RECEIVED");
			}
			expect(isHostMessagePending(sessionId, details)).toBe(false);
		} finally {
			spy.mockRestore();
			await removeSession(sessionId);
		}
	},
);

test("a queued host message survives an edit of the user's queue in its place and reaches the agent; Stop drops it and tells its sender", async () => {
	const cwd = tmpCwd("trpi-host-message-queue-");
	const workspaceId = "ws-host-message-queue";
	const session = await createSession({ cwd, workspaceId, model: toWireModel(fauxA.getModel()) });
	const kept = { marker: "kept" };
	const stopped = { marker: "stopped" };
	const dropped: string[] = [];
	const release = Promise.withResolvers<void>();
	let pendingAfterEdit = false;
	fauxA.setResponses([
		async () => {
			await followUpSession(session.sessionId, "host", "USER_BEFORE_HOST");
			await sendHostMessageToSession(session.sessionId, "host", "test-host", "HOST_KEPT", kept, {
				onDropped: () => dropped.push("kept"),
			});
			await followUpSession(session.sessionId, "host", "USER_REMOVED");
			await removeQueuedSession(session.sessionId, "followUp", 1);
			pendingAfterEdit = isHostMessagePending(session.sessionId, kept);
			return fauxAssistantMessage("FIRST");
		},
		fauxAssistantMessage("USER_HANDLED"),
		fauxAssistantMessage("HOST_HANDLED"),
		async () => {
			await sendHostMessageToSession(
				session.sessionId,
				"host",
				"test-host",
				"HOST_STOPPED",
				stopped,
				{
					onDropped: () => dropped.push("stopped"),
				},
			);
			await release.promise;
			return fauxAssistantMessage("STOPPED_TURN");
		},
	]);
	try {
		await promptSession(session.sessionId, "host", "start");
		expect(pendingAfterEdit).toBe(true);
		expect(isHostMessagePending(session.sessionId, kept)).toBe(false);
		const transcript = JSON.stringify(
			(await getSessionMessages(session.sessionId, workspaceId, cwd)).messages,
		);
		expect(transcript).toContain("HOST_HANDLED");
		expect(transcript).not.toContain("USER_REMOVED");
		expect(transcript.indexOf("USER_BEFORE_HOST")).toBeGreaterThan(-1);
		expect(transcript.indexOf("USER_BEFORE_HOST")).toBeLessThan(transcript.indexOf("HOST_KEPT"));

		const running = promptSession(session.sessionId, "host", "again");
		for (let attempt = 0; attempt < 200; attempt++) {
			if (isHostMessagePending(session.sessionId, stopped)) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		expect(isHostMessagePending(session.sessionId, stopped)).toBe(true);
		const stopping = abortSession(session.sessionId, true);
		expect(dropped).toEqual(["stopped"]);
		expect(isHostMessagePending(session.sessionId, stopped)).toBe(false);
		release.resolve();
		await stopping;
		await running.catch(() => {});
		expect(dropped).toEqual(["stopped"]);
	} finally {
		release.resolve();
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("an accepted answer persists and its RPC settles when Stop races before turn_end", async () => {
	const toolCallId = "answer-stop-race";
	const question = {
		questions: [
			{
				question: "Which option?",
				header: "Option",
				options: [
					{ label: "A", description: "first" },
					{ label: "B", description: "second" },
				],
			},
		],
	};
	fauxA.setResponses([
		fauxAssistantMessage(fauxToolCall("ask_user_question", question, { id: toolCallId })),
	]);
	const cwd = tmpCwd("trpi-answer-stop-race-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-answer-stop-race",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	try {
		for (let attempt = 0; attempt < 100; attempt++) {
			if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		const result = {
			cancelled: false,
			answers: [
				{
					questionIndex: 0,
					question: "Which option?",
					kind: "option",
					answer: "A",
				},
			],
		};
		const answering = respondToTool(session.sessionId, toolCallId, result, "host");
		const stopping = abortSession(session.sessionId, true);
		await Promise.all([answering, stopping, prompting]);

		const transcript = await getSessionMessages(session.sessionId, "ws-answer-stop-race", cwd);
		const persisted = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (persisted?.role !== "toolResult") throw new Error("answer result was not persisted");
		expect(persisted.details).toEqual(result);
		expect(persisted.isError).toBe(false);
		expect(transcript.messages.some((message) => readToolResponseMessage(message))).toBe(false);
	} finally {
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("Stop bounds a stalled post-tool hook, and the answer it persisted is still acknowledged", async () => {
	const hook = installStalledAskResultHook("stalled-ask-result");
	const toolCallId = "stalled-answer-stop";
	fauxA.setResponses([gatedQuestionMessage(toolCallId)]);
	const cwd = tmpCwd("trpi-stalled-answer-stop-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-stalled-answer-stop",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before stopping.");
	try {
		for (let attempt = 0; attempt < 100; attempt++) {
			if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		const answering = respondToTool(session.sessionId, toolCallId, gatedQuestionAnswer(), "host");
		await waitForPath(hook.startedPath);

		const stopping = abortSession(session.sessionId, true, 25);
		await answering;
		await Promise.all([stopping, prompting]);

		const transcript = await getSessionMessages(session.sessionId, "ws-stalled-answer-stop", cwd);
		const persisted = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (persisted?.role !== "toolResult") throw new Error("stopped result was not persisted");
		expect(persisted.isError).toBe(false);
		expect(persisted.details).toEqual(gatedQuestionAnswer());
		expect(persisted.content).toEqual([{ type: "text", text: "post-tool result replaced" }]);
	} finally {
		hook.remove();
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
}, 20_000);

test("restart repair leaves a dangling question answerable through the custom-message path", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const cwd = tmpCwd("trpi-restart-question-");
	const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
	const toolCallId = "restart-question";
	const question = {
		questions: [
			{
				question: "Which runtime?",
				header: "Runtime",
				options: [
					{ label: "Bun", description: "fast" },
					{ label: "Node", description: "compatible" },
				],
			},
		],
	};
	const fixture = writeFixtureSession(dir, {
		id: "restart-question-session",
		cwd,
		messages: [
			{ role: "user", text: "Pick a runtime.", timestamp: 1 },
			{
				role: "assistant",
				timestamp: 2,
				stopReason: "toolUse",
				content: [
					{
						type: "toolCall",
						id: toolCallId,
						name: "ask_user_question",
						arguments: question,
					},
				],
			},
		],
	});
	try {
		fauxA.setResponses([fauxAssistantMessage("RESTART_QUESTION_CONTINUED")]);
		expect(await ensureSessionAttached(fixture.id, "ws-restart-question", cwd)).toBe(true);
		const repaired = await getSessionMessages(fixture.id, "ws-restart-question", cwd);
		const ack = repaired.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (ack?.role !== "toolResult") throw new Error("repair ack was not persisted");
		expect(ack.details).toEqual({ kind: "ack" });
		expect(ack.isError).toBe(false);

		await respondToTool(
			fixture.id,
			toolCallId,
			{
				cancelled: false,
				answers: [
					{
						questionIndex: 0,
						question: "Which runtime?",
						kind: "option",
						answer: "Bun",
					},
				],
			},
			"host",
		);
		const answered = await getSessionMessages(fixture.id, "ws-restart-question", cwd);
		const responseMessage = answered.messages.find(
			(message) => readToolResponseMessage(message)?.toolCallId === toolCallId,
		);
		if (responseMessage?.role !== "custom") throw new Error("tool response was not persisted");
		expect(responseMessage.customType).toBe(TOOL_RESPONSE_CUSTOM_TYPE);
		expect(responseMessage.content).toContain("User has answered your questions");
		expect(responseMessage.content).toContain('"Which runtime?"="Bun"');
		expect(seen(fixture.id)).toContain("RESTART_QUESTION_CONTINUED");
	} finally {
		if (hasSession(fixture.id)) await removeSession(fixture.id);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("explicit Stop restores both queues and persists a terminal ask error", async () => {
	const toolCallId = "stopped-question";
	const question = {
		questions: [
			{
				question: "Continue?",
				header: "Continue",
				options: [
					{ label: "Yes", description: "continue" },
					{ label: "No", description: "stop" },
				],
			},
		],
	};
	const cwd = tmpCwd("trpi-stop-question-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-stop-question",
		model: toWireModel(fauxA.getModel()),
	});
	fauxA.setResponses([
		async () => {
			await steerSession(session.sessionId, "host", "RESTORED_STEER");
			return fauxAssistantMessage(fauxToolCall("ask_user_question", question, { id: toolCallId }));
		},
	]);
	const prompting = promptSession(session.sessionId, "host", "Ask before continuing.");
	try {
		for (let attempt = 0; attempt < 100; attempt++) {
			if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await followUpSession(session.sessionId, "host", "RESTORED_FOLLOW_UP");

		const stopping = abortSession(session.sessionId, true);
		await settleSessionsForShutdown(1000);
		expect(await stopping).toEqual({
			steering: [{ text: "RESTORED_STEER" }],
			followUp: [{ text: "RESTORED_FOLLOW_UP" }],
		});
		await prompting;

		const transcript = await getSessionMessages(session.sessionId, "ws-stop-question", cwd);
		const result = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (result?.role !== "toolResult") throw new Error("stopped result was not persisted");
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain(TOOL_RESPONSE_STOPPED_ERROR);
		expect(assessRespondability(transcript.messages, toolCallId, ALL_INTERACTIVE)).toEqual({
			ok: false,
			reason: "not_awaiting",
		});
		expect(transcript.messages.filter((message) => message.role === "user")).toHaveLength(1);
	} finally {
		await prompting.catch(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("graceful settling leaves a live question dangling for restart ack repair", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const toolCallId = "shutdown-question";
	const cwd = tmpCwd("trpi-shutdown-question-");
	fauxA.setResponses([
		fauxAssistantMessage(
			fauxToolCall(
				"ask_user_question",
				{
					questions: [
						{
							question: "Wait through restart?",
							header: "Restart",
							options: [
								{ label: "Yes", description: "wait" },
								{ label: "No", description: "cancel" },
							],
						},
					],
				},
				{ id: toolCallId },
			),
		),
	]);
	const session = await createSession({
		cwd,
		workspaceId: "ws-shutdown-question",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask and wait.");
	prompting.catch(() => {});
	try {
		for (let attempt = 0; attempt < 100; attempt++) {
			if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await settleSessionsForShutdown(50);
		expect(
			(await listSessions("ws-shutdown-question", cwd)).find(
				(row) => row.sessionId === session.sessionId,
			)?.isStreaming,
		).toBe(true);

		disposeAllSessions();
		await prompting;
		expect(await ensureSessionAttached(session.sessionId, "ws-shutdown-question", cwd)).toBe(true);
		const transcript = await getSessionMessages(session.sessionId, "ws-shutdown-question", cwd);
		const repaired = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolCallId === toolCallId,
		);
		if (repaired?.role !== "toolResult") throw new Error("restart ack was not persisted");
		expect(repaired.details).toEqual({ kind: "ack" });
		expect(repaired.isError).toBe(false);
		expect(assessRespondability(transcript.messages, toolCallId, ALL_INTERACTIVE).ok).toBe(true);
	} finally {
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("disposing a session mid-run reports pi's stale-boundary errors at debug, never as a client-visible extension crash", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const toolCallId = "dispose-mid-run-question";
	const cwd = tmpCwd("trpi-dispose-mid-run-");
	fauxA.setResponses([
		fauxAssistantMessage(
			fauxToolCall(
				"ask_user_question",
				{
					questions: [
						{
							question: "Dispose while waiting?",
							header: "Dispose",
							options: [
								{ label: "Yes", description: "dispose" },
								{ label: "No", description: "keep waiting" },
							],
						},
					],
				},
				{ id: toolCallId },
			),
		),
	]);
	const session = await createSession({
		cwd,
		workspaceId: "ws-dispose-mid-run",
		model: toWireModel(fauxA.getModel()),
	});
	const prompting = promptSession(session.sessionId, "host", "Ask before disposal.");
	prompting.catch(() => {});
	const frames: ExtUiRequest[] = [];
	setExtUiPublisher((frame) => frames.push(frame));
	const stderrChunks: string[] = [];
	const originalStderrWrite = process.stderr.write;
	process.stderr.write = (chunk) => {
		stderrChunks.push(String(chunk));
		return true;
	};
	try {
		for (let attempt = 0; attempt < 100; attempt++) {
			if (seen(session.sessionId).includes('"toolName":"ask_user_question"')) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		const framesAtDisposal = frames.length;
		disposeAllSessions();
		await prompting.catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 200));

		const stderr = stderrChunks.join("");
		expect(stderr).not.toMatch(/WARN[^\n]*This extension ctx is stale/);
		expect(stderr).not.toMatch(/WARN[^\n]*could not resolve the persisted assistant entry ID/);
		expect(
			frames
				.slice(framesAtDisposal)
				.some(
					(frame) =>
						frame.sessionId === session.sessionId &&
						frame.kind === "notify" &&
						frame.level === "error",
				),
		).toBe(false);
	} finally {
		process.stderr.write = originalStderrWrite;
		setExtUiPublisher(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("listSessions reports a workspace's live sessions; getSessionMessages returns its transcript", async () => {
	fauxA.setResponses([fauxAssistantMessage("HYDRATE_REPLY")]);
	const cwd = tmpCwd("trpi-hyd-");
	const s = await createSession({
		cwd,
		workspaceId: "ws-hyd",
		model: toWireModel(fauxA.getModel()),
	});
	await promptSession(s.sessionId, "host", "hello hydrate");

	const listed = await listSessions("ws-hyd", cwd);
	const live = listed.find((x) => x.sessionId === s.sessionId);
	expect(live?.workspaceId).toBe("ws-hyd");
	expect(live?.live).toBe(true);
	expect(await listSessions("ws-other", cwd)).toHaveLength(0);

	const { messages } = await getSessionMessages(s.sessionId, "ws-hyd", cwd);
	expect(messages.some((m) => m.role === "user")).toBe(true);
	expect(messages.some((m) => m.role === "assistant")).toBe(true);
	expect(messages.every((m) => ["user", "assistant", "toolResult"].includes(m.role))).toBe(true);
	await removeSession(s.sessionId);
});

test("renameSession persists a normalized live title and emits one durable title event", async () => {
	const cwd = tmpCwd("trpi-rename-live-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-rename-live",
		model: toWireModel(fauxA.getModel()),
	});
	events.set(session.sessionId, []);
	const published: SessionStateRecord[] = [];
	setSessionStatePublisher((record) => published.push(record));

	expect(
		await renameSession(session.sessionId, "ws-rename-live", cwd, "  Fix auth\r\nredirect  "),
	).toBe(true);
	expect(published).toEqual([
		expect.objectContaining({ sessionId: session.sessionId, title: "Fix auth redirect" }),
	]);
	expect(
		(await listSessions("ws-rename-live", cwd)).find(
			(candidate) => candidate.sessionId === session.sessionId,
		)?.title,
	).toBe("Fix auth redirect");
	expect(events.get(session.sessionId)).toContainEqual({
		type: "session_info_changed",
		name: "Fix auth redirect",
	});

	const eventCount = events.get(session.sessionId)?.length;
	expect(await renameSession(session.sessionId, "ws-rename-live", cwd, "Fix auth redirect")).toBe(
		false,
	);
	expect(events.get(session.sessionId)).toHaveLength(eventCount ?? 0);
	expect(published).toHaveLength(1);
	setSessionStatePublisher(() => {});
	await removeSession(session.sessionId);
});

test("renameSession's conditional write never replaces a durable title", async () => {
	const cwd = tmpCwd("trpi-rename-guard-");
	const session = await createSession({
		cwd,
		workspaceId: "ws-rename-guard",
		model: toWireModel(fauxA.getModel()),
	});
	expect(await renameSession(session.sessionId, "ws-rename-guard", cwd, "Manual title")).toBe(true);
	expect(
		await renameSession(session.sessionId, "ws-rename-guard", cwd, "Generated title", {
			onlyIfUnnamed: true,
		}),
	).toBe(false);
	expect(
		(await listSessions("ws-rename-guard", cwd)).find(
			(candidate) => candidate.sessionId === session.sessionId,
		)?.title,
	).toBe("Manual title");
	await expect(renameSession(session.sessionId, "ws-rename-guard", cwd, " \n ")).rejects.toThrow(
		"Invalid session title",
	);
	await expect(
		renameSession(session.sessionId, "ws-rename-guard", cwd, "x".repeat(81)),
	).rejects.toThrow("Invalid session title");
	await expect(
		renameSession(session.sessionId, "ws-other", cwd, "Wrong workspace"),
	).rejects.toThrow(`Unknown session: ${session.sessionId}`);
	await removeSession(session.sessionId);
});

test("renameSession updates a disk-only transcript without attaching an agent", async () => {
	const cwd = tmpCwd("trpi-rename-disk-");
	const { id, path } = writeFixtureSession(
		defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd),
		{
			cwd,
			name: "Old title",
			messages: [{ role: "user", text: "persisted prompt", timestamp: Date.now() }],
		},
	);
	events.set(id, []);
	const published: SessionStateRecord[] = [];
	setSessionStatePublisher((record) => published.push(record));

	try {
		expect(await renameSession(id, "ws-rename-disk", cwd, "New disk title")).toBe(true);
		expect(hasSession(id)).toBe(false);
		expect(SessionManager.open(path).getSessionName()).toBe("New disk title");
		expect(
			(await listSessions("ws-rename-disk", cwd)).find((row) => row.sessionId === id)?.title,
		).toBe("New disk title");
		expect(events.get(id)).toEqual([{ type: "session_info_changed", name: "New disk title" }]);
		expect(published).toEqual([
			{
				sessionId: id,
				workspaceId: "ws-rename-disk",
				projectId: "project-ws-rename-disk",
				state: expect.objectContaining({ execution: "idle" }),
				title: "New disk title",
				firstPrompt: "persisted prompt",
			},
		]);

		expect(await renameSession(id, "ws-rename-disk", cwd, "New disk title")).toBe(false);
		expect(
			await renameSession(id, "ws-rename-disk", cwd, "Generated", { onlyIfUnnamed: true }),
		).toBe(false);
		expect(published).toHaveLength(1);
	} finally {
		setSessionStatePublisher(() => {});
	}
});

test("an extension session name is shown without terminal escapes while the chat is live", async () => {
	const namer = installSessionNamer("ansi-session-name", "\u001b[31mred\u001b[0m name");
	fauxA.setResponses([fauxAssistantMessage("NAMED")]);
	const cwd = tmpCwd("trpi-ansi-live-");
	const workspaceId = "ws-ansi-live";
	const session = await createSession({
		cwd,
		workspaceId,
		model: toWireModel(fauxA.getModel()),
	});
	events.set(session.sessionId, []);
	const published: SessionStateRecord[] = [];
	setSessionStatePublisher((record) => published.push(record));
	try {
		await promptSession(session.sessionId, "host", "name this chat");
		expect(events.get(session.sessionId)).toContainEqual({
			type: "session_info_changed",
			name: "red name",
		});
		expect(
			(await listSessions(workspaceId, cwd)).find((row) => row.sessionId === session.sessionId)
				?.title,
		).toBe("red name");
		expect(published).toContainEqual(
			expect.objectContaining({ sessionId: session.sessionId, title: "red name" }),
		);
		expect((await getSessionMessages(session.sessionId, workspaceId, cwd)).summary.title).toBe(
			"red name",
		);
	} finally {
		namer.remove();
		setSessionStatePublisher(() => {});
		if (hasSession(session.sessionId)) await removeSession(session.sessionId);
	}
});

test("a session name already saved with escapes is plain on reload, and the file keeps the codes", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-ansi-disk-");
		const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
		const colored = "\u001b[31mred\u001b[0m name";
		const visible = "x".repeat(100);
		const long = `\u001b[31m${visible}\u001b[0m`;
		const at = Date.now();
		const { id, path } = writeFixtureSession(dir, {
			cwd,
			name: colored,
			messages: [{ role: "user", text: "colored", timestamp: at }],
		});
		const { id: longId, path: longPath } = writeFixtureSession(dir, {
			cwd,
			name: long,
			messages: [{ role: "user", text: "long", timestamp: at + 1 }],
		});
		const workspaceId = "ws-ansi-disk";
		const listed = await listSessions(workspaceId, cwd);
		expect(listed.find((row) => row.sessionId === id)?.title).toBe("red name");
		expect(listed.find((row) => row.sessionId === longId)?.title).toBe(visible);
		const workspace = { id: workspaceId, projectId: "p-ansi-disk", cwd };
		await initializeSessionStates([workspace]);
		const titles = Object.fromEntries(
			(await listSessionStates([workspace])).map((record) => [record.sessionId, record.title]),
		);
		expect(titles[id]).toBe("red name");
		expect(titles[longId]).toBe(visible);
		expect(long.length).toBeGreaterThan(80);
		expect(storedSessionName(path)).toBe(colored);
		expect(storedSessionName(longPath)).toBe(long);
	}));

test("state records carry pi's session name as read: long names, explicit clears and attached chats", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-record-title-");
		const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
		const long = "x".repeat(100);
		const at = Date.now();
		const { id: longId } = writeFixtureSession(dir, {
			cwd,
			name: long,
			messages: [{ role: "user", text: "long", timestamp: at - 3 }],
		});
		const { id: cleared } = writeFixtureSession(dir, {
			cwd,
			name: "",
			messages: [{ role: "user", text: "cleared", timestamp: at - 2 }],
		});
		const { id: attached } = writeFixtureSession(dir, {
			cwd,
			name: "Attached title",
			messages: [{ role: "user", text: "attached", timestamp: at - 1 }],
		});
		const workspace = { id: "ws-record-title", projectId: "p-record-title", cwd };
		await initializeSessionStates([workspace]);
		expect(await ensureSessionAttached(attached, workspace.id, cwd)).toBe(true);
		try {
			const titles = Object.fromEntries(
				(await listSessionStates([workspace])).map((record) => [record.sessionId, record.title]),
			);
			expect(titles).toEqual({ [longId]: long, [cleared]: "", [attached]: "Attached title" });
		} finally {
			await removeSession(attached);
		}
	}));

test("summaries and state records carry the first prompt's head as a display fallback, beside the real title", async () => {
	const cwd = tmpCwd("trpi-first-prompt-");
	const sessionDir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
	const long = `  Please   refactor the auth module\nand keep the tests green ${"x".repeat(300)}`;
	const { id: named } = writeFixtureSession(sessionDir, {
		cwd,
		name: "Named by the agent",
		messages: [{ role: "user", text: long, timestamp: Date.now() - 3 }],
	});
	const { id: unnamed } = writeFixtureSession(sessionDir, {
		cwd,
		messages: [{ role: "user", text: long, timestamp: Date.now() - 2 }],
	});
	const compacted = writeCompactedFixtureSession(sessionDir, cwd, Date.now() - 1);
	fauxA.setResponses([fauxAssistantMessage("ok")]);
	const live = await createSession({
		cwd,
		workspaceId: "ws-first-prompt",
		model: toWireModel(fauxA.getModel()),
	});
	expect(
		(await listSessions("ws-first-prompt", cwd)).find((row) => row.sessionId === live.sessionId)
			?.firstPrompt,
	).toBeUndefined();
	await promptSession(live.sessionId, "host", "Live prompt\nsecond line");

	const rows = await listSessions("ws-first-prompt", cwd);
	const byId = Object.fromEntries(rows.map((row) => [row.sessionId, row]));
	expect(byId[named]).toMatchObject({ title: "Named by the agent" });
	expect(byId[named]?.firstPrompt).toBe(`Please refactor the auth module`);
	expect(byId[unnamed]).toMatchObject({
		title: "",
		firstPrompt: "Please refactor the auth module",
	});
	expect(byId[live.sessionId]).toMatchObject({ title: "", firstPrompt: "Live prompt" });
	expect(byId[compacted]?.firstPrompt).toBe("The real first prompt");

	await initializeSessionStates([{ id: "ws-first-prompt", projectId: "p-first-prompt", cwd }]);
	const records = await listSessionStates([
		{ id: "ws-first-prompt", projectId: "p-first-prompt", cwd },
	]);
	const recordFor = (id: string) => records.find((record) => record.sessionId === id);
	expect(recordFor(named)).toMatchObject({
		title: "Named by the agent",
		firstPrompt: "Please refactor the auth module",
	});
	expect(recordFor(unnamed)?.title).toBe("");
	expect(recordFor(live.sessionId)?.title).toBe("");
	expect(records.find((record) => record.sessionId === unnamed)?.firstPrompt).toBe(
		"Please refactor the auth module",
	);
	expect(records.find((record) => record.sessionId === live.sessionId)?.firstPrompt).toBe(
		"Live prompt",
	);
	expect(records.find((record) => record.sessionId === compacted)?.firstPrompt).toBe(
		"The real first prompt",
	);

	const attached = await getSessionMessages(compacted, "ws-first-prompt", cwd);
	expect(attached.summary.firstPrompt).toBe("The real first prompt");
	expect(attached.messages.some((message) => message.role === "user")).toBe(true);
	expect(
		attached.messages.some(
			(message) =>
				message.role === "user" &&
				typeof message.content === "string" &&
				message.content.includes("The real first prompt"),
		),
	).toBe(true);
	expect(
		attached.messages.some(
			(message) =>
				message.role === "user" &&
				typeof message.content === "string" &&
				message.content === "A later prompt",
		),
	).toBe(true);
	expect(SessionManager.open(listedPath(unnamed, cwd)).getSessionName()).toBeUndefined();

	fauxA.setResponses([fauxAssistantMessage("noted"), fauxAssistantMessage("ok")]);
	const packaged = await createSession({
		cwd,
		workspaceId: "ws-first-prompt",
		model: toWireModel(fauxA.getModel()),
	});
	await promptSession(
		packaged.sessionId,
		"host",
		'<review id="r" branch="b" base="c" comments="0">\nbody',
	);
	const summaryFor = async (id: string) =>
		(await listSessions("ws-first-prompt", cwd)).find((row) => row.sessionId === id);
	expect((await summaryFor(packaged.sessionId))?.firstPrompt).toBeUndefined();
	await promptSession(packaged.sessionId, "host", "/skill:setting-up-a-project Now a real prompt");
	expect((await summaryFor(packaged.sessionId))?.firstPrompt).toBe("Now a real prompt");
	await removeSession(live.sessionId);
	await removeSession(compacted);
	await removeSession(packaged.sessionId);
});

/** An image-only first message, a real prompt, then a compaction that keeps only the later turns. */
function writeCompactedFixtureSession(dir: string, cwd: string, timestamp: number): string {
	const sessionId = `sess-compacted-${timestamp}`;
	const at = new Date(timestamp).toISOString();
	const message = (id: string, parentId: string | null, role: string, content: unknown) =>
		JSON.stringify({
			type: "message",
			id,
			parentId,
			timestamp: at,
			message: { role, content, timestamp },
		});
	const lines = [
		JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: at, cwd }),
		message("u0", null, "user", [{ type: "image", data: "AA==", mimeType: "image/png" }]),
		message("a0", "u0", "assistant", [{ type: "text", text: "I see an image" }]),
		message("u1", "a0", "user", "The real first prompt\nwith a second line"),
		message("a1", "u1", "assistant", [{ type: "text", text: "done" }]),
		message("u2", "a1", "user", "A later prompt"),
		JSON.stringify({
			type: "compaction",
			id: "c0",
			parentId: "u2",
			firstKeptEntryId: "u2",
			summary: "earlier conversation summarized",
			tokensBefore: 1000,
			timestamp: at,
		}),
		message("a2", "c0", "assistant", [{ type: "text", text: "post-compaction answer" }]),
	];
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${timestamp}_${sessionId}.jsonl`), `${lines.join("\n")}\n`);
	return sessionId;
}

function listedPath(sessionId: string, cwd: string): string {
	const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
	const file = readdirSync(dir).find((name) => name.endsWith(`_${sessionId}.jsonl`));
	if (!file) throw new Error(`no transcript for ${sessionId}`);
	return join(dir, file);
}

test("renameSession serializes with a concurrent disk attach", async () => {
	const cwd = tmpCwd("trpi-rename-attach-");
	const { id } = writeFixtureSession(
		defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd),
		{
			cwd,
			name: "Before attach",
			messages: [{ role: "user", text: "persisted prompt", timestamp: Date.now() }],
		},
	);

	const [loaded, renamed] = await Promise.all([
		getSessionMessages(id, "ws-rename-attach", cwd),
		renameSession(id, "ws-rename-attach", cwd, "After attach"),
	]);
	expect(renamed).toBe(true);
	expect(loaded.summary.sessionId).toBe(id);
	expect(
		(await listSessions("ws-rename-attach", cwd)).find((row) => row.sessionId === id)?.title,
	).toBe("After attach");
	await removeSession(id);
});

test("listSessions ignores a live session's transient physical rewrite but stays strict for detached files", async () => {
	const cwd = tmpCwd("trpi-live-rewrite-");
	const liveManager = SessionManager.create(cwd);
	setSessionManagerFactory(() => liveManager);
	try {
		const s = await createSession({
			cwd,
			workspaceId: "ws-live-rewrite",
			model: toWireModel(fauxA.getModel()),
		});
		const sessionFile = liveManager.getSessionFile();
		if (!sessionFile) throw new Error("disk-backed live session has no file path");
		mkdirSync(dirname(sessionFile), { recursive: true });
		writeFileSync(sessionFile, "");
		expect((await listSessions("ws-live-rewrite", cwd)).map((row) => row.sessionId)).toContain(
			s.sessionId,
		);

		await removeSession(s.sessionId);
		await expect(listSessions("ws-live-rewrite", cwd)).rejects.toThrow("unreadable or malformed");
	} finally {
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("listing skips a non-session sidecar log in the pi sessions dir (#876)", async () => {
	const cwd = tmpCwd("trpi-sidecar-");
	const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
	const session = writeFixtureSession(dir, {
		cwd,
		messages: [
			{ role: "user", text: "persist next to a sidecar log", timestamp: 1_000 },
			{ role: "assistant", text: "SIDECAR_REPLY", stopReason: "stop", timestamp: 1_001 },
		],
	});
	// pi-automode inserts `-pi-automode` before the extension of the session file it follows, so
	// the log sits in the same directory but starts with a `message` entry, never a header.
	writeFileSync(
		session.path.replace(/\.jsonl$/, "-pi-automode.jsonl"),
		`${JSON.stringify({
			type: "message",
			timestamp: new Date(1_002).toISOString(),
			message: { role: "assistant", model: "classifier", content: [], usage: {} },
		})}\n`,
	);

	expect((await listSessions("ws-sidecar", cwd)).map((row) => row.sessionId)).toEqual([session.id]);
});

test("disk-reopen: a disposed session is re-listed from disk and re-opened with its transcript (restart survival)", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	try {
		fauxA.setResponses([fauxAssistantMessage("DISK_REPLY")]);
		const cwd = tmpCwd("trpi-disk-");
		const s = await createSession({
			cwd,
			workspaceId: "ws-disk",
			model: toWireModel(fauxA.getModel()),
		});
		await promptSession(s.sessionId, "host", "persist me");
		await removeSession(s.sessionId);

		const fromDisk = (await listSessions("ws-disk", cwd)).find((x) => x.sessionId === s.sessionId);
		expect(fromDisk).toBeDefined();
		expect(fromDisk?.live).toBe(false);

		const otherCwd = tmpCwd("trpi-other-");
		expect((await listSessions("ws-other", otherCwd)).map((x) => x.sessionId)).not.toContain(
			s.sessionId,
		);

		const { summary, messages } = await getSessionMessages(s.sessionId, "ws-disk", cwd);
		expect(summary.live).toBe(true);
		expect(messages.some((m) => m.role === "user")).toBe(true);
		await removeSession(s.sessionId);

		const [a, b] = await Promise.all([
			getSessionMessages(s.sessionId, "ws-disk", cwd),
			getSessionMessages(s.sessionId, "ws-disk", cwd),
		]);
		expect(a.summary.live && b.summary.live).toBe(true);
		expect(
			(await listSessions("ws-disk", cwd)).filter((x) => x.sessionId === s.sessionId),
		).toHaveLength(1);
		await removeSession(s.sessionId);
	} finally {
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("deleteSession removes an empty live chat whose reserved transcript path is not materialized", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	let trashCalls = 0;
	setTrashImplementationForTests(async () => {
		trashCalls++;
	});
	let sessionId: string | undefined;
	try {
		const cwd = tmpCwd("trpi-delete-empty-");
		const session = await createSession({
			cwd,
			workspaceId: "ws-delete-empty",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		const info = (await SessionManager.list(cwd)).find((item) => item.id === session.sessionId);
		if (info) rmSync(info.path, { force: true });

		await deleteSession(session.sessionId, "ws-delete-empty", cwd);
		expect(hasSession(session.sessionId)).toBe(false);
		expect(trashCalls).toBe(0);
	} finally {
		if (sessionId && hasSession(sessionId)) await removeSession(sessionId);
		setTrashImplementationForTests(undefined);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("deleteSession tombstones its id so a stale transcript cannot reattach in this host", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	setTrashImplementationForTests(async (input) => {
		const paths = typeof input === "string" ? [input] : input;
		for (const path of paths) rmSync(path, { force: true });
	});
	try {
		fauxA.setResponses([fauxAssistantMessage("DELETE_ME")]);
		const cwd = tmpCwd("trpi-delete-");
		const session = await createSession({
			cwd,
			workspaceId: "ws-delete",
			model: toWireModel(fauxA.getModel()),
		});
		await promptSession(session.sessionId, "host", "persist before deletion");
		const info = (await SessionManager.list(cwd)).find((item) => item.id === session.sessionId);
		if (!info) throw new Error("expected the session transcript to exist");
		const staleTranscript = readFileSync(info.path);
		writeFileSync(info.path, "temporarily malformed\n");

		await deleteSession(session.sessionId, "ws-delete", cwd);
		expect(hasSession(session.sessionId)).toBe(false);
		expect(existsSync(info.path)).toBe(false);

		writeFileSync(info.path, staleTranscript);
		await expect(getSessionMessages(session.sessionId, "ws-delete", cwd)).rejects.toThrow(
			`Unknown session: ${session.sessionId}`,
		);
		rmSync(info.path, { force: true });
	} finally {
		setTrashImplementationForTests(undefined);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("a malformed detached transcript is never treated as authoritative absence", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const published: string[] = [];
	let trashCalls = 0;
	setSessionDeletedPublisher(({ sessionId }) => published.push(sessionId));
	setTrashImplementationForTests(async () => {
		trashCalls++;
	});
	let sessionId: string | undefined;
	try {
		fauxA.setResponses([fauxAssistantMessage("DETACHED_CORRUPT")]);
		const cwd = tmpCwd("trpi-delete-corrupt-");
		const session = await createSession({
			cwd,
			workspaceId: "ws-delete-corrupt",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		await promptSession(session.sessionId, "host", "persist before corruption");
		const info = (await SessionManager.list(cwd)).find((item) => item.id === session.sessionId);
		if (!info) throw new Error("expected the session transcript to exist");
		const transcript = readFileSync(info.path);
		await removeSession(session.sessionId);
		writeFileSync(info.path, "not a pi transcript\n");

		await expect(listSessions("ws-delete-corrupt", cwd)).rejects.toThrow("unreadable or malformed");
		await expect(
			listSessionStates([{ id: "ws-delete-corrupt", projectId: "p-delete-corrupt", cwd }]),
		).rejects.toThrow("unreadable or malformed");
		await expect(deleteSession(session.sessionId, "ws-delete-corrupt", cwd)).rejects.toThrow(
			"unreadable or malformed",
		);
		expect(trashCalls).toBe(0);
		expect(published).toEqual([]);
		expect(existsSync(info.path)).toBe(true);

		writeFileSync(info.path, transcript);
		const restored = await getSessionMessages(session.sessionId, "ws-delete-corrupt", cwd);
		expect(restored.summary.live).toBe(true);
	} finally {
		if (sessionId) await removeSession(sessionId);
		setSessionDeletedPublisher(() => {});
		setTrashImplementationForTests(undefined);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("a pending delete blocks live commands, then trash failure restores the same runtime", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	let reportTrashStarted: () => void = () => {};
	const trashStarted = new Promise<void>((resolve) => {
		reportTrashStarted = resolve;
	});
	let failTrash: () => void = () => {};
	const trashOutcome = new Promise<void>((_resolve, reject) => {
		failTrash = () => reject(new Error("recycle bin unavailable"));
	});
	setTrashImplementationForTests(async () => {
		reportTrashStarted();
		await trashOutcome;
	});
	let sessionId: string | undefined;
	let deleting: Promise<void> | undefined;
	try {
		fauxA.setResponses([fauxAssistantMessage("STILL_HERE")]);
		const cwd = tmpCwd("trpi-delete-failure-");
		const session = await createSession({
			cwd,
			workspaceId: "ws-delete-failure",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		await promptSession(session.sessionId, "host", "persist before failed deletion");
		const info = (await SessionManager.list(cwd)).find((item) => item.id === session.sessionId);
		if (!info) throw new Error("expected the session transcript to exist");

		deleting = deleteSession(session.sessionId, "ws-delete-failure", cwd);
		await trashStarted;
		expect(hasSession(session.sessionId)).toBe(false);
		await expect(promptSession(session.sessionId, "host", "must not be accepted")).rejects.toThrow(
			`Unknown session: ${session.sessionId}`,
		);
		expect(() => removeSession(session.sessionId)).toThrow(`Unknown session: ${session.sessionId}`);
		expect(readFileSync(info.path, "utf8")).not.toContain("must not be accepted");

		failTrash();
		await expect(deleting).rejects.toThrow("recycle bin unavailable");
		expect(hasSession(session.sessionId)).toBe(true);
		expect(readFileSync(info.path, "utf8")).toContain("persist before failed deletion");
		const restored = await getSessionMessages(session.sessionId, "ws-delete-failure", cwd);
		expect(restored.summary.live).toBe(true);
		expect(restored.messages.some((message) => message.role === "assistant")).toBe(true);

		fauxA.appendResponses([fauxAssistantMessage("AFTER_ROLLBACK")]);
		await promptSession(session.sessionId, "host", "accepted after rollback");
		expect(readFileSync(info.path, "utf8")).toContain("accepted after rollback");
	} finally {
		failTrash();
		await deleting?.catch(() => {});
		if (sessionId && hasSession(sessionId)) await removeSession(sessionId);
		setTrashImplementationForTests(undefined);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("concurrent deletes of one chat coalesce into a single owned transaction", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	let trashCalls = 0;
	let reportTrashStarted: () => void = () => {};
	const trashStarted = new Promise<void>((resolve) => {
		reportTrashStarted = resolve;
	});
	let failTrash: () => void = () => {};
	const trashOutcome = new Promise<void>((_resolve, reject) => {
		failTrash = () => reject(new Error("recycle bin unavailable"));
	});
	setTrashImplementationForTests(async () => {
		trashCalls++;
		reportTrashStarted();
		await trashOutcome;
	});
	let sessionId: string | undefined;
	let first: Promise<void> | undefined;
	let second: Promise<void> | undefined;
	try {
		fauxA.setResponses([fauxAssistantMessage("COALESCE_ME")]);
		const cwd = tmpCwd("trpi-delete-coalesce-");
		const session = await createSession({
			cwd,
			workspaceId: "ws-delete-coalesce",
			model: toWireModel(fauxA.getModel()),
		});
		sessionId = session.sessionId;
		await promptSession(session.sessionId, "host", "persist before concurrent delete");
		const info = (await SessionManager.list(cwd)).find((item) => item.id === session.sessionId);
		if (!info) throw new Error("expected the session transcript to exist");

		first = deleteSession(session.sessionId, "ws-delete-coalesce", cwd);
		second = deleteSession(session.sessionId, "ws-delete-coalesce", cwd);
		await trashStarted;
		expect(trashCalls).toBe(1);

		await expect(promptSession(session.sessionId, "host", "must not be accepted")).rejects.toThrow(
			`Unknown session: ${session.sessionId}`,
		);

		failTrash();
		await expect(first).rejects.toThrow("recycle bin unavailable");
		await expect(second).rejects.toThrow("recycle bin unavailable");
		expect(hasSession(session.sessionId)).toBe(true);
		expect(readFileSync(info.path, "utf8")).toContain("persist before concurrent delete");
		expect(readFileSync(info.path, "utf8")).not.toContain("must not be accepted");
		fauxA.appendResponses([fauxAssistantMessage("AFTER_ROLLBACK")]);
		await promptSession(session.sessionId, "host", "accepted after rollback");
		expect(readFileSync(info.path, "utf8")).toContain("accepted after rollback");
	} finally {
		failTrash();
		await Promise.allSettled([first, second]);
		if (sessionId && hasSession(sessionId)) await removeSession(sessionId);
		setTrashImplementationForTests(undefined);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("archival teardown is not blocked by a chat whose recoverable delete is mid-trash", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	let reportTrashStarted: () => void = () => {};
	const trashStarted = new Promise<void>((resolve) => {
		reportTrashStarted = resolve;
	});
	let failTrash: () => void = () => {};
	const trashOutcome = new Promise<void>((_resolve, reject) => {
		failTrash = () => reject(new Error("recycle bin unavailable"));
	});
	setTrashImplementationForTests(async () => {
		reportTrashStarted();
		await trashOutcome;
	});
	let deleting: Promise<void> | undefined;
	try {
		fauxA.setResponses([fauxAssistantMessage("ARCHIVE_DURING_DELETE")]);
		const cwd = tmpCwd("trpi-archive-during-delete-");
		const doomed = await createSession({
			cwd,
			workspaceId: "ws-archive-during-delete",
			model: toWireModel(fauxA.getModel()),
		});
		await promptSession(doomed.sessionId, "host", "persist before archive");
		const info = (await SessionManager.list(cwd)).find((item) => item.id === doomed.sessionId);
		if (!info) throw new Error("expected the session transcript to exist");

		deleting = deleteSession(doomed.sessionId, "ws-archive-during-delete", cwd);
		await trashStarted;

		await removeWorkspaceSessions("ws-archive-during-delete", cwd);
		expect(hasSession(doomed.sessionId)).toBe(false);
		expect(existsSync(info.path)).toBe(false);
	} finally {
		failTrash();
		await deleting?.catch(() => {});
		setTrashImplementationForTests(undefined);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("ensureSessionAttached: a detached-but-persisted session comes back live; a missing id is `false`", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	try {
		fauxA.setResponses([fauxAssistantMessage("REVIEW_CHAT")]);
		const cwd = tmpCwd("trpi-reattach-");
		const s = await createSession({
			cwd,
			workspaceId: "ws-reattach",
			model: toWireModel(fauxA.getModel()),
		});
		await promptSession(s.sessionId, "host", "the review package");
		await removeSession(s.sessionId);
		expect(hasSession(s.sessionId)).toBe(false);

		expect(await ensureSessionAttached(s.sessionId, "ws-reattach", cwd)).toBe(true);
		expect(hasSession(s.sessionId)).toBe(true);
		expect(await ensureSessionAttached(s.sessionId, "ws-reattach", cwd)).toBe(true);

		expect(await ensureSessionAttached("no-such-session", "ws-reattach", cwd)).toBe(false);
		await removeSession(s.sessionId);
	} finally {
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("followUpSession on an IDLE session runs the turn — pi's follow-up queue has nothing to drain it", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	try {
		fauxA.setResponses([fauxAssistantMessage("FIRST_BATCH")]);
		const cwd = tmpCwd("trpi-followup-");
		const s = await createSession({
			cwd,
			workspaceId: "ws-followup",
			model: toWireModel(fauxA.getModel()),
		});
		await promptSession(s.sessionId, "host", "batch one");
		await removeSession(s.sessionId);
		expect(await ensureSessionAttached(s.sessionId, "ws-followup", cwd)).toBe(true);

		fauxA.appendResponses([fauxAssistantMessage("SECOND_BATCH")]);
		await followUpSession(s.sessionId, "host", "batch two");
		expect(seen(s.sessionId)).toContain("SECOND_BATCH");
		await removeSession(s.sessionId);
	} finally {
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("stop losslessly restores an image-bearing queue before aborting", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	const slow = createFauxCore({
		provider: "fauxq",
		api: "fauxq",
		models: [modelDef("fauxq")],
		tokensPerSecond: 40,
	});
	runtime.registerProvider("fauxq", cfg(slow, "fauxq"));
	try {
		slow.setResponses([fauxAssistantMessage(`SLOW_TURN ${"word ".repeat(80)}END`)]);
		const cwd = tmpCwd("trpi-queue-");
		const s = await createSession({
			cwd,
			workspaceId: "ws-queue",
			model: toWireModel(slow.getModel()),
		});
		const turn = promptSession(s.sessionId, "host", "stream slowly");
		turn.catch(() => {});
		const deadline = Date.now() + 5000;
		while (!seen(s.sessionId).includes("message_update")) {
			if (Date.now() > deadline) throw new Error("first turn never started streaming");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		await followUpSession(s.sessionId, "host", "queued line");
		const queuedImage = {
			type: "image",
			data: "AA==",
			mimeType: "image/png",
		} satisfies ImageContent;
		await followUpSession(s.sessionId, "host", "queued line two", [queuedImage]);

		const summary = (await listSessions("ws-queue", cwd)).find(
			(row) => row.sessionId === s.sessionId,
		);
		expect(summary?.queue).toEqual({
			steering: [],
			followUp: ["queued line", "queued line two"],
			hasImages: true,
		});
		expect(seen(s.sessionId)).toContain('"type":"queue_update"');
		expect(seen(s.sessionId)).toContain('"hasImages":true');

		expect(() => clearQueueSession(s.sessionId, true)).toThrow("queued image");
		expect(
			(await listSessions("ws-queue", cwd)).find((row) => row.sessionId === s.sessionId)?.queue,
		).toEqual(summary?.queue);

		expect(await abortSession(s.sessionId, true)).toEqual({
			steering: [],
			followUp: [{ text: "queued line" }, { text: "queued line two", images: [queuedImage] }],
		});
		await turn.catch(() => {});

		expect(
			(await listSessions("ws-queue", cwd)).find((row) => row.sessionId === s.sessionId)?.queue,
		).toBeUndefined();
		const transcript = await getSessionMessages(s.sessionId, "ws-queue", cwd);
		expect(transcript.messages.filter((message) => message.role === "user")).toHaveLength(1);
		await removeSession(s.sessionId);
	} finally {
		runtime.unregisterProvider("fauxq");
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
}, 20000);

/** A session and pi's own handle to it, which can queue on an idle chat as an extension does. */
async function createSessionWithNative(input: Parameters<typeof createSession>[0]) {
	const native = Promise.withResolvers<AgentSession>();
	const original = AgentSession.prototype.subscribe;
	const probe = jest.spyOn(AgentSession.prototype, "subscribe").mockImplementation(function (
		this: AgentSession,
		listener,
	) {
		native.resolve(this);
		return original.call(this, listener);
	});
	try {
		const { sessionId } = await createSession(input);
		return { sessionId, native: await native.promise };
	} finally {
		probe.mockRestore();
	}
}

test("removing one queued image message returns its complete content", async () => {
	const s = await createSessionWithNative({
		cwd: tmpCwd("trpi-remove-image-"),
		workspaceId: "ws-remove-image",
		model: toWireModel(fauxA.getModel()),
	});
	const queuedImage = {
		type: "image",
		data: "AA==",
		mimeType: "image/png",
	} satisfies ImageContent;
	await s.native.steer("edit this", [queuedImage]);

	expect(await removeQueuedSession(s.sessionId, "steering", 0)).toEqual({
		removed: { text: "edit this", images: [queuedImage] },
		queue: { steering: [], followUp: [] },
	});
	await removeSession(s.sessionId);
});

test("a delivered image-only steer clears its queue chip (pi #8612)", async () => {
	const slow = createFauxCore({
		provider: "faux-steer-image",
		api: "faux-steer-image",
		models: [modelDef("faux-steer-image")],
		tokensPerSecond: 2000,
	});
	runtime.registerProvider("faux-steer-image", cfg(slow, "faux-steer-image"));
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = () => {};
	const requestStarted = new Promise<void>((resolve) => {
		started = resolve;
	});
	const cwd = tmpCwd("trpi-steer-image-");
	writeFileSync(join(cwd, "probe.txt"), "probe\n");
	try {
		slow.setResponses([
			async () => {
				started();
				await gate;
				return fauxAssistantMessage(fauxToolCall("read", { path: join(cwd, "probe.txt") }));
			},
			() => fauxAssistantMessage("STEER_DELIVERED"),
		]);
		const s = await createSession({
			cwd,
			workspaceId: "ws-steer-image",
			model: toWireModel(slow.getModel()),
		});
		const turn = promptSession(s.sessionId, "host", "start the gated turn");
		turn.catch(() => {});
		await requestStarted;

		const queuedImage = {
			type: "image",
			data: "AA==",
			mimeType: "image/png",
		} satisfies ImageContent;
		await steerSession(s.sessionId, "host", "", [queuedImage]);

		const queuedSummary = (await listSessions("ws-steer-image", cwd)).find(
			(row) => row.sessionId === s.sessionId,
		);
		expect(queuedSummary?.queue).toEqual({ steering: [""], followUp: [], hasImages: true });

		release();
		await turn;

		expect(seen(s.sessionId)).toContain("STEER_DELIVERED");
		expect(
			(await listSessions("ws-steer-image", cwd)).find((row) => row.sessionId === s.sessionId)
				?.queue,
		).toBeUndefined();

		const queueEvents = (events.get(s.sessionId) ?? []).filter(
			(event): event is { type: "queue_update"; steering: string[] } =>
				typeof event === "object" &&
				event !== null &&
				"type" in event &&
				(event as { type: string }).type === "queue_update",
		);
		expect(queueEvents.at(-1)?.steering).toEqual([]);
		await removeSession(s.sessionId);
	} finally {
		release();
		runtime.unregisterProvider("faux-steer-image");
	}
}, 20000);

test("a delivered image-only follow-up clears its queue chip (pi #8612)", async () => {
	const slow = createFauxCore({
		provider: "faux-followup-image",
		api: "faux-followup-image",
		models: [modelDef("faux-followup-image")],
		tokensPerSecond: 2000,
	});
	runtime.registerProvider("faux-followup-image", cfg(slow, "faux-followup-image"));
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = () => {};
	const requestStarted = new Promise<void>((resolve) => {
		started = resolve;
	});
	const cwd = tmpCwd("trpi-followup-image-");
	try {
		slow.setResponses([
			async () => {
				started();
				await gate;
				return fauxAssistantMessage("FIRST_TURN_DONE");
			},
			() => fauxAssistantMessage("FOLLOWUP_DELIVERED"),
		]);
		const s = await createSession({
			cwd,
			workspaceId: "ws-followup-image",
			model: toWireModel(slow.getModel()),
		});
		const turn = promptSession(s.sessionId, "host", "start the gated turn");
		turn.catch(() => {});
		await requestStarted;

		const queuedImage = {
			type: "image",
			data: "AA==",
			mimeType: "image/png",
		} satisfies ImageContent;
		await followUpSession(s.sessionId, "host", "", [queuedImage]);

		const queuedSummary = (await listSessions("ws-followup-image", cwd)).find(
			(row) => row.sessionId === s.sessionId,
		);
		expect(queuedSummary?.queue).toEqual({ steering: [], followUp: [""], hasImages: true });

		release();
		await turn;

		expect(seen(s.sessionId)).toContain("FOLLOWUP_DELIVERED");
		expect(
			(await listSessions("ws-followup-image", cwd)).find((row) => row.sessionId === s.sessionId)
				?.queue,
		).toBeUndefined();

		const queueEvents = (events.get(s.sessionId) ?? []).filter(
			(event): event is { type: "queue_update"; followUp: string[] } =>
				typeof event === "object" &&
				event !== null &&
				"type" in event &&
				(event as { type: string }).type === "queue_update",
		);
		expect(queueEvents.at(-1)?.followUp).toEqual([]);
		await removeSession(s.sessionId);
	} finally {
		release();
		runtime.unregisterProvider("faux-followup-image");
	}
}, 20000);

test("an idle image-only prompt leaves a later image-only steer's queue chip intact until delivery", async () => {
	const slow = createFauxCore({
		provider: "faux-prompt-image",
		api: "faux-prompt-image",
		models: [modelDef("faux-prompt-image")],
		tokensPerSecond: 2000,
	});
	runtime.registerProvider("faux-prompt-image", cfg(slow, "faux-prompt-image"));
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = () => {};
	const requestStarted = new Promise<void>((resolve) => {
		started = resolve;
	});
	const cwd = tmpCwd("trpi-prompt-image-");
	writeFileSync(join(cwd, "probe.txt"), "probe\n");
	try {
		const queuedImage = {
			type: "image",
			data: "AA==",
			mimeType: "image/png",
		} satisfies ImageContent;

		slow.setResponses([fauxAssistantMessage("PROMPT_IMAGE_DONE")]);
		const s = await createSession({
			cwd,
			workspaceId: "ws-prompt-image",
			model: toWireModel(slow.getModel()),
		});
		await promptSession(s.sessionId, "host", "", [queuedImage]);
		expect(seen(s.sessionId)).toContain("PROMPT_IMAGE_DONE");

		slow.setResponses([
			async () => {
				started();
				await gate;
				return fauxAssistantMessage(fauxToolCall("read", { path: join(cwd, "probe.txt") }));
			},
			() => fauxAssistantMessage("STEER_DELIVERED"),
		]);
		const turn = promptSession(s.sessionId, "host", "start the gated turn");
		turn.catch(() => {});
		await requestStarted;
		await steerSession(s.sessionId, "host", "", [queuedImage]);

		expect(
			(await listSessions("ws-prompt-image", cwd)).find((row) => row.sessionId === s.sessionId)
				?.queue,
		).toEqual({ steering: [""], followUp: [], hasImages: true });

		release();
		await turn;
		expect(
			(await listSessions("ws-prompt-image", cwd)).find((row) => row.sessionId === s.sessionId)
				?.queue,
		).toBeUndefined();
		await removeSession(s.sessionId);
	} finally {
		release();
		runtime.unregisterProvider("faux-prompt-image");
	}
}, 20000);

test("a staged steer waits for manual compaction and remains restorable until delivery", () =>
	withFreshDataDir(async () => {
		const gate = installAskToolGate("compact-settlement", "agent_settled");
		gate.release();
		const cwd = tmpCwd("trpi-compact-hook-");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			join(cwd, ".pi", "settings.json"),
			JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 4096 } }),
		);
		const workspaceId = "ws-compact-hook";
		const { sessionId } = await createSession({
			cwd,
			workspaceId,
			model: toWireModel(fauxA.getModel()),
		});
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const delivered = Promise.withResolvers<void>();
		fauxA.setResponses([
			fauxAssistantMessage("oldest"),
			fauxAssistantMessage("middle"),
			fauxAssistantMessage("recent"),
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("SUMMARY");
			},
			fauxAssistantMessage("SPLIT TURN SUMMARY"),
			() => {
				delivered.resolve();
				return fauxAssistantMessage("DELIVERED");
			},
		]);
		let compacting: Promise<void> | undefined;
		try {
			await promptSession(sessionId, "host", "old context");
			await promptSession(sessionId, "host", "middle context");
			gate.holdAgain();
			const turn = promptSession(sessionId, "host", "recent context");
			await waitForPath(gate.startedPath);
			compacting = compactSession(sessionId, "manual");
			await Promise.race([started.promise, compacting]);
			await steerSession(sessionId, "host", "after compaction");
			gate.release();
			await turn;
			expect(
				(await getSessionMessages(sessionId, workspaceId, cwd)).summary.queue?.steering,
			).toEqual(["after compaction"]);
			finish.resolve();
			await compacting;
			await delivered.promise;
			expect(
				JSON.stringify((await getSessionMessages(sessionId, workspaceId, cwd)).messages),
			).toContain("after compaction");
			expect(getSessionState(sessionId).queuedCount).toBe(0);
		} finally {
			gate.release();
			finish.resolve();
			await compacting?.catch(() => {});
			gate.remove();
			await removeSession(sessionId);
		}
	}));

test("compactSession rejects an overlapping manual compaction", async () => {
	const slow = createFauxCore({
		provider: "faux-compact-lock",
		api: "faux-compact-lock",
		models: [modelDef("faux-compact-lock")],
		tokensPerSecond: 1000,
	});
	runtime.registerProvider("faux-compact-lock", cfg(slow, "faux-compact-lock"));
	let releaseCompaction = () => {};
	const compactionGate = new Promise<void>((resolve) => {
		releaseCompaction = resolve;
	});
	let sessionId: string | undefined;
	let firstCompaction: Promise<void> | undefined;
	let overlappingCompaction: Promise<void> | undefined;
	try {
		slow.setResponses([
			fauxAssistantMessage("seeded oldest turn"),
			fauxAssistantMessage("seeded large turn"),
			fauxAssistantMessage("seeded recent turn"),
			async () => {
				await compactionGate;
				return fauxAssistantMessage("FIRST_SUMMARY");
			},
			fauxAssistantMessage("SECOND_SUMMARY"),
		]);
		const cwd = tmpCwd("trpi-compact-lock-");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			join(cwd, ".pi", "settings.json"),
			JSON.stringify({
				compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 4096 },
			}),
		);
		const session = await createSession({
			cwd,
			workspaceId: "ws-compact-lock",
			model: toWireModel(slow.getModel()),
		});
		sessionId = session.sessionId;
		await promptSession(sessionId, "host", "old context");
		await promptSession(sessionId, "host", "middle context");
		await promptSession(sessionId, "host", "recent context");

		const published: SessionStateRecord[] = [];
		setSessionStatePublisher((record) => {
			if (record.sessionId === sessionId) published.push(record);
		});
		firstCompaction = compactSession(sessionId, "first");
		firstCompaction.catch(() => {});
		const deadline = Date.now() + 5000;
		while (!seen(sessionId).includes('"type":"compaction_start"') || slow.state.callCount < 4) {
			if (Date.now() > deadline) throw new Error("first compaction never started");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}

		overlappingCompaction = compactSession(sessionId, "second");
		overlappingCompaction.catch(() => {});
		const overlapOutcome = await Promise.race([
			overlappingCompaction.then(
				() => ({ status: "resolved" as const }),
				(error: unknown) => ({
					status: "rejected" as const,
					message: error instanceof Error ? error.message : String(error),
				}),
			),
			new Promise<{ status: "pending" }>((resolve) =>
				setTimeout(() => resolve({ status: "pending" }), 250),
			),
		]);
		expect(overlapOutcome).toEqual({
			status: "rejected",
			message: "Compaction is already in progress for this session",
		});
		expect(published.at(-1)?.state).toMatchObject({ execution: "idle", settleBusy: true });
		expect(hasActivelyWorkingSession("ws-compact-lock")).toBe(true);
		releaseCompaction();
		await firstCompaction;
		expect(published.at(-1)?.state.settleBusy).toBeUndefined();
		expect(hasActivelyWorkingSession("ws-compact-lock")).toBe(false);
	} finally {
		setSessionStatePublisher(() => {});
		releaseCompaction();
		if (sessionId) await removeSession(sessionId);
		runtime.unregisterProvider("faux-compact-lock");
	}
}, 20000);

test.each(["picture", "keeper"])(
	"Stop restores an idle edit's pending follow-up image (%s) while the steering keeper runs",
	async (followUp) => {
		const { sessionId, native } = await createSessionWithNative({
			cwd: tmpCwd("trpi-edit-idle-stop-"),
			workspaceId: "ws-edit-idle-stop",
			model: toWireModel(fauxA.getModel()),
		});
		const images = [
			{ type: "image", data: "AA==", mimeType: "image/png" },
		] satisfies ImageContent[];
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		fauxA.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("STEER");
			},
			fauxAssistantMessage("UNEXPECTED_REPLAY"),
		]);
		try {
			await native.steer("remove");
			await native.steer("keeper");
			await native.followUp(followUp, images);
			const removal = removeQueuedSession(sessionId, "steering", 0);
			await started.promise;
			const stopping = abortSession(sessionId, true);
			finish.resolve();
			const restored = await stopping;
			await removal;
			expect(restored).toEqual({ steering: [], followUp: [{ text: followUp, images }] });
			expect(seen(sessionId)).not.toContain("UNEXPECTED_REPLAY");
		} finally {
			finish.resolve();
			await removeSession(sessionId);
		}
	},
);

test("archiving a workspace forgets the guests' approvals of its chats", async () => {
	const forgotten: string[] = [];
	setGuestApprovalStore({
		has: () => false,
		allow: () => {},
		forgetSession: (id) => forgotten.push(id),
	});
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	try {
		const cwd = tmpCwd("trpi-archive-approvals-");
		const { sessionId } = await createSession({
			cwd,
			workspaceId: "ws-archive-approvals",
			model: toWireModel(fauxA.getModel()),
		});
		fauxA.setResponses([fauxAssistantMessage("DONE")]);
		await promptSession(sessionId, "host", "start");
		await removeWorkspaceSessions("ws-archive-approvals", cwd);
		expect(forgotten).toEqual([sessionId]);
	} finally {
		setGuestApprovalStore(null);
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("a steer or follow-up that reaches an idle session runs right away", async () => {
	const s = await createSession({
		cwd: tmpCwd("trpi-idle-steer-"),
		workspaceId: "ws-idle-steer",
		model: toWireModel(fauxA.getModel()),
	});
	for (const send of [steerSession, followUpSession]) {
		fauxA.setResponses([fauxAssistantMessage(`RAN_${send.name}`)]);
		await send(s.sessionId, "host", "sent while the run was ending");
		expect(seen(s.sessionId)).toContain(`RAN_${send.name}`);
		expect(getSessionState(s.sessionId)).toMatchObject({ execution: "idle", queuedCount: 0 });
	}
	await removeSession(s.sessionId);
});

test.each([steerSession, followUpSession])(
	"%p that an extension still prepares when the run ends runs afterwards",
	async (send) => {
		const gate = installInputSwallower("slow-input", "HELD", "undefined");
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		try {
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-slow-input-"),
				workspaceId: "ws-slow-input",
				model: toWireModel(fauxA.getModel()),
			});
			fauxA.setResponses([
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("FIRST_RUN");
				},
				fauxAssistantMessage("RAN_AFTERWARDS"),
			]);
			const first = promptSession(sessionId, "host", "start");
			await started.promise;
			writeFileSync(gate.hold, "");
			const sent = send(sessionId, "host", "HELD message");
			await waitForPath(gate.started);
			finish.resolve();
			await first;
			rmSync(gate.hold);
			await sent;
			await waitForNextSettlement(sessionId);
			expect(seen(sessionId)).toContain("RAN_AFTERWARDS");
			expect(getSessionState(sessionId).queuedCount).toBe(0);
			await removeSession(sessionId);
		} finally {
			finish.resolve();
			gate.remove();
		}
	},
	20000,
);

test.each([steerSession, followUpSession])(
	"%p that an extension still prepares when the run is stopped waits in the queue",
	async (send) => {
		const gate = installInputSwallower("stopped-input", "HELD", "undefined");
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		try {
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-stopped-input-"),
				workspaceId: "ws-stopped-input",
				model: toWireModel(fauxA.getModel()),
			});
			fauxA.setResponses([
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("FIRST_RUN");
				},
				fauxAssistantMessage("RAN_LATER"),
			]);
			const first = promptSession(sessionId, "host", "start");
			await started.promise;
			writeFileSync(gate.hold, "");
			const sent = send(sessionId, "host", "HELD message");
			await waitForPath(gate.started);
			const stopping = abortSession(sessionId, true);
			finish.resolve();
			await stopping;
			await first;
			rmSync(gate.hold);
			await sent;
			await Bun.sleep(50);
			expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 1 });
			expect(seen(sessionId)).not.toContain("RAN_LATER");
			await promptSession(sessionId, "host", "carry on");
			expect(seen(sessionId)).toContain("RAN_LATER");
			expect(getSessionState(sessionId).queuedCount).toBe(0);
			await removeSession(sessionId);
		} finally {
			finish.resolve();
			gate.remove();
		}
	},
	20000,
);

async function heldByStop(
	send: typeof steerSession,
	run: (sessionId: string, contexts: string[]) => Promise<void>,
	texts = ["HELD one", "HELD two"],
) {
	const gate = installInputSwallower("held-by-stop", "HELD", "undefined");
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const contexts: string[] = [];
	const reply = (context: { messages: unknown }) => {
		contexts.push(JSON.stringify(context.messages));
		return fauxAssistantMessage("NEXT_RUN");
	};
	try {
		const { sessionId } = await createSession({
			cwd: tmpCwd("trpi-held-by-stop-"),
			workspaceId: "ws-held-by-stop",
			model: toWireModel(fauxA.getModel()),
		});
		fauxA.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("FIRST_RUN");
			},
			...Array.from({ length: 6 }, () => reply),
		]);
		const first = promptSession(sessionId, "host", "start");
		await started.promise;
		writeFileSync(gate.hold, "");
		const sent = texts.map((text) => send(sessionId, "host", text));
		await waitForPath(gate.started);
		const stopping = abortSession(sessionId, true);
		finish.resolve();
		await stopping;
		await first;
		rmSync(gate.hold);
		await Promise.all(sent);
		await Bun.sleep(30);
		expect(getSessionState(sessionId)).toMatchObject({
			execution: "idle",
			queuedCount: texts.length,
		});
		await run(sessionId, contexts);
		await removeSession(sessionId);
	} finally {
		finish.resolve();
		gate.remove();
	}
}

const laneOf = (send: typeof steerSession) => (send === steerSession ? "steering" : "followUp");

test.each([steerSession, followUpSession])(
	"removing one %p that Stop held leaves the other waiting for the next send",
	(send) =>
		heldByStop(send, async (sessionId, contexts) => {
			const lane = laneOf(send);
			const removed = await removeQueuedSession(sessionId, lane, 0);
			expect(removed.removed).toEqual({ text: "HELD one" });
			expect(removed.queue[lane]).toEqual(["HELD two"]);
			await Bun.sleep(50);
			expect(contexts).toEqual([]);
			expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 1 });

			await promptSession(sessionId, "host", "carry on");
			expect(contexts.at(-1)).toContain("carry on");
			expect(contexts.at(-1)).toContain("HELD two");
			expect(contexts.at(-1)).not.toContain("HELD one");
			expect(getSessionState(sessionId).queuedCount).toBe(0);
		}),
	20000,
);

test(
	"a run nobody's message started leaves what Stop held in the queue",
	() =>
		heldByStop(followUpSession, async (sessionId, contexts) => {
			await sendHostMessageToSession(sessionId, "host", "test-host", "host news", {});
			await Bun.sleep(50);
			expect(contexts.length).toBeGreaterThan(0);
			expect(contexts.join()).not.toContain("HELD");
			expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 2 });
		}),
	20000,
);

test(
	"a second Stop hands back what the first one held",
	() =>
		heldByStop(steerSession, async (sessionId, contexts) => {
			expect(await abortSession(sessionId, true)).toEqual({
				steering: [{ text: "HELD one" }, { text: "HELD two" }],
				followUp: [],
			});
			await Bun.sleep(30);
			expect(contexts).toEqual([]);
			expect(getSessionState(sessionId).queuedCount).toBe(0);
		}),
	20000,
);

test.each([steerSession, followUpSession])(
	"%p sent while a stopped run is still ending runs after it",
	async (send) => {
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const { sessionId } = await createSession({
			cwd: tmpCwd("trpi-ending-run-"),
			workspaceId: "ws-ending-run",
			model: toWireModel(fauxA.getModel()),
		});
		fauxA.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("FIRST_RUN");
			},
			fauxAssistantMessage("AFTER_STOP"),
		]);
		const first = promptSession(sessionId, "host", "start");
		await started.promise;
		const stopping = abortSession(sessionId, true);
		await Bun.sleep(10);
		await send(sessionId, "host", "do this instead");
		finish.resolve();
		await stopping;
		await first;
		await Bun.sleep(100);
		expect(seen(sessionId)).toContain("AFTER_STOP");
		expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 0 });
		await removeSession(sessionId);
	},
	20000,
);

test("a message to an idle chat that Stop overtakes starts no run", async () => {
	const gate = installInputSwallower("stopped-idle-input", "HELD", "undefined");
	try {
		const { sessionId } = await createSession({
			cwd: tmpCwd("trpi-stopped-idle-"),
			workspaceId: "ws-stopped-idle",
			model: toWireModel(fauxA.getModel()),
		});
		fauxA.setResponses([fauxAssistantMessage("RAN"), fauxAssistantMessage("RAN")]);
		writeFileSync(gate.hold, "");
		const sent = promptSession(sessionId, "host", "HELD message");
		await waitForPath(gate.started);
		await abortSession(sessionId, true);
		rmSync(gate.hold);
		await sent;
		await Bun.sleep(30);
		expect(seen(sessionId)).not.toContain("RAN");
		expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 1 });
		await promptSession(sessionId, "host", "carry on");
		expect(getSessionState(sessionId).queuedCount).toBe(0);
		await removeSession(sessionId);
	} finally {
		gate.remove();
	}
}, 20000);

test.each([promptSession, steerSession, followUpSession])(
	"%p to an idle session joins a run that starts while an extension prepares it",
	async (send) => {
		const gate = installInputSwallower("overtaken-input", "HELD", "undefined");
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		try {
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-overtaken-input-"),
				workspaceId: "ws-overtaken-input",
				model: toWireModel(fauxA.getModel()),
			});
			fauxA.setResponses([
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("FIRST_RUN");
				},
				(context) =>
					fauxAssistantMessage(
						JSON.stringify(context.messages).includes("HELD message") ? "SAW_HELD" : "MISSED_HELD",
					),
			]);
			writeFileSync(gate.hold, "");
			const sent = send(sessionId, "host", "HELD message");
			await waitForPath(gate.started);
			const first = promptSession(sessionId, "host", "start");
			await started.promise;
			rmSync(gate.hold);
			await sent;
			expect(getSessionState(sessionId).queuedCount).toBe(1);
			finish.resolve();
			await first;
			expect(seen(sessionId)).toContain("SAW_HELD");
			expect(getSessionState(sessionId).queuedCount).toBe(0);
			await removeSession(sessionId);
		} finally {
			finish.resolve();
			gate.remove();
		}
	},
	20000,
);

test("a run that starts after Stop leaves what that Stop held in the queue", async () => {
	const input = installInputSwallower("stop-before-start-input", "HELD", "undefined");
	const startup = installStartupHold("stop-before-start-run");
	const contexts: string[] = [];
	try {
		const { sessionId } = await createSession({
			cwd: tmpCwd("trpi-stop-before-start-"),
			workspaceId: "ws-stop-before-start",
			model: toWireModel(fauxA.getModel()),
		});
		const reply = (context: { messages: unknown }) => {
			contexts.push(JSON.stringify(context.messages));
			return fauxAssistantMessage("RAN");
		};
		fauxA.setResponses([reply, reply, reply]);
		writeFileSync(startup.hold, "");
		writeFileSync(input.hold, "");
		const first = promptSession(sessionId, "host", "start");
		await waitForPath(startup.started);
		const held = followUpSession(sessionId, "host", "HELD message");
		await waitForPath(input.started);
		const stopping = abortSession(sessionId, true);
		rmSync(input.hold);
		await held;
		rmSync(startup.hold);
		await Promise.all([first, stopping]);
		await Bun.sleep(50);
		expect(contexts.some((context) => context.includes("HELD"))).toBe(false);
		expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 1 });
		await promptSession(sessionId, "host", "carry on");
		expect(contexts.at(-1)).toContain("HELD message");
		expect(getSessionState(sessionId).queuedCount).toBe(0);
		await removeSession(sessionId);
	} finally {
		input.remove();
		startup.remove();
	}
}, 20000);

test(
	"a message withdrawn while a stopped run settles leaves what Stop held in the queue; one Pi takes resumes it",
	() =>
		withFreshDataDir(async () => {
			const input = installInputSwallower("held-past-withdrawal", "HELD", "undefined");
			const gate = installAskToolGate("held-past-withdrawal-settle", "agent_settled");
			const started = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			const contexts: string[] = [];
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-held-past-withdrawal-"),
				workspaceId: "ws-held-past-withdrawal",
				model: toWireModel(fauxA.getModel()),
			});
			const reply = (context: { messages: unknown }) => {
				contexts.push(JSON.stringify(context.messages));
				return fauxAssistantMessage("RAN");
			};
			fauxA.setResponses([
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("FIRST_RUN");
				},
				reply,
				reply,
			]);
			const first = promptSession(sessionId, "host", "start");
			try {
				await started.promise;
				writeFileSync(input.hold, "");
				const held = followUpSession(sessionId, "host", "HELD message");
				await waitForPath(input.started);
				const stopping = abortSession(sessionId, true);
				rmSync(input.hold);
				await held;
				finish.resolve();
				await waitForPath(gate.startedPath);
				await steerSession(sessionId, "host", "withdrawn");
				await removeQueuedSession(sessionId, "steering", 0);
				gate.release();
				await Promise.all([first, stopping]);
				await Bun.sleep(50);
				expect(contexts).toEqual([]);
				expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 1 });
				await promptSession(sessionId, "host", "carry on");
				await Bun.sleep(50);
				expect(contexts.at(-1)).toContain("HELD message");
				expect(getSessionState(sessionId).queuedCount).toBe(0);
			} finally {
				finish.resolve();
				gate.release();
				await first.catch(() => {});
				input.remove();
				gate.remove();
				await removeSession(sessionId);
			}
		}),
	20000,
);

test.each([
	["steer", steerSession, followUpSession],
	["follow-up", followUpSession, steerSession],
] as const)(
	"a %s that Pi refuses or an extension takes leaves what Stop held in the queue",
	async (_name, send, hold) => {
		const input = installInputSwallower("held-past-refusal", "HELD", "undefined");
		const taker = installInputSwallower("takes-input", "TAKEN");
		const command = join(dirname(input.hold), "held-past-refusal-command.ts");
		writeFileSync(
			command,
			'export default function (pi) { pi.registerCommand("probe", { handler: async () => {} }); }\n',
		);
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const contexts: string[] = [];
		try {
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-held-past-refusal-"),
				workspaceId: "ws-held-past-refusal",
				model: toWireModel(fauxA.getModel()),
			});
			const reply = (context: { messages: unknown }) => {
				contexts.push(JSON.stringify(context.messages));
				return fauxAssistantMessage("RAN");
			};
			fauxA.setResponses([
				async () => {
					started.resolve();
					await finish.promise;
					return fauxAssistantMessage("FIRST_RUN");
				},
				reply,
				reply,
			]);
			const first = promptSession(sessionId, "host", "start");
			await started.promise;
			writeFileSync(input.hold, "");
			const held = hold(sessionId, "host", "HELD message");
			await waitForPath(input.started);
			const stopping = abortSession(sessionId, true);
			rmSync(input.hold);
			await held;
			await expect(send(sessionId, "host", "/probe")).rejects.toThrow("cannot be queued");
			await send(sessionId, "host", "TAKEN");
			finish.resolve();
			await Promise.all([first, stopping]);
			await Bun.sleep(50);
			expect(contexts).toEqual([]);
			expect(getSessionState(sessionId)).toMatchObject({ execution: "idle", queuedCount: 1 });
			await promptSession(sessionId, "host", "carry on");
			expect(contexts.at(-1)).toContain("HELD message");
			await removeSession(sessionId);
		} finally {
			finish.resolve();
			input.remove();
			taker.remove();
			rmSync(command, { force: true });
		}
	},
	20000,
);

test.each([
	["prompt to an idle chat", promptSession, false],
	["steer to an idle chat", steerSession, false],
	["prompt to a running chat", promptSession, true],
	["steer to a running chat", steerSession, true],
] as const)(
	"a %s answers no question or dialog that opened after it was sent",
	async (_name, send, running) => {
		const gate = installInputSwallower("sent-before-question", "HELD", "undefined");
		const asked = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		try {
			const { sessionId } = await createSession({
				cwd: tmpCwd("trpi-sent-before-question-"),
				workspaceId: "ws-sent-before-question",
				model: toWireModel(fauxA.getModel()),
			});
			fauxA.setResponses([
				async () => {
					started.resolve();
					await asked.promise;
					return gatedQuestionMessage("later-question");
				},
				fauxAssistantMessage("WENT_ON"),
			]);
			const ui = createWebUiContext(sessionId);
			writeFileSync(gate.hold, "");
			let turn = running ? promptSession(sessionId, "host", "choose") : undefined;
			if (running) await started.promise;
			const openDialog = ui.confirm("open when it was sent", "");
			const sent = send(sessionId, "host", "HELD message");
			await waitForPath(gate.started);
			turn ??= promptSession(sessionId, "host", "choose");
			asked.resolve();
			while (!seen(sessionId).includes('"toolCallId":"later-question"')) await Bun.sleep(5);
			void ui.confirm("opened later", "");
			rmSync(gate.hold);
			await sent;
			expect(await openDialog).toBe(false);
			expect(pendingExtUiDialog(sessionId)?.title).toBe("opened later");
			cancelExtUiForSession(sessionId);
			expect(getSessionState(sessionId)).toMatchObject({
				needsInput: { toolCallId: "later-question" },
				queuedCount: 1,
			});
			expect(seen(sessionId)).not.toContain("WENT_ON");
			await abortSession(sessionId, true);
			await turn;
			await removeSession(sessionId);
		} finally {
			asked.resolve();
			gate.remove();
		}
	},
	20000,
);

test("removeQueuedSession on an idle session never strands the keepers — they deliver via the idle fallback", async () => {
	fauxA.setResponses([fauxAssistantMessage("PARKED_DELIVERED")]);
	const s = await createSessionWithNative({
		cwd: tmpCwd("trpi-remove-idle-"),
		workspaceId: "ws-remove-idle",
		model: toWireModel(fauxA.getModel()),
	});
	await s.native.steer("parked one");
	await s.native.steer("parked two");

	const result = await removeQueuedSession(s.sessionId, "steering", 0);
	expect(result.removed).toEqual({ text: "parked one" });
	expect(result.queue).toEqual({ steering: [], followUp: [] });
	await waitForNextSettlement(s.sessionId, 1);
	expect(seen(s.sessionId)).toContain("PARKED_DELIVERED");
	await removeSession(s.sessionId);
});

test("removeWorkspaceSessions: archives a workspace's live sessions + purges their on-disk transcripts, leaving siblings", async () => {
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	try {
		fauxA.setResponses([fauxAssistantMessage("ARCHIVE_ME")]);
		fauxB.setResponses([fauxAssistantMessage("KEEP_ME")]);
		const doomedCwd = tmpCwd("trpi-arch-");
		const doomed = await createSession({
			cwd: doomedCwd,
			workspaceId: "ws-doomed",
			model: toWireModel(fauxA.getModel()),
		});
		const keepCwd = tmpCwd("trpi-arch-keep-");
		const survivor = await createSession({
			cwd: keepCwd,
			workspaceId: "ws-keep",
			model: toWireModel(fauxB.getModel()),
		});
		await Promise.all([
			promptSession(doomed.sessionId, "host", "persist doomed"),
			promptSession(survivor.sessionId, "host", "persist survivor"),
		]);

		expect(await listSessions("ws-doomed", doomedCwd)).toHaveLength(1);
		expect(await listSessions("ws-keep", keepCwd)).toHaveLength(1);

		await removeWorkspaceSessions("ws-doomed", doomedCwd);

		expect(hasSession(doomed.sessionId)).toBe(false);
		expect(await listSessions("ws-doomed", doomedCwd)).toHaveLength(0);
		expect(hasSession(survivor.sessionId)).toBe(true);
		expect(await listSessions("ws-keep", keepCwd)).toHaveLength(1);
		await removeSession(survivor.sessionId);
	} finally {
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("an extension failing in session_start reaches the client, named, before the session registers", async () => {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	if (!agentDir) throw new Error("agent dir not isolated");
	const extensionsDir = join(agentDir, "extensions");
	mkdirSync(extensionsDir, { recursive: true });
	const extensionPath = join(extensionsDir, "theme-probe.ts");
	writeFileSync(
		extensionPath,
		[
			'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
			"export default function (pi: ExtensionAPI) {",
			'\tpi.on("session_start", async (_event, ctx) => {',
			'\t\tctx.ui.setStatus("test", ctx.ui.theme.fg("accent", "Theme works"));',
			'\t\tthrow new Error("boom from session_start");',
			"\t});",
			"}",
			"",
		].join("\n"),
	);
	const frames: ExtUiRequest[] = [];
	setExtUiPublisher((frame) => frames.push(frame));
	try {
		const s = await createSession({ cwd: tmpCwd("trpi-extfail-"), workspaceId: "ws-extfail" });
		expect(frames.filter((frame) => frame.sessionId === s.sessionId)).toMatchObject([
			{ kind: "setStatus", key: "test", text: "Theme works" },
			{
				kind: "notify",
				level: "error",
				message: "Extension theme-probe.ts failed on session_start: boom from session_start",
			},
		]);
	} finally {
		setExtUiPublisher(() => {});
		rmSync(extensionPath, { force: true });
	}
});

test("switching other agents' skills host-wide reloads an open chat's skill set", async () => {
	const claudeDir = tmpCwd("trpi-other-agent-claude-");
	const skillDir = join(claudeDir, "skills", "tr-other-agent-probe");
	mkdirSync(skillDir, { recursive: true });
	writeFileSync(
		join(skillDir, "SKILL.md"),
		"---\nname: tr-other-agent-probe\ndescription: A personal skill another agent keeps.\n---\nBody.\n",
	);
	const priorClaudeDir = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = claudeDir;
	let otherAgentSkills = false;
	setSkillAdmissionResolver(() =>
		admissionContextFor({ piResourceTrust: "granted" }, {}, otherAgentSkills),
	);
	const probe = (sessionId: string) =>
		getSessionCommands(sessionId).some((command) => command.name === "skill:tr-other-agent-probe");
	let sessionId: string | undefined;
	try {
		({ sessionId } = await createSession({
			cwd: tmpCwd("trpi-other-agent-skills-"),
			workspaceId: "ws-other-agent-skills",
			model: toWireModel(fauxA.getModel()),
		}));
		expect(probe(sessionId)).toBe(false);
		otherAgentSkills = true;
		await refreshSkillAdmission();
		expect(probe(sessionId)).toBe(true);
		otherAgentSkills = false;
		await refreshSkillAdmission();
		expect(probe(sessionId)).toBe(false);
	} finally {
		if (sessionId) await removeSession(sessionId);
		setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
		if (priorClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
		else process.env.CLAUDE_CONFIG_DIR = priorClaudeDir;
	}
});

test("readFinalAssistantTexts reads live and on-disk chats without attaching them", async () => {
	fauxA.setResponses([fauxAssistantMessage("LIVE_FINAL")]);
	const cwd = tmpCwd("trpi-final-");
	const live = await createSession({
		cwd,
		workspaceId: "ws-final",
		model: toWireModel(fauxA.getModel()),
	});
	await promptSession(live.sessionId, "host", "hello");
	const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
	const disk = writeFixtureSession(dir, {
		cwd,
		messages: [
			{ role: "user", text: "do it", timestamp: 1 },
			{ role: "assistant", text: "DISK_EARLIER", timestamp: 2 },
			{ role: "user", text: "and then", timestamp: 3 },
			{ role: "assistant", text: "DISK_FINAL", timestamp: 4 },
		],
	});
	const silent = writeFixtureSession(dir, {
		cwd,
		messages: [{ role: "user", text: "only asked", timestamp: 1 }],
	});
	const foreign = writeFixtureSession(dir, {
		cwd: tmpCwd("trpi-final-other-"),
		messages: [
			{ role: "user", text: "x", timestamp: 1 },
			{ role: "assistant", text: "FOREIGN", timestamp: 2 },
		],
	});

	const texts = await readFinalAssistantTexts("ws-final", cwd, [
		live.sessionId,
		disk.id,
		silent.id,
		foreign.id,
		"missing",
	]);

	expect(texts.get(live.sessionId)).toBe("LIVE_FINAL");
	expect(texts.get(disk.id)).toBe("DISK_FINAL");
	expect(texts.get(silent.id)).toBeNull();
	expect(texts.get(foreign.id)).toBeNull();
	expect(texts.get("missing")).toBeNull();
	expect(hasSession(disk.id)).toBe(false);
	expect(
		(await readFinalAssistantTexts("ws-elsewhere", cwd, [live.sessionId])).get(live.sessionId),
	).toBeNull();
});

test("host per-name subagent resolver stays live for existing and future chats", async () => {
	let disabled = false;
	setSubagentEnabledResolver((name) => name !== "scout" || !disabled);
	const ids: string[] = [];
	try {
		const create = async () => {
			const session = await createSession({
				cwd: tmpCwd("trpi-role-policy-"),
				workspaceId: "ws-role-policy",
				model: toWireModel(fauxA.getModel()),
			});
			ids.push(session.sessionId);
			return session.sessionId;
		};
		const existing = await create();
		disabled = true;
		for (const id of [existing, await create()]) {
			fauxA.setResponses([
				(context) => {
					const description =
						getCurrentTools(context.messages).find((tool) => tool.name === "Agent")?.description ??
						"";
					expect(description).not.toContain('"scout"');
					expect(description).toContain('"worker"');
					return fauxAssistantMessage("POLICY_LIVE");
				},
			]);
			await promptSession(id, "host", "Check role availability.");
			expect(seen(id)).toContain("POLICY_LIVE");
		}
	} finally {
		setSubagentEnabledResolver(null);
		for (const id of ids) await removeSession(id);
	}
});

test("disk snapshot cache reuses pi parsing while workspace receipts remain live", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-cache-receipts-");
		const { id } = writeFinishedDiskSession(cwd);
		const workspace = { id: "ws-cache-receipts", projectId: "p-cache", cwd };
		const open = jest.spyOn(SessionManager, "open");
		try {
			await initializeSessionStates([workspace]);
			const initial = await listSessionStates([workspace]);
			expect(initial).toEqual([
				expect.objectContaining({
					sessionId: id,
					firstPrompt: "hi",
					state: expect.objectContaining({ completionUnread: false }),
				}),
			]);
			expect(await listSessionStates([workspace])).toEqual(initial);
			expect(await listSessions(workspace.id, cwd)).toEqual([
				expect.objectContaining({ sessionId: id, firstPrompt: "hi", live: false }),
			]);
			expect((await markWorkspaceUnread(workspace))?.state.completionUnread).toBe(true);
			expect((await listSessionStates([workspace]))[0]?.state.completionUnread).toBe(true);
			expect((await markWorkspaceRead(workspace))[0]?.state.completionUnread).toBe(false);
			expect((await listSessionStates([workspace]))[0]?.state.completionUnread).toBe(false);
			expect(open).toHaveBeenCalledTimes(1);
		} finally {
			open.mockRestore();
		}
	}));

test("disk snapshot cache refreshes same-size restored-mtime edits and atomic replacements", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-cache-rewrites-");
		const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
		const { id, path } = writeFixtureSession(dir, {
			cwd,
			name: "First",
			messages: [
				{ role: "user", text: "hi", timestamp: 1_000 },
				{ role: "assistant", text: "done", stopReason: "stop", timestamp: 1_001 },
			],
		});
		utimesSync(path, 1_000, 1_000);
		const workspace = { id: "ws-cache-rewrites", projectId: "p-cache", cwd };
		const open = jest.spyOn(SessionManager, "open");
		try {
			await initializeSessionStates([workspace]);
			expect((await listSessionStates([workspace]))[0]?.title).toBe("First");
			const before = statSync(path, { bigint: true });
			writeFileSync(
				path,
				readFileSync(path, "utf8").replace('"First"', '"Other"').replace('"hi"', '"yo"'),
			);
			utimesSync(path, 1_000, 1_000);
			const after = statSync(path, { bigint: true });
			expect(after.size).toBe(before.size);
			expect(after.mtimeNs).toBe(before.mtimeNs);
			expect((await listSessionStates([workspace]))[0]).toMatchObject({
				sessionId: id,
				title: "Other",
				firstPrompt: "yo",
			});
			const replacement = join(dir, "replacement.tmp");
			writeFileSync(replacement, readFileSync(path, "utf8").replace('"Other"', '"Third"'));
			utimesSync(replacement, 1_000, 1_000);
			renameSync(replacement, path);
			expect((await listSessionStates([workspace]))[0]?.title).toBe("Third");
			expect(open).toHaveBeenCalledTimes(3);
		} finally {
			open.mockRestore();
		}
	}));

test("disk snapshot cache cannot hide corrupt, deleted or recreated transcripts", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-cache-strict-");
		const { id, dir } = writeFinishedDiskSession(cwd);
		const path = (await SessionManager.list(cwd)).find((info) => info.id === id)?.path;
		if (!path) throw new Error("fixture transcript missing");
		const original = readFileSync(path, "utf8");
		const workspace = { id: "ws-cache-strict", projectId: "p-cache", cwd };
		const open = jest.spyOn(SessionManager, "open");
		try {
			await initializeSessionStates([workspace]);
			writeFileSync(join(dir, "extension-sidecar.jsonl"), '{"type":"extension-log"}\n');
			expect(await listSessionStates([workspace])).toHaveLength(1);
			expect(open).toHaveBeenCalledTimes(1);
			writeFileSync(path, "");
			await expect(listSessionStates([workspace])).rejects.toThrow("unreadable or malformed");
			writeFileSync(path, original);
			expect(await listSessionStates([workspace])).toHaveLength(1);
			expect(open).toHaveBeenCalledTimes(2);
			rmSync(path);
			expect(await listSessionStates([workspace])).toEqual([]);
			writeFileSync(path, original);
			expect(await listSessionStates([workspace])).toHaveLength(1);
			expect(open).toHaveBeenCalledTimes(3);
		} finally {
			open.mockRestore();
		}
	}));

test("disk snapshot cache re-derives pending questions when the enabled tool registry changes", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-cache-registry-");
		const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
		writeFixtureSession(dir, {
			cwd,
			messages: [
				{ role: "user", text: "ask me", timestamp: 1_000 },
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "cached-question",
							name: "ask_user_question",
							arguments: { questions: [] },
						},
					],
					stopReason: "toolUse",
					timestamp: 1_001,
				},
			],
		});
		const workspace = { id: "ws-cache-registry", projectId: "p-cache", cwd };
		let disabled = new Set<string>();
		setDisabledExtensionsResolver(() => disabled);
		const open = jest.spyOn(SessionManager, "open");
		try {
			await initializeSessionStates([workspace]);
			expect((await listSessionStates([workspace]))[0]?.state.needsInput).toMatchObject({
				toolCallId: "cached-question",
			});
			disabled = new Set(["ask-user-question"]);
			expect((await listSessionStates([workspace]))[0]?.state).toMatchObject({
				needsInput: null,
				completion: { outcome: "interrupted" },
			});
			disabled = new Set();
			expect((await listSessionStates([workspace]))[0]?.state.needsInput).toMatchObject({
				toolCallId: "cached-question",
			});
			expect(open).toHaveBeenCalledTimes(1);
		} finally {
			open.mockRestore();
			setDisabledExtensionsResolver(() => new Set());
		}
	}));

test("disk snapshot cache yields to a chat attached after the cache was populated", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-cache-live-");
		const { id } = writeFinishedDiskSession(cwd);
		const workspace = { id: "ws-cache-live", projectId: "p-cache", cwd };
		await initializeSessionStates([workspace]);
		expect((await listSessionStates([workspace]))[0]?.title).toBe("");
		try {
			expect(await ensureSessionAttached(id, workspace.id, cwd)).toBe(true);
			await renameSession(id, workspace.id, cwd, "Live renamed chat");
			expect(await listSessionStates([workspace])).toEqual([
				expect.objectContaining({ sessionId: id, title: "Live renamed chat" }),
			]);
			expect(await listSessions(workspace.id, cwd)).toEqual([
				expect.objectContaining({ sessionId: id, title: "Live renamed chat", live: true }),
			]);
		} finally {
			await removeSession(id);
		}
		expect((await listSessionStates([workspace]))[0]?.title).toBe("Live renamed chat");
	}));

test("disk snapshot cache keeps non-message branch activity when choosing the latest unread chat", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-cache-activity-");
		const dir = defaultSessionDirFor(process.env.PI_CODING_AGENT_DIR ?? "", cwd);
		const older = writeFixtureSession(dir, {
			cwd,
			messages: [
				{ role: "user", text: "older", timestamp: 1_000 },
				{ role: "assistant", text: "done", stopReason: "stop", timestamp: 1_001 },
			],
		});
		writeFixtureSession(dir, {
			cwd,
			messages: [
				{ role: "user", text: "newer", timestamp: 5_000 },
				{ role: "assistant", text: "done", stopReason: "stop", timestamp: 5_001 },
			],
		});
		SessionManager.open(older.path).appendSessionInfo("Recently renamed");
		const workspace = { id: "ws-cache-activity", projectId: "p-cache", cwd };
		const open = jest.spyOn(SessionManager, "open");
		try {
			await initializeSessionStates([workspace]);
			const unread = await markWorkspaceUnread(workspace);
			expect(unread).toMatchObject({
				sessionId: older.id,
				title: "Recently renamed",
				state: { completionUnread: true },
			});
			expect(open).toHaveBeenCalledTimes(2);
		} finally {
			open.mockRestore();
		}
	}));

test("disk snapshot cache preserves an unfamiliar persisted message role without hiding the chat", () =>
	withFreshDataDir(async () => {
		const cwd = tmpCwd("trpi-cache-unknown-role-");
		const { id } = writeFinishedDiskSession(cwd);
		const path = (await SessionManager.list(cwd)).find((info) => info.id === id)?.path;
		if (!path) throw new Error("fixture transcript missing");
		const manager = SessionManager.open(path);
		writeFileSync(
			path,
			readFileSync(path, "utf8") +
				JSON.stringify({
					type: "message",
					id: "external-message",
					parentId: manager.getLeafId(),
					timestamp: new Date(2_000).toISOString(),
					message: {
						role: "extension-progress",
						content: "extension-owned payload",
						timestamp: 2_000,
					},
				}) +
				"\n",
		);
		const workspace = { id: "ws-cache-unknown-role", projectId: "p-cache", cwd };
		const open = jest.spyOn(SessionManager, "open");
		try {
			await initializeSessionStates([workspace]);
			const initial = await listSessionStates([workspace]);
			expect(initial).toEqual([
				expect.objectContaining({
					sessionId: id,
					state: expect.objectContaining({
						completion: expect.objectContaining({ outcome: "interrupted" }),
					}),
				}),
			]);
			expect(await listSessionStates([workspace])).toEqual(initial);
			expect(open).toHaveBeenCalledTimes(1);
		} finally {
			open.mockRestore();
		}
	}));
