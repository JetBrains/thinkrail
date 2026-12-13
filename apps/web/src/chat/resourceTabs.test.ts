import { beforeEach, expect, test } from "bun:test";
import { t } from "@thinkrail/locales/react";
import { resourceTabName } from "@/lib";
import { useAppStore } from "@/store";
import { closeResourcePreview, openResourceTab, resourceTab } from "./resourceTabs";

type LayoutDocument = ReturnType<typeof useAppStore.getState>["layoutDocumentsByWorkspace"][string];
type LayoutTab = Extract<LayoutDocument["center"], { kind: "group" }>["tabs"][number];

const workspaceId = "w-tabs";
const sessionId = "s-parent";
const chat: LayoutTab = { kind: "chat", id: "chat-tab", name: "Chat", sessionId };
const scout = resourceTab(workspaceId, {
	sessionId,
	resource: "subagent",
	resourceId: "child",
	name: "scout",
});
const scoutLayout: LayoutTab = {
	kind: "resource",
	id: scout.id,
	name: scout.name,
	sessionId,
	resource: "subagent",
	resourceId: "child",
};

function placeCenter(tabs: LayoutTab[], previewTabId?: string) {
	const document: LayoutDocument = {
		version: 2,
		center: {
			kind: "group",
			id: "center",
			tabs,
			...(previewTabId ? { previewTabId } : {}),
		},
		left: { visible: false, width: 0.2, groups: [] },
		right: { visible: false, width: 0.2, groups: [] },
		bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
		toolRestoreTargets: {},
	};
	useAppStore.setState({ layoutDocumentsByWorkspace: { [workspaceId]: document } });
}

const intents = () =>
	useAppStore.getState().layoutIntents.map((intent) => ({
		kind: intent.kind,
		...("tabId" in intent ? { tabId: intent.tabId } : {}),
		...(intent.kind === "open"
			? { tabId: intent.tab.id, intent: intent.intent, focus: intent.focus }
			: {}),
	}));

beforeEach(() => {
	useAppStore.setState({
		activeWorkspaceId: workspaceId,
		tabsByWorkspace: {},
		activeTabByWorkspace: {},
		previewTabByWorkspace: {},
		layoutIntents: [],
		layoutDocumentsByWorkspace: {},
		removedWorkspaceIds: {},
		deletedSessionsByWorkspace: {},
	});
});

test("a resource tab is keyed by its chat and resource, named by role, and renders a localized fallback rather than storing one", () => {
	expect(scout).toMatchObject({ kind: "resource", workspaceId, sessionId, name: "scout" });
	const unnamed = resourceTab(workspaceId, {
		sessionId,
		resource: "subagent",
		resourceId: "child",
	});
	expect(unnamed).toEqual({ ...scout, name: "" });
	expect(resourceTabName(t, unnamed)).toBe("Subagent");
	expect(
		resourceTabName(
			t,
			resourceTab(workspaceId, { sessionId, resource: "command", resourceId: "c" }),
		),
	).toBe("Command");
	expect(
		resourceTabName(
			t,
			resourceTab(workspaceId, { sessionId, resource: "mcp", resourceId: "figma" }),
		),
	).toBe("figma");
	expect(
		resourceTab(workspaceId, { sessionId, resource: "command", resourceId: "child" }).id,
	).not.toBe(scout.id);
	expect(
		resourceTab("w-other", { sessionId, resource: "subagent", resourceId: "child" }).id,
	).not.toBe(scout.id);
});

test("opening a resource asks the workbench for a content-focused preview, and keep promotes it", () => {
	openResourceTab(
		workspaceId,
		{ sessionId, resource: "subagent", resourceId: "child", name: "scout" },
		"preview",
	);
	expect(useAppStore.getState().tabsByWorkspace[workspaceId]).toEqual([scout]);
	expect(useAppStore.getState().activeTabByWorkspace[workspaceId]).toBe(scout.id);
	expect(useAppStore.getState().previewTabByWorkspace[workspaceId]).toBe(scout.id);
	openResourceTab(
		workspaceId,
		{ sessionId, resource: "subagent", resourceId: "child", name: "scout" },
		"keep",
	);
	expect(useAppStore.getState().tabsByWorkspace[workspaceId]).toEqual([scout]);
	expect(useAppStore.getState().previewTabByWorkspace[workspaceId]).toBeUndefined();
	expect(intents()).toEqual([
		{ kind: "open", tabId: scout.id, intent: "preview", focus: "content" },
		{ kind: "open", tabId: scout.id, intent: "keep", focus: "content" },
	]);
});

test("a deleted chat opens no resource tab", () => {
	useAppStore.setState({ deletedSessionsByWorkspace: { [workspaceId]: { [sessionId]: true } } });
	openResourceTab(workspaceId, { sessionId, resource: "command", resourceId: "cmd" }, "preview");
	expect(useAppStore.getState().tabsByWorkspace[workspaceId]).toBeUndefined();
	expect(intents()).toEqual([]);
});

test("Esc in a resource preview selects its chat first, then closes the preview", () => {
	placeCenter([chat, scoutLayout], scout.id);
	expect(closeResourcePreview(workspaceId, scoutLayout)).toBe(true);
	expect(intents()).toEqual([
		{ kind: "select", tabId: chat.id },
		{ kind: "close", tabId: scout.id },
	]);
});

test("Esc in a resource preview whose chat is not open only closes it", () => {
	placeCenter([scoutLayout], scout.id);
	expect(closeResourcePreview(workspaceId, scoutLayout)).toBe(true);
	expect(intents()).toEqual([{ kind: "close", tabId: scout.id }]);
});

test("Esc leaves a kept resource tab alone", () => {
	placeCenter([chat, scoutLayout]);
	expect(closeResourcePreview(workspaceId, scoutLayout)).toBe(false);
	expect(intents()).toEqual([]);
});
