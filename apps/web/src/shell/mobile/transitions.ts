import { goToProjectHome } from "../../panels/workspaceActions";
import { selectWorkspaceById, useAppStore } from "../../store";
import type { MobileBack } from "./screens";

/** Performs a back step through the same store actions every surface navigates with, so the route follows. */
export function runMobileBack(action: MobileBack | null, closeTool: () => void): void {
	if (action === null) return;
	const state = useAppStore.getState();
	switch (action.kind) {
		case "close-tool":
			closeTool();
			return;
		case "show-chat":
			state.setActiveTab(action.tabId);
			return;
		case "close-tab":
			state.closeTab(action.tabId);
			return;
		case "leave-workspace": {
			closeTool();
			const workspace = selectWorkspaceById(state, action.workspaceId);
			if (workspace) goToProjectHome(workspace.projectId);
			else state.selectMain();
			return;
		}
		case "leave-creation": {
			const creation = state.workspaceCreations[action.creationId];
			if (creation) state.selectProject(creation.projectId);
			else state.selectMain();
			return;
		}
	}
}
