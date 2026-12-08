import { describe, expect, test } from "bun:test";
import {
	type AgentSession,
	formatSkillsForPrompt,
	type Skill,
} from "@earendil-works/pi-coding-agent";
import type { AgentMessage, ContextBreakdown, ContextCategoryId } from "@thinkrail/contracts";
import {
	buildContextBreakdown,
	type ContextBreakdownInput,
	contextBreakdownOf,
} from "./contextBreakdown";
import { SKILL_CARRYOVER_CUSTOM_TYPE } from "./skillCarryover";

const MODEL = { provider: "anthropic", id: "claude-x", name: "Claude X" };

function category(breakdown: ContextBreakdown, id: ContextCategoryId) {
	const found = breakdown.categories.find((entry) => entry.id === id);
	if (!found) throw new Error(`missing ${id}`);
	return found;
}

function sum(breakdown: ContextBreakdown): number {
	return breakdown.categories.reduce((acc, entry) => acc + entry.tokens, 0);
}

const SKILLS_SECTION = [
	"<skills>",
	"Intro text.",
	"<available_skills>",
	"  <skill>",
	"    <name>big-skill</name>",
	`    <description>${"d".repeat(400)}</description>`,
	"    <location>/s/big/SKILL.md</location>",
	"  </skill>",
	"  <skill>",
	"    <name>a&amp;b</name>",
	"    <description>small</description>",
	"    <location>/s/ab/SKILL.md</location>",
	"  </skill>",
	"</available_skills>",
	"</skills>",
].join("\n");

const PROJECT_SECTION = [
	"<project_context>",
	"Project-specific instructions and guidelines:",
	"",
	`<project_instructions path="/repo/AGENTS.md">\n${"a".repeat(800)}\n</project_instructions>`,
	"",
	`<project_instructions path="/repo/sub/AGENTS.md">\n${"b".repeat(80)}\n</project_instructions>`,
	"</project_context>",
].join("\n");

const TOOLS_SECTION =
	"<tools>\n- read: Read files\n- bash: Run commands\n\nAdditional tools may be available.\n</tools>";

function systemMessage(): AgentMessage {
	return {
		role: "system",
		content: "",
		sections: {
			preamble: "You are a coding assistant.",
			tools: TOOLS_SECTION,
			rules: "<rules>\n- Be concise\n</rules>",
			project_context: PROJECT_SECTION,
			skills: SKILLS_SECTION,
			artifacts: "<artifacts>\nKeep outputs in the artifacts folder.\n</artifacts>",
		},
		toolsAdded: [
			{ name: "read", description: "Read a file", parameters: { type: "object", properties: {} } },
			{
				name: "bash",
				description: "Run a command".repeat(20),
				parameters: { type: "object", properties: { command: { type: "string" } } },
			},
		],
		timestamp: 1,
	} as AgentMessage;
}

function conversation(): AgentMessage[] {
	return [
		systemMessage(),
		{ role: "user", content: "Please look at the repo", timestamp: 2 } as AgentMessage,
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "Let me read." },
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "/repo/src/big.ts" } },
				{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "rg   foo\n  --json" } },
			],
			timestamp: 3,
		} as unknown as AgentMessage,
		{
			role: "toolResult",
			toolCallId: "c1",
			toolName: "read",
			content: [{ type: "text", text: "x".repeat(4000) }],
			isError: false,
			timestamp: 4,
		} as AgentMessage,
		{
			role: "toolResult",
			toolCallId: "c2",
			toolName: "bash",
			content: [{ type: "text", text: "y".repeat(400) }],
			isError: false,
			timestamp: 5,
		} as AgentMessage,
		{
			role: "assistant",
			content: [{ type: "text", text: "Done reading." }],
			timestamp: 6,
		} as unknown as AgentMessage,
	];
}

function input(overrides: Partial<ContextBreakdownInput> = {}): ContextBreakdownInput {
	return {
		sessionId: "s1",
		cwd: "/repo",
		messages: conversation(),
		usage: { tokens: 50_000, contextWindow: 200_000, percent: 25 },
		model: MODEL,
		compaction: { enabled: true, reserveTokens: 16_384 },
		baseline: () => {
			throw new Error("baseline must not be read when the transcript has a system message");
		},
		...overrides,
	};
}

describe("buildContextBreakdown", () => {
	test("maps prompt sections, tool schemas and messages to categories that sum to pi's total", () => {
		const breakdown = buildContextBreakdown(input());
		expect(breakdown.exact).toBe(true);
		expect(breakdown.usedTokens).toBe(50_000);
		expect(sum(breakdown)).toBe(50_000);
		expect(breakdown.categories.map((entry) => entry.id)).toEqual([
			"system",
			"tools",
			"skills",
			"projectContext",
			"user",
			"assistant",
			"toolResults",
			"summary",
		]);
		for (const id of [
			"system",
			"tools",
			"skills",
			"projectContext",
			"user",
			"assistant",
			"toolResults",
		] as const) {
			expect(category(breakdown, id).tokens).toBeGreaterThan(0);
		}
		expect(category(breakdown, "summary").tokens).toBe(0);
		expect(category(breakdown, "tools").count).toBe(2);
		expect(category(breakdown, "tools").items.map((item) => item.label)).toEqual(["bash", "read"]);
		expect(category(breakdown, "skills").items.map((item) => item.label)).toEqual([
			"big-skill",
			"a&b",
		]);
		expect(category(breakdown, "projectContext").items.map((item) => item.label)).toEqual([
			"AGENTS.md",
			"sub/AGENTS.md",
		]);
		expect(category(breakdown, "toolResults").count).toBe(2);
		expect(category(breakdown, "assistant").count).toBe(2);
	});

	test("labels tool results by their call's main argument, heaviest first", () => {
		const results = category(buildContextBreakdown(input()), "toolResults");
		expect(results.items.map((item) => item.label)).toEqual([
			"read src/big.ts",
			"bash rg foo --json",
		]);
		expect(results.items[0]?.tokens ?? 0).toBeGreaterThan(results.items[1]?.tokens ?? 0);
	});

	test("keeps only the ten heaviest tool results as items", () => {
		const many: AgentMessage[] = [systemMessage()];
		for (let index = 0; index < 14; index++) {
			many.push({
				role: "toolResult",
				toolCallId: `c${index}`,
				toolName: `tool${index}`,
				content: [{ type: "text", text: "z".repeat(100 * (index + 1)) }],
				isError: false,
				timestamp: index,
			} as AgentMessage);
		}
		const results = category(buildContextBreakdown(input({ messages: many })), "toolResults");
		expect(results.count).toBe(14);
		expect(results.items).toHaveLength(10);
		expect(results.items[0]?.label).toBe("tool13");
	});

	test("computes the auto-compact buffer and free space from the window", () => {
		const breakdown = buildContextBreakdown(input());
		expect(breakdown.contextWindow).toBe(200_000);
		expect(breakdown.autoCompact).toEqual({ reserveTokens: 16_384, thresholdTokens: 183_616 });
		expect(breakdown.bufferTokens).toBe(16_384);
		expect(breakdown.freeTokens).toBe(200_000 - 50_000 - 16_384);
	});

	test("shrinks the buffer once usage passes the threshold and drops it when auto-compaction is off", () => {
		const near = buildContextBreakdown(
			input({ usage: { tokens: 190_000, contextWindow: 200_000, percent: 95 } }),
		);
		expect(near.bufferTokens).toBe(10_000);
		expect(near.freeTokens).toBe(0);
		const off = buildContextBreakdown(
			input({ compaction: { enabled: false, reserveTokens: 16_384 } }),
		);
		expect(off.autoCompact).toBeNull();
		expect(off.bufferTokens).toBe(0);
		expect(off.freeTokens).toBe(150_000);
	});

	test("falls back to the estimate when pi has no total, and to no window when the model is unknown", () => {
		const estimated = buildContextBreakdown(
			input({ usage: { tokens: null, contextWindow: 200_000, percent: null } }),
		);
		expect(estimated.exact).toBe(false);
		expect(estimated.usedTokens).toBe(sum(estimated));
		expect(estimated.contextWindow).toBe(200_000);

		const unknown = buildContextBreakdown(input({ usage: undefined, model: null }));
		expect(unknown.exact).toBe(false);
		expect(unknown.contextWindow).toBeNull();
		expect(unknown.autoCompact).toBeNull();
		expect(unknown.freeTokens).toBeNull();
		expect(unknown.bufferTokens).toBeNull();
	});

	test("counts summaries on their own and carried-over skills as skills", () => {
		const messages: AgentMessage[] = [
			systemMessage(),
			{
				role: "compactionSummary",
				summary: "s".repeat(2000),
				tokensBefore: 1,
				timestamp: 1,
			} as AgentMessage,
			{
				role: "custom",
				customType: SKILL_CARRYOVER_CUSTOM_TYPE,
				content: "k".repeat(400),
				display: false,
				timestamp: 2,
			} as AgentMessage,
			{
				role: "bashExecution",
				command: "ls",
				output: "o".repeat(40),
				exitCode: 0,
				cancelled: false,
				truncated: false,
				excludeFromContext: true,
				timestamp: 3,
			} as AgentMessage,
		];
		const breakdown = buildContextBreakdown(input({ messages, usage: undefined }));
		expect(category(breakdown, "summary").tokens).toBe(500);
		expect(category(breakdown, "summary").count).toBe(1);
		const skillsWithCarryover = category(breakdown, "skills").tokens;
		const withoutCarryover = buildContextBreakdown(
			input({ messages: [systemMessage()], usage: undefined }),
		);
		expect(skillsWithCarryover - category(withoutCarryover, "skills").tokens).toBe(100);
		expect(category(breakdown, "user").tokens).toBe(0);
	});

	test("estimates a baseline from the session's resources before the first prompt", () => {
		const skill = {
			name: "only-skill",
			description: "does things",
			filePath: "/s/only/SKILL.md",
		} as Skill;
		const breakdown = buildContextBreakdown(
			input({
				messages: [],
				usage: { tokens: null, contextWindow: 100_000, percent: null },
				baseline: () => ({
					systemPrompt: "p".repeat(4000),
					tools: [{ name: "read", description: "Read", parameters: { type: "object" } }],
					skillsListing: formatSkillsForPrompt([skill]),
					skillsSection: formatSkillsForPrompt([skill]),
					contextFiles: [{ path: "/elsewhere/AGENTS.md", content: "c".repeat(400) }],
				}),
			}),
		);
		expect(breakdown.exact).toBe(false);
		expect(category(breakdown, "tools").items.map((item) => item.label)).toEqual(["read"]);
		expect(category(breakdown, "skills").items.map((item) => item.label)).toEqual(["only-skill"]);
		expect(category(breakdown, "projectContext").items).toEqual([
			{
				label: "/elsewhere/AGENTS.md",
				tokens: Math.ceil(("/elsewhere/AGENTS.md".length + 400) / 4),
			},
		]);
		expect(category(breakdown, "system").tokens).toBeGreaterThan(0);
		expect(category(breakdown, "system").tokens).toBeLessThan(1000);
		expect(breakdown.usedTokens).toBe(sum(breakdown));
	});

	test("counts the skills section the first request will carry, carving pi's full listing out of the prompt", () => {
		const skills = ["kept", "dropped-a", "dropped-b"].map(
			(name) =>
				({
					name,
					description: "d".repeat(2000),
					filePath: `/s/${name}/SKILL.md`,
				}) as Skill,
		);
		const listing = formatSkillsForPrompt(skills);
		const section = `${formatSkillsForPrompt(skills.slice(0, 1)).trim()}\nOnly 1 of 3 skills are listed here.`;
		const breakdown = buildContextBreakdown(
			input({
				messages: [],
				usage: { tokens: null, contextWindow: 100_000, percent: null },
				baseline: () => ({
					systemPrompt: `preamble${listing}`,
					tools: [],
					skillsListing: listing,
					skillsSection: section,
					contextFiles: [],
				}),
			}),
		);
		const listed = category(breakdown, "skills");
		expect(listed.items.map((item) => item.label)).toEqual(["kept"]);
		expect(listed.count).toBe(1);
		expect(listed.tokens).toBeLessThan(Math.ceil(listing.length / 4) / 2);
		expect(category(breakdown, "system").tokens).toBe(Math.ceil("preamble".length / 4));
	});
});

describe("contextBreakdownOf", () => {
	test("resolves the auto-compact reserve for the selected model, as pi does, and names the routed one", () => {
		const selected = { provider: "virtual", id: "auto", name: "Auto" };
		const physical = { provider: "probe", id: "physical", name: "Physical" };
		const session = {
			model: selected,
			routedModel: { model: physical },
			settingsManager: {
				getCompactionSettings: (model: { id: string }) => ({
					enabled: true,
					reserveTokens: model.id === "physical" ? 40_000 : 16_384,
					keepRecentTokens: 20_000,
				}),
			},
			sessionManager: {
				getCwd: () => "/repo",
				buildSessionProjection: () => ({ messages: conversation() }),
			},
			getContextUsage: () => ({ tokens: 50_000, contextWindow: 100_000, percent: 50 }),
		} as unknown as AgentSession;
		const breakdown = contextBreakdownOf("s1", session);
		expect(breakdown.model).toEqual(physical);
		expect(breakdown.autoCompact).toEqual({ reserveTokens: 16_384, thresholdTokens: 83_616 });
	});
});
