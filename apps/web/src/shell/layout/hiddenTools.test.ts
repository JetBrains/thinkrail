import { afterEach, expect, test } from "bun:test";
import { hideLayoutTools, toolTab, unplacedTools, withoutHiddenTools } from "./model";
import type { WorkspaceLayoutDocument } from "./types";

afterEach(() => hideLayoutTools([]));

const document: WorkspaceLayoutDocument = {
	version: 2,
	center: { kind: "group", id: "center-a", tabs: [] },
	left: {
		visible: true,
		width: 0.18,
		groups: [{ id: "left-a", weight: 1, folded: false, tabs: [toolTab("projects")] }],
	},
	right: {
		visible: true,
		width: 0.28,
		groups: [
			{ id: "right-a", weight: 0.5, folded: false, tabs: [toolTab("files"), toolTab("specs")] },
		],
	},
	bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
	toolRestoreTargets: {},
};

test("a hidden tool is shown nowhere: its own group goes, its side hides, and no rail offers it", () => {
	expect(withoutHiddenTools(document)).toBe(document);
	hideLayoutTools(["projects"]);
	const shown = withoutHiddenTools(document);
	expect(shown.left).toMatchObject({ visible: false, groups: [] });
	expect(shown.right).toEqual(document.right);
	expect(unplacedTools(shown)).not.toContain("projects");
	hideLayoutTools(["specs"]);
	expect(withoutHiddenTools(document).right.groups[0]?.tabs.map((tab) => tab.id)).toEqual([
		"tool:files",
	]);
});
