import { expect, test } from "bun:test";
import { SUBAGENT_CATALOG_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentCatalogRows, AvailableAgents } from "./AvailableAgents";
import { SubagentSettings } from "./SubagentSettings";
import type { AgentCatalog } from "./useSubagentCatalog";

const render = (catalog: AgentCatalog, disabledNames: string[] = []) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<AgentCatalogRows
				catalog={catalog}
				disabledNames={disabledNames}
				onChange={() => {}}
				onRefresh={() => {}}
			/>
		</TooltipProvider>,
	);

test("catalog rows show metadata and global accessible switches without hiding disabled roles", () => {
	const markup = render(
		[
			{ name: "worker", description: "Implement a focused task", source: "builtin" },
			{
				name: "cheap-scout",
				description: "Gather context",
				source: "personal",
				model: "openai/example",
				thinking: "low",
			},
			{
				name: "repo-review",
				description: "Repository checks",
				source: "project",
				thinking: "high",
			},
		],
		["worker", "missing-role"],
	);
	expect(markup).toContain("Built-in");
	expect(markup).toContain("Personal");
	expect(markup).toContain("Project");
	expect(markup).toContain("Implement a focused task");
	expect(markup).toContain("Parent model unless selected at invocation");
	expect(markup).toContain("Pinned model");
	expect(markup).toContain('<code class="tr-code-text-small">openai/example</code>');
	expect(markup).toContain("Effort: low");
	expect(markup).toContain("Effort: high");
	expect(markup).toMatch(
		/role="switch"[^>]*aria-checked="false"[^>]*aria-label="Enable worker globally"/,
	);
	expect(markup).toMatch(
		/role="switch"[^>]*aria-checked="true"[^>]*aria-label="Enable cheap-scout globally"/,
	);
	expect(markup).toMatch(/data-changed="true" data-testid="agent-row-worker"/);
	expect(markup).not.toMatch(/data-changed="true" data-testid="agent-row-cheap-scout"/);
	expect(markup).toContain('aria-label="Reset worker to default"');
	expect(markup).not.toContain("missing-role");
	expect(markup).not.toContain("textarea");
});

test("rows from a capabilities host show each agent's access, spawns and background commands", () => {
	const markup = render([
		{
			name: "worker",
			description: "Work",
			source: "builtin",
			relation: "worker",
			access: "edit",
			spawnDepth: 1,
			backgroundCommands: true,
		},
		{
			name: "scout",
			description: "Explore",
			source: "builtin",
			relation: "worker",
			access: "read-only",
			spawnDepth: 0,
			backgroundCommands: false,
		},
		{
			name: "forker",
			description: "Fork",
			source: "personal",
			relation: "fork",
			access: "read-only",
			spawnDepth: 2,
			backgroundCommands: false,
		},
		{ name: "legacy", description: "Older host", source: "builtin" },
	]);
	expect(markup).toContain("Edit · Starts subagents 1 level down · Background commands");
	expect(markup).toContain("Read only · Starts no subagents · No background commands");
	expect(markup).toContain(
		"Starts from a copy of the chat · Read only · Starts subagents 2 levels down · No background commands",
	);
	expect(markup).not.toContain('data-testid="agent-capabilities-legacy"');
});

test("preset rows show auto relations, a worker-only reviewer, model tiers and the per-request cap", () => {
	const markup = render([
		{
			name: "planner",
			description: "Plan",
			source: "builtin",
			relation: "auto",
			access: "read-only",
			spawnDepth: 1,
			backgroundCommands: false,
		},
		{
			name: "reviewer",
			description: "Review",
			source: "builtin",
			relation: "worker",
			relations: ["worker"],
			access: "verify",
			spawnDepth: 1,
			backgroundCommands: false,
			modelTier: "strongest",
			modelVendor: "other",
		},
		{
			name: "advisor",
			description: "Advise",
			source: "builtin",
			relation: "fork",
			access: "read-only",
			spawnDepth: 0,
			backgroundCommands: false,
			modelTier: "strongest",
			modelVendor: "other",
			maxPerRequest: 3,
		},
		{
			name: "scout",
			description: "Explore",
			source: "builtin",
			relation: "worker",
			access: "read-only",
			spawnDepth: 0,
			backgroundCommands: false,
			modelTier: "fast",
		},
	]);
	expect(markup).toContain(
		"Forks from a chat, a worker below · Read only · Starts subagents 1 level down · No background commands",
	);
	expect(markup).toContain(
		"Always a fresh worker · Read and run checks · Starts subagents 1 level down · No background commands",
	);
	expect(markup).toContain(
		"Starts from a copy of the chat · Read only · Starts no subagents · No background commands · At most 3 per request",
	);
	expect(markup).toContain("Strongest model, other provider");
	expect(markup).toContain("Fast model");
});

test("defaults enable all discovered roles", () => {
	const catalog: AgentCatalog = [
		{ name: "worker", description: "Work", source: "builtin" },
		{ name: "scout", description: "Explore", source: "builtin" },
	];
	expect(render(catalog).match(/aria-checked="true"/g)).toHaveLength(2);
});

test("loading, empty and retryable read failures are explicit", () => {
	expect(render("loading")).toContain('aria-busy="true"');
	expect(render("loading")).toContain("Loading agents…");
	expect(render([])).toContain('data-testid="agents-empty"');
	expect(render("failed")).toContain('data-testid="agents-load-failed"');
	expect(render("failed")).toContain("Retry");
});

const page = (protocolVersion: number) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<SubagentSettings
				protocolVersion={protocolVersion}
				globalEnabled
				globalLimit={4}
				globalAccess="edit"
				workspace={null}
				onGlobalEnabledChange={() => {}}
				onWorkspaceEnabledChange={() => {}}
				onGlobalLimitChange={() => undefined}
				onWorkspaceLimitChange={() => {}}
				onGlobalAccessChange={() => {}}
				onWorkspaceAccessChange={() => {}}
				onManageAgents={() => {}}
			/>
		</TooltipProvider>,
	);

test("the page names another source of the sub-agent tools only when there is one", () => {
	const markup = (toolOwner?: string, globalEnabled = true) =>
		renderToStaticMarkup(
			<TooltipProvider>
				<SubagentSettings
					protocolVersion={SUBAGENT_CATALOG_PROTOCOL_VERSION}
					globalEnabled={globalEnabled}
					globalLimit={4}
					workspace={null}
					toolOwner={toolOwner}
					onGlobalEnabledChange={() => {}}
					onWorkspaceEnabledChange={() => {}}
					onGlobalLimitChange={() => undefined}
					onWorkspaceLimitChange={() => {}}
				/>
			</TooltipProvider>,
		);
	expect(markup("pi-theirs")).toContain("pi-theirs provides subagents in open chats");
	expect(markup()).not.toContain("subagents-tool-owner");
	expect(markup("pi-theirs", false)).not.toContain("subagents-tool-owner");
});

test("the Subagents page ends with a Manage agents row on hosts with the roster, which lives in Agents", () => {
	const older = page(SUBAGENT_CATALOG_PROTOCOL_VERSION - 1);
	expect(older).toContain('data-testid="subagents-global"');
	expect(older).not.toContain("subagents-manage-agents");
	const markup = page(SUBAGENT_CATALOG_PROTOCOL_VERSION);
	expect(markup.indexOf('data-testid="subagents-global"')).toBeLessThan(
		markup.indexOf('data-testid="subagents-manage-agents"'),
	);
	expect(markup).toContain("Manage agents");
	expect(markup).not.toContain("settings-agent-catalog");
});

test("the roster group keeps its global scope and loading state", () => {
	const markup = renderToStaticMarkup(
		<TooltipProvider>
			<AvailableAgents />
		</TooltipProvider>,
	);
	expect(markup).toMatch(/data-testid="settings-agent-catalog"[\s\S]*data-scope="allProjects"/);
	expect(markup).toContain("ongoing work continues");
	expect(markup).toContain('data-testid="agents-loading"');
});
