import { expect, test } from "bun:test";
import type { SubagentDraft, SubagentProblem } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentEditor, type AgentEditorProps } from "./AgentEditor";

const DRAFT: SubagentDraft = {
	name: "debugger",
	description: "Finds the cause",
	systemPrompt: "You debug.",
	access: "edit",
	ask: "parent",
	spawnDepth: 1,
	spawnAgents: ["scout"],
	backgroundCommands: true,
	maxTurns: 60,
	maxMinutes: 20,
	thinking: "high",
};

const render = (props: Partial<AgentEditorProps> = {}) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<AgentEditor
				draft={DRAFT}
				onChange={() => {}}
				nameIssue={null}
				problems={[]}
				agentNames={["scout", "researcher"]}
				{...props}
			/>
		</TooltipProvider>,
	);

const selected = (markup: string, testId: string) =>
	new RegExp(`aria-selected="true"[^>]*data-testid="${testId}"`).test(markup);

test("every frontmatter key has its field, filled from the draft", () => {
	const markup = render();
	expect(markup).toMatch(/data-testid="agent-name"[^>]*value="debugger"/);
	expect(markup).toContain("Finds the cause</textarea>");
	expect(markup).toContain("You debug.</textarea>");
	expect(selected(markup, "agent-access-edit")).toBe(true);
	expect(selected(markup, "agent-ask-parent")).toBe(true);
	expect(selected(markup, "agent-relation-worker")).toBe(true);
	expect(selected(markup, "agent-relations-any")).toBe(true);
	expect(selected(markup, "agent-model-inherit")).toBe(true);
	expect(markup).toMatch(/data-testid="agent-spawn-depth"[^>]*value="1"/);
	expect(markup).toMatch(/aria-pressed="true"[^>]*data-testid="agent-spawn-agent-scout"/);
	expect(markup).toMatch(/aria-pressed="false"[^>]*data-testid="agent-spawn-agent-researcher"/);
	expect(markup).toMatch(/aria-checked="true"[^>]*data-testid="agent-background"/);
	expect(markup).toMatch(/data-testid="agent-max_turns"[^>]*value="60"/);
	expect(markup).toMatch(/data-testid="agent-max_minutes"[^>]*value="20"/);
	expect(markup).toContain('data-testid="agent-thinking"');
	expect(markup).toContain('data-testid="agent-advanced"');
	const advanced = render({
		problems: [{ code: "invalid-value", key: "extensions", value: "1", message: "x" }],
	});
	for (const row of [
		"agent-tools-default",
		"agent-skills",
		"agent-inherit_project_context",
		"agent-extensions",
		"agent-model-invocable",
		"agent-report",
	])
		expect(advanced).toContain(`data-testid="${row}"`);
});

test("access offers verify and the inferred choice but not isolated; relation has no peer", () => {
	const markup = render();
	for (const id of ["inferred", "read-only", "verify", "edit"])
		expect(markup).toContain(`data-testid="agent-access-${id}"`);
	expect(markup).not.toContain("agent-access-isolated");
	for (const id of ["worker", "fork", "auto"])
		expect(markup).toContain(`data-testid="agent-relation-${id}"`);
	expect(markup).not.toContain("agent-relation-peer");
	const { access: _access, ...inferred } = DRAFT;
	expect(selected(render({ draft: inferred }), "agent-access-inferred")).toBe(true);
});

test("dependent fields follow their key: spawn agents, a specific model, the vendor preference", () => {
	const { spawnDepth: _depth, ...noSpawns } = DRAFT;
	const plain = render({ draft: noSpawns });
	expect(plain).not.toContain('data-testid="agent-spawn-agents"');
	expect(plain).toMatch(/data-testid="agent-model-vendor"[^>]*disabled=""/);
	const specific = render({ draft: { ...DRAFT, model: "" } });
	expect(specific).toContain('data-testid="agent-model-ref"');
	expect(specific).toContain('data-testid="agent-model-missing"');
	const tiered = render({ draft: { ...DRAFT, modelTier: "strongest", modelVendor: "other" } });
	expect(selected(tiered, "agent-model-strongest")).toBe(true);
	expect(tiered).toMatch(/aria-checked="true"[^>]*data-testid="agent-model-vendor"/);
	expect(tiered).not.toMatch(/data-testid="agent-model-vendor"[^>]*disabled=""/);
	const tools = render({
		draft: { ...DRAFT, tools: ["read", "custom_tool"] },
		problems: [{ code: "round-trip", key: "tools", message: "x" }],
	});
	expect(tools).toMatch(/aria-pressed="true"[^>]*data-testid="agent-tool-custom_tool"/);
	expect(tools).toMatch(/aria-pressed="false"[^>]*data-testid="agent-tool-bash"/);
});

test("problems show under their field and the name issue under the name", () => {
	const problems: SubagentProblem[] = [
		{ code: "invalid-value", key: "max_turns", value: "0", message: "x" },
		{ code: "missing-prompt", message: "x" },
	];
	const markup = render({ problems, nameIssue: "builtin", draft: { ...DRAFT, name: "scout" } });
	expect(markup).toContain("“0” isn&#x27;t a valid max_turns.");
	expect(markup).toContain("Write the prompt: what the agent does and what it reports.");
	expect(markup).toContain("A built-in agent is called “scout”. Pick another name.");
	expect(markup).toMatch(/aria-invalid="true"[^>]*data-testid="agent-name"/);
});

test("a built-in renders read-only; only a new agent chooses its scope", () => {
	const readOnly = render({ onChange: undefined });
	expect(readOnly).toMatch(
		/data-testid="agent-name"[^>]*readOnly=""|readonly=""[^>]*data-testid="agent-name"/,
	);
	expect(readOnly).toMatch(/data-testid="agent-background"[^>]*disabled=""/);
	expect(readOnly).not.toContain('data-testid="agent-scope"');
	const fresh = render({
		scope: { value: "project", projectAvailable: true, onChange: () => {} },
	});
	expect(selected(fresh, "agent-scope-project")).toBe(true);
	const noProject = render({
		scope: { value: "personal", projectAvailable: false, onChange: () => {} },
	});
	expect(noProject).toMatch(
		/aria-disabled="true"[^>]*data-testid="agent-scope-project"|disabled=""[^>]*data-testid="agent-scope-project"/,
	);
});
