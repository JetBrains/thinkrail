import { expect, test } from "bun:test";
import type { StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import {
	initPanelSectionCollapsePersistence,
	parseCollapsedSections,
} from "./panelSectionCollapse";

function memoryAdapter(initial: string | null): StablePreferenceAdapter & { value: string | null } {
	const adapter = {
		value: initial,
		getItem: () => adapter.value,
		setItem: (_key: string, value: string) => {
			adapter.value = value;
		},
		removeItem: () => {
			adapter.value = null;
		},
	};
	return adapter;
}

test("the persisted section list round-trips and drops malformed parts", () => {
	expect(parseCollapsedSections(JSON.stringify(["chats", "projects"]))).toEqual([
		"chats",
		"projects",
	]);
	expect(parseCollapsedSections(JSON.stringify(["chats"]))).toEqual(["chats"]);
	expect(parseCollapsedSections(null)).toEqual([]);
	expect(parseCollapsedSections("{not json")).toEqual([]);
	expect(parseCollapsedSections(JSON.stringify({ chats: true }))).toEqual([]);
	expect(parseCollapsedSections(JSON.stringify(["chats", 3, "bogus", null]))).toEqual(["chats"]);
});

test("persistence hydrates the store and writes later changes back", () => {
	const adapter = memoryAdapter(JSON.stringify(["chats"]));
	useAppStore.setState({ collapsedPanelSections: {} });
	const dispose = initPanelSectionCollapsePersistence(adapter);
	expect(useAppStore.getState().collapsedPanelSections).toEqual({ chats: true });

	useAppStore.getState().togglePanelSection("projects");
	expect(parseCollapsedSections(adapter.value)).toEqual(["chats", "projects"]);
	useAppStore.getState().expandPanelSection("chats");
	expect(parseCollapsedSections(adapter.value)).toEqual(["projects"]);

	dispose();
	useAppStore.getState().togglePanelSection("chats");
	expect(parseCollapsedSections(adapter.value)).toEqual(["projects"]);
});

test("a throwing storage degrades to an in-memory toggle", () => {
	const adapter: StablePreferenceAdapter = {
		getItem: () => {
			throw new Error("unreadable");
		},
		setItem: () => {
			throw new Error("unwritable");
		},
		removeItem: () => {},
	};
	useAppStore.setState({ collapsedPanelSections: {} });
	const dispose = initPanelSectionCollapsePersistence(adapter);
	expect(useAppStore.getState().collapsedPanelSections).toEqual({});
	useAppStore.getState().togglePanelSection("chats");
	expect(useAppStore.getState().collapsedPanelSections).toEqual({ chats: true });
	dispose();
});
