import { afterEach, expect, test } from "bun:test";
import { memoryAdapter } from "../memoryAdapter.test";
import { useAppStore } from "../store";
import { initResourcesCardEdgePersistence } from "./resourcesCardEdgePreference";

let stop: (() => void) | null = null;

afterEach(() => {
	stop?.();
	stop = null;
	useAppStore.getState().setResourcesCardEdge("header");
});

test("the Resources card opens under the header unless this client stored the bottom", () => {
	for (const stored of [undefined, "header", "top", "BOTTOM"]) {
		useAppStore.getState().setResourcesCardEdge("bottom");
		const { adapter } = memoryAdapter(
			stored === undefined ? {} : { "resources-card-edge": stored },
		);
		stop?.();
		stop = initResourcesCardEdgePersistence(adapter);
		expect(useAppStore.getState().resourcesCardEdge).toBe("header");
	}
});

test("a stored bottom edge hydrates the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({ "resources-card-edge": "bottom" });
	stop = initResourcesCardEdgePersistence(adapter);
	expect(useAppStore.getState().resourcesCardEdge).toBe("bottom");
	useAppStore.getState().setResourcesCardEdge("header");
	expect(values.get("resources-card-edge")).toBe("header");
});
