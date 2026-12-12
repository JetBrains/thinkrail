import { expect, test } from "bun:test";
import { footerFit, isComposerCollapsed } from "./Composer";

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

test("a short footer first folds the model picker into its bubble, then moves the bubbles to a row of their own", () => {
	const row = { available: 300, controls: 156, space: 4 };
	expect(footerFit({ ...row, bubbles: 0 })).toEqual({ ownRow: false, compactPicker: false });
	expect(footerFit({ ...row, available: 279, bubbles: 0 })).toEqual({
		ownRow: false,
		compactPicker: true,
	});
	expect(footerFit({ ...row, bubbles: 16 })).toEqual({ ownRow: false, compactPicker: false });
	expect(footerFit({ ...row, bubbles: 17 })).toEqual({ ownRow: false, compactPicker: true });
	expect(footerFit({ ...row, bubbles: 108 })).toEqual({ ownRow: false, compactPicker: true });
	expect(footerFit({ ...row, bubbles: 109 })).toEqual({ ownRow: true, compactPicker: false });
	expect(footerFit({ ...row, available: 270, bubbles: 109 })).toEqual({
		ownRow: true,
		compactPicker: true,
	});
});
