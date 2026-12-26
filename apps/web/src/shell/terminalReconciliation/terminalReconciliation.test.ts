import { describe, expect, test } from "bun:test";
import type { LayoutTerminalTab } from "../layout";
import { findTabLocation, toolTab } from "../layout";
import { bottomTwoFocused, twoBottomGroups } from "../twoBottomGroups.test";
import { placeRecoveredTerminal } from "./terminalReconciliation";

const document = () => twoBottomGroups({ folded: false, tabs: [toolTab("plan")] });

const terminal: LayoutTerminalTab = {
	kind: "terminal",
	id: "terminal:recovered",
	name: "Recovered",
	tabKey: "recovered",
};

describe("recovered terminal placement", () => {
	test("uses the last-focused surviving bottom pane that holds no tools, without revealing the region", () => {
		const result = placeRecoveredTerminal(document(), bottomTwoFocused, terminal);
		expect(findTabLocation(result.document, terminal.id)).toEqual({
			area: "bottom",
			groupId: "bottom-one",
		});
		expect(result.document.bottom.visible).toBe(false);
		const preferred = document();
		const first = preferred.bottom.groups[0];
		if (!first) throw new Error("missing bottom pane");
		first.tabs = [];
		const second = preferred.bottom.groups[1];
		if (!second) throw new Error("missing bottom pane");
		second.tabs = [];
		expect(
			findTabLocation(
				placeRecoveredTerminal(preferred, bottomTwoFocused, terminal).document,
				terminal.id,
			),
		).toEqual({ area: "bottom", groupId: "bottom-two" });
	});

	test("uses an existing center group without reshaping when bottom has no group", () => {
		const empty = document();
		empty.bottom.groups = [];
		const result = placeRecoveredTerminal(empty, bottomTwoFocused, terminal);
		expect(findTabLocation(result.document, terminal.id)).toEqual({
			area: "center",
			groupId: "center",
		});
		expect(result.document.bottom.groups).toHaveLength(0);
	});
});
