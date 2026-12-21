import { afterEach, expect, test } from "bun:test";
import type { StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { initComposerToolbarPersistence } from "./composerToolbarPreference";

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
	useAppStore.getState().setComposerToolbar(true);
});

test("the composer toolbar shows unless this client hid it", () => {
	for (const stored of [undefined, "true", "0", "no"]) {
		useAppStore.getState().setComposerToolbar(false);
		const { adapter } = memoryAdapter(stored === undefined ? {} : { "composer-toolbar": stored });
		stop?.();
		stop = initComposerToolbarPersistence(adapter);
		expect(useAppStore.getState().composerToolbar).toBe(true);
	}
});

test("a stored choice hydrates the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({ "composer-toolbar": "false" });
	stop = initComposerToolbarPersistence(adapter);
	expect(useAppStore.getState().composerToolbar).toBe(false);
	useAppStore.getState().setComposerToolbar(true);
	expect(values.get("composer-toolbar")).toBe("true");
});
