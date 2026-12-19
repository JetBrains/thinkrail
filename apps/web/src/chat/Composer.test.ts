import { expect, test } from "bun:test";
import { footerFit, isComposerCollapsed, islandNeedsOwnRow, mentionMenu } from "./Composer";
import { FOOTER_LINE, ISLAND, PICKER_BUBBLE, PICKER_BUBBLE_WIDTH } from "./composerGeometry";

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

test("an @ at the start of the draft lists matching agents above the files; elsewhere it stays a file mention", () => {
	const agents = {
		enabled: true,
		agents: [
			{ name: "reviewer", description: "Review" },
			{ name: "scout", description: "Recon" },
		],
	};
	const files = [
		{ path: "reviewer", name: "reviewer", kind: "file" as const },
		{ path: "src", name: "src", kind: "dir" as const },
	];
	const atStart = mentionMenu({ query: "rev", atStart: true, agents, files });
	expect(atStart.items.map((item) => item.kind)).toEqual(["agent", "file", "file"]);
	expect(atStart.agents.map((choice) => choice.name)).toEqual(["reviewer"]);
	expect(atStart.agentsOff).toBe(false);
	const later = mentionMenu({ query: "rev", atStart: false, agents, files });
	expect(later.items.map((item) => item.kind)).toEqual(["file", "file"]);
	expect(later.agents).toEqual([]);
	const path = mentionMenu({ query: "./rev", atStart: true, agents, files });
	expect(path.items.map((item) => item.kind)).toEqual(["file", "file"]);
	const none = mentionMenu({ query: "zzz", atStart: true, agents, files: [] });
	expect(none).toEqual({ agents: [], agentsOff: false, items: [] });
	expect(mentionMenu({ query: null, atStart: true, agents, files }).items).toEqual([]);
});

test("with subagents off a matching @ shows only the inert row, and an older host shows files only", () => {
	const off = { enabled: false, agents: [{ name: "reviewer", description: "Review" }] };
	const readme = { path: "readme.md", name: "readme.md", kind: "file" as const };
	const files = [readme];
	expect(mentionMenu({ query: "re", atStart: true, agents: off, files })).toEqual({
		agents: [],
		agentsOff: true,
		items: [{ kind: "file", candidate: readme }],
	});
	expect(mentionMenu({ query: "zz", atStart: true, agents: off, files: [] }).agentsOff).toBe(false);
	expect(mentionMenu({ query: "re", atStart: true, agents: null, files }).items).toEqual([
		{ kind: "file", candidate: readme },
	]);
});
