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
import {
	type AgentMessage,
	type RecordedSubagentMention,
	SUBAGENT_MENTION_CUSTOM_TYPE,
} from "@thinkrail/contracts";
import {
	agentSummary,
	createMentionTracker,
	listPiAgents,
	type MentionTracker,
	mentionInstruction,
	mentionRecord,
	mergeMentionAgents,
	piSubagentsRoot,
	subagentMentionsExtension,
	type TagBinding,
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

test("a name that is not one token is quoted, and one that cannot be written is left out", () => {
	const merged = mergeMentionAgents(
		[{ name: "scout", description: "a" }],
		[
			{ name: "scout dev", description: "b" },
			{ name: 'say "hi"', description: "c" },
		],
	);
	expect(merged.map((agent) => agent.token)).toEqual(['"scout dev"', "scout"]);
});

const tag = (name: string, system: "pi" | "thinkrail" = "thinkrail"): RecordedSubagentMention => ({
	name,
	system,
	token: name,
	spellings: [name],
});

test("only mentions the catalog still offers are kept, once per agent, with the spellings the message used", () => {
	const catalog = mergeMentionAgents(
		[{ name: "reviewer", description: "a" }],
		[{ name: "reviewer", description: "b", filePath: "/p/reviewer.md" }],
	);
	expect(
		validateMentions(
			[
				{ name: "reviewer", system: "pi", spellings: ["reviewer"] },
				{ name: "reviewer", system: "pi", spellings: ["pi/reviewer", "scout", '"reviewer'] },
				{ name: "reviewer", system: "thinkrail" },
				{ name: "ghost", system: "pi", spellings: ["ghost"] },
			],
			catalog,
		),
	).toEqual([
		{
			name: "reviewer",
			system: "pi",
			token: "pi/reviewer",
			spellings: ["reviewer", "pi/reviewer"],
		},
		{ name: "reviewer", system: "thinkrail", token: "thinkrail/reviewer", spellings: [] },
	]);
	expect(validateMentions(undefined, catalog)).toEqual([]);
});

test("the instruction names each agent's tool and asks for parallel runs when several are tagged", () => {
	const one = mentionInstruction([tag("scout")]);
	expect(one).toContain('`Agent` tool with subagent_type "scout"');
	expect(one).not.toContain("parallel");
	const two = mentionInstruction([tag("scout"), tag("designer", "pi")]);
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

const userMessage = (text: string, timestamp: number, images = false): AgentMessage => ({
	role: "user",
	content: [
		{ type: "text", text },
		...(images ? [{ type: "image" as const, data: "AA==", mimeType: "image/png" }] : []),
	],
	timestamp,
});

const binding = (tracker: MentionTracker, key: object, mentions: RecordedSubagentMention[]) => {
	const bound: TagBinding = { mentions, state: "waiting" };
	tracker.bind(key, bound);
	return bound;
};

test("a send's own message claims its tags whatever its text became, and only once", async () => {
	const tracker = createMentionTracker();
	const stage = {};
	const bound = binding(tracker, stage, [tag("scout")]);
	const expanded = userMessage(
		'<skill name="setting-up-a-project">...</skill>\n\n@scout inspect',
		10,
	);
	const claimed = await tracker.submitWith(bound, async () => tracker.claim("s", expanded));
	expect(claimed).toEqual({ messageTimestamp: 10, mentions: [tag("scout")] });
	expect(tracker.claimedFor("s")).toEqual([claimed as NonNullable<typeof claimed>]);
	expect(
		await tracker.submitWith(bound, async () => tracker.claim("s", userMessage("x", 11))),
	).toBeUndefined();
	tracker.landed("s", claimed as NonNullable<typeof claimed>);
	expect(tracker.claimedFor("s")).toEqual([]);
});

test("a queued send is claimed by the message pi delivers for it, never by a paragraph that only starts alike", () => {
	const tracker = createMentionTracker();
	const scoutOnly = {};
	const both = {};
	binding(tracker, scoutOnly, [tag("scout")]);
	binding(tracker, both, [tag("scout"), tag("planner")]);
	tracker.queue("s", scoutOnly, "@scout look");
	tracker.queue("s", both, "@scout look\n\n@planner plan");
	expect(tracker.claim("s", userMessage("@scout look\n\n@planner plan", 2))?.mentions).toEqual([
		tag("scout"),
		tag("planner"),
	]);
	expect(
		tracker.claim("s", userMessage("@scout look\n\n[Image resized]", 3, true))?.mentions,
	).toEqual([tag("scout")]);
	expect(tracker.claim("s", userMessage("@scout look", 4))).toBeUndefined();
});

test("a drained queue releases its tags; a requeued keeper takes them back, a refused send never keeps them", () => {
	const tracker = createMentionTracker();
	const removed = {};
	const kept = {};
	binding(tracker, removed, [tag("worker")]);
	binding(tracker, kept, [tag("scout")]);
	tracker.queue("s", removed, "@worker fix");
	tracker.queue("s", kept, "@scout map");
	tracker.drainQueued("s");
	tracker.queue("s", kept, "@scout map");
	expect(tracker.claim("s", userMessage("@worker fix", 1))).toBeUndefined();
	expect(tracker.claim("s", userMessage("@scout map", 2))?.mentions).toEqual([tag("scout")]);

	const refused = {};
	const refusedBinding = binding(tracker, refused, [tag("worker")]);
	tracker.queue("s", refused, "@worker again");
	tracker.withdraw("s", refusedBinding);
	expect(tracker.claim("s", userMessage("@worker again", 3))).toBeUndefined();
	tracker.forget("s");
	expect(tracker.claimedFor("s")).toEqual([]);
});

async function mentionSession() {
	const tracker = createMentionTracker();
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
		extensionFactories: [subagentMentionsExtension(() => tracker.claimedFor("s"))],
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
	session.subscribe((event) => {
		if (event.type === "message_start" && event.message.role === "user") {
			const claimed = tracker.claim("s", event.message);
			if (claimed) void session.sendCustomMessage(mentionRecord(claimed), { triggerTurn: false });
		}
	});
	const tagged = async (mentions: RecordedSubagentMention[], send: () => Promise<void>) => {
		const key = {};
		await tracker.submitWith(binding(tracker, key, mentions), send);
	};
	return { faux, session, tagged };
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

const respondWith =
	(seen: string[][]) => (context: { messages: readonly { role: string; content?: unknown }[] }) => {
		seen.push(requestTexts(context.messages));
		return fauxAssistantMessage("ok");
	};

test("a tagged prompt is recorded once and the model sees the instruction right after it", async () => {
	const seen: string[][] = [];
	const { faux, session, tagged } = await mentionSession();
	faux.setResponses([respondWith(seen), respondWith(seen)]);
	try {
		await tagged([tag("scout")], () => session.prompt("@scout map the repo"));
		const request = seen[0] ?? [];
		expect(request).toHaveLength(2);
		expect(request[0]).toContain("@scout map the repo");
		expect(request[1]).toContain("You must delegate");
		expect(request[1]).toContain('subagent_type "scout"');
		await session.prompt("thanks");
		expect(recordCount(session)).toBe(1);
		expect(seen[1]?.filter((text) => text.includes("You must delegate"))).toHaveLength(1);
	} finally {
		session.dispose();
	}
});

test("two messages that start alike each get only their own tags", async () => {
	const seen: string[][] = [];
	const { faux, session, tagged } = await mentionSession();
	faux.setResponses([respondWith(seen), respondWith(seen)]);
	try {
		await tagged([tag("scout")], () => session.prompt("@scout look"));
		await tagged([tag("scout"), tag("planner")], () =>
			session.prompt("@scout look\n\n@planner plan"),
		);
		const request = seen[1] ?? [];
		const instructions = request.filter((text) => text.includes("You must delegate"));
		expect(instructions).toHaveLength(2);
		expect(instructions[0]).not.toContain("planner");
		expect(instructions[1]).toContain('subagent_type "planner"');
		expect(request.indexOf(instructions[1] ?? "")).toBe(
			request.indexOf("@scout look\n\n@planner plan") + 1,
		);
	} finally {
		session.dispose();
	}
});

test("an untagged message reaches the model unchanged", async () => {
	const seen: string[][] = [];
	const { faux, session } = await mentionSession();
	faux.setResponses([respondWith(seen)]);
	try {
		await session.prompt("plain @src/file.ts question");
		expect(seen[0]).toHaveLength(1);
	} finally {
		session.dispose();
	}
});

test("tagging keeps the transcript's system-message history, so session-reusing providers see a stable prefix", async () => {
	const { faux, session, tagged } = await mentionSession();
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
		await tagged([tag("scout")], () => session.prompt("@scout look"));
		const [, taggedRequest] = systemPositions;
		expect(taggedRequest?.[0]).toBe(0);
		expect(taggedRequest?.length).toBeGreaterThan(1);
	} finally {
		session.dispose();
	}
});
