import type { Workspace } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { AttentionDot } from "../../components/AttentionDot";
import { goToProjectHome } from "../../panels/workspaceActions";
import { attentionLabel, buildWorkItems, type PaletteItem, waitingItems } from "../../search";
import { selectRecordFirstPrompts, useAppStore } from "../../store";
import { paletteNavigator } from "../paletteNavigation";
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
			{items.map((item) => {
				const Icon = item.icon;
				return (
					<li key={item.id} className="border-b border-border-muted">
						<button
							type="button"
							data-testid="mobile-inbox-item"
							data-attention={item.attention}
							onClick={item.run}
							className="flex w-full items-center gap-12 px-16 py-12 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset active:bg-control-bg-hovered"
						>
							<Icon aria-hidden className="size-16 shrink-0 text-text-muted" />
							<span className="flex min-w-0 flex-1 flex-col gap-2">
								<span className="truncate tr-title-section text-text-default">{item.title}</span>
								{item.subtitle ? (
									<span className="truncate tr-text-metadata text-text-subtle">
										{item.subtitle}
									</span>
								) : null}
								{item.attention ? (
									<span className="truncate tr-text-metadata text-text-muted">
										{attentionLabel(t, item.attention)}
									</span>
								) : null}
							</span>
							<AttentionDot />
						</button>
					</li>
				);
			})}
		</ul>
	);
}
