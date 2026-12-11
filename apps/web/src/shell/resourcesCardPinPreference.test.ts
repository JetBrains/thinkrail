import { afterEach, expect, test } from "bun:test";
import type { StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { initResourcesCardPinPersistence } from "./resourcesCardPinPreference";

function memoryAdapter(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const adapter: StablePreferenceAdapter = {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => {
			values.set(key, value);
		},
		removeItem: (key) => {
			values.delete(key);
		},
	};
	return { adapter, values };
}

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
