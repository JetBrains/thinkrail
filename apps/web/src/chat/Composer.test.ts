import { expect, test } from "bun:test";
import { footerFit, isComposerCollapsed, islandNeedsOwnRow } from "./Composer";

const base = { collapsible: true, holdOpen: false, focusInside: false, empty: true };

test("an unfocused message box collapses even with a draft", () => {
	expect(isComposerCollapsed(base)).toBe(true);
	expect(isComposerCollapsed({ ...base, empty: false })).toBe(true);
});

test("a focused message box stays an island until it holds something", () => {
	expect(isComposerCollapsed({ ...base, focusInside: true })).toBe(true);
	expect(isComposerCollapsed({ ...base, focusInside: true, empty: false })).toBe(false);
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

test("the island's bubbles take a row of their own only when the island would drop under its minimum", () => {
	const row = { available: 600, model: 36, space: 4 };
	expect(islandNeedsOwnRow({ ...row, bubbles: 0, available: 100 })).toBe(false);
	expect(islandNeedsOwnRow({ ...row, bubbles: 396 })).toBe(false);
	expect(islandNeedsOwnRow({ ...row, bubbles: 397 })).toBe(true);
	expect(islandNeedsOwnRow({ ...row, model: 0, bubbles: 432 })).toBe(false);
});
