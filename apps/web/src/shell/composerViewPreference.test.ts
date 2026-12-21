import { afterEach, expect, test } from "bun:test";
import type { StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { initComposerViewPersistence } from "./composerViewPreference";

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
	useAppStore.getState().setComposerView("rich");
});

test("the composer opens rich unless this client stored raw", () => {
	for (const stored of [undefined, "rich", "RAW", "plain"]) {
		useAppStore.getState().setComposerView("raw");
		const { adapter } = memoryAdapter(stored === undefined ? {} : { "composer-view": stored });
		stop?.();
		stop = initComposerViewPersistence(adapter);
		expect(useAppStore.getState().composerView).toBe("rich");
	}
});

test("a stored raw view hydrates the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({ "composer-view": "raw" });
	stop = initComposerViewPersistence(adapter);
	expect(useAppStore.getState().composerView).toBe("raw");
	useAppStore.getState().setComposerView("rich");
	expect(values.get("composer-view")).toBe("rich");
});
