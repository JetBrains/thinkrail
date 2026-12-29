import { afterEach, expect, test } from "bun:test";
import { memoryAdapter } from "../memoryAdapter.test";
import { useAppStore } from "../store";
import { initTerminalCopyOnSelectPersistence } from "./terminalCopyOnSelectPreference";

let stop: (() => void) | null = null;

afterEach(() => {
	stop?.();
	stop = null;
	useAppStore.getState().setTerminalCopyOnSelect(false);
});

test("copy on select stays off unless this client stored it on", () => {
	for (const stored of [undefined, "false", "1", "yes"]) {
		useAppStore.getState().setTerminalCopyOnSelect(true);
		const { adapter } = memoryAdapter(
			stored === undefined ? {} : { "terminal-copy-on-select": stored },
		);
		stop?.();
		stop = initTerminalCopyOnSelectPersistence(adapter);
		expect(useAppStore.getState().terminalCopyOnSelect).toBe(false);
	}
});

test("a stored choice hydrates the store and later changes are written back", () => {
	const { adapter, values } = memoryAdapter({ "terminal-copy-on-select": "true" });
	stop = initTerminalCopyOnSelectPersistence(adapter);
	expect(useAppStore.getState().terminalCopyOnSelect).toBe(true);
	useAppStore.getState().setTerminalCopyOnSelect(false);
	expect(values.get("terminal-copy-on-select")).toBe("false");
});
