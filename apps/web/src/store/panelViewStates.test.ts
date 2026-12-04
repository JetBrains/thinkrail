import { beforeEach, describe, expect, test } from "bun:test";
import type { Workspace } from "@thinkrail/contracts";
import { layoutResourceIdentity } from "../lib";
import type { LayoutCenterTab, LayoutExtensionTab, WorkspaceLayoutDocument } from "../shell/layout";
import { type ExtensionTab, selectPanelViewState, useAppStore } from "./index";

const state = useAppStore.getState;

const workspace: Workspace = {
	id: "w1",
	projectId: "p1",
	name: "w1",
	branch: "main",
	baseBranch: "main",
	worktreePath: "/tmp/w1",
};

const extensionTab: ExtensionTab = {
	kind: "extension",
	id: "extension-tab",
	workspaceId: "w1",
	name: "Plan the trip",
	extension: "insights",
	panel: "analysis",
	titleKey: "common.retry",
	params: { sessionId: "s1" },
};

const placedExtensionTab: LayoutExtensionTab = {
	kind: "extension",
	id: extensionTab.id,
	name: extensionTab.name,
	extension: extensionTab.extension,
	panel: extensionTab.panel,
	titleKey: extensionTab.titleKey,
	params: extensionTab.params,
};
const extensionKey = layoutResourceIdentity(extensionTab);

function centerLayout(tabs: readonly LayoutCenterTab[]): WorkspaceLayoutDocument {
	return {
		version: 2,
		center: { kind: "group", id: "center", tabs: [...tabs] },
		left: { visible: false, width: 0.2, groups: [] },
		right: { visible: false, width: 0.2, groups: [] },
		bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
		toolRestoreTargets: {},
	};
}

const placeExtensionTab = () =>
	useAppStore.setState({ layoutDocumentsByWorkspace: { w1: centerLayout([placedExtensionTab]) } });

beforeEach(() => {
	useAppStore.setState({
		activeWorkspaceId: "w1",
		selectedProjectId: "p1",
		workspaces: { p1: [workspace] },
		panelViewStatesByWorkspace: {},
		removedWorkspaceIds: {},
		deletedSessionsByWorkspace: {},
		tabsByWorkspace: {},
		activeTabByWorkspace: {},
		layoutIntents: [],
		layoutDocumentsByWorkspace: {},
	});
});

describe("panel view state", () => {
	test("keeps the last value saved per key, and forgets one saved as undefined", () => {
		placeExtensionTab();
		state().savePanelViewState("w1", extensionKey, { section: "trace" });
		state().savePanelViewState("w1", extensionKey, { section: "errors" });
		expect(selectPanelViewState(state(), "w1", extensionKey)).toEqual({ section: "errors" });
		expect(state().panelViewStatesByWorkspace.w1).toEqual({
			[extensionKey]: { section: "errors" },
		});
		state().savePanelViewState("w1", extensionKey, undefined);
		expect(state().panelViewStatesByWorkspace.w1).toEqual({});
		const before = state().panelViewStatesByWorkspace;
		state().savePanelViewState("w1", extensionKey, undefined);
		expect(state().panelViewStatesByWorkspace).toBe(before);
	});

	test("a save whose tab is gone writes nothing", () => {
		state().savePanelViewState("w1", extensionKey, { section: "files" });
		expect(state().panelViewStatesByWorkspace).toEqual({});

		placeExtensionTab();
		state().savePanelViewState("w1", extensionKey, { section: "files" });
		expect(selectPanelViewState(state(), "w1", extensionKey)).toEqual({ section: "files" });

		useAppStore.setState({ layoutDocumentsByWorkspace: { w1: centerLayout([]) } });
		state().dropPanelViewState("w1", extensionKey);
		state().savePanelViewState("w1", extensionKey, { section: "errors" });
		expect(state().panelViewStatesByWorkspace.w1).toEqual({});
	});

	test("closing an extension tab drops its view state; other tabs keep theirs", () => {
		const other: LayoutExtensionTab = {
			...placedExtensionTab,
			id: "other-tab",
			params: { sessionId: "s2" },
		};
		const otherKey = layoutResourceIdentity(other);
		useAppStore.setState({
			tabsByWorkspace: { w1: [extensionTab] },
			layoutDocumentsByWorkspace: { w1: centerLayout([placedExtensionTab, other]) },
		});
		state().savePanelViewState("w1", extensionKey, { section: "files" });
		state().savePanelViewState("w1", otherKey, { kept: true });

		state().closeTab(extensionTab.id, false, false, "w1");

		expect(selectPanelViewState(state(), "w1", extensionKey)).toBeUndefined();
		expect(selectPanelViewState(state(), "w1", otherKey)).toEqual({ kept: true });
	});

	test("a removed workspace drops its view states", () => {
		placeExtensionTab();
		state().savePanelViewState("w1", extensionKey, { section: "files" });
		state().applyWorkspaceRemoved("p1", "w1");
		expect(state().panelViewStatesByWorkspace.w1).toBeUndefined();
	});
});
