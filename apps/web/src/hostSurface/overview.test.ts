import { expect, test } from "bun:test";
import type { Project, SessionStateRecord, Workspace } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { surfaceOverview, unlistedSelectedProject } from "./overview";

const project = (id: string, name: string, kind?: "chats"): Project => ({
	id,
	name,
	path: `/p/${id}`,
	slug: id,
	lastOpened: 1,
	...(kind ? { kind } : {}),
});

const workspace = (id: string, projectId: string, name: string): Workspace => ({
	id,
	projectId,
	name,
	branch: name,
	worktreePath: `/p/${projectId}/${id}`,
	baseBranch: "main",
});

const quiet: SessionStateRecord["state"] = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};

test("the overview lists repository projects and their known workspaces with their markers", () => {
	const overview = surfaceOverview(
		{
			status: "connected",
			projects: [
				project("chats", "Chats", "chats"),
				project("p1", "backend"),
				project("p2", "site"),
			],
			workspaces: {
				p1: [workspace("w1", "p1", "fix-login"), workspace("w2", "p1", "billing")],
			},
			sessionStateByWorkspace: {
				w1: {
					s1: {
						sessionId: "s1",
						projectId: "p1",
						workspaceId: "w1",
						state: { ...quiet, execution: "running", runId: "r1" },
					},
				},
				w2: {
					s2: {
						sessionId: "s2",
						projectId: "p1",
						workspaceId: "w2",
						state: {
							...quiet,
							runId: "r2",
							completion: { completionId: "c", outcome: "succeeded" },
							completionUnread: true,
						},
					},
				},
			},
			workspaceSettlingSupported: true,
			settleIdleDays: null,
			activeWorkspaceLiveLatch: false,
			selectedProjectId: "p1",
			activeWorkspaceId: "w1",
		},
		t,
		1,
	);
	expect(overview).toEqual({
		connection: "connected",
		projects: [
			{
				id: "p1",
				name: "backend",
				attention: "attention",
				workspaces: [
					{ id: "w1", name: "fix-login", attention: "running" },
					{ id: "w2", name: "billing", attention: "attention" },
				],
			},
			{ id: "p2", name: "site", attention: "none", workspaces: [] },
		],
		activeProjectId: "p1",
		activeWorkspaceId: "w1",
	});
});

test("a settled workspace is left out, unless it is the open one", () => {
	const settled = (id: string): Workspace => ({
		...workspace(id, "p1", id),
		settledOverride: "settled",
		settledAt: 1,
	});
	const listed = (activeWorkspaceId: string | null) =>
		surfaceOverview(
			{
				status: "connected",
				projects: [project("p1", "backend")],
				workspaces: { p1: [workspace("w1", "p1", "fix-login"), settled("w2"), settled("w3")] },
				sessionStateByWorkspace: {},
				workspaceSettlingSupported: true,
				settleIdleDays: null,
				activeWorkspaceLiveLatch: false,
				selectedProjectId: "p1",
				activeWorkspaceId,
			},
			t,
			1,
		).projects[0]?.workspaces.map(({ id }) => id);
	expect(listed(null)).toEqual(["w1"]);
	expect(listed("w3")).toEqual(["w1", "w3"]);
});

test("the selected repository project is unlisted until its workspaces are loaded", () => {
	const base = {
		status: "connected" as const,
		projects: [project("chats", "Chats", "chats"), project("p1", "backend")],
		workspaces: {},
		sessionStateByWorkspace: {},
		workspaceSettlingSupported: true,
		settleIdleDays: null,
		activeWorkspaceLiveLatch: false,
		activeWorkspaceId: null,
	};
	expect(unlistedSelectedProject({ ...base, selectedProjectId: "p1" })).toBe("p1");
	expect(
		unlistedSelectedProject({
			...base,
			selectedProjectId: "p1",
			workspaces: { p1: [workspace("w1", "p1", "fix-login")] },
		}),
	).toBeUndefined();
	expect(unlistedSelectedProject({ ...base, selectedProjectId: "chats" })).toBeUndefined();
	expect(unlistedSelectedProject({ ...base, selectedProjectId: null })).toBeUndefined();
	expect(
		unlistedSelectedProject({ ...base, selectedProjectId: "p1", status: "connecting" }),
	).toBeUndefined();
});
