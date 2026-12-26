import { afterEach, expect, test } from "bun:test";
import { memoryAdapter } from "../memoryAdapter.test";
import { useAppStore } from "../store";
import { initArtifactsPersistence } from "./artifactsPreference";

let stop: (() => void) | null = null;

afterEach(() => {
	stop?.();
	stop = null;
	useAppStore.setState({
		artifactsSeenByWorkspace: {},
		artifactsShowIgnored: true,
		artifactsView: null,
		artifactsTreeExpandedByWorkspace: {},
	});
});

test("an untouched client shows ignored outputs and has seen nothing", () => {
	stop = initArtifactsPersistence(
		memoryAdapter({
			"artifacts-seen": "not json",
			"artifacts-view": "grid",
			"artifacts-tree-expanded": "[]",
		}).adapter,
	);
	expect(useAppStore.getState().artifactsShowIgnored).toBe(true);
	expect(useAppStore.getState().artifactsSeenByWorkspace).toEqual({});
	expect(useAppStore.getState().artifactsView).toBeNull();
	expect(useAppStore.getState().artifactsTreeExpandedByWorkspace).toEqual({});
});

test("stored choices hydrate the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({
		"artifacts-seen": JSON.stringify({ w1: 10, w2: "bad" }),
		"artifacts-show-ignored": "false",
	});
	stop = initArtifactsPersistence(adapter);
	expect(useAppStore.getState().artifactsSeenByWorkspace).toEqual({ w1: 10 });
	expect(useAppStore.getState().artifactsShowIgnored).toBe(false);
	useAppStore.getState().markArtifactsSeen("w1", 20);
	useAppStore.getState().setArtifactsShowIgnored(true);
	expect(JSON.parse(values.get("artifacts-seen") ?? "{}")).toEqual({ w1: 20 });
	expect(values.get("artifacts-show-ignored")).toBe("true");
});

test("the view and each workspace's open folders are remembered", () => {
	const { adapter, values } = memoryAdapter({
		"artifacts-view": "tree",
		"artifacts-tree-expanded": JSON.stringify({ w1: ["a", 1, "a/b"], w2: "bad", w3: [] }),
	});
	stop = initArtifactsPersistence(adapter);
	const store = useAppStore.getState();
	expect(store.artifactsView).toBe("tree");
	expect(store.artifactsTreeExpandedByWorkspace).toEqual({ w1: ["a", "a/b"] });
	store.setArtifactsView("outputs");
	store.setArtifactsTreeExpanded("w2", ["x", "x/y"], true);
	store.setArtifactsTreeExpanded("w1", ["a/b"], false);
	expect(values.get("artifacts-view")).toBe("outputs");
	expect(JSON.parse(values.get("artifacts-tree-expanded") ?? "{}")).toEqual({
		w1: ["a"],
		w2: ["x", "x/y"],
	});
	useAppStore.getState().collapseAllArtifacts("w2");
	expect(JSON.parse(values.get("artifacts-tree-expanded") ?? "{}")).toEqual({
		w1: ["a"],
	});
});
