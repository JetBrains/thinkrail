import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_AGENTS } from "./builtins";
import { discoverAgentDefinitions, parseAgentDefinition } from "./definitions";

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
			"relation: peer\naccess: isolated\nask: always\nspawn_depth: lots\nbackground_commands: yes\nmax_minutes: soon\n",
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

test("the builtin set is the settled four, all with prompts and descriptions", () => {
	expect(BUILTIN_AGENTS.map((d) => d.name)).toEqual(["scout", "planner", "worker", "reviewer"]);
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
