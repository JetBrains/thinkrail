import { afterEach, expect, test } from "bun:test";
import type { StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { initComposerCollapsePersistence } from "./composerCollapsePreference";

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
	useAppStore.getState().setComposerCollapse(true);
});

test("the message box collapses unless this client stored it off", () => {
	for (const stored of [undefined, "true", "0", "no"]) {
		useAppStore.getState().setComposerCollapse(false);
		const { adapter } = memoryAdapter(stored === undefined ? {} : { "composer-collapse": stored });
		stop?.();
		stop = initComposerCollapsePersistence(adapter);
		expect(useAppStore.getState().composerCollapse).toBe(true);
	}
});

test("a stored choice hydrates the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({ "composer-collapse": "false" });
	stop = initComposerCollapsePersistence(adapter);
	expect(useAppStore.getState().composerCollapse).toBe(false);
	useAppStore.getState().setComposerCollapse(true);
	expect(values.get("composer-collapse")).toBe("true");
});
