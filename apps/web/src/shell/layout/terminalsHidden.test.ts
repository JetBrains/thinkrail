import { expect, test } from "bun:test";
import type { LayoutAttention } from "../../lib";
import { projectAuxiliaryRail } from "./auxiliaryPresentation";
import { toolTab, withoutTerminals } from "./model";
import type { LayoutCenterTab, LayoutTerminalTab, WorkspaceLayoutDocument } from "./types";

const terminal = (id: string): LayoutTerminalTab => ({
	kind: "terminal",
	id,
	tabKey: id,
	name: id,
});

const document: WorkspaceLayoutDocument = {
	version: 2,
	center: { kind: "group", id: "center-a", tabs: [] },
	left: { visible: true, width: 0.18, groups: [] },
	right: {
		visible: true,
		width: 0.28,
		groups: [
			{ id: "right-a", weight: 0.5, folded: false, tabs: [toolTab("files")] },
			{ id: "right-b", weight: 0.5, folded: false, tabs: [terminal("side")] },
		],
	},
	bottom: {
		visible: true,
		height: 0.3,
		alignment: "center",
		groups: [
			{ id: "bottom-a", weight: 1, folded: false, tabs: [terminal("one"), terminal("two")] },
		],
	},
	toolRestoreTargets: {},
};

const attention: LayoutAttention = {
	selectedByGroup: {},
	lastFocusedCenterGroupId: "center-a",
	lastFocusedSideGroupId: {},
	navigationClockByGroup: {},
};

test("a page without terminals shows none: their groups go, a side left empty hides, tools stay", () => {
	const shown = withoutTerminals(document);
	expect(shown.bottom).toMatchObject({ visible: false, groups: [] });
	expect(shown.right.groups.map((group) => group.id)).toEqual(["right-a"]);
	expect(withoutTerminals(shown)).toEqual(shown);
});

test("its rails offer no terminal group and no bottom Terminal entry", () => {
	const shown = withoutTerminals(document);
	expect(projectAuxiliaryRail(shown, attention, "bottom").map((entry) => entry.kind)).toEqual([
		"empty",
	]);
	expect(projectAuxiliaryRail(shown, attention, "bottom", false)).toEqual([]);
	const kinds = (offersTerminals: boolean) =>
		projectAuxiliaryRail(document, attention, "right", offersTerminals).map((entry) => entry.kind);
	expect(kinds(false)).not.toContain("terminals");
	expect(kinds(true)).toContain("terminals");
});

test("an empty bottom group, which offers only a new terminal, goes too", () => {
	const emptyBottom: WorkspaceLayoutDocument = {
		...document,
		bottom: {
			visible: true,
			height: 0.3,
			alignment: "center",
			groups: [{ id: "bottom-empty", weight: 1, folded: false, tabs: [] }],
		},
	};
	expect(withoutTerminals(emptyBottom).bottom).toMatchObject({ visible: false, groups: [] });
});

test("a terminal in the center goes and its group stays, with the stored layout untouched", () => {
	const file = { kind: "file", id: "notes", name: "notes.txt", path: "notes.txt" } as const;
	const withCenter = (...tabs: LayoutCenterTab[]): WorkspaceLayoutDocument => ({
		...document,
		center: { kind: "group", id: "center-a", tabs },
	});
	const beside = withCenter(file, terminal("center"));
	expect(withoutTerminals(beside).center).toMatchObject({ id: "center-a", tabs: [file] });
	expect(beside.center).toMatchObject({ tabs: [file, { id: "center" }] });
	expect(withoutTerminals(withCenter(terminal("center"))).center).toMatchObject({
		id: "center-a",
		tabs: [],
	});
});
