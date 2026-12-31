import { expect, test } from "bun:test";
import type { SubagentDefinitions, SubagentDraft } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentEditorPage, type AgentEditorPageProps } from "./AgentDetail";
import { AgentImportPage } from "./AgentStarters";
import { AgentsList } from "./AgentsList";
import { AgentsSettings } from "./AgentsSettings";

const wrap = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

const DEFINITIONS: SubagentDefinitions = {
	personalDir: "/home/me/.pi/agent/agents",
	projectDir: "/w/.pi/agents",
	projectTrusted: false,
	agents: [
		{
			name: "scout",
			description: "Recon",
			source: "builtin",
			access: "read-only",
			spawnDepth: 0,
			backgroundCommands: false,
			status: "active",
			problems: [],
		},
		{
			name: "helper",
			description: "Helps",
			source: "personal",
			path: "/home/me/.pi/agent/agents/helper.md",
			access: "edit",
			spawnDepth: 1,
			backgroundCommands: true,
			status: "active",
			problems: [],
		},
		{
			name: "scout",
			description: "Project scout",
			source: "project",
			path: "/w/.pi/agents/scout.md",
			status: "shadowed",
			shadowedBy: "builtin",
			problems: [],
		},
		{
			name: "broken",
			description: "",
			source: "project",
			path: "/w/.pi/agents/broken.md",
			status: "invalid",
			problems: [
				{ code: "missing-description", key: "description", message: "description is missing." },
			],
		},
		{
			name: "team",
			description: "Team agent",
			source: "project",
			path: "/w/.pi/agents/team.md",
			status: "untrusted",
			problems: [],
		},
	],
};

const MENU = {
	templates: [{ name: "debugger", description: "Debugs", systemPrompt: "p" }],
	onBlank: () => {},
	onTemplate: () => {},
	onGenerate: () => {},
	onImport: () => {},
};

const list = (read: SubagentDefinitions | "loading" | "failed", hasWorkspace = true) =>
	wrap(
		<AgentsList
			read={read}
			disabledNames={["helper"]}
			hasWorkspace={hasWorkspace}
			menu={MENU}
			onOpen={() => {}}
			onToggle={() => {}}
			onRefresh={() => {}}
		/>,
	);

test("the list groups agents as Built in, Personal and This project with status chips and switches", () => {
	const markup = list(DEFINITIONS);
	const order = ["agents-group-builtin", "agents-group-personal", "agents-group-project"].map(
		(id) => markup.indexOf(`data-testid="${id}"`),
	);
	expect(order.every((index, position) => index > (order[position - 1] ?? -1))).toBe(true);
	expect(markup).toContain('data-testid="agents-new"');
	expect(markup).toContain("Shadowed by Built in");
	expect(markup).toContain("Can&#x27;t load");
	expect(markup).toContain("Project not trusted");
	expect(markup).toContain('data-testid="agents-project-untrusted"');
	expect(markup).toContain("Edit · Starts subagents 1 level down · Background commands");
	expect(markup).toContain("description is missing.");
	expect(markup).toMatch(/aria-checked="false"[^>]*data-testid="agent-toggle-helper"/);
	expect(markup).toMatch(/aria-checked="true"[^>]*data-testid="agent-toggle-team"/);
	expect(markup).not.toContain('data-testid="agent-toggle-broken"');
	expect(markup.match(/data-testid="agent-toggle-scout"/g)).toHaveLength(1);
	expect(markup).toContain('data-setting-id="subagent-roles"');
});

test("without a workspace there is no project group; loading and failures are explicit", () => {
	expect(list(DEFINITIONS, false)).not.toContain('data-testid="agents-group-project"');
	expect(list("loading")).toContain('data-testid="agents-loading"');
	expect(list("failed")).toContain('data-testid="agents-retry"');
	expect(list({ ...DEFINITIONS, agents: DEFINITIONS.agents.slice(0, 1) })).toContain(
		'data-testid="agents-empty-personal"',
	);
});

const DRAFT: SubagentDraft = { name: "helper", description: "Helps", systemPrompt: "Help." };

function saveDisabled(markup: string): boolean {
	const tag = markup.match(/<button[^>]*data-testid="agent-save"[^>]*>/)?.[0] ?? "";
	return / disabled=""/.test(tag);
}

const page = (props: Partial<AgentEditorPageProps> = {}) =>
	wrap(
		<AgentEditorPage
			title="helper"
			back={{ label: "Agents", onBack: () => {} }}
			source="personal"
			path="/home/me/.pi/agent/agents/helper.md"
			draft={DRAFT}
			editable
			dirty={false}
			saving={false}
			nameIssue={null}
			inspection={{ problems: [] }}
			inspecting={false}
			projectUntrusted={false}
			failure={null}
			agentNames={[]}
			settingFor={() => undefined}
			onChange={() => {}}
			onSave={() => {}}
			onRevert={() => {}}
			onReload={() => {}}
			onOverwrite={() => {}}
			onOpenFile={() => {}}
			onDuplicate={() => {}}
			onDelete={() => {}}
			onOpenSetting={() => {}}
			{...props}
		/>,
	);

test("a file's page: back row, path, Show in folder, Duplicate, Delete, the form, the panel and Save/Revert", () => {
	const markup = page();
	for (const id of [
		"settings-back",
		"agent-path",
		"agent-open-file",
		"agent-duplicate",
		"agent-delete",
		"agent-name",
		"agent-effective",
		"agent-save",
		"agent-revert",
	])
		expect(markup).toContain(`data-testid="${id}"`);
	expect(markup).toContain("Show in folder");
	expect(saveDisabled(markup)).toBe(true);
	expect(page({ source: "project", path: "/w/.pi/agents/team.md" })).toContain("Open file");
	expect(saveDisabled(page({ dirty: true }))).toBe(false);
	expect(saveDisabled(page({ dirty: true, nameIssue: "format" }))).toBe(true);
	expect(
		saveDisabled(
			page({
				dirty: true,
				inspection: { problems: [{ code: "missing-prompt", message: "x" }] },
			}),
		),
	).toBe(true);
	expect(saveDisabled(page({ dirty: true, draft: { ...DRAFT, model: " " } }))).toBe(true);
});

test("a built-in is read-only with Duplicate to customize and no Save", () => {
	const markup = page({ source: "builtin", path: undefined, editable: false, onDelete: undefined });
	expect(markup).toContain('data-testid="agent-builtin-notice"');
	expect(markup).toContain("Duplicate to customize");
	expect(markup).not.toContain('data-testid="agent-save"');
	expect(markup).not.toContain('data-testid="agent-delete"');
});

test("notices: untrusted project, changed on disk, a save error, what an import leaves out", () => {
	expect(page({ projectUntrusted: true })).toContain('data-testid="agent-untrusted-notice"');
	const changed = page({ failure: { kind: "changed" } });
	expect(changed).toContain('data-testid="agent-reload"');
	expect(changed).toContain('data-testid="agent-overwrite"');
	expect(page({ failure: { kind: "error", message: "disk full" } })).toContain("disk full");
	const imported = page({
		source: "new",
		path: undefined,
		dropped: [{ key: "color: red", reason: "agents have no color" }],
	});
	expect(imported).toContain('data-testid="agent-dropped-notice"');
	expect(imported).toContain("Create agent");
	expect(saveDisabled(imported)).toBe(false);
});

test("the import page previews each Claude Code agent with what it leaves out", () => {
	const markup = wrap(
		<AgentImportPage
			back={{ label: "Agents", onBack: () => {} }}
			starters={{
				templates: [],
				imports: [
					{
						path: "/w/.claude/agents/reviewer.md",
						origin: "project",
						draft: { name: "reviewer-x", description: "Reviews", systemPrompt: "p" },
						dropped: [{ key: "color: red", reason: "agents have no color" }],
						problems: [],
					},
				],
			}}
			onImport={() => {}}
		/>,
	);
	expect(markup).toContain('data-testid="agent-import-reviewer-x"');
	expect(markup).toContain("Left out: color: red");
	expect(
		wrap(
			<AgentImportPage
				back={{ label: "Agents", onBack: () => {} }}
				starters={{ templates: [], imports: [] }}
				onImport={() => {}}
			/>,
		),
	).toContain('data-testid="agent-import-empty"');
});

test("against a host without the editor the section keeps the plain roster", () => {
	const markup = wrap(<AgentsSettings />);
	expect(markup).toContain('data-testid="settings-agents"');
	expect(markup).toContain('data-testid="settings-agent-catalog"');
	expect(markup).not.toContain('data-testid="agents-new"');
});
