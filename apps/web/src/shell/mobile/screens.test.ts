import { describe, expect, test } from "bun:test";
import type { ChatRequest } from "../../store";
import type { LayoutCenterTab, WorkspaceLayoutDocument } from "../layout";
import {
	isEdgeSwipeBack,
	type MobileChatTab,
	type MobileStackInput,
	type MobileTool,
	mobileBack,
	mobileChatTab,
	mobileShownSession,
	mobileStack,
	mobileTabPress,
	mobileToolOver,
	mobileWorkspaceChats,
} from "./screens";

const chat = (sessionId: string): MobileChatTab => ({
	kind: "chat",
	id: `tab-${sessionId}`,
	name: sessionId,
	sessionId,
});
const changes: LayoutCenterTab = {
	kind: "changes",
	id: "changes",
	name: "",
	scope: { kind: "branch" },
};
const terminal: LayoutCenterTab = {
	kind: "terminal",
	id: "term",
	name: "Terminal 1",
	tabKey: "t1",
};

const base: MobileStackInput = {
	tab: "projects",
	creationId: null,
	workspaceId: null,
	chat: null,
	request: null,
	centerTab: null,
	tool: null,
};
const request = (sessionId: string | null): ChatRequest => ({
	workspaceId: "w",
	sessionId,
	navTick: 1,
	navigation: null,
	failed: false,
});

function documentWith(...tabs: LayoutCenterTab[]): WorkspaceLayoutDocument {
	return {
		version: 2,
		center: {
			kind: "split",
			id: "split",
			direction: "horizontal",
			weights: [1, 1],
			children: [
				{ kind: "group", id: "left", tabs: tabs.slice(0, 1) },
				{ kind: "group", id: "right", tabs: tabs.slice(1) },
			],
		},
		left: { visible: false, width: 0.2, groups: [] },
		right: { visible: false, width: 0.2, groups: [] },
		bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
		toolRestoreTargets: {},
	};
}

const kinds = (input: MobileStackInput) => mobileStack(input).map((screen) => screen.kind);

describe("mobileStack", () => {
	test("a tab's root alone shows without an active workspace", () => {
		expect(kinds(base)).toEqual(["projects"]);
		expect(kinds({ ...base, tab: "inbox" })).toEqual(["inbox"]);
	});

	test("a selected worktree creation stands over the root", () => {
		expect(mobileStack({ ...base, creationId: "c1" })).toEqual([
			{ kind: "projects" },
			{ kind: "creation", creationId: "c1" },
		]);
	});

	test("an active workspace pushes its chat over the tab it was opened from", () => {
		expect(mobileStack({ ...base, tab: "inbox", workspaceId: "w", chat: chat("a") })).toEqual([
			{ kind: "inbox" },
			{ kind: "chat", workspaceId: "w", chat: chat("a"), request: null },
		]);
	});

	test("a selected chat tab is the chat screen itself, never a resource over it", () => {
		expect(kinds({ ...base, workspaceId: "w", chat: chat("a"), centerTab: chat("a") })).toEqual([
			"projects",
			"chat",
		]);
	});

	test("a selected non-chat resource stands on top, over an open tool", () => {
		const input = {
			...base,
			workspaceId: "w",
			chat: chat("a"),
			centerTab: changes,
			tool: { workspaceId: "w", tool: "files" as const, sessionId: "a", overRequest: false },
		};
		expect(mobileStack(input).slice(2)).toEqual([
			{ kind: "tool", workspaceId: "w", tool: "files" },
			{ kind: "resource", workspaceId: "w", tab: changes },
		]);
	});

	test("a requested chat stands over the resource and the chat before it, and Back leaves the workspace", () => {
		for (const asked of [request("b"), request(null)]) {
			const input = {
				...base,
				workspaceId: "w",
				chat: chat("a"),
				centerTab: changes,
				request: asked,
			};
			const stack = mobileStack(input);
			expect(stack.slice(1)).toEqual([
				{ kind: "chat", workspaceId: "w", chat: null, request: asked },
			]);
			expect(mobileBack(stack)).toEqual({ kind: "leave-workspace", workspaceId: "w" });
			expect(mobileShownSession(stack)).toBeNull();
			const plan = {
				workspaceId: "w",
				tool: "plan" as const,
				sessionId: asked.sessionId,
				overRequest: true,
			};
			expect(mobileShownSession(mobileStack({ ...input, tool: plan }))).toBeNull();
		}
	});

	test("a tool opened in another workspace does not follow into this one", () => {
		expect(
			kinds({
				...base,
				workspaceId: "w",
				tool: { workspaceId: "other", tool: "terminal", sessionId: null, overRequest: false },
			}),
		).toEqual(["projects", "chat"]);
	});
});

describe("mobileToolOver", () => {
	const files = { workspaceId: "w", tool: "files", sessionId: "a", overRequest: false } as const;
	const early = { ...files, sessionId: null };
	const open = documentWith(chat("a"), chat("b"));

	test("a tool stays over its own chat and closes when another chat is shown", () => {
		expect(mobileToolOver(files, "w", "a", false, open)).toBe(files);
		expect(mobileToolOver(files, "w", "b", false, open)).toBeNull();
		expect(mobileToolOver(files, "other", "b", false, open)).toBe(files);
		expect(mobileToolOver(null, "w", "a", false, open)).toBeNull();
	});

	test("without a chat under it, a tool stays when the first one is shown", () => {
		expect(mobileToolOver(early, "w", "a", false, open)).toEqual(files);
		expect(mobileToolOver(files, "w", null, false, open)).toEqual(early);
	});

	test("a request for a chat closes the tool over the chat before, and keeps one opened since", () => {
		expect(mobileToolOver(files, "w", null, true, open)).toBeNull();
		expect(mobileToolOver(files, "w", "b", true, open)).toBeNull();
		const onRequest = { ...early, overRequest: true };
		expect(mobileToolOver(early, "w", null, true, open)).toEqual(onRequest);
		expect(mobileToolOver(onRequest, "w", null, true, open)).toBe(onRequest);
		expect(mobileToolOver(onRequest, "w", "b", true, open)).toEqual({
			...onRequest,
			sessionId: "b",
		});
	});

	test("a tool stays when the chat under it was never opened or is gone, so no other chat's message box appears", () => {
		const over = { ...files, sessionId: "never-opened" };
		expect(mobileToolOver(over, "w", "b", false, open)).toEqual({ ...files, sessionId: "b" });
	});

	test("a tool opened over a request stays when the request ends, also for a chat that has a tab", () => {
		const over = { ...files, sessionId: "b", overRequest: true };
		expect(mobileToolOver(over, "w", "a", false, open)).toEqual(files);
		expect(mobileToolOver(over, "w", "b", false, open)).toEqual({ ...files, sessionId: "b" });
		expect(mobileToolOver(over, "w", "a", true, open)).toBeNull();
	});
});

describe("mobileShownSession", () => {
	const shown = (input: Partial<MobileStackInput>) =>
		mobileShownSession(mobileStack({ ...base, workspaceId: "w", chat: chat("a"), ...input }));
	const tool = (name: MobileTool) =>
		shown({ tool: { workspaceId: "w", tool: name, sessionId: "a", overRequest: false } });

	test("the chat, its Plan and its Resources hear the chat; the other tools hear none", () => {
		expect(shown({})).toBe("a");
		expect(tool("plan")).toBe("a");
		expect(tool("resources")).toBe("a");
		expect(tool("files")).toBeNull();
		expect(tool("terminal")).toBeNull();
		expect(tool("chats")).toBeNull();
	});

	test("a plan page and a resource page hear the chat they belong to", () => {
		const plan: LayoutCenterTab = {
			kind: "document",
			id: "p",
			name: "Plan",
			documentKind: "todo-plan",
			sourceId: "b",
			docPath: "",
		};
		expect(shown({ centerTab: plan })).toBe("b");
		expect(shown({ centerTab: changes })).toBeNull();
	});
});

describe("mobileBack", () => {
	const at = (input: Partial<MobileStackInput>) => mobileBack(mobileStack({ ...base, ...input }));

	test("a root has no back", () => {
		expect(at({})).toBeNull();
		expect(at({ tab: "inbox" })).toBeNull();
	});

	test("back closes a tool first", () => {
		expect(
			at({
				workspaceId: "w",
				chat: chat("a"),
				tool: { workspaceId: "w", tool: "plan", sessionId: "a", overRequest: false },
			}),
		).toEqual({ kind: "close-tool" });
	});

	test("back from a resource reselects the chat under it", () => {
		expect(at({ workspaceId: "w", chat: chat("a"), centerTab: changes })).toEqual({
			kind: "show-chat",
			tabId: "tab-a",
		});
	});

	test("back from a resource in a workspace with no chat closes the resource, but never a terminal", () => {
		expect(at({ workspaceId: "w", centerTab: changes })).toEqual({
			kind: "close-tab",
			tabId: "changes",
		});
		expect(at({ workspaceId: "w", centerTab: terminal })).toEqual({
			kind: "leave-workspace",
			workspaceId: "w",
		});
	});

	test("back from the chat leaves the workspace", () => {
		expect(at({ workspaceId: "w", chat: chat("a") })).toEqual({
			kind: "leave-workspace",
			workspaceId: "w",
		});
	});

	test("back from a creation leaves it", () => {
		expect(at({ creationId: "c1" })).toEqual({ kind: "leave-creation", creationId: "c1" });
	});
});

describe("mobileTabPress", () => {
	test("Settings opens over everything and leaves nothing", () => {
		expect(mobileTabPress("settings", { workspaceId: "w", creationId: null })).toEqual({
			tab: null,
			leave: null,
		});
	});

	test("Projects or Inbox shows its root, leaving whatever was open", () => {
		expect(mobileTabPress("inbox", { workspaceId: "w", creationId: null })).toEqual({
			tab: "inbox",
			leave: { kind: "leave-workspace", workspaceId: "w" },
		});
		expect(mobileTabPress("projects", { workspaceId: null, creationId: "c1" })).toEqual({
			tab: "projects",
			leave: { kind: "leave-creation", creationId: "c1" },
		});
		expect(mobileTabPress("projects", { workspaceId: null, creationId: null })).toEqual({
			tab: "projects",
			leave: null,
		});
	});
});

describe("mobileChatTab", () => {
	test("the selected center tab wins when it is a chat", () => {
		expect(mobileChatTab(documentWith(chat("a"), chat("b")), chat("b"), "a")).toEqual(chat("b"));
	});

	test("under a resource, the preferred session's placed chat shows, else the first placed chat", () => {
		const document = documentWith(chat("a"), changes, chat("b"));
		expect(mobileChatTab(document, changes, "b")).toEqual(chat("b"));
		expect(mobileChatTab(document, changes, "gone")).toEqual(chat("a"));
		expect(mobileChatTab(document, changes, null)).toEqual(chat("a"));
	});

	test("no placed chat and no document read as none", () => {
		expect(mobileChatTab(documentWith(changes), changes, "a")).toBeNull();
		expect(mobileChatTab(undefined, null, "a")).toBeNull();
	});
});

describe("isEdgeSwipeBack", () => {
	test("a rightward swipe from the left edge goes back", () => {
		expect(isEdgeSwipeBack({ x: 4, y: 300 }, { x: 120, y: 320 })).toBe(true);
	});

	test("a swipe from inside the screen, a short one, or a mostly vertical one does not", () => {
		expect(isEdgeSwipeBack({ x: 60, y: 300 }, { x: 200, y: 300 })).toBe(false);
		expect(isEdgeSwipeBack({ x: 4, y: 300 }, { x: 40, y: 300 })).toBe(false);
		expect(isEdgeSwipeBack({ x: 4, y: 300 }, { x: 90, y: 400 })).toBe(false);
		expect(isEdgeSwipeBack({ x: 4, y: 300 }, { x: -80, y: 300 })).toBe(false);
	});
});

test("a workspace's chats are the placed ones in tab order, then the closed ones, each once", () => {
	const closed = ["s2", "s3"].map((sessionId, index) => ({
		sessionId,
		title: "",
		closedAt: 9 - index,
	}));
	expect(mobileWorkspaceChats(documentWith(chat("s1"), changes, chat("s2")), closed)).toEqual([
		{ sessionId: "s1", closedAt: null },
		{ sessionId: "s2", closedAt: null },
		{ sessionId: "s3", closedAt: 8 },
	]);
	expect(mobileWorkspaceChats(undefined, [])).toEqual([]);
});
