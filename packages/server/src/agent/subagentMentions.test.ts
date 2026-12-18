import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { SUBAGENT_MENTION_CUSTOM_TYPE, type SubagentMentionDetails } from "@thinkrail/contracts";
import {
	agentSummary,
	claimPendingMention,
	listPiAgents,
	mentionInstruction,
	mergeMentionAgents,
	type PendingMention,
	piSubagentsRoot,
	subagentMentionsExtension,
	validateMentions,
} from "./subagentMentions";

const dirs: string[] = [];
const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "subagent-mentions-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a summary is the description's first sentence without the 'Use this agent when' opener", () => {
	expect(agentSummary("Fast read-only codebase recon. Returns paths.")).toBe(
		"Fast read-only codebase recon.",
	);
	expect(
		agentSummary(
			"Use this agent when the user is working on Bethesda game mods (Skyrim, Starfield, etc.), needs help.\\n\\nExamples:\\n- User: hi",
		),
	).toBe("The user is working on Bethesda game mods (Skyrim, Starfield, etc.), needs help.");
	expect(agentSummary(`Use this agent for ${"long ".repeat(60)}`).length).toBeLessThanOrEqual(160);
	expect(agentSummary("")).toBe("");
});

test("a definition file both systems read is one pi entry; a real name clash is qualified", () => {
	const dir = tempDir();
	const personal = join(dir, "designer.md");
	writeFileSync(personal, "x");
	const linked = join(dir, "linked.md");
	symlinkSync(personal, linked);
	const merged = mergeMentionAgents(
		[
			{ name: "designer", description: "Designs.", filePath: personal },
			{ name: "reviewer", description: "Built-in reviewer." },
			{ name: "planner", description: "Plans." },
		],
		[
			{ name: "designer", description: "Designs.", filePath: linked },
			{ name: "reviewer", description: "Package reviewer.", filePath: join(dir, "reviewer.md") },
		],
	);
	expect(merged.map(({ token, system }) => [token, system])).toEqual([
		["designer", "pi"],
		["pi/reviewer", "pi"],
		["planner", "thinkrail"],
		["thinkrail/reviewer", "thinkrail"],
	]);
});

test("only mentions the catalog still offers are kept, once each, with their tokens", () => {
	const catalog = mergeMentionAgents(
		[{ name: "reviewer", description: "a" }],
		[{ name: "reviewer", description: "b", filePath: "/p/reviewer.md" }],
	);
	expect(
		validateMentions(
			[
				{ name: "reviewer", system: "pi" },
				{ name: "reviewer", system: "pi" },
				{ name: "reviewer", system: "thinkrail" },
				{ name: "ghost", system: "pi" },
			],
			catalog,
		),
	).toEqual([
		{ name: "reviewer", system: "pi", token: "pi/reviewer" },
		{ name: "reviewer", system: "thinkrail", token: "thinkrail/reviewer" },
	]);
	expect(validateMentions(undefined, catalog)).toEqual([]);
});

test("the instruction names each agent's tool and asks for parallel runs when several are tagged", () => {
	const one = mentionInstruction([{ name: "scout", system: "thinkrail", token: "scout" }]);
	expect(one).toContain('`Agent` tool with subagent_type "scout"');
	expect(one).not.toContain("parallel");
	const two = mentionInstruction([
		{ name: "scout", system: "thinkrail", token: "scout" },
		{ name: "designer", system: "pi", token: "designer" },
	]);
	expect(two).toContain('`subagent` tool with agent "designer"');
	expect(two).toContain("in parallel");
});

function fakePiSubagents(discovery: string): { root: string; toolPath: string } {
	const root = join(tempDir(), "node_modules", "pi-subagents");
	mkdirSync(join(root, "src", "agents"), { recursive: true });
	mkdirSync(join(root, "src", "extension"), { recursive: true });
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "pi-subagents" }));
	writeFileSync(join(root, "src", "agents", "agents.js"), discovery);
	const toolPath = join(root, "src", "extension", "index.ts");
	writeFileSync(toolPath, "");
	return { root, toolPath };
}

test("the npm package is found from its tool's path and its discovery lists launchable agents", async () => {
	const { root, toolPath } = fakePiSubagents(
		`export const clearAgentDiscoveryCache = () => {};
		export function discoverAgents(cwd, scope, _p, options) {
			return { agents: [
				{ name: "scout", description: scope + ":" + options.projectTrusted, filePath: cwd + "/scout.md" },
				{ name: 7 },
			] };
		}`,
	);
	expect(piSubagentsRoot(toolPath)).toBe(root);
	expect(piSubagentsRoot(join(tempDir(), "elsewhere.ts"))).toBeUndefined();
	expect(await listPiAgents(root, "/work", false)).toEqual([
		{ name: "scout", description: "both:false", filePath: "/work/scout.md" },
	]);
});

test("a discovery that cannot load leaves the npm agents out instead of failing the catalog", async () => {
	const { root } = fakePiSubagents("export const somethingElse = 1;");
	expect(await listPiAgents(root, "/work", true)).toEqual([]);
	const { root: throwing } = fakePiSubagents(
		"export function discoverAgents() { throw new Error('boom'); }",
	);
	expect(await listPiAgents(throwing, "/work", true)).toEqual([]);
});

async function mentionSession(pending: PendingMention[]) {
	const cwd = tempDir();
	const faux = createFauxCore({
		provider: "mention-probe",
		api: "mention-probe",
		models: [
			{
				id: "mention-probe",
				name: "Mention probe",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 200_000,
				maxTokens: 100,
			},
		],
		tokensPerSecond: 1_000_000,
	});
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("mention-probe", {
		api: faux.api,
		baseUrl: "http://faux.local",
		apiKey: "faux",
		streamSimple: faux.streamSimple,
		models: faux.models.map((m) => ({ ...m, api: faux.api })),
	});
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: join(cwd, ".agent"),
		settingsManager,
		extensionFactories: [subagentMentionsExtension(() => pending)],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir: join(cwd, ".agent"),
		model: faux.getModel(),
		modelRuntime: runtime,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
	});
	return { faux, session };
}

const requestTexts = (messages: readonly { role: string; content?: unknown }[]) =>
	messages
		.filter((message) => message.role !== "system")
		.map((message) =>
			typeof message.content === "string"
				? message.content
				: (message.content as { type: string; text?: string }[])
						.map((part) => part.text ?? "")
						.join(""),
		);

const recordCount = (session: { sessionManager: SessionManager }) =>
	session.sessionManager
		.getBranch()
		.filter(
			(entry) =>
				entry.type === "custom_message" && entry.customType === SUBAGENT_MENTION_CUSTOM_TYPE,
		).length;

test("a tagged prompt is recorded as its run starts and the model sees the instruction right after it", async () => {
	const seen: string[][] = [];
	const details: SubagentMentionDetails = {
		text: "@scout map the repo",
		mentions: [{ name: "scout", system: "thinkrail", token: "scout" }],
	};
	const pending: PendingMention[] = [{ details, recorded: false }];
	const { faux, session } = await mentionSession(pending);
	faux.setResponses([
		(context) => {
			seen.push(requestTexts(context.messages));
			return fauxAssistantMessage("delegating");
		},
	]);
	try {
		await session.prompt(details.text);
		expect(pending[0]?.recorded).toBe(true);
		const request = seen[0] ?? [];
		expect(request).toHaveLength(2);
		expect(request[0]).toContain("@scout map the repo");
		expect(request[1]).toContain("You must delegate");
		expect(request[1]).toContain('subagent_type "scout"');
		expect(recordCount(session)).toBe(1);
	} finally {
		session.dispose();
	}
});

test("a steered message whose record has not landed yet still carries the instruction, recorded once", async () => {
	const seen: string[][] = [];
	const pending: PendingMention[] = [
		{
			details: {
				text: "@designer polish it",
				mentions: [{ name: "designer", system: "pi", token: "designer" }],
			},
			recorded: true,
		},
	];
	const { faux, session } = await mentionSession(pending);
	faux.setResponses([
		(context) => {
			seen.push(requestTexts(context.messages));
			return fauxAssistantMessage("ok");
		},
	]);
	try {
		await session.prompt("@designer polish it");
		expect(seen[0]?.[1]).toContain('`subagent` tool with agent "designer"');
		expect(recordCount(session)).toBe(0);
	} finally {
		session.dispose();
	}
});

test("an untagged message reaches the model unchanged", async () => {
	const seen: string[][] = [];
	const { faux, session } = await mentionSession([]);
	faux.setResponses([
		(context) => {
			seen.push(requestTexts(context.messages));
			return fauxAssistantMessage("ok");
		},
	]);
	try {
		await session.prompt("plain @src/file.ts question");
		expect(seen[0]).toHaveLength(1);
	} finally {
		session.dispose();
	}
});

test("each message claims one unrecorded tag set, matching image-hint suffixes too", () => {
	const details = (text: string): SubagentMentionDetails => ({
		text,
		mentions: [{ name: "a", system: "pi", token: "a" }],
	});
	const pending: PendingMention[] = [
		{ details: details("@a go"), recorded: false },
		{ details: details("@a go"), recorded: false },
	];
	expect(claimPendingMention(pending, "@a go\n\n[resized]")).toBe(pending[0]);
	expect(claimPendingMention(pending, "@a go")).toBe(pending[1]);
	expect(claimPendingMention(pending, "@a go")).toBeUndefined();
	expect(claimPendingMention(pending, "other")).toBeUndefined();
});

test("tagging keeps the transcript's system-message history, so session-reusing providers see a stable prefix", async () => {
	const pending: PendingMention[] = [];
	const { faux, session } = await mentionSession(pending);
	const systemPositions: number[][] = [];
	const capture = (context: { messages: readonly { role: string }[] }) => {
		systemPositions.push(
			context.messages.flatMap((message, index) => (message.role === "system" ? [index] : [])),
		);
		return fauxAssistantMessage("ok");
	};
	faux.setResponses([capture, capture]);
	try {
		await session.prompt("first, untagged");
		session.setActiveToolsByName(session.getActiveToolNames().slice(1));
		pending.push({
			details: {
				text: "@scout look",
				mentions: [{ name: "scout", system: "thinkrail", token: "scout" }],
			},
			recorded: false,
		});
		await session.prompt("@scout look");
		const [, tagged] = systemPositions;
		expect(tagged?.[0]).toBe(0);
		expect(tagged?.length).toBeGreaterThan(1);
	} finally {
		session.dispose();
	}
});
