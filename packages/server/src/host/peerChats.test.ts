import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import type {
	PeerResourceSummary,
	SessionStateRecord,
	SessionSummary,
	SubagentCeiling,
} from "@thinkrail/contracts";
import { DEFAULT_CONFIG, PEER_REPORT_CUSTOM_TYPE } from "@thinkrail/contracts";
import {
	type CreateSessionResult,
	configurePiRuntime,
	disposeAllSessions,
	getSessionMessages,
	getSessionResources,
	hasSession,
	initializeSessionStates,
	livePeerChat,
	promptSession,
	reloadSessionResources,
	removeSession,
	setPeerHost,
	setSessionManagerFactory,
	setSessionProjectResolver,
	setSessionPublisher,
	setSessionStatePublisher,
	setSkillAdmissionResolver,
	setSubagentCeilingResolver,
	settleSessionsForShutdown,
} from "../agent";
import { admissionContextFor } from "../agent/skillAdmission";
import { openProject } from "../projects";
import { resetConfigCache } from "../settings";
import { setTrashImplementationForTests } from "../trash";
import { stopAllWatches } from "../watch";
import { listWorkspaces, resetChatIdCache } from "../workspaces";
import { handleRequest } from "./handlers";
import {
	observePeerEvent,
	observePeerState,
	peerChatHost,
	resetPeerChatsForTests,
} from "./peerChats";

const CTX = { clientKey: "peer-chats-test" };

const model = {
	id: "peer-model",
	name: "peer-model",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({
	provider: "peerfaux",
	api: "peerfaux",
	models: [model],
	tokensPerSecond: 10000,
});
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-peer-chats-")));
const DEFAULT_CEILING: SubagentCeiling = {
	access: "edit",
	maxDepth: 2,
	backgroundCommands: true,
	peers: true,
	treeTurns: null,
	treeTurnsMax: 600,
	treeCostUsd: null,
};
let ceiling = DEFAULT_CEILING;
let workspaceId = "";
let cwd = "";
const settles = new Map<string, number>();
const states = new Map<string, SessionStateRecord>();

type Step = Parameters<typeof faux.setResponses>[0][number];
const scripts: { chat: Step[]; peer: Step[] } = { chat: [], peer: [] };
const peerTools: string[][] = [];
let chatSeen = "";

function git(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "pipe" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

function gitRepo(path: string): string {
	mkdirSync(path, { recursive: true });
	git(path, "init", "-b", "main");
	git(path, "config", "user.email", "t@thinkrail.test");
	git(path, "config", "user.name", "test");
	git(path, "config", "commit.gpgsign", "false");
	writeFileSync(join(path, "README.md"), "# repo\n");
	git(path, "add", "-A");
	git(path, "commit", "-m", "init");
	return path;
}

function toolsOf(context: Parameters<FauxResponseFactory>[0]): string[] {
	const tools = new Set<string>();
	for (const message of context.messages) {
		if (message.role !== "system") continue;
		for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
		for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
	}
	return [...tools].sort();
}

const route: FauxResponseFactory = (context, options, state, requestModel) => {
	const text = JSON.stringify(context.messages);
	const role = text.includes("You are a peer chat") ? "peer" : "chat";
	if (role === "peer") peerTools.push(toolsOf(context));
	else chatSeen += text;
	const next = scripts[role].shift();
	if (!next) return fauxAssistantMessage(`${role.toUpperCase()}_IDLE`);
	return typeof next === "function" ? next(context, options, state, requestModel) : next;
};

beforeAll(async () => {
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_OFFLINE = "1";
	resetConfigCache();
	resetChatIdCache();
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("peerfaux", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
	setSubagentCeilingResolver(() => ceiling);
	setPeerHost(peerChatHost);
	setSessionPublisher((payload) => {
		observePeerEvent(payload.sessionId, payload.event);
		if (payload.event.type === "agent_settled")
			settles.set(payload.sessionId, (settles.get(payload.sessionId) ?? 0) + 1);
	});
	setSessionStatePublisher((record) => {
		states.set(record.sessionId, record);
		observePeerState(record);
	});
	await initializeSessionStates([]);
	setTrashImplementationForTests(async (input) => {
		for (const path of typeof input === "string" ? [input] : input)
			rmSync(path, { recursive: true, force: true });
	});
	const project = openProject(gitRepo(join(root, "repo")));
	const workspace = (await listWorkspaces(project.id, { includeDiffStats: false }))[0];
	if (!workspace) throw new Error("no default workspace");
	workspaceId = workspace.id;
	cwd = workspace.worktreePath;
	setSessionProjectResolver(() => project.id);
});

beforeEach(() => {
	ceiling = DEFAULT_CEILING;
	scripts.chat = [];
	scripts.peer = [];
	peerTools.length = 0;
	chatSeen = "";
	resetPeerChatsForTests();
	faux.setResponses(Array.from({ length: 200 }, () => route));
});

afterAll(async () => {
	setPeerHost(null);
	setSessionProjectResolver(() => null);
	setSubagentCeilingResolver(null);
	setSessionPublisher(() => {});
	setSessionStatePublisher(() => {});
	setTrashImplementationForTests(undefined);
	setSkillAdmissionResolver(() => admissionContextFor(undefined));
	stopAllWatches();
	await settleSessionsForShutdown();
	disposeAllSessions();
	configurePiRuntime(null);
	resetChatIdCache();
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

async function waitFor(read: () => boolean, timeoutMs = 8000): Promise<void> {
	const until = Date.now() + timeoutMs;
	while (!read()) {
		if (Date.now() > until) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

async function spawnerChat(): Promise<string> {
	const created = (await handleRequest(
		"session.create",
		{ workspaceId },
		CTX,
	)) as CreateSessionResult;
	return created.sessionId;
}

function settled(sessionId: string, count: number): () => boolean {
	return () => (settles.get(sessionId) ?? 0) >= count;
}

async function startPeer(
	spawner: string,
	args: Parameters<typeof fauxToolCall>[1],
	peerSteps: Step[],
): Promise<string> {
	let started = "";
	scripts.chat.push(
		fauxAssistantMessage(fauxToolCall("Agent", { relation: "peer", ...args })),
		(context) => {
			const result = context.messages.findLast((message) => message.role === "toolResult");
			const text = JSON.stringify(result ?? "");
			started = /\(\\"[\w-]+\\", ([\w.-]+)\)/.exec(text)?.[1] ?? "";
			return fauxAssistantMessage("CHAT_STARTED_PEER");
		},
	);
	scripts.peer.push(...peerSteps);
	const before = settles.get(spawner) ?? 0;
	await promptSession(spawner, "Start a peer.");
	await waitFor(settled(spawner, before + 1));
	await waitFor(() => started !== "" && hasSession(started));
	return started;
}

async function spawnerReports(spawner: string): Promise<string> {
	const { messages } = await getSessionMessages(spawner, workspaceId, cwd);
	return JSON.stringify(reportsIn(messages));
}

async function eventually(read: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
	const until = Date.now() + timeoutMs;
	while (!(await read())) {
		if (Date.now() > until) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

function reportsIn(messages: { role: string; customType?: string; details?: unknown }[]) {
	return messages.filter(
		(message) => message.role === "custom" && message.customType === PEER_REPORT_CUSTOM_TYPE,
	);
}

async function resources(sessionId: string): Promise<PeerResourceSummary[]> {
	return (await getSessionResources(workspaceId, sessionId, cwd)).peers ?? [];
}

test("a read-only peer holds read-only tools and the guarded bash: no edit, write, background or spawn", async () => {
	const spawner = await spawnerChat();
	const peer = await startPeer(spawner, { subagent_type: "scout", task: "Map the repo." }, [
		fauxAssistantMessage(fauxToolCall("bash", { command: "touch PEER_WROTE" })),
		fauxAssistantMessage("SCOUT_REPORT"),
	]);
	await waitFor(settled(peer, 1));
	const tools = peerTools[0] ?? [];
	expect(tools).toContain("read");
	expect(tools).toContain("bash");
	for (const denied of ["edit", "write", "background_command", "Agent", "ask_user_question"])
		expect(tools).not.toContain(denied);
	const peerOf = livePeerChat(peer)?.peerOf;
	expect(peerOf).toEqual({
		spawnerSessionId: spawner,
		roleName: "scout",
		notify: "auto",
		access: "read-only",
	});
	const { messages, summary } = await getSessionMessages(peer, workspaceId, cwd);
	expect(summary.peerOf?.access).toBe("read-only");
	expect(JSON.stringify(messages)).toContain("Blocked: this subagent has read-only access");
	expect(states.get(peer)?.peerOf?.roleName).toBe("scout");
});

test("an edit peer under a lowered ceiling is capped: background commands off, read-only tools", async () => {
	ceiling = { ...DEFAULT_CEILING, backgroundCommands: false };
	const spawner = await spawnerChat();
	const peer = await startPeer(spawner, { subagent_type: "worker", task: "Fix the docs." }, [
		fauxAssistantMessage("WORKER_DONE"),
	]);
	await waitFor(settled(peer, 1));
	const first = peerTools[0] ?? [];
	expect(first).toContain("edit");
	expect(first).toContain("ask_parent");
	expect(first).not.toContain("background_command");
	expect(first).not.toContain("ask_user_question");
	ceiling = { ...DEFAULT_CEILING, access: "read-only" };
	await handleRequest("workspace.setSubagentCeiling", { id: workspaceId, patch: {} }, CTX);
	await waitFor(() => livePeerChat(peer)?.peerOf.access === "read-only");
	scripts.peer.push(fauxAssistantMessage("WORKER_AGAIN"));
	await promptSession(peer, "One more thing.");
	await waitFor(settled(peer, 2));
	const capped = peerTools.at(-1) ?? [];
	expect(capped).not.toContain("edit");
	expect(capped).not.toContain("write");
	expect(capped).toContain("read");
});

test("notify policies: auto reports to the spawner's model, stuck skips a completed run, off reports nothing", async () => {
	const spawner = await spawnerChat();
	const peer = await startPeer(spawner, { subagent_type: "worker", task: "Report back." }, [
		fauxAssistantMessage("PEER_FINDINGS_AUTO"),
	]);
	await waitFor(() => chatSeen.includes("PEER_FINDINGS_AUTO"));
	await eventually(async () => (await spawnerReports(spawner)).includes('"outcome":"completed"'));
	const rows = await resources(spawner);
	expect(rows).toEqual([
		expect.objectContaining({
			sessionId: peer,
			roleName: "worker",
			notify: "auto",
			lastReport: expect.objectContaining({ outcome: "completed", text: "PEER_FINDINGS_AUTO" }),
		}),
	]);

	await handleRequest(
		"session.setPeerNotify",
		{ workspaceId, sessionId: peer, notify: "stuck" },
		CTX,
	);
	expect(livePeerChat(peer)?.peerOf.notify).toBe("stuck");
	scripts.peer.push(fauxAssistantMessage("PEER_QUIET"));
	const peerSettles = settles.get(peer) ?? 0;
	await promptSession(peer, "Again.");
	await waitFor(settled(peer, peerSettles + 1));
	await Bun.sleep(80);
	expect(await spawnerReports(spawner)).not.toContain("PEER_QUIET");

	await handleRequest(
		"session.setPeerNotify",
		{ workspaceId, sessionId: peer, notify: "off" },
		CTX,
	);
	scripts.peer.push(fauxAssistantMessage("PEER_SILENT"));
	await promptSession(peer, "Once more.");
	await waitFor(settled(peer, peerSettles + 2));
	await Bun.sleep(80);
	expect(await spawnerReports(spawner)).not.toContain("PEER_SILENT");
});

test("a report to an unloaded spawner reattaches it, and it reads the report", async () => {
	const spawner = await spawnerChat();
	const peer = await startPeer(spawner, { subagent_type: "worker", task: "Take time." }, [
		fauxAssistantMessage("PEER_FIRST"),
	]);
	await eventually(async () => (await spawnerReports(spawner)).includes("PEER_FIRST"));
	await waitFor(() => livePeerChat(peer)?.state.execution === "idle");
	await Bun.sleep(50);
	await removeSession(spawner);
	expect(hasSession(spawner)).toBe(false);
	scripts.peer.push(fauxAssistantMessage("PEER_LATE_FINDINGS"));
	await promptSession(peer, "Finish.");
	await waitFor(() => chatSeen.includes("PEER_LATE_FINDINGS"));
	expect(hasSession(spawner)).toBe(true);
});

test("a run the spawner's task opens stops at the frozen turn budget; a run the user starts is not capped", async () => {
	const spawner = await spawnerChat();
	const read = () => fauxAssistantMessage(fauxToolCall("read", { path: "README.md" }));
	let sawWrapUp = false;
	const peer = await startPeer(
		spawner,
		{ subagent_type: "worker", task: "Read in a loop.", max_turns: 1 },
		[
			read(),
			(context) => {
				sawWrapUp = JSON.stringify(context.messages).includes("turn limit of the task");
				return read();
			},
			read(),
			fauxAssistantMessage("NEVER_REACHED"),
		],
	);
	await waitFor(settled(peer, 1));
	expect(sawWrapUp).toBe(true);
	await eventually(async () => (await spawnerReports(spawner)).includes('"outcome":"interrupted"'));
	scripts.peer.length = 0;
	scripts.peer.push(read(), read(), read(), fauxAssistantMessage("USER_RUN_DONE"));
	await promptSession(peer, "Read three times, then answer.");
	await waitFor(settled(peer, 2));
	const { messages } = await getSessionMessages(peer, workspaceId, cwd);
	expect(JSON.stringify(messages.at(-1))).toContain("USER_RUN_DONE");
});

test("deleting the spawner orphans its peer: notify off, the cap stays, the policy is frozen", async () => {
	const spawner = await spawnerChat();
	const peer = await startPeer(spawner, { subagent_type: "scout", task: "Look." }, [
		fauxAssistantMessage("SCOUT_DONE"),
	]);
	await waitFor(settled(peer, 1));
	await handleRequest("session.delete", { workspaceId, sessionId: spawner }, CTX);
	await waitFor(() => livePeerChat(peer)?.peerOf.orphaned === true);
	expect(livePeerChat(peer)?.peerOf).toMatchObject({ notify: "off", access: "read-only" });
	await expect(
		handleRequest("session.setPeerNotify", { workspaceId, sessionId: peer, notify: "auto" }, CTX),
	).rejects.toMatchObject({ code: "PEER_ORPHANED" });
});

test("after a restart the link is read from the transcript and the constraints come back, also after a reload", async () => {
	const spawner = await spawnerChat();
	const peer = await startPeer(spawner, { subagent_type: "scout", task: "Survey." }, [
		fauxAssistantMessage("SCOUT_FIRST"),
	]);
	await waitFor(settled(peer, 1));
	await settleSessionsForShutdown();
	disposeAllSessions();
	await initializeSessionStates([]);
	const listed = (await handleRequest("session.list", { workspaceId }, CTX)) as SessionSummary[];
	expect(listed.find((row) => row.sessionId === peer)?.peerOf).toMatchObject({
		spawnerSessionId: spawner,
		roleName: "scout",
		access: "read-only",
	});
	const reopened = await getSessionMessages(peer, workspaceId, cwd);
	expect(reopened.summary.peerOf?.roleName).toBe("scout");
	await reloadSessionResources(peer);
	scripts.peer.push(fauxAssistantMessage("SCOUT_AGAIN"));
	const before = settles.get(peer) ?? 0;
	await promptSession(peer, "Again.");
	await waitFor(settled(peer, before + 1));
	const tools = peerTools.at(-1) ?? [];
	expect(tools).toContain("read");
	expect(tools).not.toContain("edit");
	expect(tools).not.toContain("write");
	expect(DEFAULT_CONFIG.subagentPeers).toBe(true);
});

test("after a restart the spawner's Peers row keeps the saved role and notify policy before the peer is opened", async () => {
	const spawner = await spawnerChat();
	const peer = await startPeer(spawner, { subagent_type: "scout", task: "Survey." }, [
		fauxAssistantMessage("SCOUT_FIRST"),
	]);
	await waitFor(settled(peer, 1));
	await handleRequest(
		"session.setPeerNotify",
		{ workspaceId, sessionId: peer, notify: "off" },
		CTX,
	);
	await settleSessionsForShutdown();
	disposeAllSessions();
	await initializeSessionStates([]);
	await handleRequest("session.list", { workspaceId }, CTX);
	expect(await resources(spawner)).toEqual([
		expect.objectContaining({ sessionId: peer, roleName: "scout", notify: "off" }),
	]);
	expect(hasSession(peer)).toBe(false);
});
