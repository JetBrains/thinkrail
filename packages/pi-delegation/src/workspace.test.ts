import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
	type AgentSession,
	createAgentSession,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { type ChildView, createDelegationService } from "../index";

const faux = createFauxCore({
	provider: "wsfaux",
	api: "wsfaux",
	models: [
		{
			id: "wsfaux",
			name: "wsfaux",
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
let parent: AgentSession;
let parentCwd: string;

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = tmpDir("pi-workspace-agentdir-");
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
	parentCwd = tmpDir("pi-workspace-parent-");
	const model = runtime.getModel("wsfaux", "wsfaux");
	if (!model) throw new Error("faux model not registered");
	parent = (
		await createAgentSession({
			cwd: parentCwd,
			modelRuntime: runtime,
			sessionManager: SessionManager.inMemory(parentCwd),
			settingsManager: SettingsManager.inMemory({}),
			model,
		})
	).session;
});

afterAll(() => {
	parent?.dispose();
	if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	if (priorOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = priorOffline;
	for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function service(views: Map<string, () => ChildView | undefined>) {
	return createDelegationService({
		resolveParent: (id) =>
			id === parent.sessionId
				? { cwd: parentCwd, model: parent.model, thinkingLevel: parent.thinkingLevel }
				: undefined,
		delegationRoot: tmpDir("pi-workspace-root-"),
		scope: "ws-workspace",
		modelRuntime: runtime,
		attachChild: (ctx) => {
			views.set(ctx.sessionId, ctx.view);
			return [];
		},
	});
}

function spec(parentSessionId: string, cwd?: string) {
	return {
		parent: parentSessionId,
		visibility: "hidden" as const,
		info: { createdBy: "tool:Agent", roleName: "worker" },
		session: { systemPrompt: "Test node.", tools: [] as string[] },
		...(cwd !== undefined ? { workspace: { cwd } } : {}),
	};
}

test("a child placed in a workspace works there, and its children inherit that cwd", async () => {
	const views = new Map<string, () => ChildView | undefined>();
	const delegation = service(views);
	const workspace = tmpDir("pi-workspace-child-");
	try {
		const child = await delegation.createChild(spec(parent.sessionId, workspace));
		expect(views.get(child.sessionId)?.()?.cwd).toBe(workspace);
		faux.setResponses([fauxAssistantMessage("DONE")]);
		expect((await child.runQueued("Work.")).finalText).toBe("DONE");
		const grandchild = await delegation.createChild(spec(child.sessionId));
		expect(views.get(grandchild.sessionId)?.()?.cwd).toBe(workspace);
		const sibling = await delegation.createChild(spec(parent.sessionId));
		expect(views.get(sibling.sessionId)?.()?.cwd).toBe(parentCwd);
	} finally {
		await delegation.disposeChildrenOf(parent.sessionId);
	}
});

test("a workspace cwd must be an absolute, existing directory", async () => {
	const delegation = service(new Map());
	const file = join(tmpDir("pi-workspace-file-"), "missing");
	await expect(
		delegation.createChild(spec(parent.sessionId, "relative/dir")),
	).rejects.toMatchObject({ code: "invalid-combination" });
	await expect(delegation.createChild(spec(parent.sessionId, file))).rejects.toMatchObject({
		code: "invalid-combination",
	});
	mkdirSync(file);
	const child = await delegation.createChild(spec(parent.sessionId, file));
	await child.dispose();
	expect(delegation.childrenOf(parent.sessionId)).toEqual([]);
});
