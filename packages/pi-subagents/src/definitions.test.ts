import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_AGENTS } from "./builtins";
import {
	agentDefinitionDirs,
	discoverAgentDefinitions,
	inspectAgentDefinition,
	listAgentDefinitions,
	MAX_AGENT_FILE_BYTES,
	parseAgentDefinition,
} from "./definitions";

function definitionFile(name: string, extra = ""): string {
	return `---\nname: ${name}\ndescription: A ${name} definition\n${extra}---\n\nDo ${name} things.\n`;
}

test("parses the full community frontmatter surface", () => {
	const parsed = parseAgentDefinition(
		`---
name: my-agent
description: Does things
tools: read, grep, find
model: claude-haiku-4-5
thinking: low
max_turns: 12
inherit_project_context: true
skills: [alpha, beta]
extensions: true
---

System prompt body.`,
		"personal",
		"/tmp/my-agent.md",
	);
	expect(parsed).toEqual({
		name: "my-agent",
		description: "Does things",
		source: "personal",
		filePath: "/tmp/my-agent.md",
		tools: ["read", "grep", "find"],
		model: "claude-haiku-4-5",
		thinking: "low",
		maxTurns: 12,
		inheritProjectContext: true,
		skills: ["alpha", "beta"],
		extensions: true,
		systemPrompt: "System prompt body.",
	});
});

test("quoted scalar values register unquoted — a quoted name must still match subagent_type", () => {
	const parsed = parseAgentDefinition(
		`---
name: "my-agent"
description: 'Does things'
model: "claude-haiku-4-5"
tools: "read", "grep"
---

Body.`,
		"personal",
	);
	expect(parsed?.name).toBe("my-agent");
	expect(parsed?.description).toBe("Does things");
	expect(parsed?.model).toBe("claude-haiku-4-5");
	expect(parsed?.tools).toEqual(["read", "grep"]);
});

test("a blank model field leaves the definition unpinned", () => {
	for (const extra of ["model:\n", 'model: ""\n', "model: '  '\n"]) {
		const parsed = parseAgentDefinition(definitionFile("blank", extra), "personal");
		expect(parsed?.name).toBe("blank");
		expect(parsed).not.toHaveProperty("model");
	}
});

test.each(["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const)(
	"definition thinking %s is preserved independently of a quoted model suffix",
	(thinking) => {
		const parsed = parseAgentDefinition(
			definitionFile("effort", `model: "openai/gpt-5:xhigh"\nthinking: ${thinking}\n`),
			"personal",
		);
		expect(parsed?.model).toBe("openai/gpt-5:xhigh");
		expect(parsed?.thinking).toBe(thinking);
	},
);

test("malformed definitions are skipped, never fatal", () => {
	expect(parseAgentDefinition("just a body", "personal")).toBeUndefined();
	expect(parseAgentDefinition("---\nname: x\n---\nbody", "personal")).toBeUndefined();
	expect(parseAgentDefinition("---\nname: x\ndescription: y\n---\n", "personal")).toBeUndefined();
	const parsed = parseAgentDefinition(
		"---\nname: x\ndescription: y\nthinking: turbo\nmax_turns: many\n---\nbody",
		"project",
	);
	expect(parsed?.thinking).toBeUndefined();
	expect(parsed?.maxTurns).toBeUndefined();
});

test("max_turns accepts only plain positive decimal integers", () => {
	const maxTurns = (value: string) =>
		parseAgentDefinition(`---\nname: x\ndescription: y\nmax_turns: ${value}\n---\nbody`, "project")
			?.maxTurns;
	expect(maxTurns("12")).toBe(12);
	for (const bad of ["3abc", "1.5", "1e3", "0x10", "-2", "0"]) {
		expect(maxTurns(bad)).toBeUndefined();
	}
});

test("capability keys parse from flat frontmatter", () => {
	const parsed = parseAgentDefinition(
		definitionFile(
			"capable",
			"relation: fork\naccess: edit\nask: user\nspawn_depth: 2\nspawn_agents: [scout, reviewer]\nbackground_commands: true\nmax_minutes: 7.5\n",
		),
		"personal",
	);
	expect(parsed).toMatchObject({
		relation: "fork",
		access: "edit",
		ask: "user",
		spawnDepth: 2,
		spawnAgents: ["scout", "reviewer"],
		backgroundCommands: true,
		maxMinutes: 7.5,
	});
	expect(
		parseAgentDefinition(definitionFile("any", "spawn_agents: all\n"), "personal")?.spawnAgents,
	).toBe("all");
});

test("invalid capability values fall to the most restrictive setting and never skip the file", () => {
	const parsed = parseAgentDefinition(
		definitionFile(
			"odd",
			"relation: peer\naccess: sideways\nask: always\nspawn_depth: lots\nbackground_commands: yes\nmax_minutes: soon\n",
		),
		"project",
	);
	expect(parsed?.name).toBe("odd");
	expect(parsed).toMatchObject({
		relation: "worker",
		access: "read-only",
		ask: "none",
		spawnDepth: 0,
		backgroundCommands: false,
	});
	expect(parsed?.maxMinutes).toBeUndefined();
	for (const bad of ["0", "-1", "0x10", "99999"]) {
		expect(
			parseAgentDefinition(definitionFile("m", `max_minutes: ${bad}\n`), "project")?.maxMinutes,
		).toBeUndefined();
	}
	const legacy = parseAgentDefinition(definitionFile("legacy", "tools: read, edit\n"), "personal");
	expect(legacy?.tools).toEqual(["read", "edit"]);
	expect(legacy?.access).toBeUndefined();
});

test("preset keys parse: relation auto, relations, verify, model tier and vendor, per-request cap", () => {
	const parsed = parseAgentDefinition(
		definitionFile(
			"preset",
			"relation: auto\nrelations: [worker, fork]\naccess: verify\nmodel_tier: fast\nmodel_vendor: other\nmax_per_request: 2\n",
		),
		"personal",
	);
	expect(parsed).toMatchObject({
		relation: "auto",
		relations: ["worker", "fork"],
		access: "verify",
		modelTier: "fast",
		modelVendor: "other",
		maxPerRequest: 2,
	});
	const odd = parseAgentDefinition(
		definitionFile(
			"odd-preset",
			"relations: [peer, sideways]\nmodel_tier: huge\nmodel_vendor: same\nmax_per_request: 0\n",
		),
		"personal",
	);
	expect(odd?.relations).toEqual(["worker"]);
	expect(odd?.modelTier).toBeUndefined();
	expect(odd?.modelVendor).toBeUndefined();
	expect(odd?.maxPerRequest).toBeUndefined();
	expect(
		parseAgentDefinition(definitionFile("empty", "relations: []\n"), "personal")?.relations,
	).toEqual(["worker"]);
});

test("model_invocable: false marks a user-only agent; any other value leaves it model-invocable", () => {
	const userOnly = parseAgentDefinition(
		definitionFile("auditor", "model_invocable: false\n"),
		"personal",
	);
	expect(userOnly?.modelInvocable).toBe(false);
	for (const value of ["true", "no", "0"])
		expect(
			parseAgentDefinition(definitionFile("auditor", `model_invocable: ${value}\n`), "personal")
				?.modelInvocable,
		).toBeUndefined();
});

test("report: findings marks an agent whose report the embedder files; other values are ignored", () => {
	expect(
		parseAgentDefinition(definitionFile("checker", "report: findings\n"), "personal")?.report,
	).toBe("findings");
	expect(
		parseAgentDefinition(definitionFile("checker", "report: prose\n"), "personal")?.report,
	).toBeUndefined();
	expect(BUILTIN_AGENTS.find((definition) => definition.name === "reviewer")?.report).toBe(
		"findings",
	);
	expect(BUILTIN_AGENTS.filter((definition) => definition.report !== undefined)).toHaveLength(1);
});

test("discovery precedence: builtins > personal > project, first-name-wins (trust posture)", () => {
	const root = mkdtempSync(join(tmpdir(), "pi-subagents-defs-"));
	try {
		const agentDir = join(root, "agent");
		const cwd = join(root, "worktree");
		mkdirSync(join(agentDir, "agents"), { recursive: true });
		mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
		mkdirSync(join(cwd, ".agents", "agents"), { recursive: true });

		writeFileSync(join(cwd, ".pi", "agents", "scout.md"), definitionFile("scout"));
		writeFileSync(join(cwd, ".pi", "agents", "deploy.md"), definitionFile("deploy"));
		writeFileSync(join(cwd, ".pi", "agents", "repo-only.md"), definitionFile("repo-only"));
		writeFileSync(join(cwd, ".agents", "agents", "legacy.md"), definitionFile("legacy"));
		writeFileSync(join(agentDir, "agents", "deploy.md"), definitionFile("deploy"));

		const trusted = discoverAgentDefinitions({ cwd, agentDir, includeProject: true });
		const byName = new Map(trusted.map((d) => [d.name, d]));
		expect(byName.get("scout")?.source).toBe("builtin");
		expect(byName.get("deploy")?.source).toBe("personal");
		expect(byName.get("repo-only")?.source).toBe("project");
		expect(byName.get("legacy")?.source).toBe("project");

		const untrusted = discoverAgentDefinitions({ cwd, agentDir, includeProject: false });
		const untrustedNames = new Set(untrusted.map((d) => d.name));
		expect(untrustedNames.has("repo-only")).toBe(false);
		expect(untrustedNames.has("legacy")).toBe(false);
		expect(untrustedNames.has("deploy")).toBe(true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("inspection names every rejected or ignored value and what happens instead", () => {
	const { definition, problems } = inspectAgentDefinition(
		definitionFile(
			"odd",
			"relation: peer\nrelations: [fork, sideways]\naccess: sandbox\nask: always\nspawn_depth: lots\nbackground_commands: yes\nmax_turns: 0\nmax_minutes: soon\nthinking: turbo\nmodel_tier: huge\nmodel_vendor: same\nmax_per_request: -1\nmodel_invocable: no\nreport: prose\ninherit_project_context: maybe\nextensions: 1\ncolor: blue\n",
		),
		"project",
	);
	expect(definition?.name).toBe("odd");
	expect(problems.map((problem) => [problem.code, problem.key])).toEqual([
		["invalid-value", "model_vendor"],
		["invalid-value", "report"],
		["invalid-value", "model_invocable"],
		["invalid-value", "inherit_project_context"],
		["invalid-value", "extensions"],
		["invalid-value", "thinking"],
		["invalid-value", "max_turns"],
		["reserved-value", "relation"],
		["invalid-value", "relations"],
		["invalid-value", "access"],
		["invalid-value", "ask"],
		["invalid-value", "spawn_depth"],
		["invalid-value", "background_commands"],
		["invalid-value", "max_minutes"],
		["invalid-value", "model_tier"],
		["invalid-value", "max_per_request"],
	]);
	expect(problems.find((problem) => problem.key === "access")?.message).toBe(
		'access: "sandbox" is not a valid value; use read-only, verify, isolated or edit; it runs read-only.',
	);
	expect(inspectAgentDefinition(definitionFile("clean")).problems).toEqual([]);
	expect(inspectAgentDefinition("body only").problems.map((p) => p.code)).toEqual([
		"no-frontmatter",
	]);
	expect(
		inspectAgentDefinition("---\nname: x\n---\n").problems.map((problem) => problem.code),
	).toEqual(["missing-description", "missing-prompt"]);
});

test("the listing keeps shadowed, invalid, unreadable and oversized files with their problems", () => {
	const listing = listAgentDefinitions([
		{ source: "personal", filePath: "/a/agents/deploy.md", markdown: definitionFile("deploy") },
		{ source: "personal", filePath: "/a/agents/scout.md", markdown: definitionFile("scout") },
		{ source: "personal", filePath: "/a/agents/broken.md", markdown: "---\nname: broken\n---\n" },
		{ source: "project", filePath: "/w/.pi/agents/deploy.md", markdown: definitionFile("deploy") },
		{ source: "project", filePath: "/w/.pi/agents/raw.md", markdown: "no frontmatter" },
		{
			source: "project",
			filePath: "/w/.pi/agents/huge.md",
			problem: { code: "too-large", message: "too large" },
		},
	]);
	const files = listing.filter((entry) => entry.source !== "builtin");
	expect(
		files.map((entry) => [
			entry.name,
			entry.source,
			entry.shadowedBy,
			entry.definition !== undefined,
		]),
	).toEqual([
		["deploy", "personal", undefined, true],
		["scout", "personal", "builtin", true],
		["broken", "personal", undefined, false],
		["deploy", "project", "personal", true],
		["raw", "project", undefined, false],
		["huge", "project", undefined, false],
	]);
	expect(files.find((entry) => entry.name === "huge")?.problems.map((p) => p.code)).toEqual([
		"too-large",
	]);
	expect(listing.slice(0, BUILTIN_AGENTS.length).every((entry) => entry.source === "builtin")).toBe(
		true,
	);
});

test("discovery skips a file over the size cap like a malformed one", () => {
	const root = mkdtempSync(join(tmpdir(), "pi-subagents-size-"));
	try {
		const agentDir = join(root, "agent");
		mkdirSync(join(agentDir, "agents"), { recursive: true });
		writeFileSync(
			join(agentDir, "agents", "huge.md"),
			definitionFile("huge", `extra: ${"x".repeat(MAX_AGENT_FILE_BYTES)}\n`),
		);
		writeFileSync(join(agentDir, "agents", "small.md"), definitionFile("small"));
		const names = discoverAgentDefinitions({ cwd: root, agentDir, includeProject: false }).map(
			(definition) => definition.name,
		);
		expect(names).toContain("small");
		expect(names).not.toContain("huge");
		expect(agentDefinitionDirs({ cwd: root, agentDir, includeProject: true })).toEqual([
			{ source: "personal", dir: join(agentDir, "agents") },
			{ source: "project", dir: join(root, ".pi", "agents") },
			{ source: "project", dir: join(root, ".agents", "agents") },
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("the builtin set is the settled six, all with prompts and descriptions", () => {
	expect(BUILTIN_AGENTS.map((d) => d.name)).toEqual([
		"scout",
		"planner",
		"worker",
		"reviewer",
		"advisor",
		"researcher",
	]);
	for (const definition of BUILTIN_AGENTS) {
		expect(definition.source).toBe("builtin");
		expect(definition.description.length).toBeGreaterThan(20);
		expect(definition.systemPrompt.length).toBeGreaterThan(100);
	}
	for (const name of ["scout", "planner", "reviewer"]) {
		const tools = BUILTIN_AGENTS.find((d) => d.name === name)?.tools ?? [];
		expect(tools).not.toContain("write");
		expect(tools).not.toContain("edit");
	}
	expect(BUILTIN_AGENTS.find((d) => d.name === "scout")?.tools).toContain("bash");
	expect(BUILTIN_AGENTS.find((d) => d.name === "planner")?.tools).not.toContain("bash");
	for (const definition of BUILTIN_AGENTS) expect(definition.extensions).toBe(true);
	for (const name of ["scout", "planner", "reviewer"]) {
		expect(BUILTIN_AGENTS.find((d) => d.name === name)?.tools).toContain("spec_grep");
	}
	expect(BUILTIN_AGENTS.find((d) => d.name === "scout")?.tools).toContain("web_search");
	expect(BUILTIN_AGENTS.find((d) => d.name === "planner")?.tools).not.toContain("web_search");
});

function preset(name: string) {
	const definition = BUILTIN_AGENTS.find((candidate) => candidate.name === name);
	if (!definition) throw new Error(`Missing builtin ${name}`);
	return definition;
}

test("the round-8 presets carry their relation, access, tools, model policy and prompts", () => {
	expect(preset("scout")).toMatchObject({ modelTier: "fast", maxTurns: 30, maxMinutes: 10 });
	expect(preset("planner")).toMatchObject({ relation: "auto", thinking: "high", ask: "parent" });
	expect(preset("planner").tools).toContain("write_plan");
	expect(preset("planner").systemPrompt).toContain("write_plan");
	expect(preset("planner").systemPrompt).toContain("up to 4 scouts");
	expect(preset("worker").spawnAgents).toEqual(["scout", "researcher", "advisor"]);
	expect(preset("reviewer")).toMatchObject({
		relations: ["worker"],
		access: "verify",
		modelTier: "strongest",
		modelVendor: "other",
		thinking: "high",
		spawnAgents: ["scout"],
	});
	expect(preset("reviewer").systemPrompt).toContain("Verified, Refuted or Unverifiable");
	const advisor = preset("advisor");
	expect(advisor).toMatchObject({
		relation: "fork",
		access: "read-only",
		maxPerRequest: 3,
		modelTier: "strongest",
		modelVendor: "other",
		thinking: "max",
	});
	for (const tool of ["bash", "web_search", "fetch_content", "write", "edit"])
		expect(advisor.tools).not.toContain(tool);
	expect(advisor.systemPrompt).toContain("400 words");
	expect(advisor.systemPrompt).toContain("read the files");
	const researcher = preset("researcher");
	expect(researcher).toMatchObject({ access: "read-only", modelTier: "fast", spawnDepth: 0 });
	for (const tool of ["bash", "web_search", "fetch_content", "clone_repo"])
		expect(researcher.tools).toContain(tool);
	expect(researcher.systemPrompt).toContain("fetch_content");
	expect(researcher.systemPrompt).toContain("glab");
});

test("the builtin worker leaves changes uncommitted and is forbidden from mutating git", () => {
	const worker = BUILTIN_AGENTS.find((definition) => definition.name === "worker");
	expect(worker?.systemPrompt).toContain("UNCOMMITTED");
	expect(worker?.systemPrompt).toMatch(/never run `git commit`/i);
	expect(worker?.systemPrompt).toContain("git add");
	expect(worker?.systemPrompt).toContain("git push");
	// bash stays available for tests/typecheck/lint (worker inherits pi's default tool set).
	expect(worker?.tools).toBeUndefined();
});

test("the builtin reviewer carries the portable review contract", () => {
	const reviewer = BUILTIN_AGENTS.find((definition) => definition.name === "reviewer");
	expect(reviewer?.inheritProjectContext).toBe(true);
	for (const phrase of [
		"introduced or materially worsened",
		"exact installed implementation",
		"Try to disprove every candidate finding",
		"reachable failure scenario",
		"No existing mitigation",
		"Deduplicate by root cause",
		"Verdict: Approve",
		"Verdict: Request changes",
	]) {
		expect(reviewer?.systemPrompt).toContain(phrase);
	}
	expect(reviewer?.systemPrompt).not.toContain("should-fix");
});
