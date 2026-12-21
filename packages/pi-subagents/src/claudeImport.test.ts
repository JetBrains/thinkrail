import { expect, test } from "bun:test";
import { authorAgentDefinition } from "./authoring";
import { translateClaudeAgent } from "./claudeImport";

test("a Claude Code agent maps its tools, model, plan mode, turns and skills", () => {
	const imported = translateClaudeAgent(
		`---
name: Code Reviewer
description: "Reviews code.\\n\\n<example>user: review this</example>"
tools: Read, Grep, Glob, LS, Bash, WebFetch, mcp__github__get_pr, TodoWrite
model: haiku
permissionMode: plan
maxTurns: 12
skills:
  - review
  - "lint"
color: purple
---

You review code.
`,
		"code-reviewer.md",
	);
	expect(imported.problems).toEqual([]);
	expect(imported.draft).toEqual({
		name: "code-reviewer",
		description: "Reviews code. <example>user: review this</example>",
		tools: ["read", "grep", "find", "ls", "bash", "fetch_content"],
		modelTier: "fast",
		access: "read-only",
		maxTurns: 12,
		skills: ["review", "lint"],
		systemPrompt: "You review code.",
	});
	expect(imported.dropped.map((field) => field.key)).toEqual([
		"mcp__github__get_pr",
		"TodoWrite",
		"color: purple",
	]);
	if (imported.draft) expect(authorAgentDefinition(imported.draft).problems).toEqual([]);
});

test("disallowedTools subtract from the listed tools or from everything", () => {
	const listed = translateClaudeAgent(
		"---\nname: a\ndescription: d\ntools: Read, Edit, Write, Bash\ndisallowedTools: Bash\n---\nbody",
	);
	expect(listed.draft?.tools).toEqual(["read", "edit", "write"]);
	const inherited = translateClaudeAgent(
		"---\nname: a\ndescription: d\ndisallowedTools: [Write, Edit, MultiEdit, Bash]\n---\nbody",
	);
	expect(inherited.draft?.tools).toEqual([
		"read",
		"grep",
		"find",
		"ls",
		"fetch_content",
		"web_search",
	]);
	const all = translateClaudeAgent("---\nname: a\ndescription: d\n---\nbody");
	expect(all.draft?.tools).toBeUndefined();
	expect(all.draft?.access).toBeUndefined();
});

test("models: haiku is the fast tier, opus the strongest, sonnet and inherit the chat's, ids pin", () => {
	const model = (value: string) =>
		translateClaudeAgent(`---\nname: a\ndescription: d\nmodel: ${value}\n---\nbody`);
	expect(model("haiku").draft?.modelTier).toBe("fast");
	expect(model("opus").draft?.modelTier).toBe("strongest");
	expect(model("inherit").draft).not.toHaveProperty("model");
	const sonnet = model("sonnet");
	expect(sonnet.draft).not.toHaveProperty("modelTier");
	expect(sonnet.dropped.map((field) => field.key)).toEqual(["model: sonnet"]);
	expect(model("claude-sonnet-4-5").draft?.model).toBe("claude-sonnet-4-5");
});

test("Task becomes spawning; worktree isolation runs isolated; hooks, memory, background, MCP servers and other modes are dropped", () => {
	const imported = translateClaudeAgent(`---
name: lead
description: >
  Leads the work
  and delegates.
tools: Read, Task
permissionMode: acceptEdits
background: true
isolation: worktree
memory: project
mcpServers:
  - github
hooks:
  PreToolUse: []
effort: high
---
Lead.`);
	expect(imported.draft).toMatchObject({
		name: "lead",
		description: "Leads the work and delegates.",
		tools: ["read"],
		access: "isolated",
		spawnDepth: 1,
		spawnAgents: "all",
	});
	expect(imported.dropped.map((field) => field.key.split(":")[0])).toEqual([
		"permissionMode",
		"background",
		"memory",
		"mcpServers",
		"hooks",
		"effort",
	]);
});

test("isolation under plan mode, or other than worktree, is dropped", () => {
	const plan = translateClaudeAgent(
		"---\nname: p\ndescription: d\npermissionMode: plan\nisolation: worktree\n---\nPlan.",
	);
	expect(plan.draft?.access).toBe("read-only");
	expect(plan.dropped.map((field) => field.key)).toEqual(["isolation: worktree"]);
	const other = translateClaudeAgent("---\nname: o\ndescription: d\nisolation: none\n---\nGo.");
	expect(other.draft).not.toHaveProperty("access");
	expect(other.dropped.map((field) => field.key)).toEqual(["isolation: none"]);
});

test("a file without a name takes its file name; missing pieces are problems", () => {
	expect(translateClaudeAgent("---\ndescription: d\n---\nbody", "My_Helper.md").draft?.name).toBe(
		"my-helper",
	);
	expect(translateClaudeAgent("no frontmatter").problems.map((p) => p.code)).toEqual([
		"no-frontmatter",
	]);
	expect(
		translateClaudeAgent("---\nname: a\n---\n").problems.map((problem) => problem.code),
	).toEqual(["missing-description", "missing-prompt"]);
});
