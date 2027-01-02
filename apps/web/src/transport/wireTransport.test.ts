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

test("tool responses go to session.respondToTool only from a v93 host; older hosts take the ask answer", () => {
	expect(supportsToolResponses(TOOL_RESPONSE_PROTOCOL_VERSION)).toBe(true);
	expect(supportsToolResponses(TOOL_RESPONSE_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsToolResponses(null)).toBe(false);
});

test("extension queries are sent only to a v130 host", () => {
	expect(supportsExtensionQuery(EXTENSION_QUERY_PROTOCOL_VERSION)).toBe(true);
	expect(supportsExtensionQuery(EXTENSION_QUERY_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsExtensionQuery(null)).toBe(false);
});

test("user theme files are read only from a host at or beyond their capability version", () => {
	expect(supportsUserThemes(USER_THEMES_PROTOCOL_VERSION)).toBe(true);
	expect(supportsUserThemes(USER_THEMES_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsUserThemes(null)).toBe(false);
});

test("keybindings are written only to a host at or beyond their capability version", () => {
	expect(supportsKeybindings(KEYBINDINGS_PROTOCOL_VERSION)).toBe(true);
	expect(supportsKeybindings(KEYBINDINGS_PROTOCOL_VERSION + 1)).toBe(true);
	expect(supportsKeybindings(KEYBINDINGS_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsKeybindings(null)).toBe(false);
});

test("the pull-request review mode is offered only by a host that lists pull requests", () => {
	expect(supportsPullRequestReview(PULL_REQUEST_REVIEW_PROTOCOL_VERSION)).toBe(true);
	expect(supportsPullRequestReview(PULL_REQUEST_REVIEW_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsPullRequestReview(null)).toBe(false);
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

test("host update execution is offered only by a host at or beyond the v70 capability", () => {
	expect(supportsHostUpdateRun(HOST_UPDATE_RUN_PROTOCOL_VERSION)).toBe(true);
	expect(supportsHostUpdateRun(HOST_UPDATE_RUN_PROTOCOL_VERSION + 1)).toBe(true);
	expect(supportsHostUpdateRun(HOST_UPDATE_RUN_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsHostUpdateRun(null)).toBe(false);
});

test("change mutations are offered only by a host at or beyond their capability version", () => {
	expect(supportsChangeMutations(CHANGE_MUTATIONS_PROTOCOL_VERSION)).toBe(true);
	expect(supportsChangeMutations(CHANGE_MUTATIONS_PROTOCOL_VERSION + 1)).toBe(true);
	expect(supportsChangeMutations(CHANGE_MUTATIONS_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsChangeMutations(null)).toBe(false);
});

test("rich review anchors are authored only against a host that preserves them", () => {
	expect(supportsRichAnchors(REVIEW_RICH_ANCHORS_PROTOCOL_VERSION)).toBe(true);
	expect(supportsRichAnchors(REVIEW_RICH_ANCHORS_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsRichAnchors(null)).toBe(false);
});

test("plan review is offered only by a host at or beyond the v67 capability", () => {
	expect(supportsPlanReview(PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION)).toBe(true);
	expect(supportsPlanReview(PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION + 1)).toBe(true);
	expect(supportsPlanReview(PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsPlanReview(null)).toBe(false);
});

test("auto plan-summary is requested only from a host at or beyond the v69 capability", () => {
	expect(supportsPlanSummaryGeneration(PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION)).toBe(true);
	expect(supportsPlanSummaryGeneration(PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION + 1)).toBe(true);
	// A pre-v69 host serves no todo.generateSummary, so a new client must not issue the request.
	expect(supportsPlanSummaryGeneration(PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsPlanSummaryGeneration(null)).toBe(false);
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

test("a failed refresh drains buffered questions and delivers live pushes during backoff", async () => {
	const initial = useAppStore.getState();
	const refresh = Promise.withResolvers<SessionStateRecord[]>();
	const started = Promise.withResolvers<void>();
	const question = (id: string) => {
		const row = record("healthy", id);
		row.state.needsInput = { kind: "tool-response", interactionId: id, toolCallId: id };
		return row;
	};
	const pending = () =>
		useAppStore.getState().sessionStateByWorkspace.workspace?.healthy?.state.needsInput
			?.interactionId;
	try {
		initial.setStatus("connected");
		const generation = useAppStore.getState().connectionGeneration;
		let reads = 0;
		wireTransport.hydrateSessionStates(generation, async () => {
			if (++reads === 1) return { records: [], incompleteWorkspaceIds: ["broken"] };
			started.resolve();
			return refresh.promise;
		});
		await started.promise;
		wireTransport.receiveSessionState(question("first"));
		wireTransport.receiveSessionState(question("second"));
		expect(pending()).toBeUndefined();
		refresh.reject(new Error("read failed"));
		await Bun.sleep(0);
		expect(pending()).toBe("second");
		wireTransport.receiveSessionState(question("live"));
		expect(pending()).toBe("live");
	} finally {
		useAppStore.setState(initial, true);
	}
});

test("a successful retry remembers only the buffered sessions that cleared attention", async () => {
	const initial = useAppStore.getState();
	const scan = Promise.withResolvers<SessionStateRecord[]>();
	const question = record("answered", "before");
	question.state.needsInput = { kind: "tool-response", interactionId: "ask", toolCallId: "ask" };
	question.state.completionUnread = false;
	const cleared = record("answered", "before");
	cleared.state.completionUnread = false;
	const done = record("answered", "after");
	try {
		initial.setStatus("connected");
		initial.installSessionStateSnapshot([question], ["workspace"]);
		wireTransport.hydrateSessionStates(
			useAppStore.getState().connectionGeneration,
			() => scan.promise,
		);
		wireTransport.receiveSessionState(cleared);
		wireTransport.receiveSessionState(done);
		wireTransport.receiveSessionState(record("continuous", "other"));
		scan.resolve([question, record("restored", "old")]);
		await Bun.sleep(0);
		const current = useAppStore.getState();
		expect(current.sessionStateByWorkspace.workspace?.answered).toEqual(done);
		expect(current.sessionStateSnapshot?.clearedSessionIds).toEqual(new Set(["answered"]));
		expect(current.sessionStateSnapshot?.bufferedSessionIds).toEqual(
			new Set(["answered", "continuous"]),
		);
	} finally {
		useAppStore.setState(initial, true);
	}
});

test("a same-generation restart delivers buffered questions once and ignores the superseded scan", async () => {
	const initial = useAppStore.getState();
	const stale = Promise.withResolvers<SessionStateRecord[]>();
	const question = record("healthy", "one");
	question.state.needsInput = { kind: "tool-response", interactionId: "ask", toolCallId: "ask" };
	const live: string[] = [];
	const unsubscribe = useAppStore.subscribe((state, previous) => {
		if (state.sessionStateClock === previous.sessionStateClock) return;
		const row = state.sessionStateByWorkspace.workspace?.healthy;
		if (row?.state.needsInput && state.sessionStateSnapshot === previous.sessionStateSnapshot)
			live.push(row.sessionId);
	});
	try {
		initial.setStatus("connected");
		const generation = useAppStore.getState().connectionGeneration;
		initial.installSessionStateSnapshot([], ["workspace"]);
		wireTransport.hydrateSessionStates(generation, () => stale.promise);
		wireTransport.receiveSessionState(question);
		expect(live).toEqual([]);
		wireTransport.hydrateSessionStates(generation, async () => [
			question,
			record("restored", "old"),
		]);
		await Bun.sleep(0);
		stale.resolve([]);
		await Bun.sleep(0);
		expect(live).toEqual(["healthy"]);
		expect(useAppStore.getState().sessionStateByWorkspace.workspace?.healthy).toEqual(question);
	} finally {
		unsubscribe();
		useAppStore.setState(initial, true);
	}
});

test("initial failures keep pushes pending and stale refresh failures cannot publish them", async () => {
	const initial = useAppStore.getState();
	try {
		initial.setStatus("connected");
		const generation = useAppStore.getState().connectionGeneration;
		wireTransport.hydrateSessionStates(generation, () => Promise.reject(new Error("initial")));
		wireTransport.receiveSessionState(record("held", "one"));
		await Bun.sleep(0);
		expect(useAppStore.getState().sessionStateByWorkspace.workspace?.held).toBeUndefined();

		initial.installSessionStateSnapshot([], ["broken"]);
		const stale = Promise.withResolvers<SessionStateRecord[]>();
		wireTransport.hydrateSessionStates(generation, () => stale.promise);
		wireTransport.receiveSessionState(record("stale", "two"));
		wireTransport.hydrateSessionStates(generation, async () => [record("current", "three")]);
		stale.reject(new Error("superseded"));
		await Bun.sleep(0);
		expect(Object.keys(useAppStore.getState().sessionStateByWorkspace.workspace ?? {})).toEqual([
			"current",
		]);
	} finally {
		useAppStore.setState(initial, true);
	}
});

test("partial hydration retains only affected rows and lets fresh records and pushes win", () => {
	const previous = {
		workspace: { kept: record("kept", "old"), changed: record("changed", "old") },
		other: { gone: { ...record("gone", "old"), workspaceId: "other" } },
	};
	const fresh = record("changed", "fresh");
	const pushed = record("pushed", "latest");
	const partial = {
		records: [fresh, record("pushed", "stale")],
		incompleteWorkspaceIds: ["workspace"],
	};
	expect(mergeSessionStateRecords(partial, [pushed], previous)).toEqual([
		previous.workspace.kept,
		fresh,
		pushed,
	]);
	expect(mergeSessionStateRecords([fresh], [], previous)).toEqual([fresh]);
});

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
