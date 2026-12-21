import { expect, test } from "bun:test";
import {
	DEFAULT_CONFIG,
	SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
	SUBAGENT_NESTING_PROTOCOL_VERSION,
	type SubagentCeilingOverride,
	type SubagentCeilingPatch,
	type Workspace,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import {
	SubagentLimitRows,
	type SubagentLimits,
	SubagentWorkspaceLimitRows,
} from "./SubagentLimitSettings";
import { SubagentSettings } from "./SubagentSettings";

const DEFAULT_LIMITS: SubagentLimits = {
	subagentMaxDepth: DEFAULT_CONFIG.subagentMaxDepth,
	subagentBackgroundCommands: DEFAULT_CONFIG.subagentBackgroundCommands,
	subagentPeers: DEFAULT_CONFIG.subagentPeers,
	subagentTreeTurns: DEFAULT_CONFIG.subagentTreeTurns,
	subagentTreeTurnsMax: DEFAULT_CONFIG.subagentTreeTurnsMax,
	subagentTreeCostUsd: DEFAULT_CONFIG.subagentTreeCostUsd,
	subagentHostMaxConcurrent: DEFAULT_CONFIG.subagentHostMaxConcurrent,
};

function workspace(
	subagentCeilingOverride?: SubagentCeilingOverride,
	subagentsOverride?: "on" | "off",
): Workspace {
	return {
		id: "ws1",
		projectId: "p1",
		name: "Checkout flow",
		branch: "checkout-flow",
		worktreePath: "/tmp/checkout-flow",
		baseBranch: "main",
		...(subagentCeilingOverride ? { subagentCeilingOverride } : {}),
		...(subagentsOverride ? { subagentsOverride } : {}),
	};
}

function render({
	protocolVersion = SUBAGENT_NESTING_PROTOCOL_VERSION,
	limits = DEFAULT_LIMITS,
	activeWorkspace,
	changed = false,
}: {
	protocolVersion?: number;
	limits?: SubagentLimits;
	activeWorkspace?: Workspace;
	changed?: boolean;
} = {}): string {
	const reset = { changed, onReset: () => {} };
	return renderToStaticMarkup(
		<TooltipProvider>
			<SubagentSettings
				protocolVersion={protocolVersion}
				globalEnabled
				globalLimit={4}
				globalAccess="edit"
				workspace={activeWorkspace ?? null}
				onGlobalEnabledChange={() => {}}
				onWorkspaceEnabledChange={() => {}}
				onGlobalLimitChange={() => undefined}
				onWorkspaceLimitChange={() => {}}
				onGlobalAccessChange={() => {}}
				onWorkspaceAccessChange={() => {}}
				limitRows={
					<SubagentLimitRows
						limits={limits}
						resets={{
							subagentMaxDepth: reset,
							subagentBackgroundCommands: reset,
							subagentTreeTurns: reset,
							subagentTreeTurnsMax: reset,
							subagentTreeCostUsd: reset,
							subagentHostMaxConcurrent: reset,
						}}
						onChange={() => undefined}
					/>
				}
				workspaceLimitRows={
					activeWorkspace ? (
						<SubagentWorkspaceLimitRows
							limits={limits}
							override={activeWorkspace.subagentCeilingOverride}
							workspaceName={activeWorkspace.name}
							enabled={activeWorkspace.subagentsOverride !== "off"}
							onChange={(_patch: SubagentCeilingPatch) => {}}
						/>
					) : null
				}
			/>
		</TooltipProvider>,
	);
}

function element(markup: string, testId: string): string {
	const match = markup.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`));
	if (!match) throw new Error(`missing ${testId}`);
	return match[0];
}

test("hosts older than the nesting protocol get none of the limit rows", () => {
	const markup = render({
		protocolVersion: SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
		activeWorkspace: workspace(),
	});
	expect(markup).toContain("subagents-access-global");
	expect(markup).not.toContain("subagents-depth-global-input");
	expect(markup).not.toContain("subagents-workspace-depth-row");
});

test("the global group lists depth, background commands, both budgets, the cost cap and the host cap", () => {
	const markup = render();
	for (const id of [
		"subagents-depth",
		"subagents-background",
		"subagents-peers",
		"subagents-tree-turns",
		"subagents-tree-turns-max",
		"subagents-tree-cost",
		"subagents-host-limit",
	])
		expect(markup).toContain(`data-setting-id="${id}"`);
	expect(element(markup, "subagents-depth-global-input")).toContain('value="2"');
	expect(markup).toContain("levels");
	expect(element(markup, "subagents-background-global-toggle")).toContain('aria-checked="true"');
	expect(element(markup, "subagents-peers-global-toggle")).toContain('aria-checked="true"');
	expect(element(markup, "subagents-tree-turns-global-input")).toContain('value="200"');
	expect(element(markup, "subagents-tree-turns-max-input")).toContain('value="600"');
	const cost = element(markup, "subagents-tree-cost-global-input");
	expect(cost).toContain('value=""');
	expect(cost).toContain('placeholder="No cap"');
	expect(cost).toContain('inputMode="decimal"');
	expect(element(markup, "subagents-host-limit-input")).toContain('value="16"');
	expect(markup).toContain("Per chat or subagent at once");
	expect(markup).not.toContain('data-testid="settings-reset-subagents-depth"');
});

test("a budget switched off shows Off, a cost cap shows dollars, and changed rows offer Reset", () => {
	const markup = render({
		limits: { ...DEFAULT_LIMITS, subagentTreeTurns: null, subagentTreeCostUsd: 2.5 },
		changed: true,
	});
	const turns = element(markup, "subagents-tree-turns-global-input");
	expect(turns).toContain('value=""');
	expect(turns).toContain('placeholder="Off"');
	expect(element(markup, "subagents-tree-cost-global-input")).toContain('value="2.5"');
	expect(markup).toContain("USD");
	for (const id of [
		"depth",
		"background",
		"tree-turns",
		"tree-turns-max",
		"tree-cost",
		"host-limit",
	])
		expect(markup).toContain(`data-testid="settings-reset-subagents-${id}"`);
});

test("workspace limit rows follow global until overridden and name the value they follow", () => {
	const markup = render({ activeWorkspace: workspace() });
	const depth = element(markup, "subagents-workspace-depth-input");
	expect(depth).toContain('value=""');
	expect(depth).toContain('placeholder="2"');
	expect(markup).toContain("Empty follows the global depth, 2.");
	expect(element(markup, "subagents-workspace-background-global")).toContain(
		'aria-selected="true"',
	);
	expect(element(markup, "subagents-workspace-peers-global")).toContain('aria-selected="true"');
	expect(element(markup, "subagents-workspace-tree-turns-global")).toContain(
		'aria-selected="true"',
	);
	expect(markup).toContain("Follows the global budget, now 200 turns, until you choose here.");
	expect(markup).toContain("Follows the global cap, now No cap, until you choose here.");
	expect(markup).not.toContain('data-testid="subagents-workspace-tree-turns-input"');
	expect(markup).not.toContain('data-testid="settings-reset-subagents-workspace-depth"');
});

test("workspace overrides select their value, show a custom budget's field and reset to global", () => {
	const markup = render({
		activeWorkspace: workspace({
			maxDepth: 3,
			backgroundCommands: false,
			peers: false,
			treeTurns: 400,
			treeCostUsd: false,
		}),
	});
	expect(element(markup, "subagents-workspace-depth-input")).toContain('value="3"');
	expect(element(markup, "subagents-workspace-background-off")).toContain('aria-selected="true"');
	expect(element(markup, "subagents-workspace-peers-off")).toContain('aria-selected="true"');
	expect(element(markup, "subagents-workspace-tree-turns-custom")).toContain(
		'aria-selected="true"',
	);
	expect(element(markup, "subagents-workspace-tree-turns-input")).toContain('value="400"');
	expect(element(markup, "subagents-workspace-tree-cost-off")).toContain('aria-selected="true"');
	for (const id of ["depth", "background", "peers", "tree-turns", "tree-cost"])
		expect(element(markup, `subagents-workspace-${id}-row`)).toContain('data-changed="true"');
	expect(markup).toContain('data-testid="settings-reset-subagents-workspace-tree-turns"');
});

test("a workspace with subagents off disables its limit rows", () => {
	const markup = render({ activeWorkspace: workspace({ treeCostUsd: 3 }, "off") });
	expect(element(markup, "subagents-workspace-depth-input")).toContain('disabled=""');
	expect(element(markup, "subagents-workspace-background-on")).toContain('disabled=""');
	expect(element(markup, "subagents-workspace-tree-cost-input")).toContain('disabled=""');
	expect(element(markup, "subagents-depth-global-input")).not.toContain('disabled=""');
});
