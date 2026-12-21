import { expect, test } from "bun:test";
import {
	SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
	SUBAGENT_CONCURRENCY_PROTOCOL_VERSION,
	SUBAGENT_PRESETS_PROTOCOL_VERSION,
	SUBAGENT_SETTINGS_PROTOCOL_VERSION,
	type SubagentAccess,
	type SubagentCeilingOverride,
	type SubagentOverride,
	type Workspace,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SubagentSettings } from "./SubagentSettings";

function workspace(
	subagentsOverride?: SubagentOverride,
	subagentMaxConcurrentOverride?: number,
	subagentCeilingOverride?: SubagentCeilingOverride,
): Workspace {
	return {
		id: "ws1",
		projectId: "p1",
		name: "Checkout flow",
		branch: "checkout-flow",
		worktreePath: "/tmp/checkout-flow",
		baseBranch: "main",
		...(subagentsOverride ? { subagentsOverride } : {}),
		...(subagentMaxConcurrentOverride === undefined ? {} : { subagentMaxConcurrentOverride }),
		...(subagentCeilingOverride ? { subagentCeilingOverride } : {}),
	};
}

function render({
	protocolVersion = SUBAGENT_CONCURRENCY_PROTOCOL_VERSION,
	globalEnabled = true,
	globalLimit = 4,
	globalAccess = "edit",
	activeWorkspace,
	models,
	project,
}: {
	protocolVersion?: number;
	globalEnabled?: boolean;
	globalLimit?: number;
	globalAccess?: SubagentAccess;
	activeWorkspace?: Workspace;
	models?: ReactNode;
	project?: ReactNode;
} = {}): string {
	return renderToStaticMarkup(
		<TooltipProvider>
			<SubagentSettings
				protocolVersion={protocolVersion}
				globalEnabled={globalEnabled}
				globalLimit={globalLimit}
				globalAccess={globalAccess}
				workspace={activeWorkspace ?? null}
				onGlobalEnabledChange={() => {}}
				onWorkspaceEnabledChange={() => {}}
				onGlobalLimitChange={() => undefined}
				onWorkspaceLimitChange={() => {}}
				onGlobalAccessChange={() => {}}
				onWorkspaceAccessChange={() => {}}
				models={models}
				project={project}
			/>
		</TooltipProvider>,
	);
}

function element(markup: string, testId: string): string {
	const match = markup.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`));
	if (!match) throw new Error(`missing ${testId}`);
	return match[0];
}

test("the block stays hidden against hosts older than the subagent settings protocol", () => {
	const markup = render({ protocolVersion: SUBAGENT_SETTINGS_PROTOCOL_VERSION - 1 });
	expect(markup).toBe("");
});

test("hosts older than the concurrency protocol get only the Allow row", () => {
	const markup = render({
		protocolVersion: SUBAGENT_CONCURRENCY_PROTOCOL_VERSION - 1,
		activeWorkspace: workspace(undefined, 6),
	});
	expect(markup).toContain('data-testid="subagents-global-toggle"');
	expect(markup).toContain('data-testid="subagents-workspace-toggle"');
	expect(markup).not.toContain("Per chat or subagent at once");
	expect(markup).not.toContain("subagent-limit-");
});

test("without an active workspace only the global group renders, with the overrides line", () => {
	const markup = render({ globalLimit: 7 });
	expect(element(markup, "subagents-global-toggle")).toContain('aria-checked="true"');
	expect(markup).toContain("Per chat or subagent at once");
	expect(markup).toContain('data-setting-id="subagents-allow"');
	expect(markup).toContain('data-setting-id="subagents-per-chat"');
	expect(markup).not.toContain('data-testid="subagents-workspace-heading"');
	expect(markup).not.toContain('data-testid="subagents-workspace-toggle"');
	expect(element(markup, "subagents-workspace-hint")).toBeTruthy();
	expect(markup).toContain("Workspace overrides appear when a workspace is open.");
	const input = element(markup, "subagent-limit-global-input");
	expect(input).toContain('type="text"');
	expect(input).toContain('inputMode="numeric"');
	expect(input).toContain('value="7"');
	expect(input).toContain('tabindex="0"');
});

test("global rows show Changed and Reset only away from the default", () => {
	const reset = { changed: true, onReset: () => {} };
	const changed = renderToStaticMarkup(
		<TooltipProvider>
			<SubagentSettings
				protocolVersion={SUBAGENT_CAPABILITIES_PROTOCOL_VERSION}
				globalEnabled={false}
				globalLimit={6}
				globalAccess="read-only"
				workspace={null}
				globalEnabledReset={reset}
				globalLimitReset={reset}
				globalAccessReset={reset}
				onGlobalEnabledChange={() => {}}
				onWorkspaceEnabledChange={() => {}}
				onGlobalLimitChange={() => undefined}
				onWorkspaceLimitChange={() => {}}
				onGlobalAccessChange={() => {}}
				onWorkspaceAccessChange={() => {}}
			/>
		</TooltipProvider>,
	);
	expect(changed).toContain('data-testid="settings-reset-subagents-allow"');
	expect(changed).toContain('data-testid="settings-reset-subagents-per-chat"');
	expect(changed).toContain('data-testid="settings-reset-subagents-access"');
	expect(render()).not.toContain("settings-reset-");
});

test("an inheriting workspace selects Use global and shows the global value it follows", () => {
	const markup = render({ globalEnabled: false, globalLimit: 5, activeWorkspace: workspace() });
	const group = element(markup, "subagents-workspace-heading");
	expect(group).toMatch(/^<section /);
	expect(markup).toContain("This workspace");
	expect(markup).toContain("Checkout flow follows the global settings");
	expect(element(markup, "subagents-workspace-toggle")).toContain('role="listbox"');
	expect(element(markup, "subagents-workspace-global")).toContain('aria-selected="true"');
	expect(element(markup, "subagents-workspace-on")).toContain('aria-selected="false"');
	expect(markup).toContain("Follows the global setting, now off");
	expect(element(markup, "subagents-workspace-row")).not.toContain("data-changed");
	expect(element(markup, "subagent-limit-workspace-row")).not.toContain("data-changed");
	expect(markup).not.toContain('data-testid="settings-reset-subagents-workspace');
	const input = element(markup, "subagent-limit-workspace-input");
	expect(input).toContain('value=""');
	expect(input).toContain('placeholder="5"');
	expect(input).toContain('disabled=""');
	expect(element(markup, "subagent-limit-global-input")).not.toContain('disabled=""');
});

test("workspace overrides select their value and offer Reset back to the global settings", () => {
	const markup = render({ globalEnabled: false, activeWorkspace: workspace("on", 2) });
	expect(element(markup, "subagents-workspace-on")).toContain('aria-selected="true"');
	expect(element(markup, "subagents-workspace-row")).toContain('data-changed="true"');
	expect(element(markup, "subagent-limit-workspace-row")).toContain('data-changed="true"');
	expect(markup).toContain('data-testid="settings-reset-subagents-workspace"');
	expect(markup).toContain('data-testid="settings-reset-subagents-workspace-limit"');
	const input = element(markup, "subagent-limit-workspace-input");
	expect(input).toContain('value="2"');
	expect(input).not.toContain('disabled=""');
});

test("a workspace forced off disables its limit even when the global setting is on", () => {
	const markup = render({ activeWorkspace: workspace("off") });
	expect(element(markup, "subagents-workspace-off")).toContain('aria-selected="true"');
	expect(element(markup, "subagent-limit-workspace-input")).toContain('disabled=""');
	expect(markup).toContain("Subagents are off in this workspace.");
	expect(element(markup, "subagent-limit-global-input")).not.toContain('disabled=""');
});

test("hosts older than the capabilities protocol get no Access rows", () => {
	const markup = render({ activeWorkspace: workspace() });
	expect(markup).not.toContain("subagents-access-global");
	expect(markup).not.toContain("subagents-workspace-access");
});

test("the global Access row selects the ceiling and describes what it allows", () => {
	const edit = render({ protocolVersion: SUBAGENT_CAPABILITIES_PROTOCOL_VERSION });
	expect(edit).toContain('data-setting-id="subagents-access"');
	expect(element(edit, "subagents-access-global")).toContain('role="listbox"');
	expect(element(edit, "subagents-access-global-edit")).toContain('aria-selected="true"');
	expect(element(edit, "subagents-access-global-read-only")).toContain('aria-selected="false"');
	expect(edit).toContain("Subagents may change files when their type or the request asks for it.");
	const readOnly = render({
		protocolVersion: SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
		globalAccess: "read-only",
	});
	expect(element(readOnly, "subagents-access-global-read-only")).toContain('aria-selected="true"');
	expect(readOnly).toContain("A request to change files is refused.");
});

test("the workspace Access row follows global until overridden, and may allow more than global", () => {
	const following = render({
		protocolVersion: SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
		globalAccess: "read-only",
		activeWorkspace: workspace(),
	});
	expect(element(following, "subagents-workspace-access-global")).toContain('aria-selected="true"');
	expect(following).toContain("Follows the global setting, now Read only, until you choose here.");
	expect(element(following, "subagents-workspace-access-row")).not.toContain("data-changed");
	expect(following).not.toContain('data-testid="settings-reset-subagents-workspace-access"');

	const raised = render({
		protocolVersion: SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
		globalAccess: "read-only",
		activeWorkspace: workspace(undefined, undefined, { access: "edit" }),
	});
	expect(element(raised, "subagents-workspace-access-edit")).toContain('aria-selected="true"');
	expect(element(raised, "subagents-workspace-access-row")).toContain('data-changed="true"');
	expect(raised).toContain('data-testid="settings-reset-subagents-workspace-access"');
	expect(raised).toContain("Overrides the global setting here, even when it allows more.");
});

test("a workspace with subagents off disables its Access row", () => {
	const markup = render({
		protocolVersion: SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
		activeWorkspace: workspace("off"),
	});
	expect(element(markup, "subagents-workspace-access-edit")).toContain('disabled=""');
	expect(element(markup, "subagents-access-global-edit")).not.toContain('disabled=""');
});

test("a presets host offers Read and run checks between Read only and Edit, globally and per workspace", () => {
	const older = render({ protocolVersion: SUBAGENT_PRESETS_PROTOCOL_VERSION - 1 });
	expect(older).not.toContain("subagents-access-global-verify");
	const verify = render({
		protocolVersion: SUBAGENT_PRESETS_PROTOCOL_VERSION,
		globalAccess: "verify",
		activeWorkspace: workspace(undefined, undefined, { access: "verify" }),
	});
	const options = [...verify.matchAll(/data-testid="subagents-access-global-([a-z-]+)"/g)].map(
		(match) => match[1],
	);
	expect(options).toEqual(["read-only", "verify", "edit"]);
	expect(element(verify, "subagents-access-global-verify")).toContain('aria-selected="true"');
	expect(verify).toContain(">Read and run checks<");
	expect(verify).toContain("Subagents read and may run the project&#x27;s checks");
	expect(element(verify, "subagents-workspace-access-verify")).toContain('aria-selected="true"');
});

test("the models and project groups render only against a presets host", () => {
	const groups = {
		models: <div data-testid="models-slot" />,
		project: <div data-testid="project-slot" />,
	};
	const older = render({ protocolVersion: SUBAGENT_PRESETS_PROTOCOL_VERSION - 1, ...groups });
	expect(older).not.toContain("models-slot");
	expect(older).not.toContain("project-slot");
	const current = render({
		protocolVersion: SUBAGENT_PRESETS_PROTOCOL_VERSION,
		activeWorkspace: workspace(),
		...groups,
	});
	const models = current.indexOf("models-slot");
	expect(models).toBeGreaterThan(current.indexOf('data-testid="subagents-global"'));
	expect(models).toBeLessThan(current.indexOf('data-testid="subagents-workspace-heading"'));
	expect(current.indexOf("project-slot")).toBeGreaterThan(
		current.indexOf('data-testid="subagents-workspace-heading"'),
	);
});
