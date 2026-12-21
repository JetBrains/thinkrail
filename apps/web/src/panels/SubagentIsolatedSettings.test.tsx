import { expect, test } from "bun:test";
import {
	SUBAGENT_ISOLATED_PROTOCOL_VERSION,
	SUBAGENT_PRESETS_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SubagentChecksGroup } from "./SubagentChecksSettings";
import { SubagentIsolatedProjectRows, SubagentIsolatedRows } from "./SubagentIsolatedSettings";
import { SubagentSettings } from "./SubagentSettings";

const html = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

function settings(protocolVersion: number): string {
	return html(
		<SubagentSettings
			protocolVersion={protocolVersion}
			globalEnabled
			globalLimit={4}
			globalAccess="isolated"
			workspace={null}
			onGlobalEnabledChange={() => {}}
			onWorkspaceEnabledChange={() => {}}
			onGlobalLimitChange={() => undefined}
			onWorkspaceLimitChange={() => {}}
			onGlobalAccessChange={() => {}}
			onWorkspaceAccessChange={() => {}}
			isolatedRows={<SubagentIsolatedRows max={6} agentApply={false} onChange={() => undefined} />}
		/>,
	);
}

test("a v158 host offers Own worktree only and the isolated limits; an older one does not", () => {
	const current = settings(SUBAGENT_ISOLATED_PROTOCOL_VERSION);
	expect(current).toContain('data-testid="subagents-access-global-isolated"');
	expect(current).toContain("Own worktree only");
	expect(current).toContain("Subagents change files only in their own git worktree");
	expect(current).toContain('data-testid="subagents-isolated-max-input"');
	expect(current).toContain("Isolated worktrees kept per workspace");
	expect(current).toContain('data-testid="subagents-agent-apply-toggle"');
	const older = settings(SUBAGENT_PRESETS_PROTOCOL_VERSION);
	expect(older).not.toContain("subagents-access-global-isolated");
	expect(older).not.toContain("subagents-isolated-max-input");
});

test("the project group lists the copied paths and the setup command, saying when the paths are not seeded", () => {
	const project = { id: "p1", name: "repo", checkCommands: [] };
	const seeded = html(
		<SubagentChecksGroup project={project} onChange={() => {}}>
			<SubagentIsolatedProjectRows
				project={{
					...project,
					isolatedCopyPaths: ["node_modules", ".env"],
					setupCommand: "bun install",
				}}
				onCopyPathsChange={() => {}}
				onSetupCommandChange={() => {}}
			/>
		</SubagentChecksGroup>,
	);
	expect(seeded).toContain("node_modules\n.env");
	expect(seeded).toContain('value="bun install"');
	expect(seeded).not.toContain("subagents-copy-paths-none");
	const fresh = html(
		<SubagentIsolatedProjectRows
			project={project}
			onCopyPathsChange={() => {}}
			onSetupCommandChange={() => {}}
		/>,
	);
	expect(fresh).toContain('data-testid="subagents-copy-paths-none"');
	expect(fresh).toContain('placeholder="bun install"');
});
