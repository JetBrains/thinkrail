import { afterEach, beforeEach, expect, onTestFinished, spyOn, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type {
	AppConfig,
	OpenPrResult,
	Project,
	SessionStateRecord,
	SlashCommandInfo,
	SubagentCatalogEntry,
	SubagentDefinitionFile,
	SubagentDefinitions,
	SubagentInspection,
	Template,
	TemplateInfo,
	WireModel,
	Workspace,
	WorkspaceArtifactsSnapshot,
	WorkspaceCreation,
	WorkspaceCreationRemoved,
	WorkspaceFsChangedPayload,
	WorkspacePathMatch,
	WorkspaceWatchReadyResult,
} from "@thinkrail/contracts";
import {
	BRANCH_STATUS_PROTOCOL_VERSION,
	INITIAL_TERMINAL_TAB_KEY,
	PR_COMPARE_BODY_PROTOCOL_VERSION,
	TERMINAL_FONT_SIZE_PROTOCOL_VERSION,
	WORKSPACE_SETTLE_PROTOCOL_VERSION,
	WS_METHODS,
} from "@thinkrail/contracts";
import { TodoStore } from "pi-todos/core";
import {
	type CreateSessionResult,
	configurePiRuntime,
	disposeAllSessions,
	getPiRuntimeGeneration,
	getSessionState,
	initializeSessionStates,
	promptSession,
	setSessionManagerFactory,
	setSessionProjectResolver,
	setSessionStatePublisher,
	setSubagentCeilingResolver,
} from "../agent";
import { initializeAnalytics, resetAnalyticsForTests, shutdownAnalytics } from "../analytics";
import { reconcileArtifacts } from "../artifacts";
import { setOneShotRunner } from "../assist";
import { serverExtensions } from "../extensions";
import {
	configureSurveySource,
	recordAcceptedMessage,
	resetFeedbackForTests,
	resetSurveyForTests,
	setFeedbackPublisher,
} from "../feedback";
import { defaultSessionDirFor, writeFixtureSession } from "../history/testFixtures";
import { addComment, getReviewSnapshot } from "../reviews";
import { getConfig, resetConfigCache, setSettingsPublisher, updateConfig } from "../settings";
import { listTerminals, resetTerminalState } from "../terminal";
import { todoReviewRecord } from "../todos";
import { setTrashImplementationForTests } from "../trash";
import { setWatchPublisher, stopAllWatches } from "../watch";
import {
	awaitWorkspaceCreation,
	getWorkspace,
	recordWorkspaceActivity,
	setWorkspaceCreationHandoff,
	setWorkspaceCreationPublisher,
	setWorkspaceReview,
} from "../workspaces";
import {
	handleRequest,
	openReviewForClient,
	releaseDisabledExtensionQueries,
	requestMethodDiagnostic,
	shouldRefreshOpenReview,
	workspaceCreationHandoff,
} from "./handlers";
import { withChangeLock } from "./reviewLock";
import { resolveSubagentCeiling } from "./subagentPolicy";

const CTX = { clientKey: "test-client" };

let dataDir: string;
let repo: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;
const savedTestAgentDir = process.env.PI_CODING_AGENT_DIR;

let handlerFaux: ReturnType<typeof createFauxCore> | null = null;

async function setupDefaultModelRuntime(authenticated = true): Promise<() => void> {
	const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = join(dataDir, "agent");
	mkdirSync(agentDir);
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	const model = {
		id: "handler-model",
		name: "Handler model",
		api: "faux",
		reasoning: false,
		input: ["text"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100_000,
		maxTokens: 4_096,
	};
	const faux = createFauxCore({ provider: "handler", api: "faux", models: [model] });
	handlerFaux = faux;
	runtime.registerProvider("handler", {
		api: "faux",
		baseUrl: "http://faux.local",
		...(authenticated ? { apiKey: "faux" } : {}),
		streamSimple: faux.streamSimple,
		models: [model],
	});
	configurePiRuntime(runtime);
	return () => {
		configurePiRuntime(null);
		if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
	};
}

function git(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
}

function gitText(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
	return new TextDecoder().decode(result.stdout).trim();
}

function withFakeGh(script: string): void {
	const bin = join(dataDir, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "gh"), `#!/bin/sh\n${script}\n`);
	chmodSync(join(bin, "gh"), 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
	onTestFinished(() => {
		if (savedPath === undefined) delete process.env.PATH;
		else process.env.PATH = savedPath;
	});
}

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-handlers-test-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	process.env.PI_CODING_AGENT_DIR = join(dataDir, "pi");
	resetConfigCache();
	resetFeedbackForTests();
	resetSurveyForTests();
	repo = join(dataDir, "repo");
	mkdirSync(repo);
	git(repo, "init", "-b", "main");
	git(repo, "config", "user.email", "t@thinkrail.test");
	git(repo, "config", "user.name", "test");
	git(repo, "config", "commit.gpgsign", "false");
	writeFileSync(join(repo, "README.md"), "# repo\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "init");
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 }]),
	);
});

afterEach(() => {
	stopAllWatches();
	setWatchPublisher(null);
	setTrashImplementationForTests(undefined);
	resetConfigCache();
	resetFeedbackForTests();
	resetSurveyForTests();
	resetAnalyticsForTests();
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
	if (savedTestAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedTestAgentDir;
});

test("every contract method has a registered handler", () => {
	const unregistered = Object.values(WS_METHODS).filter((m) => requestMethodDiagnostic(m) !== m);
	expect(unregistered).toEqual([]);
});

test.skipIf(process.platform === "win32")(
	"terminal.resolvePaths names only existing entries the terminal's workspace owns",
	async () => {
		const shellEnv = [
			"HOME",
			"ZDOTDIR",
			"XDG_CONFIG_HOME",
			"XDG_DATA_HOME",
			"HISTFILE",
			"HISTSIZE",
		];
		const savedShellEnv = shellEnv.map((name) => [name, process.env[name]] as const);
		Object.assign(process.env, {
			HOME: dataDir,
			ZDOTDIR: dataDir,
			XDG_CONFIG_HOME: dataDir,
			XDG_DATA_HOME: dataDir,
			HISTFILE: join(dataDir, ".test_history"),
			HISTSIZE: "0",
		});
		writeFileSync(join(dataDir, ".zshenv"), "");
		mkdirSync(join(repo, "src"));
		writeFileSync(join(repo, "src", "a.ts"), "export {};\n");
		writeFileSync(join(dataDir, "secret.txt"), "secret\n");
		writeFileSync(
			join(dataDir, "workspaces.json"),
			JSON.stringify([{ id: "w1", projectId: "p1", name: "w1", worktreePath: repo, createdAt: 1 }]),
		);
		try {
			const { id } = (await handleRequest(
				"terminal.attach",
				{ workspaceId: "w1", tabKey: "links" },
				CTX,
			)) as { id: string };
			expect(
				await handleRequest(
					"terminal.resolvePaths",
					{
						id,
						candidates: [
							"src/a.ts",
							"./src",
							"../secret.txt",
							join(dataDir, "secret.txt"),
							"nope.ts",
						],
					},
					CTX,
				),
			).toEqual({
				targets: [
					{ kind: "file", relPath: "src/a.ts" },
					{ kind: "dir", relPath: "src" },
					{ kind: null, relPath: null },
					{ kind: null, relPath: null },
					{ kind: null, relPath: null },
				],
			});
			await expect(
				handleRequest(
					"terminal.resolvePaths",
					{ id: "never-attached", candidates: ["src/a.ts"] },
					CTX,
				),
			).rejects.toThrow("Unknown terminal");
			await expect(
				handleRequest(
					"terminal.resolvePaths",
					{ id, candidates: ["src/a.ts"] },
					{ clientKey: "another-client" },
				),
			).rejects.toThrow("Unknown terminal");
			await expect(
				handleRequest("terminal.resolvePaths", { id, candidates: [""] }, CTX),
			).rejects.toThrow("Invalid path candidates");
		} finally {
			resetTerminalState();
			for (const [name, value] of savedShellEnv) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
	},
);

test("file mutation handlers invalidate watcher-ignored paths after success", async () => {
	const directory = join(repo, "node_modules", "demo");
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, "source.txt"), "content");
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{
				id: "w1",
				projectId: "p1",
				name: "Default",
				worktreePath: repo,
				createdAt: 1,
			},
		]),
	);
	const frames: WorkspaceFsChangedPayload[] = [];
	setWatchPublisher((payload) => frames.push(payload));
	setTrashImplementationForTests(async (input) => {
		if (typeof input !== "string") throw new Error("expected one path");
		rmSync(input, { recursive: true });
	});

	expect(
		await handleRequest(
			"fs.copy",
			{
				sourceWorkspaceId: "w1",
				sourcePath: "node_modules/demo/source.txt",
				destinationWorkspaceId: "w1",
				destinationDirectory: "node_modules/demo",
			},
			CTX,
		),
	).toEqual({ path: "node_modules/demo/source copy.txt" });
	expect(
		await handleRequest(
			"fs.delete",
			{ workspaceId: "w1", path: "node_modules/demo/source copy.txt" },
			CTX,
		),
	).toEqual({ ok: true });
	expect(
		await handleRequest("fs.delete", { workspaceId: "w1", path: "node_modules/demo" }, CTX),
	).toEqual({ ok: true });
	expect(frames.filter((frame) => frame.paths.length > 0)).toEqual([
		{
			workspaceId: "w1",
			paths: ["node_modules/demo/source copy.txt"],
			truncated: false,
			skillChange: "unknown",
		},
		{
			workspaceId: "w1",
			paths: ["node_modules/demo/source copy.txt"],
			truncated: false,
			skillChange: "unknown",
		},
		{ workspaceId: "w1", paths: ["node_modules/demo"], truncated: false, skillChange: "unknown" },
	]);
	expect(existsSync(directory)).toBe(false);
});

test("fs.reveal refuses entries outside the worktree or missing from it", async () => {
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([{ id: "wa", projectId: "p1", name: "a", worktreePath: repo, createdAt: 1 }]),
	);
	await expect(
		handleRequest("fs.reveal", { workspaceId: "wa", path: "../outside.md" }, CTX),
	).rejects.toThrow(/escapes the worktree/);
	await expect(
		handleRequest("fs.reveal", { workspaceId: "wa", path: ".thinkrail/context/gone.md" }, CTX),
	).rejects.toThrow(/Not found/);
});

test("fs.openExternally refuses entries outside the worktree or missing from it", async () => {
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([{ id: "wa", projectId: "p1", name: "a", worktreePath: repo, createdAt: 1 }]),
	);
	await expect(
		handleRequest("fs.openExternally", { workspaceId: "wa", path: "../outside.md" }, CTX),
	).rejects.toThrow(/escapes the worktree/);
	await expect(
		handleRequest(
			"fs.openExternally",
			{ workspaceId: "wa", path: ".thinkrail/context/gone.md" },
			CTX,
		),
	).rejects.toThrow(/Not found/);
});

test.skipIf(process.platform === "win32")(
	"fs.openExternally refuses a leaf symlink that leads out of the worktree or into .git",
	async () => {
		writeFileSync(
			join(dataDir, "workspaces.json"),
			JSON.stringify([{ id: "wa", projectId: "p1", name: "a", worktreePath: repo, createdAt: 1 }]),
		);
		const link = join(repo, "sheet.xlsx");
		const outside = join(dataDir, "outside.xlsx");
		writeFileSync(outside, "outside");
		const launches: string[] = [];
		const editors = await import("../editors");
		const open = spyOn(editors, "openWithDefaultApp").mockImplementation((path: string) => {
			launches.push(path);
		});
		onTestFinished(() => {
			open.mockRestore();
			rmSync(link, { force: true });
		});

		symlinkSync(outside, link);
		await expect(
			handleRequest("fs.openExternally", { workspaceId: "wa", path: "sheet.xlsx" }, CTX),
		).rejects.toThrow(/escapes the worktree/);

		rmSync(link);
		symlinkSync(join(repo, ".git", "config"), link);
		await expect(
			handleRequest("fs.openExternally", { workspaceId: "wa", path: "sheet.xlsx" }, CTX),
		).rejects.toThrow(/\.git directory is not readable/);

		expect(launches).toEqual([]);
	},
);

test("user file mutations keep the artifact index honest", async () => {
	const context = join(repo, ".thinkrail", "context");
	mkdirSync(join(context, "mockups"), { recursive: true });
	writeFileSync(join(context, "a.md"), "a");
	writeFileSync(join(context, "b.md"), "b");
	writeFileSync(join(context, "c.md"), "c");
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([{ id: "wa", projectId: "p1", name: "a", worktreePath: repo, createdAt: 1 }]),
	);
	setTrashImplementationForTests(async (input) => {
		if (typeof input !== "string") throw new Error("expected one path");
		reconcileArtifacts("wa");
		rmSync(input, { recursive: true });
	});
	const list = async () =>
		(
			(await handleRequest(
				"artifacts.list",
				{ workspaceId: "wa" },
				CTX,
			)) as WorkspaceArtifactsSnapshot
		).artifacts
			.map((artifact) => `${artifact.state} ${artifact.path}`)
			.sort();
	expect(await list()).toEqual([
		"live .thinkrail/context/a.md",
		"live .thinkrail/context/b.md",
		"live .thinkrail/context/c.md",
	]);

	await handleRequest("fs.delete", { workspaceId: "wa", path: ".thinkrail/context/a.md" }, CTX);
	expect(
		await handleRequest(
			"fs.rename",
			{ workspaceId: "wa", path: ".thinkrail/context/b.md", name: "renamed.md" },
			CTX,
		),
	).toEqual({ path: ".thinkrail/context/renamed.md" });
	expect(
		await handleRequest(
			"fs.move",
			{
				sourceWorkspaceId: "wa",
				sourcePath: ".thinkrail/context/c.md",
				destinationWorkspaceId: "wa",
				destinationDirectory: ".",
			},
			CTX,
		),
	).toEqual({ path: "c.md" });
	expect(await list()).toEqual(["live .thinkrail/context/renamed.md"]);

	rmSync(join(context, "renamed.md"));
	expect(await list()).toEqual(["deleted .thinkrail/context/renamed.md"]);
	await handleRequest(
		"artifacts.restore",
		{ workspaceId: "wa", path: ".thinkrail/context/renamed.md" },
		CTX,
	);
	expect(readFileSync(join(context, "renamed.md"), "utf8")).toBe("b");
	rmSync(join(context, "renamed.md"));
	await list();
	await handleRequest(
		"artifacts.discard",
		{ workspaceId: "wa", path: ".thinkrail/context/renamed.md" },
		CTX,
	);
	expect(await list()).toEqual([]);
});

test("a paste into the artifacts folder seeds it first when it does not exist yet", async () => {
	writeFileSync(join(repo, "notes.md"), "notes\n");
	writeFileSync(join(repo, "todo.md"), "todo\n");
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([{ id: "wa", projectId: "p1", name: "a", worktreePath: repo, createdAt: 1 }]),
	);
	expect(existsSync(join(repo, ".thinkrail"))).toBe(false);
	expect(
		await handleRequest(
			"fs.copy",
			{
				sourceWorkspaceId: "wa",
				sourcePath: "notes.md",
				destinationWorkspaceId: "wa",
				destinationDirectory: ".thinkrail/context",
			},
			CTX,
		),
	).toEqual({ path: ".thinkrail/context/notes.md" });
	expect(readFileSync(join(repo, ".thinkrail", "context", ".gitignore"), "utf8")).toBe("*\n");
	rmSync(join(repo, ".thinkrail"), { recursive: true });
	expect(
		await handleRequest(
			"fs.move",
			{
				sourceWorkspaceId: "wa",
				sourcePath: "todo.md",
				destinationWorkspaceId: "wa",
				destinationDirectory: ".thinkrail/context",
			},
			CTX,
		),
	).toEqual({ path: ".thinkrail/context/todo.md" });
	expect(readFileSync(join(repo, ".thinkrail", "context", ".gitignore"), "utf8")).toBe("*\n");
	expect(gitText(repo, "status", "--porcelain", "--untracked-files=all")).not.toContain(
		".thinkrail",
	);
});

test("clone handlers resolve the destination and return an opened local project", async () => {
	const input = {
		operationId: "clone-handler",
		url: pathToFileURL(repo).href,
		parentPath: dataDir,
		name: "cloned",
	};
	const destination = (await handleRequest("project.cloneDestination", input, CTX)) as {
		path: string;
	};
	const project = (await handleRequest("project.clone", input, CTX)) as Project;
	expect(project.path).toBe(destination.path);
	expect(gitText(project.path, "rev-parse", "HEAD")).toBe(gitText(repo, "rev-parse", "HEAD"));
	expect(
		await handleRequest("project.cancelClone", { operationId: input.operationId }, CTX),
	).toEqual({ ok: true });
});

test("open-review cache reuse is opt-in so older clients remain fresh", () => {
	expect(shouldRefreshOpenReview(undefined)).toBe(true);
	expect(shouldRefreshOpenReview(false)).toBe(true);
	expect(shouldRefreshOpenReview(true)).toBe(false);
});

test("a client older than the settled protocol never hears about a merged or closed review", () => {
	const merged = { kind: "pull-request", number: 9, state: "merged" } as const;
	const open = { kind: "pull-request", number: 10, state: "open" } as const;
	const stateless = { kind: "pull-request", number: 11 } as const;
	expect(openReviewForClient(merged, WORKSPACE_SETTLE_PROTOCOL_VERSION - 1)).toBeNull();
	expect(openReviewForClient(open, WORKSPACE_SETTLE_PROTOCOL_VERSION - 1)).toBe(open);
	expect(openReviewForClient(stateless, WORKSPACE_SETTLE_PROTOCOL_VERSION - 1)).toBe(stateless);
	expect(openReviewForClient(merged, WORKSPACE_SETTLE_PROTOCOL_VERSION)).toBe(merged);
	expect(openReviewForClient(merged, undefined)).toBe(merged);
	expect(openReviewForClient(null, WORKSPACE_SETTLE_PROTOCOL_VERSION - 1)).toBeNull();
});

async function observedUnread(workspaceId: string): Promise<Record<string, string>> {
	const states = (await handleRequest("session.stateList", {}, CTX)) as SessionStateRecord[];
	return Object.fromEntries(
		states.flatMap((record) =>
			record.workspaceId === workspaceId && record.state.completionUnread && record.state.completion
				? [[record.sessionId, record.state.completion.completionId]]
				: [],
		),
	);
}

test("workspace.settle marks unread completions read and workspace.markUnread clears a manual settled override", async () => {
	onTestFinished(() => disposeAllSessions());
	await initializeSessionStates([]);
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Unread settle" },
		CTX,
	)) as Workspace;
	const sm = SessionManager.create(ws.worktreePath);
	sm.appendMessage({ role: "user", content: "hello", timestamp: 1 });
	sm.appendMessage(fauxAssistantMessage("done"));
	const sessionId = sm.getSessionId();

	const observed = await observedUnread(ws.id);
	expect(observed[sessionId]).toBeDefined();
	const settled = (await handleRequest(
		"workspace.settle",
		{ id: ws.id, observedUnread: observed },
		CTX,
	)) as Workspace;
	expect(settled.settledOverride).toBe("settled");

	const statesAfterSettle = (await handleRequest(
		"session.stateList",
		{},
		CTX,
	)) as SessionStateRecord[];
	const afterSettle = statesAfterSettle.find(
		(record) => record.workspaceId === ws.id && record.sessionId === sessionId,
	);
	expect(afterSettle?.state.completionUnread).toBe(false);

	const unread = (await handleRequest("workspace.markUnread", { id: ws.id }, CTX)) as {
		record: SessionStateRecord | null;
	};
	expect(unread.record?.state.completionUnread).toBe(true);
	expect(getWorkspace(ws.id).settledOverride).toBeUndefined();
});

test("a replayed Settle cannot receipt a later result or partially acknowledge the workspace", async () => {
	onTestFinished(() => disposeAllSessions());
	await initializeSessionStates([]);
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Replayed settle" },
		CTX,
	)) as Workspace;
	const first = SessionManager.create(ws.worktreePath);
	const other = SessionManager.create(ws.worktreePath);
	for (const sm of [first, other]) {
		sm.appendMessage({ role: "user", content: "first", timestamp: 1 });
		sm.appendMessage(fauxAssistantMessage("A"));
	}
	const click = { id: ws.id, observedUnread: await observedUnread(ws.id) };
	expect(Object.keys(click.observedUnread)).toHaveLength(2);
	first.appendMessage({ role: "user", content: "next", timestamp: 2 });
	first.appendMessage(fauxAssistantMessage("B"));
	const latest = await observedUnread(ws.id);
	expect(latest[first.getSessionId()]).not.toBe(click.observedUnread[first.getSessionId()]);
	const published: SessionStateRecord[] = [];
	setSessionStatePublisher((record) => published.push(record));
	onTestFinished(() => setSessionStatePublisher(() => {}));
	for (const params of [click, { id: ws.id }, { id: ws.id, observedUnread: {} }]) {
		published.length = 0;
		await handleRequest("workspace.settle", params, CTX);
		expect(
			published.find((record) => record.sessionId === first.getSessionId())?.state,
		).toMatchObject({
			completionUnread: true,
			completion: { completionId: latest[first.getSessionId()] },
		});
		expect(getWorkspace(ws.id).settledOverride).toBeUndefined();
		expect(await observedUnread(ws.id)).toEqual(latest);
	}
	await handleRequest("workspace.settle", { id: ws.id, observedUnread: latest }, CTX);
	expect(getWorkspace(ws.id).settledOverride).toBe("settled");
	expect(await observedUnread(ws.id)).toEqual({});
});

test("workspace.settle skips marking unread completions read when new work supersedes the override mid-scan", async () => {
	onTestFinished(() => disposeAllSessions());
	await initializeSessionStates([]);
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Superseded settle" },
		CTX,
	)) as Workspace;
	const sm = SessionManager.create(ws.worktreePath);
	sm.appendMessage({ role: "user", content: "hello", timestamp: 1 });
	sm.appendMessage(fauxAssistantMessage("done"));
	const sessionId = sm.getSessionId();

	const params = { id: ws.id, observedUnread: await observedUnread(ws.id) };
	const originalList = SessionManager.list.bind(SessionManager);
	const listSpy = spyOn(SessionManager, "list").mockImplementation(async (cwd, sessionDir) => {
		const listed = await originalList(cwd, sessionDir);
		recordWorkspaceActivity(ws.id, Date.now() + 10_000);
		return listed;
	});
	try {
		await handleRequest("workspace.settle", params, CTX);
	} finally {
		listSpy.mockRestore();
	}

	expect(getWorkspace(ws.id).settledOverride).toBeUndefined();
	const states = (await handleRequest("session.stateList", {}, CTX)) as SessionStateRecord[];
	const record = states.find(
		(candidate) => candidate.workspaceId === ws.id && candidate.sessionId === sessionId,
	);
	expect(record?.state.completionUnread).toBe(true);
});

test("workspace.settle skips settling and receipting when activity advances while waiting for the change lock", async () => {
	onTestFinished(() => disposeAllSessions());
	await initializeSessionStates([]);
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Lock-wait settle" },
		CTX,
	)) as Workspace;
	const sm = SessionManager.create(ws.worktreePath);
	sm.appendMessage({ role: "user", content: "hello", timestamp: 1 });
	sm.appendMessage(fauxAssistantMessage("done"));
	const sessionId = sm.getSessionId();

	const params = { id: ws.id, observedUnread: await observedUnread(ws.id) };
	const lock = Promise.withResolvers<void>();
	const holder = withChangeLock(ws.id, () => lock.promise);
	const settling = handleRequest("workspace.settle", params, CTX);
	recordWorkspaceActivity(ws.id, Date.now() + 10_000);
	lock.resolve();
	await holder;
	await settling;

	expect(getWorkspace(ws.id).settledOverride).toBeUndefined();
	const states = (await handleRequest("session.stateList", {}, CTX)) as SessionStateRecord[];
	const record = states.find(
		(candidate) => candidate.workspaceId === ws.id && candidate.sessionId === sessionId,
	);
	expect(record?.state.completionUnread).toBe(true);
});

test("workspace.removeSettled refuses a workspace with a disk-only unanswered question", async () => {
	onTestFinished(() => disposeAllSessions());
	await initializeSessionStates([]);
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Disk question removal" },
		CTX,
	)) as Workspace;
	const sm = SessionManager.create(ws.worktreePath);
	sm.appendMessage({ role: "user", content: "Ask me", timestamp: 1 });
	sm.appendMessage(
		fauxAssistantMessage(
			fauxToolCall(
				"ask_user_question",
				{
					questions: [
						{
							question: "Continue?",
							header: "Choice",
							options: [
								{ label: "Yes", description: "Go" },
								{ label: "No", description: "Stop" },
							],
						},
					],
				},
				{ id: "disk-q-remove" },
			),
		),
	);
	const other = SessionManager.create(ws.worktreePath);
	other.appendMessage({ role: "user", content: "Work", timestamp: 2 });
	other.appendMessage(fauxAssistantMessage("Done"));
	const click = { id: ws.id, observedUnread: await observedUnread(ws.id) };
	expect(click.observedUnread[other.getSessionId()]).toBeDefined();
	const published: SessionStateRecord[] = [];
	setSessionStatePublisher((record) => published.push(record));
	onTestFinished(() => setSessionStatePublisher(() => {}));
	await handleRequest("workspace.settle", click, CTX);
	expect(getWorkspace(ws.id).settledOverride).toBeUndefined();
	expect(await observedUnread(ws.id)).toEqual(click.observedUnread);
	const question = published.find((record) => record.sessionId === sm.getSessionId());
	if (!question?.state.needsInput)
		throw new Error("Expected the unseen disk question to be published");
	const observedQuestions = {
		[question.sessionId]: {
			runId: question.state.runId,
			interactionId: question.state.needsInput.interactionId,
		},
	};
	const settled = (await handleRequest(
		"workspace.settle",
		{
			...click,
			observedQuestions: { ...observedQuestions, stale: { runId: null, interactionId: "stale" } },
		},
		CTX,
	)) as Workspace;
	expect(settled.settledOverride).toBe("settled");
	expect(getWorkspace(ws.id).settledQuestions).toEqual(observedQuestions);
	expect(await observedUnread(ws.id)).toEqual({});

	expect(
		await handleRequest(
			"workspace.removeSettled",
			{ id: ws.id, lastActiveAt: settled.lastActiveAt },
			CTX,
		),
	).toEqual({ removed: false, reason: "running" });
	expect(existsSync(ws.worktreePath)).toBe(true);

	const transcript = sm.getSessionFile();
	if (!transcript) throw new Error("Expected a disk transcript");
	writeFileSync(transcript, "");
	await expect(handleRequest("session.stateList", {}, CTX)).rejects.toThrow(
		"unreadable or malformed",
	);
	expect(
		await handleRequest(
			"workspace.removeSettled",
			{ id: ws.id, lastActiveAt: settled.lastActiveAt },
			CTX,
		),
	).toEqual({ removed: false, reason: "unsafe" });
	expect(existsSync(ws.worktreePath)).toBe(true);
	expect(getWorkspace(ws.id).settledOverride).toBe("settled");
});

test("workspace.settle rejects an actively running session on the host but allows a live paused question", async () => {
	const cleanup = await setupDefaultModelRuntime();
	setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd, { id: "settle-active-guard" }));
	try {
		await initializeSessionStates([]);
		const ws = (await handleRequest(
			"workspace.create",
			{ projectId: "p1", name: "Active settle guard" },
			CTX,
		)) as Workspace;
		const models = (await handleRequest("model.list", {}, CTX)) as WireModel[];
		const selected = models.find((model) => model.provider === "handler");
		if (!selected) throw new Error("handler test model was not available");
		const created = (await handleRequest(
			"session.create",
			{ workspaceId: ws.id, model: selected },
			CTX,
		)) as CreateSessionResult;

		setSessionProjectResolver((id) => (id === ws.id ? ws.projectId : null));
		const streaming = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		handlerFaux?.setResponses([
			async () => {
				streaming.resolve();
				await finish.promise;
				return fauxAssistantMessage("Finished while waiting for the lock");
			},
		]);
		const turn = promptSession(created.sessionId, "Work");
		await streaming.promise;
		const holder = withChangeLock(ws.id, async () => {
			finish.resolve();
			await turn;
		});
		const settling = handleRequest("workspace.settle", { id: ws.id }, CTX);
		const [held, result] = await Promise.allSettled([holder, settling]);
		expect(held.status).toBe("fulfilled");
		expect(result).toEqual({
			status: "rejected",
			reason: new Error("Workspace has an active agent"),
		});
		expect(getSessionState(created.sessionId).completionUnread).toBe(true);
		expect(getWorkspace(ws.id).settledOverride).toBeUndefined();

		let releaseStream = () => {};
		const streamStarted = new Promise<void>((resolveStarted) => {
			const gate = new Promise<void>((resolveGate) => {
				releaseStream = resolveGate;
			});
			handlerFaux?.setResponses([
				async () => {
					resolveStarted();
					await gate;
					return fauxAssistantMessage(
						fauxToolCall(
							"ask_user_question",
							{
								questions: [
									{
										question: "Pick one?",
										header: "Choice",
										options: [
											{ label: "A", description: "Option A" },
											{ label: "B", description: "Option B" },
										],
									},
								],
							},
							{ id: "settle-ask-1" },
						),
					);
				},
			]);
		});

		const prompting = handleRequest(
			"session.prompt",
			{ sessionId: created.sessionId, text: "Start work" },
			CTX,
		);
		await streamStarted;

		await expect(handleRequest("workspace.settle", { id: ws.id }, CTX)).rejects.toThrow(
			"Workspace has an active agent",
		);
		expect(getWorkspace(ws.id).settledOverride).toBeUndefined();

		const paused = Promise.withResolvers<void>();
		setSessionStatePublisher(({ sessionId, state: { needsInput } }) => {
			if (
				sessionId === created.sessionId &&
				needsInput?.kind === "tool-response" &&
				needsInput.blocksTurn
			) {
				paused.resolve();
			}
		});
		releaseStream();
		await paused.promise;
		const { runId, needsInput } = getSessionState(created.sessionId);
		if (needsInput?.kind !== "tool-response") throw new Error("Expected a paused question");
		const question = { runId, interactionId: needsInput.interactionId };
		const click = { id: ws.id, observedUnread: {} };
		for (const observedQuestions of [
			{},
			{ [created.sessionId]: { ...question, interactionId: "tool:earlier" } },
			{ [created.sessionId]: { ...question, runId: "earlier" } },
		]) {
			await handleRequest("workspace.settle", { ...click, observedQuestions }, CTX);
			expect(getWorkspace(ws.id).settledOverride).toBeUndefined();
		}
		const settled = (await handleRequest(
			"workspace.settle",
			{ ...click, observedQuestions: { [created.sessionId]: question } },
			CTX,
		)) as Workspace;
		expect(settled.settledOverride).toBe("settled");

		await handleRequest("session.abort", { sessionId: created.sessionId }, CTX);
		await prompting.catch(() => {});
	} finally {
		disposeAllSessions();
		setSessionStatePublisher(() => {});
		setSessionProjectResolver(() => null);
		setSessionManagerFactory((cwd) => SessionManager.create(cwd));
		cleanup();
	}
});

test("starting a PR mutation reactivates a parked workspace before any network await", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "PR work" },
		CTX,
	)) as Workspace;
	await handleRequest("workspace.settle", { id: workspace.id }, CTX);

	await expect(
		handleRequest("pr.open", { workspaceId: workspace.id, sessionId: "missing" }, CTX),
	).rejects.toThrow("no 'origin' remote");
	const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
	const after = rows.find((row) => row.id === workspace.id);
	expect(after?.settledOverride).toBeUndefined();
	expect(after?.lastActiveAt ?? 0).toBeGreaterThanOrEqual(workspace.lastActiveAt ?? 0);
});

test.each([
	["github.com", "body"],
	["gitlab.com", "merge_request[description]"],
])("pr.open preserves the compare body across client versions on %s", async (forge, bodyKey) => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Compare work" },
		CTX,
	)) as Workspace;
	const remote = join(dataDir, "origin.git");
	const origin = `https://${forge}/acme/widgets.git`;
	git(dataDir, "init", "--bare", remote);
	git(repo, "remote", "add", "origin", origin);
	git(repo, "config", `url.${remote}.pushInsteadOf`, origin);
	git(repo, "config", "protocol.https.allow", "never");
	const savedOffline = process.env.THINKRAIL_GH_OFFLINE;
	process.env.THINKRAIL_GH_OFFLINE = "1";
	onTestFinished(() => {
		if (savedOffline === undefined) delete process.env.THINKRAIL_GH_OFFLINE;
		else process.env.THINKRAIL_GH_OFFLINE = savedOffline;
	});

	const short = "完整描述";
	const long = "完整描述😀".repeat(600);
	const oldClient = { ...CTX, protocolVersion: PR_COMPARE_BODY_PROTOCOL_VERSION - 1 };
	const newClient = { ...CTX, protocolVersion: PR_COMPARE_BODY_PROTOCOL_VERSION };
	const input = { workspaceId: workspace.id, title: "Title" };
	await expect(handleRequest("pr.open", { ...input, body: long }, oldClient)).rejects.toThrow(
		/branch was pushed.*review page was not opened.*Copy or save your description before reloading/,
	);
	expect(gitText(remote, "rev-parse", `refs/heads/${workspace.branch}`)).toBe(
		gitText(workspace.worktreePath, "rev-parse", "HEAD"),
	);
	for (const ctx of [oldClient, newClient]) {
		const result = (await handleRequest("pr.open", { ...input, body: short }, ctx)) as OpenPrResult;
		expect(result.action).toBe("compare");
		expect(new URL(result.compareUrl ?? "").searchParams.get(bodyKey)).toBe(short);
		expect(result.omittedBody).toBeUndefined();
	}
	for (const ctx of [newClient, CTX]) {
		const result = (await handleRequest("pr.open", { ...input, body: long }, ctx)) as OpenPrResult;
		expect(result.action).toBe("compare");
		expect(new URL(result.compareUrl ?? "").searchParams.has(bodyKey)).toBe(false);
		expect(result.omittedBody).toBe(long);
	}
});

test("branch status reports a review-free branch, and workspace.push publishes it", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Ship segment" },
		CTX,
	)) as Workspace;
	writeFileSync(join(workspace.worktreePath, "ship.txt"), "ship\n");
	git(workspace.worktreePath, "add", "-A");
	git(workspace.worktreePath, "commit", "-m", "ship");
	writeFileSync(join(workspace.worktreePath, "dirty.txt"), "dirty\n");

	const local = await handleRequest("workspace.branchStatus", { workspaceId: workspace.id }, CTX);
	expect(local).toEqual({
		hasOrigin: false,
		provider: null,
		published: false,
		pushesElsewhere: false,
		aheadOfBase: 1,
		onBase: false,
		review: null,
	});

	const remote = join(dataDir, "origin.git");
	mkdirSync(remote);
	git(remote, "init", "--bare");
	git(repo, "remote", "add", "origin", remote);
	expect(
		await handleRequest(
			"workspace.push",
			{ workspaceId: workspace.id, branch: workspace.branch },
			CTX,
		),
	).toEqual({
		dirtyFiles: 1,
	});
	const published = await handleRequest(
		"workspace.branchStatus",
		{ workspaceId: workspace.id },
		CTX,
	);
	expect(published).toMatchObject({
		hasOrigin: true,
		provider: null,
		published: true,
		ahead: 0,
		behind: 0,
		aheadOfBase: 1,
		review: null,
	});
});

test("branch status measures the branch a managed workspace's terminal switched to", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Switched" },
		CTX,
	)) as Workspace;
	const remote = join(dataDir, "switched.git");
	mkdirSync(remote);
	git(remote, "init", "--bare");
	git(repo, "remote", "add", "origin", remote);
	await handleRequest(
		"workspace.push",
		{ workspaceId: workspace.id, branch: workspace.branch },
		CTX,
	);
	git(workspace.worktreePath, "switch", "-c", "feature/terminal");

	const rows = (await handleRequest(
		"workspace.list",
		{ projectId: "p1", includeDiffStats: false },
		CTX,
	)) as Workspace[];
	expect(rows.find((row) => row.id === workspace.id)).toMatchObject({
		branch: "feature/terminal",
	});
	expect(
		await handleRequest("workspace.branchStatus", { workspaceId: workspace.id }, CTX),
	).toMatchObject({ published: false, review: null });
});

test("a workspace on its base branch gets no review lookup and drops a stored foreign review", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "On base" },
		CTX,
	)) as Workspace;
	git(repo, "remote", "add", "origin", "https://github.com/fake-owner/fake-repo.git");
	const bin = join(dataDir, "bin");
	const ghCalls = join(dataDir, "gh-calls");
	mkdirSync(bin);
	writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> ${JSON.stringify(ghCalls)}\necho "[]"\n`);
	chmodSync(join(bin, "gh"), 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
	onTestFinished(() => {
		process.env.PATH = savedPath;
	});
	git(repo, "switch", "-c", "elsewhere");
	git(workspace.worktreePath, "switch", "main");
	await handleRequest("workspace.list", { projectId: "p1", includeDiffStats: false }, CTX);
	setWorkspaceReview(
		workspace.id,
		{ kind: "pull-request", number: 501, state: "merged", url: "https://example.test/501" },
		"main",
	);

	expect(
		await handleRequest(
			"workspace.branchStatus",
			{ workspaceId: workspace.id, skipFetch: true },
			CTX,
		),
	).toMatchObject({ onBase: true, review: null });
	expect(getWorkspace(workspace.id)).toMatchObject({ branch: "main" });
	expect(getWorkspace(workspace.id).review).toBeUndefined();

	setWorkspaceReview(workspace.id, { kind: "pull-request", number: 501, state: "open" }, "main");
	expect(
		await handleRequest(
			"workspace.openReview",
			{ workspaceId: workspace.id, allowCached: true },
			CTX,
		),
	).toBeNull();
	expect(getWorkspace(workspace.id).review).toBeUndefined();
	expect(existsSync(ghCalls)).toBe(false);
});

test("a CI poll re-reads the review without fetching origin; a focus read still fetches", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Poll" },
		CTX,
	)) as Workspace;
	const remote = join(dataDir, "poll.git");
	mkdirSync(remote);
	git(remote, "init", "--bare");
	git(repo, "remote", "add", "origin", remote);
	await handleRequest(
		"workspace.push",
		{ workspaceId: workspace.id, branch: workspace.branch },
		CTX,
	);
	const other = join(dataDir, "poll-other");
	git(dataDir, "clone", "--branch", workspace.branch, remote, other);
	git(other, "config", "user.email", "t@thinkrail.test");
	git(other, "config", "user.name", "test");
	writeFileSync(join(other, "teammate.txt"), "teammate\n");
	git(other, "add", "-A");
	git(other, "commit", "-m", "teammate");
	git(other, "push", "origin", workspace.branch);

	expect(
		await handleRequest(
			"workspace.branchStatus",
			{ workspaceId: workspace.id, skipFetch: true },
			CTX,
		),
	).toMatchObject({ published: true, behind: 0 });
	expect(
		await handleRequest("workspace.branchStatus", { workspaceId: workspace.id }, CTX),
	).toMatchObject({ published: true, behind: 1 });
});

test("a split origin measures the branch against where it is pushed, not where it is fetched", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Split origin" },
		CTX,
	)) as Workspace;
	writeFileSync(join(workspace.worktreePath, "ship.txt"), "ship\n");
	git(workspace.worktreePath, "add", "-A");
	git(workspace.worktreePath, "commit", "-m", "ship");
	const fetchRepo = join(dataDir, "fetch.git");
	const pushRepo = join(dataDir, "push.git");
	for (const bare of [fetchRepo, pushRepo]) {
		mkdirSync(bare);
		git(bare, "init", "--bare");
	}
	git(repo, "remote", "add", "origin", fetchRepo);
	git(repo, "remote", "set-url", "--push", "origin", pushRepo);
	git(repo, "push", fetchRepo, "main");
	await handleRequest(
		"workspace.push",
		{ workspaceId: workspace.id, branch: workspace.branch },
		CTX,
	);

	const other = join(dataDir, "other");
	git(dataDir, "clone", fetchRepo, other);
	git(other, "config", "user.email", "t@thinkrail.test");
	git(other, "config", "user.name", "test");
	git(other, "switch", "-c", workspace.branch);
	writeFileSync(join(other, "unrelated.txt"), "unrelated\n");
	git(other, "add", "-A");
	git(other, "commit", "-m", "unrelated on the fetch side");
	git(other, "push", "origin", workspace.branch);
	git(workspace.worktreePath, "fetch", "origin");
	git(other, "push", "origin", "--delete", workspace.branch);

	expect(
		await handleRequest("workspace.branchStatus", { workspaceId: workspace.id }, CTX),
	).toMatchObject({ published: true, pushesElsewhere: true, ahead: 0, behind: 0 });

	const pushed = join(dataDir, "pushed");
	git(dataDir, "clone", "--branch", workspace.branch, pushRepo, pushed);
	git(pushed, "config", "user.email", "t@thinkrail.test");
	git(pushed, "config", "user.name", "test");
	writeFileSync(join(pushed, "later.txt"), "later\n");
	git(pushed, "add", "-A");
	git(pushed, "commit", "-m", "later on the push side");
	git(pushed, "push", "origin", workspace.branch);

	git(workspace.worktreePath, "fetch", "--prune", "origin");

	expect(
		await handleRequest(
			"workspace.branchStatus",
			{ workspaceId: workspace.id, allowCached: true },
			CTX,
		),
	).toMatchObject({ published: true, ahead: 0, behind: 1 });
});

test("a split origin whose push repository can't be read reports publication as unknown", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Unreachable push" },
		CTX,
	)) as Workspace;
	const fetchRepo = join(dataDir, "fetch-only.git");
	mkdirSync(fetchRepo);
	git(fetchRepo, "init", "--bare");
	git(repo, "remote", "add", "origin", fetchRepo);
	git(workspace.worktreePath, "push", fetchRepo, `HEAD:refs/heads/${workspace.branch}`);
	git(workspace.worktreePath, "fetch", "origin");
	git(repo, "remote", "set-url", "--push", "origin", join(dataDir, "missing.git"));

	const status = await handleRequest("workspace.branchStatus", { workspaceId: workspace.id }, CTX);
	expect(status).toMatchObject({ hasOrigin: true, pushesElsewhere: true, published: null });
	expect(status).not.toHaveProperty("ahead");
});

test("a pre-v87 client's source-less PR preview keeps the session's plan body", async () => {
	const workspace = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Legacy preview" },
		CTX,
	)) as Workspace;
	writeFileSync(join(workspace.worktreePath, "ship.txt"), "ship\n");
	git(workspace.worktreePath, "add", "-A");
	git(workspace.worktreePath, "commit", "-m", "ship it");
	const params = { workspaceId: workspace.id, sessionId: "legacy-session" };

	const legacy = (await handleRequest("pr.preview", params, {
		...CTX,
		protocolVersion: BRANCH_STATUS_PROTOCOL_VERSION - 1,
	})) as { body: string };
	expect(legacy.body).toContain("## Committed outside the plan");
	const current = (await handleRequest("pr.preview", params, CTX)) as {
		body: string;
		source: string;
	};
	expect(current).toMatchObject({ source: "commits", body: "- ship it" });
});

test("request diagnostics expose only registered method names", async () => {
	expect(requestMethodDiagnostic("workspace.list")).toBe("workspace.list");
	expect(requestMethodDiagnostic("host.update")).toBe("host.update");
	expect(requestMethodDiagnostic("secret prompt value")).toBe("unknown method");
	expect(requestMethodDiagnostic("toString")).toBe("unknown method");
	await expect(handleRequest("toString", undefined, CTX)).rejects.toThrow("Unknown method");
});

test("host.update invokes only the context-injected parameterless operation", async () => {
	let runs = 0;
	expect(
		await handleRequest(
			"host.update",
			{ command: "private-command", version: "99.0.0" },
			{ clientKey: "test-client", runHostUpdate: () => runs++ },
		),
	).toEqual({ ok: true });
	expect(runs).toBe(1);
	await expect(handleRequest("host.update", {}, CTX)).rejects.toThrow(
		"Host update is unavailable.",
	);
});

test("retired session activity returns the empty compatibility snapshot", async () => {
	expect(await handleRequest("session.activityList", {}, CTX)).toEqual([]);
});

test("the retired ask answer method and respondToTool both refuse an unknown session the same way", async () => {
	await expect(
		handleRequest(
			"session.answerQuestion",
			{ sessionId: "nope", toolCallId: "tc", result: {} },
			CTX,
		),
	).rejects.toThrow("Unknown session: nope");
	await expect(
		handleRequest(
			"session.respondToTool",
			{ sessionId: "nope", toolCallId: "tc", response: {} },
			CTX,
		),
	).rejects.toThrow("Unknown session: nope");
});

test("template reads resolve a project's current checkout and reject ambiguous locations", async () => {
	const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = join(dataDir, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const globalDir = join(agentDir, "prompts");
		const projectDir = join(repo, ".pi", "prompts");
		mkdirSync(globalDir, { recursive: true });
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(join(globalDir, "kickoff.md"), "global body");
		writeFileSync(join(projectDir, "kickoff.md"), "project body");

		const listed = (await handleRequest("template.list", { projectId: "p1" }, CTX)) as {
			templates: TemplateInfo[];
		};
		expect(listed.templates).toContainEqual(
			expect.objectContaining({ name: "kickoff", scope: "project" }),
		);

		const template = (await handleRequest(
			"template.get",
			{ projectId: "p1", name: "kickoff" },
			CTX,
		)) as Template;
		expect(template).toMatchObject({ scope: "project", content: "project body" });

		await expect(
			handleRequest("template.list", { workspaceId: "unused", projectId: "p1" }, CTX),
		).rejects.toThrow("either workspaceId or projectId");
	} finally {
		if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
	}
});

test("skill and template previews read the selected base branch instead of the checkout", async () => {
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([
			{
				id: "p1",
				name: "repo",
				path: repo,
				slug: "repo",
				lastOpened: 1,
				trusted: true,
				piResourceTrust: "granted",
			},
		]),
	);
	git(repo, "switch", "-c", "next");
	mkdirSync(join(repo, ".agents", "skills", "upgrade"), { recursive: true });
	writeFileSync(
		join(repo, ".agents", "skills", "upgrade", "SKILL.md"),
		"---\nname: upgrade\ndescription: Upgrade a core dependency.\n---\nBody\n",
	);
	mkdirSync(join(repo, ".pi", "prompts"), { recursive: true });
	writeFileSync(join(repo, ".pi", "prompts", "kickoff.md"), "branch body");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "resources");
	git(repo, "switch", "main");

	const names = (commands: unknown) => (commands as SlashCommandInfo[]).map((c) => c.name);
	expect(names(await handleRequest("skill.list", { projectId: "p1" }, CTX))).not.toContain(
		"skill:upgrade",
	);
	expect(
		names(await handleRequest("skill.list", { projectId: "p1", baseRef: "next" }, CTX)),
	).toContain("skill:upgrade");
	const listed = (await handleRequest(
		"template.list",
		{ projectId: "p1", baseRef: "next" },
		CTX,
	)) as { templates: TemplateInfo[] };
	expect(listed.templates).toContainEqual(
		expect.objectContaining({ name: "kickoff", scope: "project" }),
	);
	const template = (await handleRequest(
		"template.get",
		{ projectId: "p1", baseRef: "next", name: "kickoff" },
		CTX,
	)) as Template;
	expect(template.content).toBe("branch body");
	expect(
		names(await handleRequest("skill.list", { projectId: "p1", baseRef: "gone" }, CTX)),
	).not.toContain("skill:upgrade");
});

test("a background create hands the finished workspace a terminal and the held chat", async () => {
	const cleanup = await setupDefaultModelRuntime();
	setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd, { id: "kickoff-chat" }));
	const removed: WorkspaceCreationRemoved[] = [];
	setWorkspaceCreationPublisher((event) => {
		if (event.kind === "removed") removed.push(event.removed);
	});
	setWorkspaceCreationHandoff(workspaceCreationHandoff);
	try {
		const models = (await handleRequest("model.list", {}, CTX)) as WireModel[];
		const selected = models.find((model) => model.provider === "handler");
		if (!selected) throw new Error("handler test model was not available");
		handlerFaux?.setResponses([
			async () => {
				await Bun.sleep(4_000);
				return fauxAssistantMessage("done");
			},
		]);
		const started = Date.now();
		const creation = (await handleRequest(
			"workspace.startCreate",
			{ projectId: "p1", kickoff: { text: "Start here", model: selected } },
			CTX,
		)) as WorkspaceCreation;
		expect(creation).toMatchObject({ state: "running", kickoff: { text: "Start here" } });
		const workspace = await awaitWorkspaceCreation(creation.id);
		expect(Date.now() - started).toBeLessThan(3_000);

		expect(workspace.initialTerminalPending).toBeUndefined();
		expect(removed).toHaveLength(1);
		expect(removed[0]).toMatchObject({ id: creation.id, workspace: { id: creation.id } });
		expect(removed[0]?.sessionId).toEqual(expect.any(String));
		expect(await handleRequest("workspace.listCreations", {}, CTX)).toEqual([]);
	} finally {
		setWorkspaceCreationHandoff(null);
		setWorkspaceCreationPublisher(null);
		disposeAllSessions();
		configurePiRuntime(null);
		setSessionManagerFactory((cwd) => SessionManager.create(cwd));
		cleanup();
	}
});

test("model.default and new session creation share the AppConfig default resolution", async () => {
	const cleanup = await setupDefaultModelRuntime();
	setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd, { id: "default-resolution" }));
	try {
		const models = (await handleRequest("model.list", {}, CTX)) as WireModel[];
		const selected = models.find((model) => model.provider === "handler");
		if (!selected) throw new Error("handler test model was not available");
		await handleRequest(
			"settings.update",
			{ config: { defaultModel: selected, defaultEffort: "high" } },
			CTX,
		);
		const resolved = (await handleRequest("model.default", {}, CTX)) as {
			model: WireModel | null;
			thinkingLevel: string;
		};
		expect(resolved).toEqual({ model: selected, thinkingLevel: "off" });

		const workspace = (await handleRequest(
			"workspace.create",
			{ projectId: "p1" },
			CTX,
		)) as Workspace;
		const created = (await handleRequest(
			"session.create",
			{ workspaceId: workspace.id },
			CTX,
		)) as CreateSessionResult;
		expect(created).toMatchObject({ model: selected, thinkingLevel: "off" });
	} finally {
		disposeAllSessions();
		configurePiRuntime(null);
		setSessionManagerFactory((cwd) => SessionManager.create(cwd));
		cleanup();
	}
});

test("settings.update merges extension settings per key and rejects a malformed value", async () => {
	await handleRequest(
		"settings.update",
		{ config: { extensionSettings: { "ask-user-question": { richPreviews: false } } } },
		CTX,
	);
	const config = (await handleRequest(
		"settings.update",
		{ config: { extensionSettings: { "ask-user-question": { other: true } } } },
		CTX,
	)) as AppConfig;
	expect(config.extensionSettings["ask-user-question"]).toEqual({
		richPreviews: false,
		other: true,
	});
	await expect(
		handleRequest(
			"settings.update",
			{ config: { extensionSettings: { "ask-user-question": { richPreviews: "no" } } } } as never,
			CTX,
		),
	).rejects.toThrow("extensionSettings must map extension names to boolean settings");
});

test("settings.update keeps the terminal size through an older client's font saves", async () => {
	const current = { ...CTX, protocolVersion: TERMINAL_FONT_SIZE_PROTOCOL_VERSION };
	const older = { ...CTX, protocolVersion: TERMINAL_FONT_SIZE_PROTOCOL_VERSION - 1 };
	await handleRequest("settings.update", { config: { terminalFontSize: 18 } }, current);
	const config = (await handleRequest(
		"settings.update",
		{ config: { codeFontSize: 16, codeLigatures: true } },
		older,
	)) as AppConfig;
	expect(config).toMatchObject({ codeFontSize: 16, terminalFontSize: 18, codeLigatures: true });
	await expect(
		handleRequest("settings.update", { config: { terminalFontSize: 30 } }, current),
	).rejects.toThrow("terminalFontSize must be a whole number from 10 to 24, or null");
	const cleared = (await handleRequest(
		"settings.update",
		{ config: { terminalFontSize: null } },
		current,
	)) as AppConfig;
	expect(cleared).toMatchObject({ codeFontSize: 16, terminalFontSize: null });
});

test("extension.list reflects disabledExtensions written through settings.update", async () => {
	expect(await handleRequest("extension.list", {}, CTX)).toEqual([
		{
			name: "visualize",
			title: "Visualize",
			description: expect.any(String),
			enabled: true,
			tools: ["visualize"],
			hasParentExtensions: true,
			hasChildExtensions: false,
			kind: "builtin",
		},
		{
			name: "ask-user-question",
			title: "Ask user question",
			description: expect.any(String),
			enabled: true,
			tools: ["ask_user_question"],
			hasParentExtensions: true,
			hasChildExtensions: false,
			settings: [{ key: "richPreviews", default: true }],
			kind: "builtin",
		},
		{
			name: "web-access",
			title: "Web access",
			description: expect.any(String),
			enabled: true,
			tools: ["web_search", "source_check", "fetch_content", "get_search_content", "web_enable"],
			hasParentExtensions: true,
			hasChildExtensions: true,
			kind: "builtin",
		},
		{
			name: "next-steps",
			title: "Next-step suggestions",
			description: expect.any(String),
			enabled: true,
			tools: ["suggest_next_steps"],
			hasParentExtensions: true,
			hasChildExtensions: false,
			kind: "builtin",
		},
		{
			name: "outputs",
			title: "Outputs",
			description: expect.any(String),
			enabled: true,
			tools: ["present_files"],
			publishes: true,
			hasParentExtensions: true,
			hasChildExtensions: false,
			kind: "builtin",
		},
		{
			name: "session-insights",
			title: "Insights",
			description: expect.any(String),
			enabled: true,
			tools: [],
			hasParentExtensions: false,
			hasChildExtensions: false,
			apiVersion: serverExtensions().find((entry) => entry.extension.name === "session-insights")
				?.extension.apiVersion,
			history: true,
			kind: "builtin",
		},
	]);
	await handleRequest(
		"settings.update",
		{ config: { disabledExtensions: ["visualize", "web-access", "retired"] } },
		CTX,
	);
	expect(await handleRequest("extension.list", {}, CTX)).toMatchObject([
		{ name: "visualize", enabled: false },
		{ name: "ask-user-question", enabled: true },
		{ name: "web-access", enabled: false },
		{ name: "next-steps", enabled: true },
		{ name: "outputs", enabled: true },
		{ name: "session-insights", enabled: true },
	]);
	await handleRequest("settings.update", { config: { disabledExtensions: [] } }, CTX);
	expect(await handleRequest("extension.list", {}, CTX)).toMatchObject([
		{ name: "visualize", enabled: true },
		{ name: "ask-user-question", enabled: true },
		{ name: "web-access", enabled: true },
		{ name: "next-steps", enabled: true },
		{ name: "outputs", enabled: true },
		{ name: "session-insights", enabled: true },
	]);
});

test("extension.query refuses unknown queries and a switched-off extension with their codes", async () => {
	await expect(
		handleRequest("extension.query", { extension: "retired", method: "rows" }, CTX),
	).rejects.toMatchObject({ code: "UNKNOWN_EXTENSION_QUERY" });
	await expect(
		handleRequest("extension.query", { extension: "visualize", method: "rows" }, CTX),
	).rejects.toMatchObject({ code: "UNKNOWN_EXTENSION_QUERY" });
	await expect(
		handleRequest("extension.query", { method: "rows" } as never, CTX),
	).rejects.toMatchObject({ code: "UNKNOWN_EXTENSION_QUERY" });
	await handleRequest("settings.update", { config: { disabledExtensions: ["visualize"] } }, CTX);
	await expect(
		handleRequest("extension.query", { extension: "visualize", method: "rows" }, CTX),
	).rejects.toMatchObject({ code: "EXTENSION_DISABLED" });
	await handleRequest("settings.update", { config: { disabledExtensions: [] } }, CTX);
	await expect(
		handleRequest("extension.query", { extension: "visualize", method: "rows" }, CTX),
	).rejects.toMatchObject({ code: "UNKNOWN_EXTENSION_QUERY" });
});

test("extension.query answers session insights' sessions.list over the host's sessions, and refuses it while off", async () => {
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{ id: "w1", projectId: "p1", name: "Default", worktreePath: repo, createdAt: 1 },
		]),
	);
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(dataDir, "pi");
	const at = Date.parse("2026-11-01T10:00:00.000Z");
	const fixture = writeFixtureSession(defaultSessionDirFor(agentDir, repo), {
		cwd: repo,
		name: "Insights fixture",
		messages: [
			{ role: "user", text: "List the sessions", timestamp: at },
			{ role: "assistant", text: "Done.", timestamp: at + 60_000 },
		],
	});
	const request = {
		extension: "session-insights",
		method: "sessions.list",
		params: { scope: { kind: "project", projectId: "p1" } },
	};
	type ListAnswer = {
		apiVersion: number;
		state: { phase: string };
		projects: unknown[];
		rows: {
			sessionId: string;
			workspaceId: string | null;
			workspaceState: string;
			title: string | null;
			live: boolean;
		}[];
	};
	let answer: ListAnswer | undefined;
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		answer = (await handleRequest("extension.query", request, CTX)) as ListAnswer;
		if (answer.state.phase === "ready" && answer.rows.length > 0) break;
		await Bun.sleep(100);
	}
	expect(answer?.apiVersion).toBe(
		serverExtensions().find((entry) => entry.extension.name === "session-insights")?.extension
			.apiVersion ?? -1,
	);
	expect(answer?.projects).toEqual([{ id: "p1", name: "repo", kind: "repository" }]);
	expect(answer?.rows).toMatchObject([
		{
			sessionId: fixture.id,
			workspaceId: "w1",
			workspaceState: "open",
			title: "Insights fixture",
			live: false,
		},
	]);
	await expect(
		handleRequest("extension.query", { ...request, params: { scope: { kind: "nope" } } }, CTX),
	).rejects.toThrow("Invalid sessions.list params");
	await handleRequest(
		"settings.update",
		{ config: { disabledExtensions: ["session-insights"] } },
		CTX,
	);
	await expect(handleRequest("extension.query", request, CTX)).rejects.toMatchObject({
		code: "EXTENSION_DISABLED",
	});
	releaseDisabledExtensionQueries();
	await handleRequest("settings.update", { config: { disabledExtensions: [] } }, CTX);
	let rebuilt: ListAnswer | undefined;
	while (Date.now() < deadline + 10_000) {
		rebuilt = (await handleRequest("extension.query", request, CTX)) as ListAnswer;
		if (rebuilt.state.phase === "ready" && rebuilt.rows.length > 0) break;
		await Bun.sleep(100);
	}
	expect(rebuilt?.rows.map((row) => row.sessionId)).toEqual([fixture.id]);
});

test("disabled JetBrains quota returns hidden through its handler", async () => {
	await handleRequest("settings.update", { config: { jbcentralQuotaEnabled: false } }, CTX);
	expect(await handleRequest("provider.jbcentralQuota", { force: true }, CTX)).toEqual({
		state: "hidden",
	});
});

test("feedback.respond persists a popup action through the handler", async () => {
	setFeedbackPublisher(() => true);
	for (let count = 0; count < 10; count += 1) recordAcceptedMessage(CTX.clientKey);

	expect(await handleRequest("feedback.respond", { action: "postpone" }, CTX)).toEqual({
		ok: true,
	});
	expect(JSON.parse(readFileSync(join(dataDir, "feedback.json"), "utf8"))).toEqual({
		acceptedMessages: 10,
		nextInvitationAt: 20,
		dismissed: false,
		submittedSurveyId: null,
		submittedIteration: null,
		lastInvitedAt: null,
		githubStarAsked: false,
	});
});

const SURVEY_SUBMISSION_ID = "00000000-0000-4000-8000-000000000001";

const remoteSurvey: { iteration: number | null; status: number } = { iteration: 0, status: 200 };

function launchSurvey(iteration = 0): void {
	remoteSurvey.iteration = iteration;
	remoteSurvey.status = 200;
	configureSurveySource({
		apiKey: "phc_test",
		fetchImpl: (() => {
			if (remoteSurvey.status !== 200) {
				return Promise.resolve(new Response("down", { status: remoteSurvey.status }));
			}
			const surveys =
				remoteSurvey.iteration === null
					? []
					: [
							{
								id: "survey-1",
								name: "in-app-feedback",
								start_date: "2026-10-28T00:00:00.000Z",
								current_iteration: remoteSurvey.iteration,
								questions: [{ id: "q1", type: "open", question: "How is it?" }],
							},
						];
			return Promise.resolve(new Response(JSON.stringify({ surveys }), { status: 200 }));
		}) as unknown as typeof fetch,
	});
}

function bootSurveyAnalytics(sent: string[], overrides: { mute?: boolean } = {}): void {
	initializeAnalytics({
		posthogApiKey: "phc_test",
		appVersion: "0.0.0-dev",
		channel: "dev",
		build: "source",
		additionalEnabled: false,
		env: {},
		...overrides,
		fetchImpl: ((_url: string, init?: RequestInit) => {
			if (typeof init?.body === "string") sent.push(init.body);
			return Promise.resolve(new Response("{}", { status: 200 }));
		}) as unknown as typeof fetch,
	});
}

function submitSurvey(overrides: Record<string, unknown> = {}) {
	return handleRequest(
		"feedback.survey.submit",
		{
			submissionId: SURVEY_SUBMISSION_ID,
			surveyId: "survey-1",
			iteration: 0,
			answers: { q1: "Good" },
			...overrides,
		},
		CTX,
	);
}

function storedFeedback(): Record<string, unknown> {
	return JSON.parse(readFileSync(join(dataDir, "feedback.json"), "utf8")) as Record<
		string,
		unknown
	>;
}

test("feedback.survey stays hidden until a launched survey exists and a sent answer hides it", async () => {
	expect(await handleRequest("feedback.survey", {}, CTX)).toEqual({ survey: null });
	await expect(submitSurvey()).rejects.toMatchObject({ code: "SURVEY_UNAVAILABLE" });

	const sent: string[] = [];
	bootSurveyAnalytics(sent, { mute: true });
	launchSurvey();
	expect(await handleRequest("feedback.survey", {}, CTX)).toMatchObject({
		survey: { id: "survey-1", iteration: 0 },
	});
	expect(await submitSurvey()).toEqual({ ok: true });
	expect(await handleRequest("feedback.survey", {}, CTX)).toEqual({ survey: null });
	expect(storedFeedback()).toMatchObject({ submittedSurveyId: "survey-1", submittedIteration: 0 });
	await shutdownAnalytics();
	expect(sent.some((body) => body.includes('"survey sent"') && body.includes('"Good"'))).toBe(true);
});

test("feedback.survey.submit refuses a different survey version without completing either", async () => {
	const sent: string[] = [];
	bootSurveyAnalytics(sent);
	launchSurvey(1);
	await expect(submitSurvey({ iteration: 0 })).rejects.toMatchObject({ code: "SURVEY_CHANGED" });
	await expect(submitSurvey({ iteration: 1, surveyId: "survey-0" })).rejects.toMatchObject({
		code: "SURVEY_CHANGED",
	});
	await expect(submitSurvey({ iteration: 1, answers: {} })).rejects.toMatchObject({
		code: "SURVEY_INVALID",
	});
	await expect(submitSurvey({ submissionId: "nope" })).rejects.toMatchObject({
		code: "SURVEY_INVALID",
	});
	expect(await handleRequest("feedback.survey", {}, CTX)).toMatchObject({
		survey: { id: "survey-1", iteration: 1 },
	});
	await shutdownAnalytics();
	expect(sent.some((body) => body.includes('"survey sent"'))).toBe(false);
});

test("feedback.survey.submit re-reads PostHog instead of trusting the displayed copy", async () => {
	const sent: string[] = [];
	bootSurveyAnalytics(sent);
	launchSurvey(0);
	expect(await handleRequest("feedback.survey", {}, CTX)).toMatchObject({
		survey: { iteration: 0 },
	});

	remoteSurvey.iteration = 1;
	await expect(submitSurvey()).rejects.toMatchObject({ code: "SURVEY_CHANGED" });
	remoteSurvey.iteration = null;
	await expect(submitSurvey({ iteration: 1 })).rejects.toMatchObject({
		code: "SURVEY_UNAVAILABLE",
	});
	remoteSurvey.iteration = 0;
	remoteSurvey.status = 503;
	await expect(submitSurvey()).rejects.toMatchObject({ code: "SURVEY_NOT_SENT" });
	await shutdownAnalytics();
	expect(sent.some((body) => body.includes('"survey sent"'))).toBe(false);
	expect(existsSync(join(dataDir, "feedback.json"))).toBe(false);
});

test("a completion that cannot be saved still counts as sent and never sends the answers twice", async () => {
	const sent: string[] = [];
	bootSurveyAnalytics(sent);
	launchSurvey();
	expect(await handleRequest("feedback.survey", {}, CTX)).toMatchObject({
		survey: { id: "survey-1" },
	});
	const blocked = join(dataDir, "blocked");
	writeFileSync(blocked, "not a directory");
	process.env.THINKRAIL_DATA_DIR = blocked;
	try {
		expect(await submitSurvey()).toEqual({ ok: true });
		await expect(submitSurvey()).rejects.toMatchObject({ code: "SURVEY_UNAVAILABLE" });
		expect(await handleRequest("feedback.survey", {}, CTX)).toEqual({ survey: null });
	} finally {
		process.env.THINKRAIL_DATA_DIR = dataDir;
	}
	await shutdownAnalytics();
	expect(sent.filter((body) => body.includes('"survey sent"'))).toHaveLength(1);
});

test("feedback.survey speaks the app language and a vanished translation restarts the survey", async () => {
	const sent: string[] = [];
	bootSurveyAnalytics(sent);
	let translations: Record<string, unknown> = { es: { question: "¿Qué tal?" } };
	configureSurveySource({
		apiKey: "phc_test",
		fetchImpl: (() =>
			Promise.resolve(
				new Response(
					JSON.stringify({
						surveys: [
							{
								id: "survey-1",
								name: "in-app-feedback",
								start_date: "2026-10-28T00:00:00.000Z",
								questions: [{ id: "q1", type: "open", question: "How is it?", translations }],
							},
						],
					}),
				),
			)) as unknown as typeof fetch,
	});
	expect(await handleRequest("feedback.survey", { language: "es-MX" }, CTX)).toMatchObject({
		survey: { language: "es", questions: [{ question: "¿Qué tal?" }] },
	});
	expect(await handleRequest("feedback.survey", {}, CTX)).not.toMatchObject({
		survey: { language: "es" },
	});

	translations = {};
	await expect(submitSurvey({ language: "es" })).rejects.toMatchObject({ code: "SURVEY_CHANGED" });
	translations = { es: { question: "¿Qué tal?" } };
	expect(await submitSurvey({ language: "es" })).toEqual({ ok: true });
	await shutdownAnalytics();
	expect(sent.some((body) => body.includes('"$survey_language":"es"'))).toBe(true);
});

test("feedback.survey.submit does not complete a survey whose answers were not sent", async () => {
	launchSurvey();
	await expect(submitSurvey()).rejects.toMatchObject({ code: "SURVEY_NOT_SENT" });
	expect(await handleRequest("feedback.survey", {}, CTX)).toMatchObject({
		survey: { id: "survey-1" },
	});
});

test("feedback.respond rejects an action outside the wire union", async () => {
	for (const action of ["later", "book"]) {
		await expect(handleRequest("feedback.respond", { action }, CTX)).rejects.toThrow(
			"Invalid invitation response",
		);
	}
});

test("project.setTrust grants pi-level resource trust only when the request asks for resources", async () => {
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([
			{
				id: "p1",
				name: "repo",
				path: repo,
				slug: "repo",
				lastOpened: 1,
				piResourceTrust: "untrusted",
			},
		]),
	);
	const setTrust = async (params: { trusted: boolean; resources?: boolean }) =>
		(await handleRequest("project.setTrust", { id: "p1", ...params }, CTX)) as Project;

	expect(await setTrust({ trusted: true })).toMatchObject({
		trusted: true,
		piResourceTrust: "untrusted",
	});
	expect(await setTrust({ trusted: true, resources: true })).toMatchObject({
		trusted: true,
		piResourceTrust: "granted",
	});
	expect(await setTrust({ trusted: false })).toMatchObject({
		trusted: false,
		piResourceTrust: "untrusted",
	});
});

test("check commands are seeded from package.json once resources are trusted, then edited by the user", async () => {
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([
			{
				id: "p1",
				name: "repo",
				path: repo,
				slug: "repo",
				lastOpened: 1,
				piResourceTrust: "untrusted",
			},
		]),
	);
	writeFileSync(
		join(repo, "package.json"),
		JSON.stringify({
			scripts: { test: "bun test", build: "tsc", lint: "biome check", check: "x" },
		}),
	);
	writeFileSync(join(repo, "bun.lock"), "");
	const setChecks = async (commands: string[] | null) =>
		(await handleRequest("project.setCheckCommands", { id: "p1", commands }, CTX)) as Project;
	const setTrust = async (params: { trusted: boolean; resources?: boolean }) =>
		(await handleRequest("project.setTrust", { id: "p1", ...params }, CTX)) as Project;

	expect((await setTrust({ trusted: true })).checkCommands).toBeUndefined();
	expect((await setChecks(null)).checkCommands).toBeUndefined();
	expect((await setTrust({ trusted: true, resources: true })).checkCommands).toEqual([
		"bun run test",
		"bun run lint",
		"bun run check",
	]);
	expect((await setChecks([" bun run test ", "", "bun run test -- --bail"])).checkCommands).toEqual(
		["bun run test", "bun run test -- --bail"],
	);
	expect((await setTrust({ trusted: true, resources: true })).checkCommands).toEqual([
		"bun run test",
		"bun run test -- --bail",
	]);
	expect((await setChecks(null)).checkCommands).toEqual([
		"bun run test",
		"bun run lint",
		"bun run check",
	]);
	expect((await setChecks([])).checkCommands).toEqual([]);
	await expect(setChecks(["a\nb"])).rejects.toThrow("Check commands must be");
	await expect(
		handleRequest("project.setCheckCommands", { id: "nope", commands: [] }, CTX),
	).rejects.toThrow();
});

test("project.setTrust acknowledges the present aliases only when it grants alias trust", async () => {
	const writeAlias = (name: string) => {
		const directory = join(repo, ".claude", "skills", name);
		mkdirSync(directory, { recursive: true });
		writeFileSync(
			join(directory, "SKILL.md"),
			`---\nname: ${name}\ndescription: ${name} alias\n---\n\n# ${name}\n`,
		);
	};
	const setTrust = async (params: { trusted: boolean; resources?: boolean }) =>
		(await handleRequest("project.setTrust", { id: "p1", ...params }, CTX)) as Project;
	writeAlias("first-alias");
	expect((await setTrust({ trusted: true })).acknowledgedSkills).toEqual(["first-alias"]);

	writeAlias("late-alias");
	expect(await setTrust({ trusted: true, resources: true })).toMatchObject({
		piResourceTrust: "granted",
		acknowledgedSkills: ["first-alias"],
	});

	await setTrust({ trusted: false });
	expect((await setTrust({ trusted: true })).acknowledgedSkills?.sort()).toEqual([
		"first-alias",
		"late-alias",
	]);
});

test("workspace.rename locks the display name without changing Git or the worktree path", async () => {
	const created = (await handleRequest("workspace.create", { projectId: "p1" }, CTX)) as Workspace;

	const renamed = (await handleRequest(
		"workspace.rename",
		{ id: created.id, name: "Manual Workspace Name" },
		CTX,
	)) as Workspace;

	expect(renamed).toMatchObject({
		id: created.id,
		name: "Manual Workspace Name",
		branch: created.branch,
		renamed: true,
		worktreePath: created.worktreePath,
	});
	expect(gitText(created.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe(created.branch);
	const listed = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
	expect(listed.find((workspace) => workspace.id === created.id)).toMatchObject(renamed);
});

test("session.rename persists a bounded title into a closed Pi transcript", async () => {
	const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = join(dataDir, "rename-agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
		const workspace = rows[0];
		if (!workspace) throw new Error("expected a workspace");
		const fixture = writeFixtureSession(defaultSessionDirFor(agentDir, workspace.worktreePath), {
			cwd: workspace.worktreePath,
			name: "Before rename",
			messages: [{ role: "user", text: "hello", timestamp: Date.now() }],
		});

		expect(
			await handleRequest(
				"session.rename",
				{ workspaceId: workspace.id, sessionId: fixture.id, title: "  After\r\nrename  " },
				CTX,
			),
		).toEqual({ ok: true });
		expect(SessionManager.open(fixture.path).getSessionName()).toBe("After rename");
		await expect(
			handleRequest(
				"session.rename",
				{ workspaceId: workspace.id, sessionId: fixture.id, title: " \n " },
				CTX,
			),
		).rejects.toThrow("Invalid session title");
		await expect(
			handleRequest(
				"session.rename",
				{ workspaceId: workspace.id, sessionId: fixture.id, title: "x".repeat(81) },
				CTX,
			),
		).rejects.toThrow("Invalid session title");
	} finally {
		if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
	}
});

test("workspace.setSubagentsOverride persists on/off and null restores the global default", async () => {
	const created = (await handleRequest("workspace.create", { projectId: "p1" }, CTX)) as Workspace;

	const enabled = (await handleRequest(
		"workspace.setSubagentsOverride",
		{ id: created.id, override: "on" },
		CTX,
	)) as Workspace;
	expect(enabled.subagentsOverride).toBe("on");

	const disabled = (await handleRequest(
		"workspace.setSubagentsOverride",
		{ id: created.id, override: "off" },
		CTX,
	)) as Workspace;
	expect(disabled.subagentsOverride).toBe("off");

	const inherited = (await handleRequest(
		"workspace.setSubagentsOverride",
		{ id: created.id, override: null },
		CTX,
	)) as Workspace;
	expect(inherited.subagentsOverride).toBeUndefined();
});

test("workspace.setSubagentMaxConcurrent persists a limit and null restores the global one", async () => {
	const created = (await handleRequest("workspace.create", { projectId: "p1" }, CTX)) as Workspace;
	const limited = (await handleRequest(
		"workspace.setSubagentMaxConcurrent",
		{ id: created.id, value: 2 },
		CTX,
	)) as Workspace;
	expect(limited.subagentMaxConcurrentOverride).toBe(2);
	const inherited = (await handleRequest(
		"workspace.setSubagentMaxConcurrent",
		{ id: created.id, value: null },
		CTX,
	)) as Workspace;
	expect(inherited.subagentMaxConcurrentOverride).toBeUndefined();
	await expect(
		handleRequest("workspace.setSubagentMaxConcurrent", { id: created.id, value: 0 }, CTX),
	).rejects.toThrow("Subagent limit must be a whole number from 1 to 16");
});

test("workspace.setSubagentCeiling merges a patch, null clears a field, and invalid values reject", async () => {
	const created = (await handleRequest("workspace.create", { projectId: "p1" }, CTX)) as Workspace;
	const raised = (await handleRequest(
		"workspace.setSubagentCeiling",
		{ id: created.id, patch: { access: "read-only", maxDepth: 4 } },
		CTX,
	)) as Workspace;
	expect(raised.subagentCeilingOverride).toEqual({ access: "read-only", maxDepth: 4 });
	const merged = (await handleRequest(
		"workspace.setSubagentCeiling",
		{ id: created.id, patch: { access: null, treeTurns: false } },
		CTX,
	)) as Workspace;
	expect(merged.subagentCeilingOverride).toEqual({ maxDepth: 4, treeTurns: false });
	const cleared = (await handleRequest(
		"workspace.setSubagentCeiling",
		{ id: created.id, patch: { maxDepth: null, treeTurns: null } },
		CTX,
	)) as Workspace;
	expect(cleared.subagentCeilingOverride).toBeUndefined();
	await expect(
		handleRequest(
			"workspace.setSubagentCeiling",
			{ id: created.id, patch: { access: "sandbox" } },
			CTX,
		),
	).rejects.toThrow("Invalid subagent ceiling value for access");
	await expect(
		handleRequest("workspace.setSubagentCeiling", { id: created.id, patch: { depth: 2 } }, CTX),
	).rejects.toThrow("Unknown subagent ceiling field: depth");
});

test("workspace.watchReady waits for startup once, then reports an already-ready watcher", async () => {
	const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
	const workspace = rows[0];
	if (!workspace) throw new Error("expected a workspace");

	const first = (await handleRequest(
		"workspace.watchReady",
		{ workspaceId: workspace.id },
		CTX,
	)) as WorkspaceWatchReadyResult;
	expect(first).toEqual({ startupNudge: true });
	const second = (await handleRequest(
		"workspace.watchReady",
		{ workspaceId: workspace.id },
		CTX,
	)) as WorkspaceWatchReadyResult;
	expect(second).toEqual({ startupNudge: false });
});

test("todo.requestFix on a chat that isn't on disk rolls the record back and never marks findings sent", async () => {
	const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
	const workspace = rows[0];
	if (!workspace) throw new Error("expected a workspace");
	const sessionId = "sess-fix";
	const todo = new TodoStore(workspace.worktreePath, sessionId).add({
		title: "t",
		artifacts: [{ kind: "commit", sha: "sha1", label: "a" }],
	});
	const finding = await addComment({
		workspaceId: workspace.id,
		kind: "inline",
		author: "agent",
		anchor: {
			path: "README.md",
			side: "worktree",
			contentHash: "",
			selectors: [{ kind: "lineRange", startLine: 1, endLine: 1 }],
		},
		body: "finding",
		origin: { todoId: todo.id, sessionId, reviewedSha: "sha1" },
	});

	await expect(
		handleRequest(
			"todo.requestFix",
			{ workspaceId: workspace.id, sessionId, id: todo.id, feedback: "please fix" },
			CTX,
		),
	).rejects.toThrow("no longer on disk");

	expect(todoReviewRecord({ workspaceId: workspace.id, sessionId, id: todo.id })).toBeUndefined();
	const after = (await getReviewSnapshot(workspace.id)).comments.find((c) => c.id === finding.id);
	expect(after?.status).toBe("draft");
	expect(after?.sessionId).toBeUndefined();
});

test.each([
	"accepted",
	"rejected",
	"rejected after Interrupt",
	"remove",
	"stop",
	"clear",
	"dispose",
])(
	"a review send that names its chat lands every file's drafts there as one package: %s",
	async (scenario) => {
		const cleanup = await setupDefaultModelRuntime(scenario === "accepted");
		const events: { event: string }[] = [];
		initializeAnalytics({
			posthogApiKey: "phc_test",
			additionalEnabled: true,
			env: {},
			fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
				events.push(...JSON.parse(String(init?.body)).batch);
				return new Response("{}", { status: 200 });
			}) as typeof fetch,
		});
		handlerFaux?.setResponses([fauxAssistantMessage("accepted")]);
		let sessions = 0;
		setSessionManagerFactory((cwd) => {
			sessions += 1;
			return SessionManager.inMemory(cwd, { id: `review-send-${sessions}` });
		});
		try {
			const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
			const workspace = rows[0];
			if (!workspace) throw new Error("expected a workspace");
			writeFileSync(join(repo, "NOTES.md"), "notes\n");
			const chat = (await handleRequest(
				"session.create",
				{ workspaceId: workspace.id },
				CTX,
			)) as CreateSessionResult;
			const draft = (path: string) =>
				addComment({
					workspaceId: workspace.id,
					kind: "inline",
					anchor: {
						path,
						side: "worktree",
						contentHash: "",
						selectors: [{ kind: "lineRange", startLine: 1, endLine: 1 }],
					},
					body: `about ${path}`,
				});
			const ids = [(await draft("README.md")).id, (await draft("NOTES.md")).id];
			const staged = scenario !== "accepted" && scenario !== "rejected";
			if (staged) await handleRequest("session.abort", { sessionId: chat.sessionId }, CTX);

			const sent = (await handleRequest(
				"review.sendBatch",
				{ workspaceId: workspace.id, sessionId: chat.sessionId },
				CTX,
			)) as { sessions: { sessionId: string }[] };

			expect(sent.sessions.map((session) => session.sessionId)).toEqual([chat.sessionId]);
			if (scenario !== "accepted") {
				if (staged) expect(getSessionState(chat.sessionId).queuedCount).toBe(1);
				const sessionId = chat.sessionId;
				const empty = { steering: [], followUp: [] };
				if (scenario === "remove")
					expect(
						await handleRequest(
							"session.removeQueued",
							{ sessionId, kind: "followUp", index: 0 },
							CTX,
						),
					).toMatchObject({ removed: null });
				if (scenario === "stop")
					expect(
						await handleRequest("session.abort", { sessionId, restoreQueue: true }, CTX),
					).toMatchObject({ restoredQueue: empty });
				if (scenario === "clear")
					expect(await handleRequest("session.clearQueue", { sessionId }, CTX)).toEqual(empty);
				if (scenario === "dispose") await handleRequest("session.dispose", { sessionId }, CTX);
				const deadline = Date.now() + 3500;
				while (
					Date.now() < deadline &&
					(await getReviewSnapshot(workspace.id)).comments.some(
						(c) => ids.includes(c.id) && c.status === "sent",
					)
				)
					await Bun.sleep(10);
				const snapshot = await getReviewSnapshot(workspace.id);
				expect(
					snapshot.comments.filter((c) => ids.includes(c.id)).map((c) => [c.status, c.sessionId]),
				).toEqual([
					["draft", undefined],
					["draft", undefined],
				]);
				expect(Object.values(snapshot.review.fileSessions ?? {})).not.toContain(chat.sessionId);
				if (staged && scenario !== "rejected after Interrupt") {
					await shutdownAnalytics();
					expect(events.filter((event) => event.event === "review_comment_sent")).toHaveLength(0);
					expect(handlerFaux?.state.callCount).toBe(0);
					return;
				}
				expect(getSessionState(chat.sessionId).queuedCount).toBe(0);
				await (await getPiRuntimeGeneration()).runtime.setRuntimeApiKey("handler", "faux");
				const model = ((await handleRequest("model.list", {}, CTX)) as WireModel[]).find(
					(m) => m.provider === "handler",
				);
				if (!model) throw new Error("handler model missing");
				await handleRequest("session.setModel", { sessionId: chat.sessionId, model }, CTX);
				await handleRequest(
					"review.sendBatch",
					{ workspaceId: workspace.id, sessionId: chat.sessionId },
					CTX,
				);
			}
			const end = Date.now() + 1000;
			while (Date.now() < end && !handlerFaux?.state.callCount) await Bun.sleep(5);
			expect(handlerFaux?.state.callCount).toBe(1);
			await shutdownAnalytics();
			expect(events.filter((event) => event.event === "review_comment_sent")).toHaveLength(2);
			const comments = (await getReviewSnapshot(workspace.id)).comments.filter((comment) =>
				ids.includes(comment.id),
			);
			expect(comments.map((comment) => [comment.status, comment.sessionId])).toEqual([
				["sent", chat.sessionId],
				["sent", chat.sessionId],
			]);
		} finally {
			await shutdownAnalytics();
			resetAnalyticsForTests();
			disposeAllSessions();
			configurePiRuntime(null);
			setSessionManagerFactory((cwd) => SessionManager.create(cwd));
			cleanup();
		}
	},
);

test("removeSettled removes a clean quiet workspace and keeps one with new work", async () => {
	const clean = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Clean quiet" },
		CTX,
	)) as Workspace;
	const dirty = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Dirty quiet" },
		CTX,
	)) as Workspace;
	writeFileSync(join(dirty.worktreePath, "draft.txt"), "draft\n");

	expect(
		await handleRequest("workspace.removalCheck", { ids: [clean.id, dirty.id, "gone"] }, CTX),
	).toEqual([
		{ id: clean.id, dirty: 0, unpushed: 0, reviewOpen: false, movable: true },
		{ id: dirty.id, dirty: 1, unpushed: 0, reviewOpen: false, movable: true },
		{ id: "gone", dirty: null, unpushed: null, reviewOpen: null, movable: null },
	]);

	expect(
		await handleRequest(
			"workspace.removeSettled",
			{ id: clean.id, lastActiveAt: (clean.lastActiveAt ?? 0) - 1 },
			CTX,
		),
	).toEqual({ removed: false, reason: "changed" });
	expect(
		await handleRequest(
			"workspace.removeSettled",
			{ id: dirty.id, lastActiveAt: dirty.lastActiveAt },
			CTX,
		),
	).toEqual({ removed: false, reason: "unsafe" });
	expect(
		await handleRequest(
			"workspace.removeSettled",
			{ id: clean.id, lastActiveAt: clean.lastActiveAt },
			CTX,
		),
	).toEqual({ removed: true });

	const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
	expect(rows.map((row) => row.id)).not.toContain(clean.id);
	expect(rows.map((row) => row.id)).toContain(dirty.id);
	const def = rows.find((row) => row.kind === "default");
	if (!def) throw new Error("expected the ensured Default workspace");
	expect(
		await handleRequest("workspace.removeSettled", { id: def.id, lastActiveAt: Date.now() }, CTX),
	).toEqual({ removed: false, reason: "unsafe" });
});

test.each([true, false])(
	"removeSettled keeps a workspace with commits that exist only locally (remote fetched: %s)",
	async (fetched) => {
		const remote = mkdtempSync(join(tmpdir(), "trpi-handlers-remote-"));
		try {
			git(remote, "init", "--bare", "-q");
			git(repo, "remote", "add", "backup", remote);
			if (fetched) {
				git(repo, "push", "-q", "backup", "HEAD:refs/heads/main");
				git(repo, "fetch", "-q", "backup");
			}
			const ws = (await handleRequest(
				"workspace.create",
				{ projectId: "p1", name: "Local commits" },
				CTX,
			)) as Workspace;
			writeFileSync(join(ws.worktreePath, "local.txt"), "local\n");
			git(ws.worktreePath, "add", "-A");
			git(ws.worktreePath, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "local");

			const [check] = (await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)) as {
				unpushed: number | null;
			}[];
			expect(check?.unpushed ?? 0).toBeGreaterThan(0);
			const current = (
				(await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[]
			).find((row) => row.id === ws.id);
			expect(
				await handleRequest(
					"workspace.removeSettled",
					{ id: ws.id, lastActiveAt: current?.lastActiveAt },
					CTX,
				),
			).toEqual({ removed: false, reason: "unsafe" });
			expect(existsSync(ws.worktreePath)).toBe(true);
		} finally {
			rmSync(remote, { recursive: true, force: true });
		}
	},
);

test("removeSettled keeps a branch whose commits only the local base has when the push target lacks it", async () => {
	const fetchRemote = join(dataDir, "fetch.git");
	const pushRemote = join(dataDir, "push.git");
	git(dataDir, "init", "--bare", "-q", fetchRemote);
	git(dataDir, "init", "--bare", "-q", pushRemote);
	git(repo, "remote", "add", "origin", fetchRemote);
	git(repo, "push", "-q", "origin", "main");
	git(repo, "config", "remote.origin.pushurl", pushRemote);
	writeFileSync(join(repo, "unpublished.txt"), "local\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-qm", "unpublished");
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "From local main" },
		CTX,
	)) as Workspace;
	expect(ws.baseBranch).toBe("main");
	expect(gitText(ws.worktreePath, "rev-list", "--count", "HEAD", "--not", "--remotes")).toBe("1");

	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: 0, unpushed: null, reviewOpen: false, movable: true },
	]);
	expect(
		await handleRequest("workspace.removeSettled", { id: ws.id, lastActiveAt: Date.now() }, CTX),
	).toEqual({ removed: false, reason: "unsafe" });
	expect(existsSync(ws.worktreePath)).toBe(true);

	git(ws.worktreePath, "push", "-q", pushRemote, `HEAD:refs/heads/${ws.branch}`);
	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: 0, unpushed: 0, reviewOpen: false, movable: true },
	]);
});

test("removeSettled keeps a worktree with edits hidden by index flags", async () => {
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Hidden edits" },
		CTX,
	)) as Workspace;
	const tracked = gitText(ws.worktreePath, "ls-files").split("\n")[0];
	if (!tracked) throw new Error("fixture repo has no tracked file");
	git(ws.worktreePath, "update-index", "--assume-unchanged", tracked);
	writeFileSync(join(ws.worktreePath, tracked), "hidden edit\n");

	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: null, unpushed: 0, reviewOpen: false, movable: true },
	]);
	expect(
		await handleRequest("workspace.removeSettled", { id: ws.id, lastActiveAt: Date.now() }, CTX),
	).toEqual({ removed: false, reason: "unsafe" });
	expect(existsSync(join(ws.worktreePath, tracked))).toBe(true);
});

test("removeSettled keeps a worktree whose HEAD left its branch", async () => {
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Detached work" },
		CTX,
	)) as Workspace;
	git(ws.worktreePath, "checkout", "-q", "--detach");
	git(
		ws.worktreePath,
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"detached",
	);

	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: 0, unpushed: null, reviewOpen: false, movable: true },
	]);
	expect(
		await handleRequest("workspace.removeSettled", { id: ws.id, lastActiveAt: Date.now() }, CTX),
	).toEqual({ removed: false, reason: "unsafe" });
	expect(existsSync(ws.worktreePath)).toBe(true);
});

test.skipIf(process.platform === "win32").each([
	{
		gh: "signed out",
		script: 'echo "To get started with GitHub CLI, please run:  gh auth login" >&2\nexit 4',
		reviewOpen: null,
		reason: "unsafe",
	},
	{
		gh: "open",
		script: `echo '[{"number":7,"state":"OPEN"}]'`,
		reviewOpen: true,
		reason: "changed",
	},
])("removalCheck names the pull request lookup removeSettled refuses on (gh $gh)", async (row) => {
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: `Review ${row.gh}` },
		CTX,
	)) as Workspace;
	git(repo, "remote", "add", "origin", "https://github.com/fake-owner/fake-repo.git");
	git(repo, "update-ref", `refs/remotes/origin/${ws.branch}`, ws.branch);
	withFakeGh(row.script);

	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: 0, unpushed: 0, reviewOpen: row.reviewOpen, movable: true },
	]);
	expect(
		await handleRequest("workspace.removeSettled", { id: ws.id, lastActiveAt: Date.now() }, CTX),
	).toEqual({ removed: false, reason: row.reason });
	expect(existsSync(ws.worktreePath)).toBe(true);
});

test("removalCheck names a checkout with an initialised submodule, which removeSettled refuses", async () => {
	const sub = join(dataDir, "sub");
	mkdirSync(sub);
	git(sub, "init", "-q", "-b", "main");
	git(sub, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "s");
	git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor/sub");
	git(repo, "commit", "-qm", "add sub");
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "With submodule" },
		CTX,
	)) as Workspace;
	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: 0, unpushed: 0, reviewOpen: false, movable: true },
	]);

	git(ws.worktreePath, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: 0, unpushed: 0, reviewOpen: false, movable: false },
	]);
	expect(
		await handleRequest("workspace.removeSettled", { id: ws.id, lastActiveAt: Date.now() }, CTX),
	).toEqual({ removed: false, reason: "unsafe" });
	expect(existsSync(join(ws.worktreePath, "vendor", "sub", ".git"))).toBe(true);
});

test("removalCheck names a locked worktree, which removeSettled refuses", async () => {
	const ws = (await handleRequest(
		"workspace.create",
		{ projectId: "p1", name: "Locked worktree" },
		CTX,
	)) as Workspace;
	git(repo, "worktree", "lock", ws.worktreePath);
	expect(await handleRequest("workspace.removalCheck", { ids: [ws.id] }, CTX)).toEqual([
		{ id: ws.id, dirty: 0, unpushed: 0, reviewOpen: false, movable: false },
	]);
	expect(
		await handleRequest("workspace.removeSettled", { id: ws.id, lastActiveAt: Date.now() }, CTX),
	).toEqual({ removed: false, reason: "unsafe" });
	expect(existsSync(ws.worktreePath)).toBe(true);
	git(repo, "worktree", "unlock", ws.worktreePath);
});

test.skipIf(process.platform === "win32")(
	"removeSettled restores the checkout when the workspace is pinned while git stages the removal",
	async () => {
		const ws = (await handleRequest(
			"workspace.create",
			{ projectId: "p1", name: "Pinned mid removal" },
			CTX,
		)) as Workspace;
		const executable = Bun.which("git");
		if (!executable) throw new Error("Git is required for this test");
		const marker = join(dataDir, "remove-started");
		const bin = join(dataDir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = move ]; then\n  touch "${marker}"\n  sleep 0.3\nfi\nexec "${executable}" "$@"\n`,
		);
		chmodSync(join(bin, "git"), 0o755);
		const savedPath = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
		try {
			const removal = handleRequest(
				"workspace.removeSettled",
				{ id: ws.id, lastActiveAt: ws.lastActiveAt },
				CTX,
			);
			while (!existsSync(marker)) await Bun.sleep(10);
			recordWorkspaceActivity(ws.id, Date.now() + 3_600_000);
			expect(await removal).toEqual({ removed: false, reason: "changed" });
		} finally {
			if (savedPath === undefined) delete process.env.PATH;
			else process.env.PATH = savedPath;
		}
		const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
		expect(rows.map((row) => row.id)).toContain(ws.id);
		expect(existsSync(ws.worktreePath)).toBe(true);
		expect(gitText(ws.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
	},
);

test.skipIf(process.platform === "win32")(
	"a prompt is refused while a settled removal has the checkout staged, and accepted after a restore",
	async () => {
		const cleanup = await setupDefaultModelRuntime();
		setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd, { id: "removal-fence" }));
		const executable = Bun.which("git");
		if (!executable) throw new Error("Git is required for this test");
		const started = join(dataDir, "move-started");
		const release = join(dataDir, "move-release");
		const bin = join(dataDir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = move ] && [ ! -e "${started}" ]; then\n  touch "${started}"\n  while [ ! -e "${release}" ]; do sleep 0.02; done\nfi\nexec "${executable}" "$@"\n`,
		);
		chmodSync(join(bin, "git"), 0o755);
		const savedPath = process.env.PATH;
		try {
			const models = (await handleRequest("model.list", {}, CTX)) as WireModel[];
			const model = models.find((candidate) => candidate.provider === "handler");
			if (!model) throw new Error("handler test model was not available");
			const ws = (await handleRequest(
				"workspace.create",
				{ projectId: "p1", name: "Fenced mid removal" },
				CTX,
			)) as Workspace;
			const { sessionId } = (await handleRequest(
				"session.create",
				{ workspaceId: ws.id, model },
				CTX,
			)) as CreateSessionResult;
			process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
			const removal = handleRequest(
				"workspace.removeSettled",
				{ id: ws.id, lastActiveAt: getWorkspace(ws.id).lastActiveAt },
				CTX,
			);
			while (!existsSync(started)) await Bun.sleep(10);
			await expect(
				handleRequest("session.prompt", { sessionId, text: "lost?" }, CTX),
			).rejects.toMatchObject({ code: "WORKSPACE_REMOVING" });
			recordWorkspaceActivity(ws.id, Date.now() + 3_600_000);
			writeFileSync(release, "");
			expect(await removal).toEqual({ removed: false, reason: "changed" });
			expect(existsSync(ws.worktreePath)).toBe(true);

			handlerFaux?.setResponses([fauxAssistantMessage("kept")]);
			expect(await handleRequest("session.prompt", { sessionId, text: "kept" }, CTX)).toEqual({
				ok: true,
			});
		} finally {
			if (savedPath === undefined) delete process.env.PATH;
			else process.env.PATH = savedPath;
			disposeAllSessions();
			configurePiRuntime(null);
			setSessionManagerFactory((cwd) => SessionManager.create(cwd));
			cleanup();
		}
	},
);

test.skipIf(process.platform === "win32")(
	"removeSettled holds off a pin that arrives while git deletes the staged checkout",
	async () => {
		const ws = (await handleRequest(
			"workspace.create",
			{ projectId: "p1", name: "Pinned mid delete" },
			CTX,
		)) as Workspace;
		const executable = Bun.which("git");
		if (!executable) throw new Error("Git is required for this test");
		const marker = join(dataDir, "remove-started");
		const bin = join(dataDir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = remove ]; then\n  touch "${marker}"\n  sleep 0.3\nfi\nexec "${executable}" "$@"\n`,
		);
		chmodSync(join(bin, "git"), 0o755);
		const savedPath = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
		try {
			const removal = handleRequest(
				"workspace.removeSettled",
				{ id: ws.id, lastActiveAt: ws.lastActiveAt },
				CTX,
			);
			while (!existsSync(marker)) await Bun.sleep(10);
			const pin = handleRequest("workspace.unsettle", { id: ws.id }, CTX);
			pin.catch(() => {});
			expect(await removal).toEqual({ removed: true });
			await expect(pin).rejects.toThrow();
		} finally {
			if (savedPath === undefined) delete process.env.PATH;
			else process.env.PATH = savedPath;
		}
	},
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"removeSettled archives a checkout git unregistered but could not fully delete",
	async () => {
		const ws = (await handleRequest(
			"workspace.create",
			{ projectId: "p1", name: "Locked leftovers" },
			CTX,
		)) as Workspace;
		writeFileSync(join(repo, ".git", "info", "exclude"), "ignored/\n");
		mkdirSync(join(ws.worktreePath, "ignored"));
		writeFileSync(join(ws.worktreePath, "ignored", "cache"), "cache\n");
		chmodSync(join(ws.worktreePath, "ignored"), 0o555);
		const parent = dirname(ws.worktreePath);
		const leftovers = () =>
			readdirSync(parent).filter((entry) =>
				entry.startsWith(`${basename(ws.worktreePath)}.removing-`),
			);
		try {
			expect(
				await handleRequest(
					"workspace.removeSettled",
					{ id: ws.id, lastActiveAt: getWorkspace(ws.id).lastActiveAt },
					CTX,
				),
			).toEqual({ removed: true });
			const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
			expect(rows.map((row) => row.id)).not.toContain(ws.id);
			expect(leftovers()).toHaveLength(1);
			expect(gitText(repo, "worktree", "list", "--porcelain")).not.toContain(".removing-");
		} finally {
			for (const entry of [basename(ws.worktreePath), ...leftovers()]) {
				const locked = join(parent, entry, "ignored");
				if (existsSync(locked)) chmodSync(locked, 0o755);
			}
		}
	},
);

test.each([false, true])(
	"removeSettled reads a held activity stamp as seen and refuses work after the review opened (worked: %s)",
	async (worked) => {
		const ws = (await handleRequest(
			"workspace.create",
			{ projectId: "p1", name: `Held stamp ${worked}` },
			CTX,
		)) as Workspace;
		const first = Date.now() + 120_000;
		recordWorkspaceActivity(ws.id, first);
		recordWorkspaceActivity(ws.id, first + 30_000);
		const seen = (await handleRequest("workspace.settle", { id: ws.id }, CTX)) as Workspace;
		expect(seen.lastActiveAt).toBe(first);
		if (worked) recordWorkspaceActivity(ws.id, first + 45_000);

		expect(
			await handleRequest(
				"workspace.removeSettled",
				{ id: ws.id, lastActiveAt: seen.lastActiveAt },
				CTX,
			),
		).toEqual(worked ? { removed: false, reason: "changed" } : { removed: true });
		expect(existsSync(ws.worktreePath)).toBe(worked);
	},
);

test("a path resolved into a Default it had to ensure gets the Default's first terminal", async () => {
	const match = (await handleRequest(
		"workspace.resolvePath",
		{ path: join(repo, "README.md") },
		CTX,
	)) as WorkspacePathMatch;
	expect(match).toMatchObject({ projectId: "p1", relativePath: "README.md" });
	expect(getWorkspace(match.workspaceId)).toMatchObject({ kind: "default" });
	expect(getWorkspace(match.workspaceId).initialTerminalPending).toBeUndefined();
	expect(listTerminals(match.workspaceId)).toEqual([
		{ tabKey: INITIAL_TERMINAL_TAB_KEY, title: "Terminal 1" },
	]);
});

test("workspace mutation handlers reject the Default before any side effect", async () => {
	const rows = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
	const def = rows[0];
	if (def?.kind !== "default")
		throw new Error("expected the ensured Default workspace pinned first");

	await expect(handleRequest("workspace.remove", { id: def.id }, CTX)).rejects.toThrow(
		"The Default workspace cannot be removed",
	);
	await expect(
		handleRequest("workspace.rename", { id: def.id, name: "Not Default" }, CTX),
	).rejects.toThrow("The Default workspace cannot be renamed");

	const after = (await handleRequest("workspace.list", { projectId: "p1" }, CTX)) as Workspace[];
	expect(after.filter((w) => w.kind === "default")).toHaveLength(1);
	expect(after[0]?.id).toBe(def.id);
});

test("resource handlers scope every read/control to a registered workspace and actual parent", async () => {
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	const priorOffline = process.env.PI_OFFLINE;
	process.env.PI_CODING_AGENT_DIR = join(dataDir, "agent");
	process.env.PI_OFFLINE = "1";
	configurePiRuntime(
		await ModelRuntime.create({
			credentials: new InMemoryCredentialStore(),
			modelsPath: null,
			allowModelNetwork: false,
		}),
	);
	setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd, { id: "release.1" }));
	try {
		const workspace = (await handleRequest(
			"workspace.create",
			{ projectId: "p1" },
			CTX,
		)) as Workspace;
		const other = (await handleRequest("workspace.create", { projectId: "p1" }, CTX)) as Workspace;
		const parent = (await handleRequest(
			"session.create",
			{ workspaceId: workspace.id },
			CTX,
		)) as CreateSessionResult;
		const scope = { workspaceId: workspace.id, sessionId: parent.sessionId };
		const none = { done: 0, failed: 0, stopped: 0, interrupted: 0 };
		expect(await handleRequest("session.resources", scope, CTX)).toEqual({
			...scope,
			commands: [],
			subagents: [],
			mcpServers: [],
			history: { commands: none, subagents: none },
			peers: [],
		});
		expect(
			await handleRequest(
				"session.resourceHistory",
				{ ...scope, kind: "command", before: { at: 1, id: "older" }, limit: 5 },
				CTX,
			),
		).toEqual({ kind: "command", items: [], hasMore: false });
		expect(
			await handleRequest("backgroundCommand.output", { ...scope, commandId: "missing" }, CTX),
		).toEqual({ available: false });
		await expect(
			handleRequest("backgroundCommand.stop", { ...scope, commandId: "missing" }, CTX),
		).rejects.toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
		const children = { workspaceId: workspace.id, parentSessionId: parent.sessionId };
		expect(await handleRequest("subagent.stopAll", children, CTX)).toEqual({
			ok: true,
			targeted: 0,
		});
		await expect(
			handleRequest("subagent.stop", { ...children, childSessionId: "missing" }, CTX),
		).rejects.toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
		await expect(
			handleRequest("subagent.start", { ...scope, agent: "nobody", task: "Go." }, CTX),
		).rejects.toMatchObject({
			code: "SUBAGENT_REFUSED",
			message: 'Unknown subagent type "nobody".',
		});
		for (const params of [
			{ ...scope, agent: "", task: "Go." },
			{ ...scope, agent: "scout" },
			{ ...scope, agent: "scout", task: "Go.", path: "/tmp" },
			{ ...scope, sessionId: "../secret", agent: "scout", task: "Go." },
		])
			await expect(handleRequest("subagent.start", params, CTX)).rejects.toThrow(
				/Invalid (?:subagent request|resource ids)/,
			);
		const answer = { ...scope, questionId: "q_0198d5d0-0000-7000-8000-000000000000" };
		await expect(
			handleRequest("subagent.respond", { ...answer, response: "Yes" }, CTX),
		).rejects.toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
		for (const params of [
			{ ...answer },
			{ ...answer, questionId: "tool_123", response: "Yes" },
			{ ...answer, response: "Yes", override: false },
			{ ...answer, response: "Yes", extra: true },
		])
			await expect(handleRequest("subagent.respond", params, CTX)).rejects.toThrow(
				/Invalid (?:answer|resource ids)/,
			);
		const plan = { ...scope, childSessionId: "planner-child", planPath: "/tmp/plan.md" };
		await expect(
			handleRequest("subagent.decidePlan", { ...plan, decision: "aside" }, CTX),
		).rejects.toMatchObject({ code: "PLAN_NOT_FOUND" });
		await expect(
			handleRequest("subagent.decidePlan", { ...plan, decision: "best-of" }, CTX),
		).rejects.toThrow('The plan decision "best-of" starts a batch: use subagentBatch.startBestOf');
		await expect(
			handleRequest(
				"subagent.decidePlan",
				{ ...plan, decision: "isolated", model: "anthropic/claude" },
				CTX,
			),
		).rejects.toMatchObject({ code: "PLAN_NOT_FOUND" });
		const isolated = {
			workspaceId: workspace.id,
			parentSessionId: parent.sessionId,
			childSessionId: "planner-child",
		};
		for (const params of [
			{ ...isolated, mode: "rebase" },
			{ ...isolated, extra: true },
		])
			await expect(handleRequest("subagent.applyChanges", params, CTX)).rejects.toThrow(
				/Invalid (?:apply mode|resource ids)/,
			);
		await expect(handleRequest("subagent.applyChanges", isolated, CTX)).rejects.toMatchObject({
			code: "ISOLATED_UNAVAILABLE",
		});
		await expect(handleRequest("subagent.discardChanges", isolated, CTX)).rejects.toMatchObject({
			code: "ISOLATED_UNAVAILABLE",
		});
		const batch = { ...scope, batchId: "b_0123456789ab" };
		for (const method of [
			"subagentBatch.get",
			"subagentBatch.reveal",
			"subagentBatch.stop",
		] as const)
			await expect(handleRequest(method, batch, CTX)).rejects.toMatchObject({
				code: "BATCH_NOT_FOUND",
			});
		for (const params of [
			{ ...batch, batchId: "../b" },
			{ ...batch, extra: true },
		])
			await expect(handleRequest("subagentBatch.get", params, CTX)).rejects.toThrow(
				/Invalid (?:batch request|resource ids)/,
			);
		await expect(
			handleRequest("subagentBatch.apply", { ...batch, label: "A", mode: "undo" }, CTX),
		).rejects.toThrow("Invalid batch request");
		const bestOf = { ...scope, agent: "worker", task: "Go.", candidates: [{}, {}], checks: [] };
		for (const params of [
			{ ...bestOf, agent: "" },
			{ ...bestOf, task: undefined },
			{ ...bestOf, candidates: [{ model: "" }, {}] },
			{ ...bestOf, checks: [""] },
			{ ...bestOf, plan: { childSessionId: "../x", planPath: "/tmp/p.md" } },
		])
			await expect(handleRequest("subagentBatch.startBestOf", params, CTX)).rejects.toThrow(
				"Invalid best-of request",
			);
		for (const params of [
			{ ...plan, decision: "later" },
			{ ...plan, decision: "here", model: "anthropic/claude" },
			{ ...plan, decision: "worker", model: "" },
			{ ...plan, planPath: "", decision: "here" },
			{ ...plan, decision: "here", extra: true },
		])
			await expect(handleRequest("subagent.decidePlan", params, CTX)).rejects.toThrow(
				/Invalid (?:plan decision|resource ids)/,
			);
		for (const workspaceId of [other.id, "missing-workspace"]) {
			const calls = [
				["subagent.decidePlan", { ...plan, workspaceId, decision: "here" }],
				["session.resources", { ...scope, workspaceId }],
				["session.resourceHistory", { ...scope, workspaceId, kind: "subagent" }],
				["backgroundCommand.output", { ...scope, workspaceId, commandId: "missing" }],
				["backgroundCommand.stop", { ...scope, workspaceId, commandId: "missing" }],
				["subagent.stop", { ...children, workspaceId, childSessionId: "missing" }],
				["subagent.stopAll", { ...children, workspaceId }],
				["subagent.start", { ...scope, workspaceId, agent: "scout", task: "Go." }],
				["subagent.respond", { ...answer, workspaceId, response: "Yes" }],
			] as const;
			for (const [method, params] of calls)
				await expect(handleRequest(method, params, CTX)).rejects.toMatchObject({
					code: "RESOURCE_UNAVAILABLE",
				});
		}
		await expect(
			handleRequest("session.resources", { ...scope, sessionId: "unknown-parent" }, CTX),
		).rejects.toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
		for (const params of [
			undefined,
			null,
			{},
			{ ...scope, sessionId: "../secret" },
			{ ...scope, sessionId: 123 },
			{ ...scope, path: "/tmp/secret" },
			{ ...scope, pid: 123 },
		]) {
			await expect(handleRequest("session.resources", params, CTX)).rejects.toThrow(
				"Invalid resource ids",
			);
		}
		for (const params of [
			{ ...scope, kind: "terminal" },
			{ ...scope, kind: "command", limit: 0 },
			{ ...scope, kind: "command", limit: 1.5 },
			{ ...scope, kind: "command", before: { at: 1, id: "../secret" } },
			{ ...scope, kind: "command", before: { at: "1", id: "older" } },
			{ ...scope, kind: "command", before: { at: 1, id: "older", path: "/tmp" } },
			{ ...scope, kind: "subagent", path: "/tmp/secret" },
		]) {
			await expect(handleRequest("session.resourceHistory", params, CTX)).rejects.toThrow(
				/Invalid resource (?:history|ids)/,
			);
		}
		for (const commandId of ["/tmp/output", "..", "C:\\output", "bad\u0000id"]) {
			await expect(
				handleRequest("backgroundCommand.output", { ...scope, commandId }, CTX),
			).rejects.toThrow("Invalid resource ids");
			await expect(
				handleRequest("backgroundCommand.stop", { ...scope, commandId }, CTX),
			).rejects.toThrow("Invalid resource ids");
		}
	} finally {
		disposeAllSessions();
		configurePiRuntime(null);
		setSessionManagerFactory((cwd) => SessionManager.create(cwd));
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		if (priorOffline === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = priorOffline;
	}
});

test("subagent.list admits only pi-resource-trusted workspace metadata and never arbitrary cwd", async () => {
	const define = (dir: string, name: string, extra = "") => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, `${name}.md`),
			`---\nname: ${name}\ndescription: ${name} description\n${extra}---\nSECRET PROMPT`,
		);
	};
	define(
		join(dataDir, "pi", "agents"),
		"personal-role",
		"model: provider/pinned\nthinking: high\n",
	);
	define(join(repo, ".pi", "agents"), "project-role");
	define(join(repo, ".agents", "agents"), "other-project-role");
	define(join(repo, ".pi", "agents"), "scout");
	define(join(repo, ".pi", "agents"), "personal-role");
	define(join(dataDir, "pi", "agents"), "user-only-role", "model_invocable: false\n");
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{ id: "w1", projectId: "p1", name: "Default", worktreePath: repo, createdAt: 1 },
		]),
	);
	const list = (params: unknown = {}) =>
		handleRequest("subagent.list", params, CTX) as Promise<SubagentCatalogEntry[]>;
	const personal: SubagentCatalogEntry = {
		name: "personal-role",
		description: "personal-role description",
		source: "personal",
		model: "provider/pinned",
		thinking: "high",
		relation: "worker",
		access: "edit",
		spawnDepth: 0,
		backgroundCommands: false,
	};
	expect(await list()).toContainEqual(personal);
	expect((await list({ cwd: repo })).some((entry) => entry.source === "project")).toBe(false);
	expect((await list({ workspaceId: "w1" })).some((entry) => entry.source === "project")).toBe(
		false,
	);
	await handleRequest("project.setTrust", { id: "p1", trusted: true }, CTX);
	expect((await list({ workspaceId: "w1" })).some((entry) => entry.source === "project")).toBe(
		false,
	);
	await handleRequest("project.setTrust", { id: "p1", trusted: true, resources: true }, CTX);
	const trusted = await list({ workspaceId: "w1", cwd: "/not-used" });
	expect((await list()).some((entry) => entry.source === "project")).toBe(false);
	expect(trusted).toContainEqual(personal);
	expect(trusted.find((entry) => entry.name === "scout")?.source).toBe("builtin");
	expect(
		trusted
			.filter((entry) => entry.source === "project")
			.map((entry) => entry.name)
			.sort(),
	).toEqual(["other-project-role", "project-role"]);
	for (const entry of trusted) {
		expect(
			Object.keys(entry).every((key) =>
				[
					"name",
					"description",
					"source",
					"model",
					"thinking",
					"relation",
					"access",
					"spawnDepth",
					"backgroundCommands",
					"modelTier",
					"modelVendor",
					"maxPerRequest",
					"relations",
					"modelInvocable",
					"maxTurns",
					"maxMinutes",
				].includes(key),
			),
		).toBe(true);
	}
	expect(trusted.find((entry) => entry.name === "worker")).toMatchObject({
		maxTurns: 80,
		maxMinutes: 30,
	});
	expect(trusted.find((entry) => entry.name === "advisor")).toMatchObject({
		relation: "fork",
		access: "read-only",
		modelTier: "strongest",
		modelVendor: "other",
		maxPerRequest: 3,
	});
	expect(trusted.find((entry) => entry.name === "planner")?.relation).toBe("auto");
	expect(trusted.find((entry) => entry.name === "user-only-role")?.modelInvocable).toBe(false);
	expect(trusted.find((entry) => entry.name === "scout")).not.toHaveProperty("modelInvocable");
	expect(trusted.find((entry) => entry.name === "reviewer")).toMatchObject({
		access: "verify",
		relations: ["worker"],
	});
	expect(JSON.stringify(trusted)).not.toContain("SECRET PROMPT");
	await handleRequest(
		"settings.update",
		{ config: { disabledSubagents: ["project-role", "missing", "project-role"] } },
		CTX,
	);
	expect(await list({ workspaceId: "w1" })).toEqual(trusted);
	await handleRequest("project.setTrust", { id: "p1", trusted: false }, CTX);
	expect((await list({ workspaceId: "w1" })).some((entry) => entry.source === "project")).toBe(
		false,
	);
	await expect(list({ workspaceId: "unknown" })).rejects.toThrow("Unknown workspace");
});

test("subagent.setEnabled retains unknown names and rejects malformed payloads without mutation or publication", async () => {
	updateConfig({ disabledSubagents: ["temporarily-missing"] });
	await handleRequest("subagent.setEnabled", { name: "unlisted-role", enabled: false }, CTX);
	expect(getConfig().disabledSubagents).toEqual(["temporarily-missing", "unlisted-role"]);
	const before = getConfig();
	const stored = readFileSync(join(dataDir, "config.json"), "utf8");
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	try {
		for (const params of [
			undefined,
			null,
			[],
			"scout",
			false,
			1,
			{},
			{ enabled: false },
			{ name: "scout" },
			{ name: "", enabled: false },
			{ name: " \t", enabled: true },
			{ name: null, enabled: false },
			{ name: 1, enabled: false },
			{ name: ["scout"], enabled: false },
			{ name: {}, enabled: false },
			{ name: "scout", enabled: "false" },
			{ name: "scout", enabled: 0 },
			{ name: "scout", enabled: null },
			{ name: "scout", enabled: [] },
			{ name: "scout", enabled: {} },
			{ cwd: repo, disabledSubagents: ["scout"] },
		]) {
			await expect(handleRequest("subagent.setEnabled", params, CTX)).rejects.toThrow();
		}
		expect(getConfig()).toBe(before);
		expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe(stored);
		expect(published).toEqual([]);
	} finally {
		setSettingsPublisher(null);
	}
});

function agentDefinition(dir: string, name: string, extra = ""): string {
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `${name}.md`);
	writeFileSync(
		path,
		`---\nname: ${name}\ndescription: ${name} description\n${extra}---\nBe ${name}.\n`,
	);
	return path;
}

function oneWorkspace(): void {
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{ id: "w1", projectId: "p1", name: "Default", worktreePath: repo, createdAt: 1 },
		]),
	);
}

test("subagent.definitions lists every file with its status; save, get, rename and delete go through the editor", async () => {
	const personalDir = join(dataDir, "pi", "agents");
	agentDefinition(personalDir, "deploy");
	agentDefinition(join(repo, ".pi", "agents"), "deploy");
	agentDefinition(join(repo, ".pi", "agents"), "local");
	writeFileSync(join(repo, ".pi", "agents", "broken.md"), "---\nname: broken\n---\n");
	oneWorkspace();
	const definitions = async () =>
		(await handleRequest(
			"subagent.definitions",
			{ workspaceId: "w1" },
			CTX,
		)) as SubagentDefinitions;
	const statuses = async () =>
		Object.fromEntries(
			(await definitions()).agents
				.filter((entry) => entry.source !== "builtin")
				.map((entry) => [`${entry.source}:${entry.name}`, entry.status]),
		);
	expect(await statuses()).toEqual({
		"personal:deploy": "active",
		"project:broken": "invalid",
		"project:deploy": "untrusted",
		"project:local": "untrusted",
	});
	expect((await definitions()).projectTrusted).toBe(false);
	await handleRequest("project.setTrust", { id: "p1", trusted: true, resources: true }, CTX);
	expect(await statuses()).toEqual({
		"personal:deploy": "active",
		"project:broken": "invalid",
		"project:deploy": "shadowed",
		"project:local": "active",
	});
	const listed = await definitions();
	expect(listed.personalDir).toBe(personalDir);
	expect(listed.projectDir).toBe(join(repo, ".pi", "agents"));
	expect(listed.agents.find((entry) => entry.name === "broken")?.problems[0]?.code).toBe(
		"missing-description",
	);

	const draft = { name: "helper", description: "Helps", systemPrompt: "You help." };
	const saved = (await handleRequest(
		"subagent.save",
		{ scope: "personal", draft: { ...draft, access: "read-only" } },
		CTX,
	)) as { path: string; version: string };
	expect(saved.path).toBe(join(personalDir, "helper.md"));
	const read = (await handleRequest(
		"subagent.get",
		{ path: saved.path },
		CTX,
	)) as SubagentDefinitionFile;
	expect(read).toMatchObject({ source: "personal", version: saved.version, problems: [] });
	expect(read.draft).toEqual({ ...draft, access: "read-only" });
	const builtin = (await handleRequest(
		"subagent.get",
		{ name: "scout" },
		CTX,
	)) as SubagentDefinitionFile;
	expect(builtin.source).toBe("builtin");
	expect(builtin.draft?.modelTier).toBe("fast");

	updateConfig({ disabledSubagents: ["helper", "other"] });
	const renamed = (await handleRequest(
		"subagent.save",
		{
			scope: "personal",
			path: saved.path,
			expectedVersion: saved.version,
			draft: { ...draft, name: "aide" },
		},
		CTX,
	)) as { path: string; version: string };
	expect(renamed.path).toBe(join(personalDir, "aide.md"));
	expect(getConfig().disabledSubagents).toEqual(["aide", "other"]);
	await expect(
		handleRequest(
			"subagent.save",
			{ scope: "personal", path: renamed.path, expectedVersion: saved.version, draft },
			CTX,
		),
	).rejects.toMatchObject({ code: "AGENT_CHANGED_ON_DISK" });
	await expect(
		handleRequest("subagent.save", { scope: "personal", draft: { ...draft, name: "worker" } }, CTX),
	).rejects.toMatchObject({ code: "AGENT_EXISTS" });
	for (const bad of [
		undefined,
		null,
		{ name: "x" },
		{ ...draft, tools: "read" },
		{ ...draft, maxTurns: "5" },
	])
		await expect(
			handleRequest("subagent.save", { scope: "personal", draft: bad }, CTX),
		).rejects.toMatchObject({ code: "AGENT_INVALID" });
	await expect(
		handleRequest("subagent.save", { scope: "global", draft }, CTX),
	).rejects.toMatchObject({ code: "AGENT_PATH_UNSAFE" });
	await expect(
		handleRequest("subagent.get", { path: join(repo, "README.md") }, CTX),
	).rejects.toMatchObject({ code: "AGENT_PATH_UNSAFE" });
	await expect(
		handleRequest("subagent.reveal", { path: join(repo, ".pi", "agents", "local.md") }, CTX),
	).rejects.toMatchObject({ code: "AGENT_PATH_UNSAFE" });

	const project = (await handleRequest(
		"subagent.save",
		{ workspaceId: "w1", scope: "project", draft: { ...draft, name: "team-helper" } },
		CTX,
	)) as { path: string; version: string };
	expect(project.path).toBe(join(repo, ".pi", "agents", "team-helper.md"));
	await handleRequest(
		"subagent.delete",
		{ workspaceId: "w1", path: project.path, expectedVersion: project.version },
		CTX,
	);
	expect(existsSync(project.path)).toBe(false);
});

test("subagent.inspect previews against the live ceiling and reports the draft's problems", async () => {
	const priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	configurePiRuntime(
		await ModelRuntime.create({
			credentials: new InMemoryCredentialStore(),
			modelsPath: null,
			allowModelNetwork: false,
		}),
	);
	oneWorkspace();
	updateConfig({ subagentAccess: "read-only", subagentBackgroundCommands: false });
	setSubagentCeilingResolver((workspaceId) =>
		resolveSubagentCeiling(
			getConfig(),
			workspaceId === undefined ? undefined : getWorkspace(workspaceId),
		),
	);
	try {
		const draft = {
			name: "fixer",
			description: "Fixes",
			systemPrompt: "Fix it.",
			access: "edit",
			backgroundCommands: true,
			spawnDepth: 1,
			spawnAgents: ["scout"],
			modelTier: "fast",
		};
		const inspected = (await handleRequest(
			"subagent.inspect",
			{ workspaceId: "w1", draft },
			CTX,
		)) as SubagentInspection;
		expect(inspected.problems).toEqual([]);
		expect(inspected.preview).toMatchObject({
			access: "read-only",
			backgroundCommands: false,
			spawnDepth: 1,
			model: { kind: "tier", tier: "fast" },
			peers: true,
		});
		expect(inspected.preview?.lowered.map((value) => value.field)).toEqual([
			"access",
			"background_commands",
		]);
		expect(inspected.preview?.tools).toContain("skill_search");
		const invalid = (await handleRequest(
			"subagent.inspect",
			{ draft: { ...draft, maxTurns: 0, systemPrompt: "" } },
			CTX,
		)) as SubagentInspection;
		expect(invalid.preview).toBeUndefined();
		expect(invalid.problems.map((problem) => problem.code)).toEqual(["missing-prompt"]);
	} finally {
		setSubagentCeilingResolver(null);
		configurePiRuntime(null);
		if (priorOffline === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = priorOffline;
	}
});

test("subagent.generate drafts through one completion and returns it unsaved with its problems", async () => {
	const prompts: string[] = [];
	setOneShotRunner(async (req) => {
		prompts.push(req.prompt);
		return {
			text: "---\nname: scout\ndescription: Finds flaky tests\naccess: sandbox\n---\nYou find flaky tests.",
			model: { provider: "p", id: "m" },
		};
	});
	try {
		const generated = (await handleRequest(
			"subagent.generate",
			{ description: "Find flaky tests" },
			CTX,
		)) as { draft?: { name: string; access?: string }; problems: { code: string }[] };
		expect(generated.draft).toMatchObject({ name: "scout", access: "read-only" });
		expect(generated.problems.map((problem) => problem.code)).toEqual([
			"invalid-value",
			"name-taken",
		]);
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain("Find flaky tests");
		expect(prompts[0]).toContain("name: debugger");
		expect(existsSync(join(dataDir, "pi", "agents", "scout.md"))).toBe(false);
		setOneShotRunner(async () => {
			throw new Error("no-model");
		});
		await expect(
			handleRequest("subagent.generate", { description: "Anything" }, CTX),
		).rejects.toThrow("No draft came back");
	} finally {
		setOneShotRunner(null);
	}
});
