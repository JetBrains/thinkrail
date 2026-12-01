import { beforeEach, describe, expect, test } from "bun:test";
import { layoutResourceIdentity } from "../lib";
import { type ExtensionTab, selectPanelViewState, useAppStore } from "../store";
import { releaseClosedTab } from "./closedTab";
import type { LayoutExtensionTab } from "./layout";
import { panelIntentKey, panelIntents } from "./panelIntents";

const restored: LayoutExtensionTab = {
	kind: "extension",
	id: "restored-tab",
	name: "Session insights",
	extension: "insights",
	panel: "sessions",
	titleKey: "common.retry",
	params: { projectId: "p1" },
};
const key = layoutResourceIdentity(restored);

beforeEach(() => {
	useAppStore.setState({
		activeWorkspaceId: "w1",
		tabsByWorkspace: {},
		activeTabByWorkspace: {},
		previewTabByWorkspace: {},
		layoutIntents: [],
		removedWorkspaceIds: {},
		panelViewStatesByWorkspace: {
			w1: {
				[key]: { section: "files" },
				other: { kept: true },
			},
		},
	});
});

describe("releasing a closed tab", () => {
	test("an extension tab restored from the layout, with no tab cache, drops its view state", () => {
		releaseClosedTab("w1", restored);

		expect(selectPanelViewState(useAppStore.getState(), "w1", key)).toBeUndefined();
		expect(useAppStore.getState().panelViewStatesByWorkspace.w1?.[key]).toBeUndefined();
		expect(selectPanelViewState(useAppStore.getState(), "w1", "other")).toEqual({ kept: true });
	});

	test("a cached extension tab goes with its cache and its view state", () => {
		const cached: ExtensionTab = { ...restored, id: "cached-tab", workspaceId: "w1" };
		useAppStore.setState({ tabsByWorkspace: { w1: [cached] } });

		releaseClosedTab("w1", { ...restored, id: "placed-tab" });

		expect(useAppStore.getState().tabsByWorkspace.w1).toEqual([]);
		expect(useAppStore.getState().panelViewStatesByWorkspace.w1?.[key]).toBeUndefined();
	});

	test("an intent the closed tab never took is forgotten, so the next open of that panel starts clean", () => {
		panelIntents.send(panelIntentKey("w1", key), { kind: "session", sessionId: "s1" });

		releaseClosedTab("w1", restored);

		const seen: unknown[] = [];
		panelIntents.follow(panelIntentKey("w1", key), (intent) => seen.push(intent))();
		expect(seen).toEqual([]);
	});
});
