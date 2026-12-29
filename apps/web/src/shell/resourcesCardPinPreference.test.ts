import { afterEach, expect, test } from "bun:test";
import { memoryAdapter } from "../memoryAdapter.test";
import { useAppStore } from "../store";
import { initResourcesCardPinPersistence } from "./resourcesCardPinPreference";

let stop: (() => void) | null = null;

afterEach(() => {
	stop?.();
	stop = null;
	useAppStore.getState().setResourcesCardPinned(false);
});

test("the Resources card floats unless this client stored it pinned", () => {
	for (const stored of [undefined, "false", "1", "yes"]) {
		useAppStore.getState().setResourcesCardPinned(true);
		const { adapter } = memoryAdapter(
			stored === undefined ? {} : { "resources-card-pinned": stored },
		);
		stop?.();
		stop = initResourcesCardPinPersistence(adapter);
		expect(useAppStore.getState().resourcesCardPinned).toBe(false);
	}
});

test("a stored pin hydrates the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({ "resources-card-pinned": "true" });
	stop = initResourcesCardPinPersistence(adapter);
	expect(useAppStore.getState().resourcesCardPinned).toBe(true);
	useAppStore.getState().setResourcesCardPinned(false);
	expect(values.get("resources-card-pinned")).toBe("false");
});
