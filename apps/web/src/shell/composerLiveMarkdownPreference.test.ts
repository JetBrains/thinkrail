import { afterEach, expect, test } from "bun:test";
import type { StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { initComposerLiveMarkdownPersistence } from "./composerLiveMarkdownPreference";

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
	useAppStore.getState().setComposerLiveMarkdown(true);
});

test("live Markdown is on unless this client stored it off", () => {
	for (const stored of [undefined, "true", "0", "no"]) {
		useAppStore.getState().setComposerLiveMarkdown(false);
		const { adapter } = memoryAdapter(
			stored === undefined ? {} : { "composer-live-markdown": stored },
		);
		stop?.();
		stop = initComposerLiveMarkdownPersistence(adapter);
		expect(useAppStore.getState().composerLiveMarkdown).toBe(true);
	}
});

test("a stored choice hydrates the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({ "composer-live-markdown": "false" });
	stop = initComposerLiveMarkdownPersistence(adapter);
	expect(useAppStore.getState().composerLiveMarkdown).toBe(false);
	useAppStore.getState().setComposerLiveMarkdown(true);
	expect(values.get("composer-live-markdown")).toBe("true");
});
