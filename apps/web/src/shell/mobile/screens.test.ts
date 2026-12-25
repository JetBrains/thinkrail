import { describe, expect, test } from "bun:test";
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
	centerTab: null,
	tool: null,
};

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
			{ kind: "chat", workspaceId: "w", chat: chat("a") },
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
			tool: { workspaceId: "w", tool: "files" as const },
		};
		expect(mobileStack(input).slice(2)).toEqual([
			{ kind: "tool", workspaceId: "w", tool: "files" },
			{ kind: "resource", workspaceId: "w", tab: changes },
		]);
	});

	test("a tool opened in another workspace does not follow into this one", () => {
		expect(
			kinds({
				...base,
				workspaceId: "w",
				tool: { workspaceId: "other", tool: "terminal" },
			}),
		).toEqual(["projects", "chat"]);
	});
});

describe("mobileShownSession", () => {
	const shown = (input: Partial<MobileStackInput>) =>
		mobileShownSession(
			mobileStack({ ...base, workspaceId: "w", chat: chat("a"), ...input }),
			chat("a"),
		);
	const tool = (name: MobileTool) => shown({ tool: { workspaceId: "w", tool: name } });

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
				tool: { workspaceId: "w", tool: "plan" },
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
