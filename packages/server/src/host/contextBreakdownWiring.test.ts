import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ContextBreakdown, ContextCategoryId } from "@thinkrail/contracts";
import {
	configurePiRuntime,
	createSession,
	disposeAllSessions,
	setSessionCreatedPublisher,
	setSessionManagerFactory,
	setSessionPublisher,
	toWireModel,
} from "../agent";
import { saveWorkspaces } from "../persistence";
import { resetConfigCache } from "../settings";
import { handleRequest } from "./handlers";

let directory: string;
const saved = {
	THINKRAIL_DATA_DIR: process.env.THINKRAIL_DATA_DIR,
	PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
	PI_OFFLINE: process.env.PI_OFFLINE,
};

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "thinkrail-context-breakdown-"));
	process.env.THINKRAIL_DATA_DIR = directory;
	process.env.PI_CODING_AGENT_DIR = join(directory, "pi");
	process.env.PI_OFFLINE = "1";
	resetConfigCache();
	setSessionManagerFactory(() => SessionManager.inMemory());
	setSessionCreatedPublisher(() => {});
	setSessionPublisher(() => {});
});

afterEach(() => {
	disposeAllSessions();
	configurePiRuntime(null);
	resetConfigCache();
	rmSync(directory, { recursive: true, force: true });
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

function tokensOf(breakdown: ContextBreakdown, id: ContextCategoryId): number {
	return breakdown.categories.find((category) => category.id === id)?.tokens ?? -1;
}

test("session.getContextBreakdown reads a live session before and after its first response", async () => {
	const model = {
		id: "context-breakdown",
		name: "Context breakdown",
		reasoning: false,
		input: ["text"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100_000,
		maxTokens: 4096,
	};
	const provider = createFauxCore({
		provider: "context-breakdown",
		api: "context-breakdown",
		models: [model],
		tokensPerSecond: 2000,
	});
	provider.setResponses([fauxAssistantMessage("All read.")]);
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("context-breakdown", {
		api: provider.api,
		baseUrl: "http://faux.local",
		apiKey: "faux",
		streamSimple: provider.streamSimple,
		models: [{ ...model, api: provider.api }],
	});
	configurePiRuntime(runtime);
	writeFileSync(join(directory, "AGENTS.md"), `# Rules\n\n${"Keep it tidy. ".repeat(50)}`);
	saveWorkspaces([
		{
			id: "workspace",
			projectId: "project",
			kind: "default",
			name: "Test",
			branch: "main",
			baseBranch: "main",
			worktreePath: directory,
		},
	]);
	const { sessionId } = await createSession({
		cwd: directory,
		workspaceId: "workspace",
		model: toWireModel(provider.getModel()),
	});
	const context = { clientKey: "client" };

	const before = (await handleRequest(
		"session.getContextBreakdown",
		{ sessionId },
		context,
	)) as ContextBreakdown;
	expect(before.sessionId).toBe(sessionId);
	expect(before.model?.id).toBe("context-breakdown");
	expect(before.contextWindow).toBe(100_000);
	expect(before.exact).toBe(false);
	expect(tokensOf(before, "system")).toBeGreaterThan(0);
	expect(tokensOf(before, "tools")).toBeGreaterThan(0);
	expect(tokensOf(before, "user")).toBe(0);
	const projectFiles = before.categories.find((category) => category.id === "projectContext");
	expect(projectFiles?.items.some((item) => item.label.endsWith("AGENTS.md"))).toBe(true);

	await handleRequest("session.prompt", { sessionId, text: "Read the repo please" }, context);

	const after = (await handleRequest(
		"session.getContextBreakdown",
		{ sessionId },
		context,
	)) as ContextBreakdown;
	const stats = (await handleRequest("session.getStats", { sessionId }, context)) as {
		contextUsage?: { tokens: number | null };
	};
	expect(after.exact).toBe(true);
	expect(after.usedTokens).toBe(stats.contextUsage?.tokens ?? -1);
	expect(after.categories.reduce((sum, category) => sum + category.tokens, 0)).toBe(
		after.usedTokens,
	);
	expect(tokensOf(after, "user")).toBeGreaterThan(0);
	expect(tokensOf(after, "assistant")).toBeGreaterThan(0);
	const tools = after.categories.find((category) => category.id === "tools");
	expect(tools?.items.map((item) => item.label)).toContain("read");
	expect(after.freeTokens).not.toBeNull();
});
