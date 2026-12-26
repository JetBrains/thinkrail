import { expect, test } from "bun:test";
import type { LayoutAttention } from "../../lib";
import { projectAuxiliaryRail } from "./auxiliaryPresentation";
import {
	canCreateSideGroup,
	canShowSide,
	hideAuxiliaryPanels,
	hideSide,
	resizeSideRegion,
	revealTool,
	showSide,
	toolTab,
	unplacedTools,
	validateLayoutDocument,
	withoutTools,
	withStoredTools,
} from "./model";
import type { LayoutToolId, WorkspaceLayoutDocument } from "./types";

const group = (id: string, ...tools: LayoutToolId[]) => ({
	id,
	weight: 0.5,
	folded: false,
	tabs: tools.map(toolTab),
});

const document: WorkspaceLayoutDocument = {
	version: 2,
	center: { kind: "group", id: "center-a", tabs: [] },
	left: { visible: true, width: 0.18, groups: [{ ...group("left-a", "projects"), weight: 1 }] },
	right: {
		visible: true,
		width: 0.28,
		groups: [group("right-a", "specs", "files"), group("right-b", "plan", "artifacts")],
	},
	bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
	toolRestoreTargets: {},
};

const attention: LayoutAttention = {
	selectedByGroup: {},
	lastFocusedCenterGroupId: "center-a",
	lastFocusedSideGroupId: {},
	navigationClockByGroup: {},
};

const HIDDEN = ["specs", "files", "review", "artifacts"] as const;

test("hidden tools go with the groups they leave empty, and the other tools stay", () => {
	const { right, left } = withoutTools(document, HIDDEN);
	expect(right.groups).toEqual([{ ...group("right-b", "plan"), weight: 1 }]);
	expect(right.visible).toBe(true);
	expect(left).toEqual(document.left);
});

test("no rail or menu offers a hidden tool, while a closed one is still offered", () => {
	const shown = withoutTools(document, HIDDEN);
	expect(unplacedTools(shown)).toEqual(["context", "resources"]);
	const railTools = projectAuxiliaryRail(shown, attention, "right").flatMap((entry) =>
		entry.kind === "tool" ? [entry.tool] : [],
	);
	expect(railTools).toEqual(["plan", "context", "resources"]);
});

test("a side that holds only hidden tools hides", () => {
	const only = {
		...document,
		right: { ...document.right, groups: [group("right-a", "specs", "files")] },
	};
	const shown = withoutTools(only, HIDDEN);
	expect(shown.right).toMatchObject({ visible: false, groups: [] });
	expect(canShowSide(shown, "right")).toBe(true);
});

test("a page that may read them again gets the stored layout", () => {
	expect(withoutTools(document, [])).toBe(document);
	expect(unplacedTools(withoutTools(withoutTools(document, HIDDEN), []))).toContain("specs");
});

test("the shown document is valid, and stored unchanged puts every hidden tool back in place", () => {
	const shown = withoutTools(document, HIDDEN);
	expect(validateLayoutDocument(shown, 4)).toEqual([]);
	expect(withStoredTools(shown, document)).toEqual(document);
});

test("a change made on the page is stored with the hidden tools", () => {
	const opened = revealTool(withoutTools(document, HIDDEN), "context", 4);
	if (!("document" in opened)) throw new Error(opened.reason);
	const stored = withStoredTools(hideSide(opened.document, "right", attention).document, document);
	expect(validateLayoutDocument(stored, 4)).toEqual([]);
	expect(stored.right.visible).toBe(false);
	expect(stored.right.groups.map(({ tabs }) => tabs.map(({ id }) => id))).toEqual([
		["tool:specs", "tool:files"],
		["tool:plan", "tool:artifacts"],
		["tool:context"],
	]);
	expect(stored.hiddenTools).toBeUndefined();
});

test("a panel opened on a side that held only hidden tools is stored beside them", () => {
	const only = {
		...document,
		right: { ...document.right, groups: [{ ...group("right-a", "specs", "files"), weight: 1 }] },
	};
	const opened = revealTool(withoutTools(only, HIDDEN), "plan", 4);
	if (!("document" in opened)) throw new Error(opened.reason);
	const stored = withStoredTools(opened.document, only);
	expect(validateLayoutDocument(stored, 4)).toEqual([]);
	expect(stored.right.groups.map(({ tabs }) => tabs.map(({ id }) => id))).toEqual([
		["tool:specs", "tool:files"],
		["tool:plan"],
	]);
});

const rightTabs = ({ right }: WorkspaceLayoutDocument) =>
	right.groups.map(({ tabs }) => tabs.map(({ id }) => id));

test("a region the page did not change is stored as it was, the same object", () => {
	const resized = resizeSideRegion(withoutTools(document, HIDDEN), "left", 0.31);
	const stored = withStoredTools(resized, document);
	expect(stored.right).toBe(document.right);
	expect(stored.bottom).toBe(document.bottom);
	expect(stored.left.width).toBe(0.31);
});

test("hidden groups count toward the limit: at it, a panel opens in one of theirs", () => {
	const review = {
		...document,
		right: { ...document.right, groups: [group("right-a", "files"), group("right-b", "review")] },
	};
	const shown = withoutTools(review, HIDDEN);
	expect(canCreateSideGroup(shown, "right", toolTab("plan"), 2)).toBe(false);
	const opened = revealTool(shown, "plan", 2);
	if (!("document" in opened)) throw new Error(opened.reason);
	expect(rightTabs(opened.document)).toEqual([["tool:plan"]]);
	const stored = withStoredTools(opened.document, review);
	expect(validateLayoutDocument(stored, 2)).toEqual([]);
	expect(rightTabs(stored)).toEqual([["tool:files", "tool:plan"], ["tool:review"]]);
});

test("showing a side that holds only hidden tools opens one the page offers", () => {
	const only = {
		...document,
		right: { ...document.right, groups: [{ ...group("right-a", "specs", "files"), weight: 1 }] },
	};
	const shown = withoutTools(only, HIDDEN);
	expect(hideAuxiliaryPanels(shown, attention, [])?.panelsToRestore).toEqual(["left"]);
	const opened = showSide(shown, "right", 4, attention);
	if (!("document" in opened)) throw new Error(opened.reason);
	expect(opened.focusTabId).toBe("tool:plan");
});
