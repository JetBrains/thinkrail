import { t } from "@thinkrail/locales/react";
import { layoutResourceIdentity } from "@/lib";
import {
	type ResourceTab,
	resourceTabId,
	selectLayoutIdentityPlacement,
	selectLayoutTabPreview,
	type TabIntent,
	useAppStore,
} from "@/store";

export interface ResourceTabTarget {
	sessionId: string;
	resource: ResourceTab["resource"];
	resourceId: string;
	name?: string | undefined;
}

export type ResourceTabView = Pick<
	ResourceTab,
	"id" | "name" | "sessionId" | "resource" | "resourceId"
>;

export function resourceTab(workspaceId: string, target: ResourceTabTarget): ResourceTab {
	const { sessionId, resource, resourceId } = target;
	return {
		kind: "resource",
		id: resourceTabId(workspaceId, sessionId, resource, resourceId),
		workspaceId,
		name:
			target.name || (resource === "subagent" ? t("resources.subagent.defaultName") : resourceId),
		sessionId,
		resource,
		resourceId,
	};
}

export function openResourceTab(
	workspaceId: string,
	target: ResourceTabTarget,
	intent: TabIntent,
): void {
	useAppStore
		.getState()
		.openTab(resourceTab(workspaceId, target), intent, true, { focus: "content" });
}

export function closeResourcePreview(workspaceId: string, tab: ResourceTabView): boolean {
	const state = useAppStore.getState();
	if (!selectLayoutTabPreview(state, workspaceId, tab.id)) return false;
	const chat = selectLayoutIdentityPlacement(
		state,
		workspaceId,
		layoutResourceIdentity({ kind: "chat", sessionId: tab.sessionId }),
	);
	if (chat?.area === "center" && state.activeWorkspaceId === workspaceId)
		state.setActiveTab(chat.tabId);
	state.closeTab(tab.id, true, true, workspaceId);
	return true;
}
