import type { Workspace } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { goToProjectHome } from "../../panels/workspaceActions";
import { buildWorkItems, type PaletteItem, waitingItems } from "../../search";
import { selectRecordFirstPrompts, useAppStore } from "../../store";
import { paletteNavigator } from "../paletteNavigation";
import { MobileChatRow } from "./MobileChats";
import { MobileEmpty } from "./MobileScreen";

function openWaitingChat(workspace: Pick<Workspace, "id" | "projectId">, sessionId?: string): void {
	void paletteNavigator.navigateToWorkspace(workspace, sessionId);
}

/** The chats waiting for the user — a question, an unread result or failure — as the palette's Waiting for you lists them. */
export function useInboxItems(): readonly PaletteItem[] {
	const t = useT();
	const state = useAppStore(
		useShallow((s) => ({
			projects: s.projects,
			workspaces: s.workspaces,
			sessionStateByWorkspace: s.sessionStateByWorkspace,
			layoutDocumentsByWorkspace: s.layoutDocumentsByWorkspace,
			closedChatsByWorkspace: s.closedChatsByWorkspace,
			activeWorkspaceId: s.activeWorkspaceId,
		})),
	);
	const firstPrompts = useAppStore(useShallow(selectRecordFirstPrompts));
	return useMemo(
		() =>
			waitingItems(
				buildWorkItems({
					t,
					state,
					contextProjectId: null,
					firstPrompts,
					transcriptPreviews: false,
					navigateToProject: goToProjectHome,
					navigateToWorkspace: openWaitingChat,
				}),
			),
		[t, state, firstPrompts],
	);
}

export function MobileInboxList({ items }: { items: readonly PaletteItem[] }) {
	const t = useT();
	if (items.length === 0) return <MobileEmpty text={t("shell.mobile.inbox.empty")} />;
	return (
		<ul data-testid="mobile-inbox" className="h-full overflow-y-auto">
			{items.map((item) => (
				<MobileChatRow
					key={item.id}
					testId="mobile-inbox-item"
					icon={item.icon}
					title={item.title}
					subtitle={item.subtitle}
					attention={item.attention}
					onOpen={item.run}
				/>
			))}
		</ul>
	);
}
