import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
	CHANGE_MUTATIONS_PROTOCOL_VERSION,
	EXTENSION_QUERY_PROTOCOL_VERSION,
	HOST_UPDATE_RUN_PROTOCOL_VERSION,
	KEYBINDINGS_PROTOCOL_VERSION,
	PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION,
	PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION,
	type Project,
	PULL_REQUEST_REVIEW_PROTOCOL_VERSION,
	REVIEW_RICH_ANCHORS_PROTOCOL_VERSION,
	type SessionStateRecord,
	TOOL_RESPONSE_PROTOCOL_VERSION,
	USER_THEMES_PROTOCOL_VERSION,
	type Workspace,
} from "@thinkrail/contracts";
import type { LoginState } from "../auth";
import { useAppStore } from "../store";
import * as wireTransport from "./wireTransport";
import {
	applyWorkspaceListRefresh,
	mergeSessionStateRecords,
	supportsChangeMutations,
	supportsExtensionQuery,
	supportsHostUpdateRun,
	supportsKeybindings,
	supportsPlanReview,
	supportsPlanSummaryGeneration,
	supportsPullRequestReview,
	supportsRichAnchors,
	supportsToolResponses,
	supportsUserThemes,
	updateKeybindings,
} from "./wireTransport";

test.each([
	["tool responses", supportsToolResponses, TOOL_RESPONSE_PROTOCOL_VERSION],
	["extension queries", supportsExtensionQuery, EXTENSION_QUERY_PROTOCOL_VERSION],
	["user themes", supportsUserThemes, USER_THEMES_PROTOCOL_VERSION],
	["keybindings", supportsKeybindings, KEYBINDINGS_PROTOCOL_VERSION],
	["pull-request review", supportsPullRequestReview, PULL_REQUEST_REVIEW_PROTOCOL_VERSION],
	["host updates", supportsHostUpdateRun, HOST_UPDATE_RUN_PROTOCOL_VERSION],
	["change mutations", supportsChangeMutations, CHANGE_MUTATIONS_PROTOCOL_VERSION],
	["rich anchors", supportsRichAnchors, REVIEW_RICH_ANCHORS_PROTOCOL_VERSION],
	["plan review", supportsPlanReview, PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION],
	["plan summaries", supportsPlanSummaryGeneration, PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION],
] as const)("%s need a host at or beyond their capability version", (_name, supports, version) => {
	expect(supports(version)).toBe(true);
	expect(supports(version + 1)).toBe(true);
	expect(supports(version - 1)).toBe(false);
	expect(supports(null)).toBe(false);
});

describe("updateKeybindings", () => {
	const requests: [string, unknown][] = [];
	let spy: ReturnType<typeof spyOn> | null = null;
	beforeEach(() => {
		requests.length = 0;
		const transport = {
			request: (method: string, params: unknown) => {
				requests.push([method, params]);
				return Promise.resolve({});
			},
		} as unknown as ReturnType<typeof wireTransport.getTransport>;
		spy = spyOn(wireTransport, "getTransport").mockReturnValue(transport);
		useAppStore.setState({ keybindingOverrides: {} });
	});
	afterEach(() => {
		spy?.mockRestore();
		useAppStore.setState({ protocolVersion: null, keybindingOverrides: {} });
	});

	test("refuses an older host without sending anything", async () => {
		useAppStore.setState({ protocolVersion: KEYBINDINGS_PROTOCOL_VERSION - 1 });
		expect(await updateKeybindings({ "search.open": ["Mod+Alt+KeyS"] })).toBe(false);
		expect(requests).toEqual([]);
	});

	test("sends the whole map as one settings update and leaves the store to the broadcast", async () => {
		useAppStore.setState({ protocolVersion: KEYBINDINGS_PROTOCOL_VERSION });
		const keybindings = { "search.open": ["Mod+Alt+KeyS"], "tab.close": [] };
		expect(await updateKeybindings(keybindings)).toBe(true);
		expect(requests).toEqual([["settings.update", { config: { keybindings } }]]);
		expect(useAppStore.getState().keybindingOverrides).toEqual({});
	});
});

function record(sessionId: string, completionId: string): SessionStateRecord {
	return {
		sessionId,
		workspaceId: "workspace",
		projectId: "project",
		state: {
			execution: "idle",
			runId: `run:${sessionId}`,
			needsInput: null,
			completion: { completionId, outcome: "succeeded" },
			completionUnread: true,
			queuedCount: 0,
			backgroundWork: false,
		},
	};
}

test("buffered state replaces its stale snapshot row before activation binding", () => {
	const other = record("other", "completion:other");
	expect(
		mergeSessionStateRecords(
			[record("target", "completion:old"), other],
			[record("target", "completion:newer"), record("target", "completion:latest")],
		),
	).toEqual([record("target", "completion:latest"), other]);
});

describe("the reconnect workspace list refresh", () => {
	const project = (id: string): Project => ({
		id,
		name: id,
		path: `/repos/${id}`,
		slug: id,
		lastOpened: 0,
	});
	const workspace = (id: string, name = id): Workspace => ({
		id,
		projectId: "p1",
		name,
		branch: id,
		baseBranch: "main",
		worktreePath: `/worktrees/${id}`,
	});
	const initial = useAppStore.getInitialState();
	beforeEach(() => useAppStore.setState(initial, true));
	afterEach(() => useAppStore.setState(initial, true));

	test("retires rows the host no longer lists and refreshes the ones it still does", () => {
		useAppStore.setState({
			projects: [project("p1")],
			workspaces: { p1: [workspace("w1"), workspace("w2"), workspace("w3")] },
		});
		applyWorkspaceListRefresh(
			"p1",
			["w1", "w2", "w3"],
			[workspace("w1", "renamed"), workspace("w3")],
		);
		const state = useAppStore.getState();
		expect(state.workspaces.p1?.map((row) => [row.id, row.name])).toEqual([
			["w1", "renamed"],
			["w3", "w3"],
		]);
		expect(state.removedWorkspaceIds.w2).toBe(true);
	});

	test("keeps rows that arrived after the read was sent and adds none of its own", () => {
		useAppStore.setState({
			projects: [project("p1")],
			workspaces: { p1: [workspace("w1"), workspace("w-pushed")] },
		});
		applyWorkspaceListRefresh("p1", ["w1"], [workspace("w1"), workspace("w-unknown")]);
		const state = useAppStore.getState();
		expect(state.workspaces.p1?.map((row) => row.id)).toEqual(["w1", "w-pushed"]);
		expect(state.removedWorkspaceIds["w-pushed"]).toBeUndefined();
	});

	test("adds the chats the Chats container lists that this surface does not hold, never one it saw removed", () => {
		const chat = (id: string): Workspace => ({ ...workspace(id), kind: "chat", branch: "" });
		useAppStore.setState({
			projects: [{ ...project("p1"), kind: "chats" }],
			workspaces: { p1: [chat("c-held"), chat("c-gone")] },
		});
		useAppStore.getState().applyWorkspaceRemoved("p1", "c-deleted-here");
		applyWorkspaceListRefresh(
			"p1",
			["c-held", "c-gone"],
			[chat("c-held"), chat("c-elsewhere"), chat("c-deleted-here")],
		);
		const state = useAppStore.getState();
		expect(state.workspaces.p1?.map((row) => row.id)).toEqual(["c-held", "c-elsewhere"]);
		expect(state.removedWorkspaceIds["c-gone"]).toBe(true);
	});

	test("ignores a reply for a project that closed meanwhile", () => {
		useAppStore.setState({ projects: [], workspaces: { p1: [workspace("w1")] } });
		applyWorkspaceListRefresh("p1", ["w1"], []);
		const state = useAppStore.getState();
		expect(state.workspaces.p1?.map((row) => row.id)).toEqual(["w1"]);
		expect(state.removedWorkspaceIds.w1).toBeUndefined();
	});

	test("cancels the MCP login of a retired workspace like a live removal does", () => {
		const requests: [string, unknown][] = [];
		const transport = {
			request: (method: string, params: unknown) => {
				requests.push([method, params]);
				return Promise.resolve({ ok: true });
			},
		} as unknown as ReturnType<typeof wireTransport.getTransport>;
		const spy = spyOn(wireTransport, "getTransport").mockReturnValue(transport);
		try {
			const login: LoginState = {
				loginId: "login_1",
				providerId: "mcp",
				target: { kind: "mcp", workspaceId: "w2", serverName: "docs" },
				status: "active",
			};
			useAppStore.setState({
				projects: [project("p1")],
				workspaces: { p1: [workspace("w1"), workspace("w2")] },
				activeLogin: login,
			});
			applyWorkspaceListRefresh("p1", ["w1", "w2"], [workspace("w1")]);
			expect(useAppStore.getState().activeLogin).toBeNull();
			expect(requests).toEqual([["provider.loginCancel", { loginId: "login_1" }]]);
		} finally {
			spy.mockRestore();
		}
	});
});
