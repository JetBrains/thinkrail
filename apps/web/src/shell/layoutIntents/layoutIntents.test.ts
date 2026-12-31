import { describe, expect, test } from "bun:test";
import type { LayoutTerminalTab } from "../layout";
import { findTabLocation } from "../layout";
import { bottomTwoFocused, twoBottomGroups } from "../twoBottomGroups.test";
import { placeTerminalForIntent, toLayoutTab } from "./layoutIntents";

const document = () => twoBottomGroups({ folded: true, tabs: [] });

const terminal: LayoutTerminalTab = {
	kind: "terminal",
	id: "terminal:new",
	name: "Terminal 1",
	tabKey: "new",
};

const limits = { maxSideGroups: 6, maxBottomGroups: 3 } as const;

describe("terminal intent routing", () => {
	test("global creation uses and reveals the last-focused surviving bottom group", () => {
		const result = placeTerminalForIntent(
			document(),
			bottomTwoFocused,
			terminal,
			undefined,
			limits,
		);
		if ("reason" in result) throw new Error(result.reason);
		expect(findTabLocation(result.document, terminal.id)).toEqual({
			area: "bottom",
			groupId: "bottom-two",
		});
		expect(result.document.bottom.visible).toBe(true);
		expect(result.document.bottom.groups[1]?.folded).toBe(false);
	});

	test("a reserved hidden default keeps its captured bottom geometry and does not request focus", () => {
		const result = placeTerminalForIntent(
			document(),
			bottomTwoFocused,
			terminal,
			{ area: "bottom", groupId: "bottom-two" },
			limits,
			false,
		);
		if ("reason" in result) throw new Error(result.reason);
		expect(findTabLocation(result.document, terminal.id)).toEqual({
			area: "bottom",
			groupId: "bottom-two",
		});
		expect(result.document.bottom.visible).toBe(false);
		expect(result.document.bottom.groups[1]?.folded).toBe(true);
		expect(result.focusGroupId).toBeUndefined();
		expect(result.focusTabId).toBeUndefined();

		const withoutSlot = document();
		withoutSlot.bottom.groups = [];
		const created = placeTerminalForIntent(
			withoutSlot,
			bottomTwoFocused,
			terminal,
			undefined,
			limits,
			false,
		);
		if ("reason" in created) throw new Error(created.reason);
		expect(created.document.bottom.visible).toBe(false);
		expect(created.document.bottom.groups).toHaveLength(1);
		expect(findTabLocation(created.document, terminal.id)?.area).toBe("bottom");
		expect(created.focusGroupId).toBeUndefined();
	});

	test("global creation makes a bottom slot while an explicit center target stays center", () => {
		const empty = document();
		empty.bottom.groups = [];
		const created = placeTerminalForIntent(empty, bottomTwoFocused, terminal, undefined, limits);
		if ("reason" in created) throw new Error(created.reason);
		expect(findTabLocation(created.document, terminal.id)?.area).toBe("bottom");
		expect(created.document.bottom.groups).toHaveLength(1);

		const centered = placeTerminalForIntent(
			document(),
			bottomTwoFocused,
			terminal,
			{ area: "center", groupId: "center" },
			limits,
		);
		if ("reason" in centered) throw new Error(centered.reason);
		expect(findTabLocation(centered.document, terminal.id)?.area).toBe("center");
	});
});

test("an extension cache tab places as its reference only: extension, panel, title key and params", () => {
	expect(
		toLayoutTab({
			kind: "extension",
			id: "tab",
			workspaceId: "w1",
			name: "",
			extension: "insights",
			panel: "sessions",
			titleKey: "common.retry",
			params: { view: "table" },
		}),
	).toEqual({
		kind: "extension",
		id: "tab",
		name: "",
		extension: "insights",
		panel: "sessions",
		titleKey: "common.retry",
		params: { view: "table" },
	});
});
