import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { SessionSummary } from "@thinkrail/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WorkspaceLayoutDocument } from "../layout";

const catalogs: { resolve: (summaries: SessionSummary[]) => void }[] = [];
const actualTransport = { ...(await import("../../transport")) };
type LoadedMessages = Awaited<
	ReturnType<typeof actualTransport.getSessionMessagesWithSkillBaseline>
>;
const transcripts: ({ sessionId: string } & Pick<
	ReturnType<typeof Promise.withResolvers<LoadedMessages>>,
	"resolve" | "reject"
>)[] = [];
let creation: ReturnType<
	typeof Promise.withResolvers<
		Awaited<ReturnType<typeof actualTransport.createSessionWithSkillBaseline>>
	>
>;
mock.module("../../transport", () => ({
	...actualTransport,
	getTransport: () => ({
		request: (method: string) => {
			if (method !== "session.list") throw new Error(`Unexpected request: ${method}`);
			return new Promise<SessionSummary[]>((resolve) => catalogs.push({ resolve }));
		},
	}),
	getSessionMessagesWithSkillBaseline: ({ sessionId }: { sessionId: string }) => {
		const { promise, resolve, reject } = Promise.withResolvers<LoadedMessages>();
		transcripts.push({ sessionId, resolve, reject });
		return promise;
	},
	createSessionWithSkillBaseline: () => creation.promise,
}));

const { chatTabId, selectPendingChatRequest, useAppStore } = await import("../../store");
const { hydrateChatResource, useWorkspaceChatCatalogReconciliation } = await import(
	"./chatReconciliation"
);
const { openChatInTab, startChatInTab } = await import("../../panels/openChat");
type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined; window?: unknown };
const globals = globalThis as ReactGlobals;
const saved = { act: globals.IS_REACT_ACT_ENVIRONMENT, window: globals.window };
const initial = useAppStore.getInitialState();
let workspaceId: string;
let sequence = 0;
let root: Root | undefined;

beforeAll(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	globals.window = {
		event: undefined,
		HTMLIFrameElement: class {},
		document: { activeElement: null },
	};
});
afterAll(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
	globals.window = saved.window;
	mock.module("../../transport", () => actualTransport);
});
beforeEach(() => {
	workspaceId = `entry-${++sequence}`;
	catalogs.length = 0;
	transcripts.length = 0;
	useAppStore.setState(initial, true);
	useAppStore.setState({
		status: "connected",
		connectionGeneration: 1,
		activeWorkspaceId: workspaceId,
		layoutDocumentsByWorkspace: { [workspaceId]: documentFor(["kept", "closed"]) },
		layoutAttentionByWorkspace: {
			[workspaceId]: {
				selectedByGroup: { center: chatTabId(workspaceId, "kept") },
				lastFocusedCenterGroupId: "center",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { center: 0 },
			},
		},
		activeTabByWorkspace: { [workspaceId]: chatTabId(workspaceId, "kept") },
	});
	for (const sessionId of ["kept", "closed", "todo"]) hydrate(summary(sessionId));
});
afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = undefined;
	useAppStore.setState(initial, true);
});

function documentFor(sessionIds: string[]): WorkspaceLayoutDocument {
	return {
		version: 2,
		center: {
			kind: "group",
			id: "center",
			tabs: sessionIds.map((sessionId) => ({
				kind: "chat",
				id: chatTabId(workspaceId, sessionId),
				name: sessionId,
				sessionId,
			})),
		},
		left: { visible: false, width: 0.2, groups: [] },
		right: { visible: false, width: 0.2, groups: [] },
		bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
		toolRestoreTargets: {},
	};
}

function summary(sessionId: string, live = true): SessionSummary {
	return {
		sessionId,
		workspaceId,
		title: sessionId,
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 0,
		updatedAt: sessionId === "closed" ? 2 : 1,
		live,
	};
}

function hydrate(value: SessionSummary): void {
	useAppStore
		.getState()
		.hydrateSession(
			value,
			{ turns: [], toolResults: {}, toolResponses: {}, turnIdByMessageIndex: [] },
			false,
			undefined,
			{ activate: false },
		);
}

function commit(document: WorkspaceLayoutDocument): void {
	useAppStore.setState({ layoutDocumentsByWorkspace: { [workspaceId]: document } });
}

function Reconciliation() {
	useWorkspaceChatCatalogReconciliation(workspaceId, commit);
	return null;
}

async function mount(): Promise<void> {
	const noop = () => {};
	root = createRoot({
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		textContent: "",
		addEventListener: noop,
		removeEventListener: noop,
		ownerDocument: { nodeType: 9, addEventListener: noop, removeEventListener: noop },
	} as unknown as Element);
	await act(async () => root?.render(<Reconciliation />));
}

async function close(sessionId: string, remaining: string[]): Promise<void> {
	await act(async () => {
		commit(documentFor(remaining));
		useAppStore.getState().closeChatToHistory(sessionId, false, workspaceId, false);
	});
}

async function reconnect(): Promise<void> {
	await act(async () => useAppStore.setState({ status: "disconnected" }));
	await act(async () => useAppStore.setState({ status: "connected", connectionGeneration: 2 }));
}

async function reply(values: SessionSummary[]): Promise<void> {
	const catalog = catalogs.at(-1);
	if (!catalog) throw new Error("No pending catalog");
	await act(async () => catalog.resolve(values));
}

const opens = () =>
	useAppStore
		.getState()
		.layoutIntents.filter((intent) => intent.kind === "open")
		.map((intent) => ({
			sessionId: intent.tab.kind === "chat" ? intent.tab.sessionId : null,
			activate: intent.activate,
		}));

for (const cut of [false, true]) {
	test(`a close before the first catalog survives ${cut ? "reconnect" : "a late reply"} without another chat taking focus`, async () => {
		await mount();
		await close("closed", ["kept"]);
		if (cut) await reconnect();
		await reply([summary("closed"), summary("kept"), summary("todo")]);

		expect(opens()).toEqual([{ sessionId: "todo", activate: false }]);
		expect(useAppStore.getState().closedChatsByWorkspace[workspaceId]).toContainEqual(
			expect.objectContaining({ sessionId: "closed" }),
		);
		expect(useAppStore.getState().activeTabByWorkspace[workspaceId]).toBe(
			chatTabId(workspaceId, "kept"),
		);
	});
}

test("closing the last restored chat does not reopen it as the empty-workspace fallback", async () => {
	commit(documentFor(["closed"]));
	await mount();
	await close("closed", []);
	await reply([summary("closed", false)]);
	expect(opens()).toEqual([]);
});

test("closing the only restored chat during entry opens no other chat in its place", async () => {
	commit(documentFor(["closed"]));
	await mount();
	await close("closed", []);
	await reply([summary("closed", false), summary("todo", false)]);
	expect(opens()).toEqual([]);
});

test("navigation during the first catalog wait still wins after reconnect", async () => {
	await mount();
	await act(async () => useAppStore.getState().beginCenterNavigation(workspaceId));
	await reconnect();
	await reply([summary("kept"), summary("closed"), summary("todo")]);
	expect(opens()).toEqual([{ sessionId: "todo", activate: false }]);
});

test("a candidate placed and closed while its transcript loads is not opened by the late read", async () => {
	useAppStore.getState().closeChatRuntime("todo");
	await mount();
	await reply([summary("kept"), summary("closed"), summary("todo")]);
	expect(transcripts.map((read) => read.sessionId)).toEqual(["todo"]);
	await act(async () => {
		hydrate(summary("todo"));
		commit(documentFor(["kept", "closed", "todo"]));
	});
	await close("todo", ["kept", "closed"]);
	await act(async () =>
		transcripts[0]?.resolve({ result: { summary: summary("todo"), messages: [] }, syncedTick: 0 }),
	);
	expect(opens()).toEqual([]);
});

test("an explicit chat route still reopens a previously closed chat", async () => {
	await mount();
	await close("closed", ["kept"]);
	await reply([summary("closed"), summary("kept")]);
	useAppStore.setState({ layoutIntents: [] });
	await act(async () =>
		useAppStore
			.getState()
			.activateWorkspaceFromRoute({ id: workspaceId, projectId: "project" }, "closed"),
	);
	await reply([summary("closed"), summary("kept")]);
	expect(opens()).toEqual([{ sessionId: "closed", activate: undefined }]);
});

function withResourceTab(sessionIds: string[], sourceSessionId: string): WorkspaceLayoutDocument {
	const document = documentFor(sessionIds);
	if (document.center.kind !== "group") throw new Error("expected one center group");
	document.center.tabs.push({
		kind: "resource",
		id: `resource:${sourceSessionId}:mcp:fixture`,
		name: "fixture",
		sessionId: sourceSessionId,
		resource: "mcp",
		resourceId: "fixture",
	});
	return document;
}

async function closeToKeptResource(): Promise<void> {
	useAppStore.getState().closeChatRuntime("closed");
	await close("closed", ["kept"]);
	commit(withResourceTab(["kept"], "closed"));
}

async function resolveTranscript(sessionId: string): Promise<void> {
	const read = transcripts.find((candidate) => candidate.sessionId === sessionId);
	if (!read) throw new Error(`No pending transcript for ${sessionId}`);
	await act(async () =>
		read.resolve({
			result: {
				summary: summary(sessionId, false),
				messages: [{ role: "user", content: [{ type: "text", text: "Echo" }], timestamp: 1 }],
			},
			syncedTick: 0,
		}),
	);
}

test("a kept resource tab hydrates its closed chat's transcript without placing the chat", async () => {
	await closeToKeptResource();
	const installed = hydrateChatResource(workspaceId, "closed");
	await resolveTranscript("closed");

	expect(await installed).toBe(true);
	const state = useAppStore.getState();
	expect(state.sessions.closed?.turns).toHaveLength(1);
	expect(state.tabsByWorkspace[workspaceId]?.map((tab) => tab.id)).not.toContain(
		chatTabId(workspaceId, "closed"),
	);
	expect(state.closedChatsByWorkspace[workspaceId]).toContainEqual(
		expect.objectContaining({ sessionId: "closed" }),
	);
	expect(opens()).toEqual([]);
	expect(state.activeTabByWorkspace[workspaceId]).toBe(chatTabId(workspaceId, "kept"));
});

test("a resource tab's late transcript is discarded once the tab closes or the chat is deleted", async () => {
	await closeToKeptResource();
	const afterClose = hydrateChatResource(workspaceId, "closed");
	commit(documentFor(["kept"]));
	await resolveTranscript("closed");
	expect(await afterClose).toBe(false);
	expect(useAppStore.getState().sessions.closed).toBeUndefined();

	commit(withResourceTab(["kept"], "closed"));
	transcripts.length = 0;
	const afterDelete = hydrateChatResource(workspaceId, "closed");
	await act(async () => useAppStore.getState().deleteChat(workspaceId, "closed", false));
	await resolveTranscript("closed");
	expect(await afterDelete).toBe(false);
	expect(useAppStore.getState().sessions.closed).toBeUndefined();
});

function onlyKeptResourceOf(sessionId: string): void {
	useAppStore.getState().closeChatRuntime(sessionId);
	useAppStore.setState((state) => ({
		tabsByWorkspace: {
			...state.tabsByWorkspace,
			[workspaceId]: (state.tabsByWorkspace[workspaceId] ?? []).filter(
				(tab) => tab.kind !== "chat" || tab.sessionId !== sessionId,
			),
		},
		closedChatsByWorkspace: {},
	}));
	commit(withResourceTab([], sessionId));
}

async function resolveRead(index: number, sessionId: string): Promise<void> {
	const read = transcripts[index];
	if (read?.sessionId !== sessionId)
		throw new Error(`No transcript read ${index} for ${sessionId}`);
	await act(async () =>
		read.resolve({
			result: { summary: summary(sessionId, false), messages: [] },
			syncedTick: 0,
		}),
	);
}

test("a kept resource's transcript that lands before the catalog leaves its chat in history and opens no fallback over the detail", async () => {
	onlyKeptResourceOf("closed");
	await mount();
	const installed = hydrateChatResource(workspaceId, "closed");
	await resolveTranscript("closed");
	expect(await installed).toBe(true);
	await reply([summary("closed", false)]);

	expect(opens()).toEqual([]);
	expect(useAppStore.getState().closedChatsByWorkspace[workspaceId]).toContainEqual(
		expect.objectContaining({ sessionId: "closed" }),
	);
});

test("reopening a chat whose runtime only a kept resource installed places its chat tab", async () => {
	onlyKeptResourceOf("closed");
	const installed = hydrateChatResource(workspaceId, "closed");
	await resolveTranscript("closed");
	expect(await installed).toBe(true);
	useAppStore.setState({ layoutIntents: [] });

	const opened = openChatInTab(workspaceId, "closed");
	await resolveRead(transcripts.length - 1, "closed");
	await opened;
	expect(opens()).toEqual([{ sessionId: "closed", activate: undefined }]);
	expect(useAppStore.getState().sessions.closed).toBeDefined();
});

test("a chat route whose transcript loses to a kept resource's read still places the chat", async () => {
	onlyKeptResourceOf("closed");
	await mount();
	await reply([summary("closed", false), summary("kept", false)]);
	useAppStore.setState({ layoutIntents: [] });
	transcripts.length = 0;
	await act(async () =>
		useAppStore
			.getState()
			.activateWorkspaceFromRoute({ id: workspaceId, projectId: "project" }, "closed"),
	);
	await reply([summary("closed", false), summary("kept", false)]);
	expect(transcripts.map((read) => read.sessionId)).toEqual(["closed"]);
	const installed = hydrateChatResource(workspaceId, "closed");
	await resolveRead(1, "closed");
	expect(await installed).toBe(true);
	await resolveRead(0, "closed");

	expect(opens()).toContainEqual(expect.objectContaining({ sessionId: "closed" }));
});

test("a kept resource's read that beats a passive auto-open's still lets the passive open place its chat", async () => {
	useAppStore.getState().closeChatRuntime("todo");
	useAppStore.setState((state) => ({
		tabsByWorkspace: {
			...state.tabsByWorkspace,
			[workspaceId]: (state.tabsByWorkspace[workspaceId] ?? []).filter(
				(tab) => tab.kind !== "chat" || tab.sessionId !== "todo",
			),
		},
	}));
	commit(withResourceTab(["kept", "closed"], "todo"));
	await mount();
	await reply([summary("kept"), summary("closed"), summary("todo")]);
	expect(transcripts.map((read) => read.sessionId)).toEqual(["todo"]);
	const installed = hydrateChatResource(workspaceId, "todo");
	await resolveRead(1, "todo");
	expect(await installed).toBe(true);
	await resolveRead(0, "todo");

	expect(opens()).toContainEqual(expect.objectContaining({ sessionId: "todo" }));
});

test("a kept resource's install lists its chat in history under the transcript's title before any catalog", async () => {
	onlyKeptResourceOf("closed");
	const installed = hydrateChatResource(workspaceId, "closed");
	await resolveTranscript("closed");
	expect(await installed).toBe(true);
	expect(useAppStore.getState().closedChatsByWorkspace[workspaceId]).toEqual([
		expect.objectContaining({ sessionId: "closed", title: "closed" }),
	]);
});

const requested = () => selectPendingChatRequest(useAppStore.getState());

function follow(sessionId: string): void {
	useAppStore
		.getState()
		.activateWorkspaceFromRoute({ id: workspaceId, projectId: "project" }, sessionId);
}

function select(sessionId: string): void {
	const attention = useAppStore.getState().layoutAttentionByWorkspace[workspaceId];
	if (!attention) throw new Error("No attention");
	commit(documentFor(["kept", sessionId]));
	useAppStore.setState({
		layoutAttentionByWorkspace: {
			[workspaceId]: {
				...attention,
				selectedByGroup: { center: chatTabId(workspaceId, sessionId) },
			},
		},
	});
}

test("a picked chat replaces a route still loading and stays requested until it is the selected tab", async () => {
	follow("alpha");
	expect(requested()?.sessionId).toBe("alpha");
	const picked = openChatInTab(workspaceId, "beta");
	useAppStore.getState().clearRouteChatTarget();
	expect(requested()?.sessionId).toBe("beta");
	await resolveRead(0, "beta");
	await picked;
	expect(requested()?.sessionId).toBe("beta");
	select("beta");
	expect(requested()).toBeNull();
});

test("a route to a chat the workspace does not have stays requested as failed", async () => {
	await mount();
	await act(async () => follow("missing"));
	await reply([summary("kept"), summary("closed"), summary("todo")]);
	expect(useAppStore.getState().routeChatTarget).toBeNull();
	expect(requested()).toMatchObject({ sessionId: "missing", failed: true });
});

test("a late failure never marks a newer request for the same chat", async () => {
	const first = openChatInTab(workspaceId, "beta");
	const again = openChatInTab(workspaceId, "beta");
	transcripts[0]?.reject(new Error("gone"));
	await first;
	expect(requested()).toMatchObject({ sessionId: "beta", failed: false });
	transcripts[1]?.reject(new Error("gone"));
	await again;
	expect(requested()).toMatchObject({ sessionId: "beta", failed: true });
});

test("a request outlives a passive navigation and its chat's deletion, and ends with its workspace", () => {
	void openChatInTab(workspaceId, "beta");
	useAppStore.getState().noteNavigation(workspaceId);
	expect(requested()).toMatchObject({ sessionId: "beta", failed: false });
	useAppStore.getState().deleteChat(workspaceId, "beta");
	expect(requested()).toMatchObject({ sessionId: "beta", failed: true });
	useAppStore.getState().selectMain();
	expect(requested()).toBeNull();
});

/** A link's first step, before the workspace list has answered. */
function link(sessionId: string): void {
	useAppStore.getState().noteNavigation(workspaceId);
	useAppStore.getState().requestChat(workspaceId, sessionId, null);
}

test("a chat that answers late opens behind the link followed meanwhile", async () => {
	creation = Promise.withResolvers();
	const started = startChatInTab(workspaceId);
	link("beta");
	creation.resolve({
		result: { sessionId: "fresh", model: null, thinkingLevel: "medium" },
		syncedTick: 0,
	});
	await started;
	expect(requested()?.sessionId).toBe("beta");
	expect(opens()).toContainEqual({ sessionId: "fresh", activate: false });

	const picked = openChatInTab(workspaceId, "alpha");
	expect(requested()?.sessionId).toBe("alpha");
	link("beta");
	await resolveRead(transcripts.length - 1, "alpha");
	await picked;
	expect(requested()?.sessionId).toBe("beta");
	expect(opens()).toContainEqual({ sessionId: "alpha", activate: false });
});

test("a New chat whose request a newer navigation ended opens behind the chat on screen", async () => {
	creation = Promise.withResolvers();
	const started = startChatInTab(workspaceId);
	useAppStore.getState().clearChatRequest();
	creation.resolve({
		result: { sessionId: "fresh", model: null, thinkingLevel: "medium" },
		syncedTick: 0,
	});
	await started;
	expect(requested()).toBeNull();
	expect(opens()).toContainEqual({ sessionId: "fresh", activate: false });
});

test("New chat is requested from the tap, through its creation, to its tab", async () => {
	creation = Promise.withResolvers();
	const started = startChatInTab(workspaceId);
	expect(requested()).toMatchObject({ sessionId: null, failed: false });
	creation.resolve({
		result: { sessionId: "fresh", model: null, thinkingLevel: "medium" },
		syncedTick: 0,
	});
	await started;
	expect(requested()?.sessionId).toBe("fresh");

	creation = Promise.withResolvers();
	const refused = startChatInTab(workspaceId);
	creation.reject(new Error("no"));
	await refused;
	expect(requested()).toMatchObject({ sessionId: null, failed: true });
});
