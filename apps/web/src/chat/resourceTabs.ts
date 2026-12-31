import type { BackgroundCommandSummary, SubagentResourceSummary } from "@thinkrail/contracts";
import { layoutResourceIdentity } from "@/lib";
import {
	type ResourceTab,
	resourceTabId,
	selectLayoutIdentityPlacement,
	selectLayoutTabPreview,
	type TabIntent,
	useAppStore,
} from "@/store";
import type { ResultTarget } from "./ChatActions";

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
		name: target.name ?? "",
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

function selectPlacedChatTab(workspaceId: string, sessionId: string): boolean {
	const state = useAppStore.getState();
	const chat = selectLayoutIdentityPlacement(
		state,
		workspaceId,
		layoutResourceIdentity({ kind: "chat", sessionId }),
	);
	if (chat?.area !== "center" || state.activeWorkspaceId !== workspaceId) return false;
	state.setActiveTab(chat.tabId);
	return true;
}

/** Selects the chat's tab, reopening it when it was closed. */
export function showChatTab(workspaceId: string, sessionId: string): void {
	if (!selectPlacedChatTab(workspaceId, sessionId))
		useAppStore.getState().reopenChat(workspaceId, sessionId);
}

export function closeResourcePreview(workspaceId: string, tab: ResourceTabView): boolean {
	const state = useAppStore.getState();
	if (!selectLayoutTabPreview(state, workspaceId, tab.id)) return false;
	selectPlacedChatTab(workspaceId, tab.sessionId);
	state.closeTab(tab.id, true, true, workspaceId);
	return true;
}

export interface HeldResources {
	commands: readonly BackgroundCommandSummary[];
	childCommands: readonly BackgroundCommandSummary[];
	finishedCommands: readonly BackgroundCommandSummary[];
	subagents: readonly SubagentResourceSummary[];
	finishedSubagents: readonly SubagentResourceSummary[];
}

/** A result row's open action: a subagent always (its transcript needs only ids), a command only while the client holds it. */
export function resultOpenerFor(
	workspaceId: string,
	sessionId: string,
	held: HeldResources | null,
): (target: ResultTarget) => (() => void) | undefined {
	const commandNames = new Map(
		held
			? [...held.commands, ...held.childCommands, ...held.finishedCommands].map((command) => [
					command.id,
					command.name,
				])
			: [],
	);
	const subagentRoles = new Map(
		held
			? [...held.subagents, ...held.finishedSubagents].map((child) => [
					child.childSessionId,
					child.roleName,
				])
			: [],
	);
	return (target) => {
		if (target.kind === "command") {
			const name = commandNames.get(target.id);
			return name === undefined
				? undefined
				: () =>
						openResourceTab(
							workspaceId,
							{ sessionId, resource: "command", resourceId: target.id, name },
							"preview",
						);
		}
		const { childSessionId } = target;
		return () =>
			openResourceTab(
				workspaceId,
				{
					sessionId,
					resource: "subagent",
					resourceId: childSessionId,
					name: subagentRoles.get(childSessionId),
				},
				"preview",
			);
	};
}
