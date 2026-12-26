import type { LayoutAttention } from "../lib";
import type { WorkspaceLayoutDocument } from "./layout";

type BottomGroup = WorkspaceLayoutDocument["bottom"]["groups"][number];

export const bottomTwoFocused: LayoutAttention = {
	selectedByGroup: {},
	lastFocusedCenterGroupId: "center",
	lastFocusedSideGroupId: { bottom: "bottom-two" },
	navigationClockByGroup: { center: 0 },
};

export function twoBottomGroups(
	second: Pick<BottomGroup, "folded" | "tabs">,
): WorkspaceLayoutDocument {
	return {
		version: 2,
		center: { kind: "group", id: "center", tabs: [] },
		left: { visible: false, width: 0.18, groups: [] },
		right: { visible: false, width: 0.28, groups: [] },
		bottom: {
			visible: false,
			height: 0.3,
			alignment: "center",
			groups: [
				{ id: "bottom-one", weight: 0.5, folded: false, tabs: [] },
				{ id: "bottom-two", weight: 0.5, ...second },
			],
		},
		toolRestoreTargets: {},
	};
}
