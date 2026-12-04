import { afterEach, expect, test } from "bun:test";
import { createTerminalCopyOnSelect } from "./terminalCopyOnSelect";

const disposers: (() => void)[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

afterEach(() => {
	for (const dispose of disposers.splice(0)) dispose();
});

function fixture() {
	const state = { terminalCopyOnSelect: true, selection: "", clipboardWorks: true, failures: 0 };
	const copied: string[] = [];
	const selectionCopy = createTerminalCopyOnSelect({
		getSelection: () => state.selection,
		enabled: () => state.terminalCopyOnSelect,
		copy: async (text) => {
			if (!state.clipboardWorks) return false;
			copied.push(text);
			return true;
		},
		onCopyFailed: () => {
			state.failures += 1;
		},
	});
	disposers.push(selectionCopy.dispose);
	const select = (text: string) => {
		state.selection = text;
		selectionCopy.selectionChanged();
	};
	return { state, copied, selectionCopy, select };
}

test("copy on select is inert when off", async () => {
	const example = fixture();
	example.state.terminalCopyOnSelect = false;
	example.select("keep the clipboard");
	await settle();
	expect(example.copied).toEqual([]);
});

test("rapid selection changes coalesce into one write of the latest text", async () => {
	const { select, copied } = fixture();
	for (const text of ["a", "ab", "abc", "the whole line"]) select(text);
	expect(copied).toEqual([]);
	await settle();
	expect(copied).toEqual(["the whole line"]);
	await settle();
	expect(copied).toEqual(["the whole line"]);
});

test("pausing a drag never copies before mouseup, and the release copies the final selection", async () => {
	const { select, copied, selectionCopy } = fixture();
	selectionCopy.startSelection();
	select("partial");
	await settle();
	expect(copied).toEqual([]);
	select("the completed drag");
	selectionCopy.endSelection();
	expect(copied).toEqual([]);
	await settle();
	expect(copied).toEqual(["the completed drag"]);
});

test("a cleared selection never replaces the clipboard with empty text", async () => {
	const { select, copied, state } = fixture();
	select("cleared through xterm's event");
	select("");
	await settle();
	expect(copied).toEqual([]);
	select("cleared before the callback");
	state.selection = "";
	await settle();
	expect(copied).toEqual([]);
});

test("the callback rechecks the current preference", async () => {
	const { select, copied, state } = fixture();
	select("pending when switched off");
	state.terminalCopyOnSelect = false;
	await settle();
	expect(copied).toEqual([]);
	state.terminalCopyOnSelect = true;
	select("new selection");
	await settle();
	expect(copied).toEqual(["new selection"]);
});

test("a context-menu word selection never replaces the clipboard", async () => {
	const { select, copied, selectionCopy } = fixture();
	selectionCopy.openContextMenu();
	select("word under the pointer");
	await settle();
	expect(copied).toEqual([]);
	selectionCopy.startSelection();
	select("a later drag");
	selectionCopy.endSelection();
	await settle();
	expect(copied).toEqual(["a later drag"]);
});

test("a blocked clipboard is reported once per terminal", async () => {
	const { select, copied, state } = fixture();
	state.clipboardWorks = false;
	select("first");
	await settle();
	select("second");
	await settle();
	expect(copied).toEqual([]);
	expect(state.failures).toBe(1);
});

test("focus loss and disposal cancel a pending write", async () => {
	const blurred = fixture();
	const disposed = fixture();
	blurred.select("before blur");
	disposed.select("before disposal");
	blurred.selectionCopy.cancel();
	disposed.selectionCopy.dispose();
	await settle();
	expect(blurred.copied).toEqual([]);
	expect(disposed.copied).toEqual([]);
	blurred.selectionCopy.startSelection();
	blurred.select("a new gesture after focus returns");
	blurred.selectionCopy.endSelection();
	await settle();
	expect(blurred.copied).toEqual(["a new gesture after focus returns"]);
});

test("mouse gestures without a selection change do not copy an old selection", async () => {
	const { state, copied, selectionCopy } = fixture();
	state.selection = "unchanged";
	selectionCopy.startSelection();
	selectionCopy.endSelection();
	await settle();
	expect(copied).toEqual([]);
});
