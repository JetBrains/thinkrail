import { expect, test } from "bun:test";
import { footerFit, isComposerCollapsed, islandNeedsOwnRow } from "./Composer";
import { FOOTER_LINE, ISLAND, PICKER_BUBBLE, PICKER_BUBBLE_WIDTH } from "./composerGeometry";

const base = { collapsible: true, holdOpen: false, opened: false, empty: true };

test("an empty message box stays an island until it is opened explicitly", () => {
	expect(isComposerCollapsed(base)).toBe(true);
	expect(isComposerCollapsed({ ...base, opened: true })).toBe(false);
});

test("a message box holding something never collapses, focused or not", () => {
	expect(isComposerCollapsed({ ...base, empty: false })).toBe(false);
	expect(isComposerCollapsed({ ...base, empty: false, opened: true })).toBe(false);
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

test("the island's bubbles take a row of their own only when the island's measured width would not fit beside them", () => {
	const row = { available: 600, model: 36, space: 4, island: 243 };
	expect(islandNeedsOwnRow({ ...row, bubbles: 0, available: 100 })).toBe(false);
	expect(islandNeedsOwnRow({ ...row, bubbles: 313 })).toBe(false);
	expect(islandNeedsOwnRow({ ...row, bubbles: 314 })).toBe(true);
	expect(islandNeedsOwnRow({ ...row, model: 0, bubbles: 349 })).toBe(false);
	expect(islandNeedsOwnRow({ ...row, island: 244, model: 0, bubbles: 349 })).toBe(true);
});

test("the compact picker fills the footer line and is as wide as the fit reserves", () => {
	expect(PICKER_BUBBLE.split(" ")).toContain(`size-${PICKER_BUBBLE_WIDTH}`);
	expect(FOOTER_LINE).toBe(`h-${PICKER_BUBBLE_WIDTH}`);
});

test("each island's model bubble matches the island's height and Send squares its editor line", () => {
	const px = (classes: string, prefix: string) =>
		classes
			.split(" ")
			.find((name) => name.startsWith(prefix))
			?.slice(prefix.length);
	for (const island of Object.values(ISLAND)) {
		expect(px(island.model, "size-")).toBe(px(island.shell, "h-"));
		expect(px(island.model, "size-")).toBe(String(island.modelSize));
		expect(px(island.send, "w-")).toBe(px(island.editor, "h-"));
	}
});
