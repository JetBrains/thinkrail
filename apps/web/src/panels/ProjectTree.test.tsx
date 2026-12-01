import { expect, test } from "bun:test";
import { RiFolderLine, RiHome2Fill, RiHome2Line } from "@remixicon/react";
import type { SessionState } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { useAppStore } from "../store";
import { ProjectTree } from "./ProjectTree";

const idle: SessionState = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};

function renderTree(state: SessionState, expanded: boolean, active: boolean): string {
	const initial = useAppStore.getInitialState();
	const saved = { ...initial };
	Object.assign(initial, {
		projects: [{ id: "p", name: "repo", path: "/repo", slug: "repo", lastOpened: 1 }],
		workspaces: {
			p: [
				{
					id: "w",
					projectId: "p",
					name: "main",
					branch: "main",
					path: "/repo",
					kind: "default",
					createdAt: 1,
				},
			],
		},
		expandedProjectIds: { p: expanded },
		activeWorkspaceId: active ? "w" : null,
		layoutDocumentsByWorkspace: {
			w: {
				version: 2,
				center: {
					kind: "group",
					id: "center",
					tabs: [{ id: "chat:s", kind: "chat", name: "s", sessionId: "s" }],
				},
				left: { visible: false, width: 0.2, groups: [] },
				right: { visible: false, width: 0.2, groups: [] },
				bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
				toolRestoreTargets: {},
			},
		},
		layoutAttentionByWorkspace: {
			w: {
				lastFocusedCenterGroupId: "center",
				selectedByGroup: { center: "chat:s" },
				lastFocusedSideGroupId: {},
				navigationClockByGroup: {},
			},
		},
		sessionStateByWorkspace: {
			w: { s: { sessionId: "s", workspaceId: "w", projectId: "p", state } },
		},
	});
	try {
		return renderToStaticMarkup(
			<TooltipProvider>
				<ProjectTree newWorkspaceShortcut={[]} />
			</TooltipProvider>,
		);
	} finally {
		Object.assign(initial, saved);
	}
}

test.each([
	["active workspace", true, true],
	["inactive workspace", true, false],
	["collapsed project", false, false],
] as const)(
	"%s shows a green working dot without replacing its identity icon",
	(_name, expanded, active) => {
		const html = renderTree({ ...idle, execution: "running", runId: "run" }, expanded, active);
		expect(html).toContain('data-testid="running-dot"');
		expect(html).toContain('aria-label="Agent working"');
		expect(html).toContain("size-6 rounded-full bg-feedback-success");
		expect(html).not.toContain('data-testid="running-icon"');
		const Icon = expanded ? (active ? RiHome2Fill : RiHome2Line) : RiFolderLine;
		expect(html).toContain(
			renderToStaticMarkup(
				<Icon className={`size-14 shrink-0 ${active ? "text-primary" : "text-text-muted"}`} />,
			),
		);
	},
);

test.each([
	["idle", idle],
	["queued", { ...idle, queuedCount: 1 }],
] as const)("%s sessions do not show a working dot", (_name, state) => {
	expect(renderTree(state, true, false)).not.toContain('data-testid="running-dot"');
	expect(renderTree(state, false, false)).not.toContain('data-testid="running-dot"');
});

test("host-reported background work keeps the working dot visible", () => {
	for (const expanded of [true, false]) {
		expect(renderTree({ ...idle, backgroundWork: true }, expanded, false)).toContain(
			'data-testid="running-dot"',
		);
	}
});

test("a running foreground question shows matching green and yellow dots", () => {
	const html = renderTree(
		{
			...idle,
			execution: "running",
			runId: "run",
			needsInput: { interactionId: "tool:q", kind: "tool-response", toolCallId: "q" },
		},
		true,
		true,
	);
	expect(html).toContain('data-testid="running-dot"');
	expect(html).toContain('data-testid="workspace-attention"');
	expect(html).toContain("size-6 rounded-full bg-feedback-success");
	expect(html).toContain("size-6 rounded-full bg-feedback-warning");
});
