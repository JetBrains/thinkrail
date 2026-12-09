import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
	refreshSubagentTools,
	setSessionCreatedPublisher,
	setSessionManagerFactory,
	setSessionPublisher,
	setSubagentsEnabledResolver,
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

async function startSession(): Promise<string> {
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
	return sessionId;
}

function breakdownOf(sessionId: string): Promise<ContextBreakdown> {
	return handleRequest(
		"session.getContextBreakdown",
		{ sessionId },
		{ clientKey: "client" },
	) as Promise<ContextBreakdown>;
}

test("session.getContextBreakdown reads a live session before and after its first response", async () => {
	const sessionId = await startSession();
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

test("a host-side loadout change updates a new chat's pre-prompt baseline", async () => {
	let enabled = true;
	setSubagentsEnabledResolver((workspaceId) => workspaceId !== "workspace" || enabled);
	try {
		const sessionId = await startSession();
		const toolsOf = (breakdown: ContextBreakdown) =>
			breakdown.categories.find((category) => category.id === "tools");

		const before = toolsOf(await breakdownOf(sessionId));
		expect(before?.items.some((item) => item.label === "Agent")).toBe(true);

		enabled = false;
		refreshSubagentTools("workspace");
		const after = toolsOf(await breakdownOf(sessionId));
		expect(after?.items.some((item) => item.label === "Agent")).toBe(false);
		expect(after?.count ?? 0).toBeLessThan(before?.count ?? 0);
	} finally {
		setSubagentsEnabledResolver(null);
	}
});

test("a new chat's baseline lists the skills its first request carries once the listing exceeds its budget", async () => {
	for (let index = 0; index < 150; index++) {
		const folder = join(directory, "pi", "skills", `skill-${index}`);
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, "SKILL.md"),
			`---\nname: skill-${index}\ndescription: ${"Use when a task needs this particular capability. ".repeat(4)}\n---\n\nBody.\n`,
		);
	}
	const sessionId = await startSession();
	const skillsOf = (breakdown: ContextBreakdown) =>
		breakdown.categories.find((category) => category.id === "skills");

	const before = skillsOf(await breakdownOf(sessionId));
	await handleRequest("session.prompt", { sessionId, text: "Hello" }, { clientKey: "client" });
	const after = skillsOf(await breakdownOf(sessionId));

	expect(after?.count ?? 0).toBeGreaterThan(0);
	expect(after?.count ?? 0).toBeLessThan(150);
	expect(before?.count).toBe(after?.count);
	expect(before?.items.map((item) => item.label).sort()).toEqual(
		after?.items.map((item) => item.label).sort(),
	);
});
