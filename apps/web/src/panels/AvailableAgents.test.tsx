import { expect, test } from "bun:test";
import {
	SUBAGENT_CATALOG_PROTOCOL_VERSION,
	SUBAGENT_DEFAULTS_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { useAppStore } from "@/store";
import { AgentCatalogRows, AvailableAgents } from "./AvailableAgents";
import { useSubagentDefaults } from "./SubagentDefaultsSettings";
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
				workspace={null}
				onGlobalEnabledChange={() => {}}
				onWorkspaceEnabledChange={() => {}}
				onGlobalLimitChange={() => undefined}
				onWorkspaceLimitChange={() => {}}
				roster={<AvailableAgents />}
			/>
		</TooltipProvider>,
	);

test("the Subagents page ends with the roster, with global scope and loading, only on capable hosts", () => {
	const older = page(SUBAGENT_CATALOG_PROTOCOL_VERSION - 1);
	expect(older).toContain('data-testid="subagents-global"');
	expect(older).not.toContain("settings-agent-catalog");
	const markup = page(SUBAGENT_CATALOG_PROTOCOL_VERSION);
	expect(markup.indexOf('data-testid="subagents-global"')).toBeLessThan(
		markup.indexOf('data-testid="settings-agent-catalog"'),
	);
	expect(markup).toMatch(/data-testid="settings-agent-catalog"[\s\S]*data-scope="allProjects"/);
	expect(markup).toContain("ongoing work continues");
	expect(markup).toContain('data-testid="agents-loading"');
});

test("only new hosts offer defaults; fixed fields stay read-only, missing refs stay resettable", () => {
	const state = useAppStore.getInitialState();
	const saved = { ...state };
	function Roster({ checkingLocks }: { checkingLocks: boolean }) {
		const controls = useSubagentDefaults();
		return (
			<AgentCatalogRows
				catalog={[
					{ name: "worker", source: "builtin", description: "implement", thinking: "off" },
					{
						name: "scout",
						source: "builtin",
						description: "read",
						model: "openai/gpt-5:high",
						thinking: "high",
					},
					{ name: "custom", source: "personal", description: "custom" },
				]}
				disabledNames={["worker"]}
				controls={controls}
				checkingLocks={checkingLocks}
				onRefresh={() => {}}
				onChange={() => {}}
			/>
		);
	}
	try {
		state.protocolVersion = SUBAGENT_DEFAULTS_PROTOCOL_VERSION - 1;
		expect(page(state.protocolVersion)).not.toContain('data-testid="subagent-defaults"');
		state.protocolVersion = SUBAGENT_DEFAULTS_PROTOCOL_VERSION;
		state.models = [
			{
				provider: "Provider",
				id: "same",
				name: "Other case",
				reasoning: true,
				contextWindow: 1000,
				thinkingLevels: ["off"],
			},
		];
		state.defaultEffort = "low";
		state.defaultModel = state.models[0];
		state.hiddenModels = [{ provider: "Provider", id: "same" }];
		state.subagentDefaults = {
			global: { model: "chat", effort: "chat" },
			roles: {
				worker: { model: { provider: "provider", id: "same" }, effort: "high" },
				scout: { model: "parent" },
			},
			unavailable: "fallback",
		};
		const global = page(state.protocolVersion);
		expect(global).toContain("Warn and fall back");
		expect(global).toContain("Provider/same");
		expect(global).not.toContain("Unavailable:");
		expect(global).toContain("Follow new chat default");
		const roster = (checkingLocks = false) =>
			renderToStaticMarkup(
				<TooltipProvider>
					<Roster checkingLocks={checkingLocks} />
				</TooltipProvider>,
			);
		const listed = state.models;
		state.modelsFresh = false;
		expect(roster()).toContain("Unverified: provider/same");
		state.models = [];
		expect(roster()).toContain("Unverified: provider/same");
		state.modelsFresh = true;
		expect(roster()).toContain("Unverified: provider/same");
		state.models = listed;
		const html = roster();
		expect(html).toContain("Unavailable: provider/same");
		expect(html).not.toContain("Other case");
		expect(html.match(/data-setting-reset=/g)).toHaveLength(2);
		expect(html.match(/Fixed by the agent definition/g)).toHaveLength(3);
		expect(html).toContain("openai/gpt-5:high");
		expect(html).toContain(">high<");
		expect(html).not.toContain("subagent-role-scout-effort-choice");
		expect(html).not.toContain("subagent-role-worker-effort-choice");
		expect(html.match(/data-testid="model-selector"/g)).toHaveLength(2);
		expect(html).toContain(">low<");
		expect(html).toContain("Use shared default");
		state.subagentDefaults.roles.custom = { effort: "medium" };
		expect(roster()).toContain("subagent-role-custom-effort-choice");
		expect(roster().match(/data-setting-reset=/g)).toHaveLength(3);
		const pending = roster(true);
		expect(pending.match(/data-testid="model-selector"/g)).toHaveLength(2);
		expect(pending).not.toContain("effort-choice");
		expect(pending.match(/data-setting-reset=/g)).toHaveLength(2);
		expect(pending).not.toContain(">high<");
	} finally {
		Object.assign(state, saved);
	}
});
