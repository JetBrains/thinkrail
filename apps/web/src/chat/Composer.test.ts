import { expect, test } from "bun:test";
import { isComposerCollapsed } from "./Composer";

const base = { collapsible: true, holdOpen: false, focusInside: false, empty: true, opened: false };

test("an unfocused message box collapses even with a draft", () => {
	expect(isComposerCollapsed(base)).toBe(true);
	expect(isComposerCollapsed({ ...base, empty: false })).toBe(true);
});

test("a focused message box stays an island only while it is empty and unopened", () => {
	expect(isComposerCollapsed({ ...base, focusInside: true })).toBe(true);
	expect(isComposerCollapsed({ ...base, focusInside: true, empty: false })).toBe(false);
	expect(isComposerCollapsed({ ...base, focusInside: true, opened: true })).toBe(false);
});

test("the setting and an open outside surface keep the full message box", () => {
	expect(isComposerCollapsed({ ...base, collapsible: false })).toBe(false);
	expect(isComposerCollapsed({ ...base, holdOpen: true })).toBe(false);
});
