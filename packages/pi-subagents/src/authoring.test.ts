import { expect, test } from "bun:test";
import {
	type AgentDraft,
	agentNameProblem,
	authorAgentDefinition,
	draftOf,
	formatAgentDefinition,
	normalizeDraft,
} from "./authoring";
import { BUILTIN_AGENTS } from "./builtins";
import { inspectAgentDefinition } from "./definitions";
import { previewSubagent } from "./preview";
import { AGENT_TEMPLATES } from "./templates";

const FULL: AgentDraft = {
	name: "full-agent",
	description: "Covers every key: including a colon and # hash",
	tools: ["read", "grep", "bash", "write_plan"],
	model: "anthropic/claude-sonnet-4-5:high",
	modelTier: "strongest",
	modelVendor: "other",
	thinking: "xhigh",
	relation: "auto",
	relations: ["worker", "fork"],
	access: "verify",
	ask: "parent",
	spawnDepth: 2,
	spawnAgents: ["scout", "researcher"],
	backgroundCommands: false,
	maxTurns: 25,
	maxMinutes: 7.5,
	maxPerRequest: 3,
	modelInvocable: false,
	report: "findings",
	inheritProjectContext: true,
	skills: ["alpha", "beta"],
	extensions: true,
	systemPrompt: "Line one.\n\nLine two with --- inside.",
};

test("every key survives format → inspect unchanged", () => {
	const authored = authorAgentDefinition(FULL);
	expect(authored.problems).toEqual([]);
	expect(authored.definition && draftOf(authored.definition)).toEqual(FULL);
	expect(authored.markdown).toContain(
		'description: "Covers every key: including a colon and # hash"',
	);
	expect(authored.markdown).toContain("spawn_agents: scout, researcher");
	for (const variant of [
		{ ...FULL, spawnAgents: "all" as const, backgroundCommands: true, access: "edit" as const },
		{ ...FULL, tools: [], skills: [], spawnAgents: [] },
		{ ...FULL, description: '"Quoted" at the start', name: "q" },
		{ ...FULL, description: "'single' and \"double\" quotes" },
	]) {
		const again = authorAgentDefinition(variant);
		expect(again.problems).toEqual([]);
		expect(again.definition && draftOf(again.definition)).toEqual(normalizeDraft(variant));
	}
});

test("rewriting keeps unknown keys, comments and their order, and drops removed keys with their lines", () => {
	const existing = `---
# owned by the platform team
name: old
color: blue
tools:
  - read
  - grep
hooks:
  pre: echo hi
description: Old text
model: gpt-5
thinking: low
thinking: high
---

Old prompt.
`;
	const markdown = formatAgentDefinition(
		{ name: "renamed", description: "New text", tools: ["read"], systemPrompt: "New prompt." },
		existing,
	);
	expect(markdown).toBe(`---
# owned by the platform team
name: renamed
color: blue
tools: read
hooks:
  pre: echo hi
description: New text
---

New prompt.
`);
	expect(inspectAgentDefinition(markdown).definition?.tools).toEqual(["read"]);
	const crlf = formatAgentDefinition(
		{ name: "a", description: "b", systemPrompt: "c" },
		"---\r\nname: a\r\nx: y\r\n---\r\nbody",
	);
	expect(crlf).toBe("---\r\nname: a\r\nx: y\r\ndescription: b\r\n---\r\n\r\nc\r\n");
});

test("authoring reports the parser's problems for values it would ignore or lower", () => {
	const authored = authorAgentDefinition({
		name: "bad",
		description: "Bad values",
		maxTurns: 0,
		maxMinutes: 99_999,
		systemPrompt: "Body.",
	});
	expect(authored.problems.map((problem) => [problem.code, problem.key])).toEqual([
		["invalid-value", "max_turns"],
		["invalid-value", "max_minutes"],
	]);
	const empty = authorAgentDefinition({ name: "x", description: " ", systemPrompt: "" });
	expect(empty.definition).toBeUndefined();
	expect(empty.problems.map((problem) => problem.code)).toEqual([
		"missing-description",
		"missing-prompt",
	]);
	const multiline = authorAgentDefinition({
		name: "m",
		description: "first line\nsecond line",
		systemPrompt: "p",
	});
	expect(multiline.definition?.description).toBe("first line second line");
	expect(multiline.problems).toEqual([]);
});

test("names: lowercase letters, digits and hyphens, at most 64", () => {
	for (const good of ["a", "debugger", "test-runner-2", "x".repeat(64)])
		expect(agentNameProblem(good)).toBeUndefined();
	for (const bad of ["", "-lead", "Upper", "has space", "dots.md", "x".repeat(65), "../up"])
		expect(agentNameProblem(bad)?.code).toBe("name-format");
});

test("the templates author cleanly with the design's profiles", () => {
	expect(AGENT_TEMPLATES.map((template) => template.name)).toEqual([
		"debugger",
		"security-auditor",
		"docs-writer",
		"test-runner",
	]);
	for (const template of AGENT_TEMPLATES) {
		expect(agentNameProblem(template.name)).toBeUndefined();
		expect(BUILTIN_AGENTS.some((builtin) => builtin.name === template.name)).toBe(false);
		expect(authorAgentDefinition(template).problems).toEqual([]);
	}
	const byName = new Map(AGENT_TEMPLATES.map((template) => [template.name, template]));
	expect(byName.get("debugger")).toMatchObject({
		access: "edit",
		ask: "parent",
		spawnAgents: ["scout"],
		backgroundCommands: true,
		maxTurns: 60,
		maxMinutes: 20,
		thinking: "high",
	});
	expect(byName.get("security-auditor")).toMatchObject({
		access: "read-only",
		ask: "none",
		modelTier: "strongest",
		maxTurns: 40,
	});
	expect(byName.get("docs-writer")?.access).toBeUndefined();
	expect(byName.get("docs-writer")?.tools).not.toContain("bash");
	expect(byName.get("test-runner")).toMatchObject({ access: "verify", modelTier: "fast" });
});

const MODELS = [
	{ provider: "anthropic", id: "claude-opus-4-5", reasoning: true, cost: { input: 5, output: 25 } },
	{ provider: "anthropic", id: "claude-haiku-4-5", cost: { input: 1, output: 5 } },
	{ provider: "openai", id: "gpt-5", reasoning: true, cost: { input: 2, output: 10 } },
	{ provider: "openai", id: "gpt-5-mini", cost: { input: 0.5, output: 2 } },
];

test("the preview clamps to the live ceiling and names every lowered value", () => {
	const debuggerDraft = AGENT_TEMPLATES.find((template) => template.name === "debugger");
	if (!debuggerDraft) throw new Error("debugger template missing");
	const preview = previewSubagent(
		{ ...debuggerDraft, source: "personal" },
		{
			ceiling: { access: "read-only", depth: 1, backgroundCommands: false, peers: true, turns: 30 },
			availableModels: MODELS,
			guardedBash: true,
		},
	);
	expect(preview.effective).toMatchObject({
		access: "read-only",
		ask: "parent",
		spawn: { depth: 0 },
		backgroundCommands: false,
		budget: { turns: 30, minutes: 20 },
	});
	expect(preview.lowered).toEqual([
		{ field: "access", from: "edit", to: "read-only" },
		{ field: "spawn_depth", from: "1", to: "0" },
		{ field: "background_commands", from: "true", to: "false" },
		{ field: "max_turns", from: "60", to: "30" },
	]);
	expect(preview.tools).toEqual([...READ_ONLY_WITH_BASH, "ask_parent"]);
	expect(preview.model).toEqual({ kind: "parent" });
	expect(preview.thinking).toBe("high");
	expect(preview.peers).toBe(true);
	const accessOnly = previewSubagent(
		{ ...debuggerDraft, source: "personal" },
		{
			ceiling: { access: "read-only", depth: 2, backgroundCommands: true },
			availableModels: MODELS,
		},
	);
	expect(accessOnly.effective.backgroundCommands).toBe(false);
	expect(accessOnly.lowered.map((value) => value.field)).toEqual(["access"]);
});

const READ_ONLY_WITH_BASH = [
	"read",
	"grep",
	"find",
	"ls",
	"spec_search",
	"spec_grep",
	"spec_get",
	"spec_graph",
	"spec_validate",
	"web_search",
	"fetch_content",
	"get_search_content",
	"source_check",
	"bash",
];

test("the preview resolves pins and tiers and keeps an inferred tool list exactly", () => {
	const ceiling = { access: "edit" as const, depth: 2, backgroundCommands: true };
	const docs = AGENT_TEMPLATES.find((template) => template.name === "docs-writer");
	if (!docs) throw new Error("docs-writer template missing");
	const docsPreview = previewSubagent(
		{ ...docs, source: "personal" },
		{ ceiling, availableModels: MODELS },
	);
	expect(docsPreview.effective.access).toBe("edit");
	expect(docsPreview.tools).toEqual([...(docs.tools ?? []), "ask_parent"]);
	expect(docsPreview.lowered).toEqual([]);
	expect(docsPreview.peers).toBe(false);
	const base = { name: "p", description: "d", systemPrompt: "s", source: "personal" as const };
	expect(
		previewSubagent({ ...base, model: "opus" }, { ceiling, availableModels: MODELS }).model,
	).toEqual({
		kind: "pinned",
		ref: "opus",
		model: { provider: "anthropic", id: "claude-opus-4-5" },
	});
	expect(
		previewSubagent({ ...base, model: "llama" }, { ceiling, availableModels: MODELS }).model,
	).toEqual({ kind: "pinned", ref: "llama", problem: "missing" });
	expect(
		previewSubagent({ ...base, model: "gpt" }, { ceiling, availableModels: MODELS }).model,
	).toMatchObject({ kind: "pinned", problem: "ambiguous" });
	expect(
		previewSubagent(
			{ ...base, modelTier: "strongest", modelVendor: "other" },
			{
				ceiling,
				availableModels: MODELS,
				parent: { provider: "anthropic", id: "claude-opus-4-5" },
				tierModel: (request) =>
					request.vendor === "other" ? { model: { provider: "openai", id: "gpt-5" } } : undefined,
			},
		).model,
	).toEqual({
		kind: "tier",
		tier: "strongest",
		vendor: "other",
		model: { provider: "openai", id: "gpt-5" },
	});
});
