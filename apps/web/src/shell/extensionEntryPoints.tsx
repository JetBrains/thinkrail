import { type Translator, t as translate, useT } from "@thinkrail/locales/react";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { badgedName, CountBadge } from "../components/CountBadge";
import { reportBoundaryError } from "../components/ErrorBoundary";
import type { RegisteredPanel } from "../extensions";
import { type ActionBadge, type ChatAction, type ChatActionTarget, chatDisplayName } from "../lib";
import {
	selectChatFirstPrompt,
	selectContextRepoProject,
	selectKnownChatTitle,
	selectPersistedChatTabs,
	selectWorkspaceById,
	useAppStore,
} from "../store";
import { chatActionId, selectRailBadgeProject, usePanelBadge } from "./extensionBadges";
import {
	openExtensionPanel,
	openExtensionPanelHere,
	useOpenableExtensionPanels,
} from "./extensionPanelHost";
import { useKeybindingKeys } from "./keybindingState";
import {
	AuxiliaryRailActionButton,
	type AuxiliaryRailControlProps,
	type AuxiliaryRailItem,
	type ChatTabActions,
} from "./layout";
import { renderShortcutsRailButton } from "./ShortcutsDialog";

/** A chat action opens its panel's tab: named after the chat, or with an intent under the panel's own title. */
export function openExtensionPanelForChat(panel: RegisteredPanel, target: ChatActionTarget): void {
	const action = panel.declaration.chatAction;
	const state = useAppStore.getState();
	const chat = selectWorkspaceById(state, target.workspaceId);
	if (!action || !chat) return;
	const chatTarget = {
		projectId: chat.projectId,
		workspaceId: target.workspaceId,
		sessionId: target.sessionId,
	};
	let params: Readonly<Record<string, string>>;
	let intent: unknown;
	try {
		const result = action.params(chatTarget);
		if (!result || typeof result !== "object" || Array.isArray(result)) return;
		params = { ...result };
		if (!Object.values(params).every((value) => typeof value === "string")) return;
		intent = action.intent?.(chatTarget);
	} catch (error) {
		reportBoundaryError(
			error instanceof Error ? error : new Error("Extension chat action failed"),
			"extension-chat-action",
		);
		return;
	}
	const host = state.activeWorkspaceId ?? chat.id;
	if (!state.activeWorkspaceId) state.activateWorkspace(chat);
	if (intent !== undefined) {
		openExtensionPanel(host, panel, params, "", intent);
		return;
	}
	const title = chatDisplayName(
		translate,
		selectKnownChatTitle(state, target.workspaceId, target.sessionId),
		selectChatFirstPrompt(state, target.workspaceId, target.sessionId),
	);
	openExtensionPanel(host, panel, params, title);
}

export function chatActionsOf(t: Translator, panels: readonly RegisteredPanel[]): ChatAction[] {
	return panels.flatMap((panel) => {
		const { chatAction, title, icon } = panel.declaration;
		if (!chatAction) return [];
		return [
			{
				id: chatActionId(panel),
				label: t(chatAction.label ?? title),
				menuLabel: t(chatAction.menuLabel),
				icon,
				run: (target: ChatActionTarget) => openExtensionPanelForChat(panel, target),
			},
		];
	});
}

export function useChatActions(): readonly ChatAction[] {
	const t = useT();
	const panels = useOpenableExtensionPanels();
	return useMemo(() => chatActionsOf(t, panels), [t, panels]);
}

export function useChatTabActions(
	workspaceId: string,
	actions: readonly ChatAction[],
): ChatTabActions | undefined {
	const sessions = useAppStore(useShallow((state) => selectPersistedChatTabs(state, workspaceId)));
	return useMemo(() => {
		if (actions.length === 0 || sessions.length === 0) return undefined;
		return Object.fromEntries(
			sessions.map((sessionId) => [
				sessionId,
				actions.map(({ id, menuLabel, run }) => ({
					id,
					label: menuLabel,
					run: () => run({ workspaceId, sessionId }),
				})),
			]),
		);
	}, [actions, sessions, workspaceId]);
}

export function ExtensionRailAction({
	panel,
	control,
	badge,
}: {
	panel: RegisteredPanel;
	control: AuxiliaryRailControlProps;
	badge: ActionBadge | undefined;
}) {
	const t = useT();
	const { rail, title, icon } = panel.declaration;
	const shortcut = useKeybindingKeys(rail?.command ?? "");
	return (
		<AuxiliaryRailActionButton
			region="left"
			icon={icon}
			label={badgedName(t, t(rail?.label ?? title), badge)}
			shortcut={rail?.command ? shortcut : undefined}
			testId={`extension-rail-${panel.extension}-${panel.panel}`}
			control={control}
			badge={badge ? <CountBadge badge={badge} testId="extension-rail-badge" /> : undefined}
			onClick={() => openExtensionPanelHere(panel)}
		/>
	);
}

function ExtensionRailButton({
	panel,
	control,
}: {
	panel: RegisteredPanel;
	control: AuxiliaryRailControlProps;
}) {
	const projectId = useAppStore(selectRailBadgeProject);
	const badge = usePanelBadge(panel, projectId);
	return <ExtensionRailAction panel={panel} control={control} badge={badge} />;
}

const SHORTCUTS_FOOTER: AuxiliaryRailItem = {
	key: "shortcuts",
	render: renderShortcutsRailButton,
};

/** The extension panels' icons after the tools, then the keyboard icon in the footer. */
export function leftRailItems(
	panels: readonly RegisteredPanel[],
	placeable: boolean,
): AuxiliaryRailItem[] {
	const railed = placeable ? panels.filter((panel) => panel.declaration.rail !== undefined) : [];
	return [
		...railed.map(
			(panel): AuxiliaryRailItem => ({
				key: `extension:${panel.extension}.${panel.panel}`,
				placement: "top",
				render: (control) => <ExtensionRailButton panel={panel} control={control} />,
			}),
		),
		SHORTCUTS_FOOTER,
	];
}

export function useLeftRailItems(): readonly AuxiliaryRailItem[] {
	const panels = useOpenableExtensionPanels();
	const placeable = useAppStore(
		(state) => state.activeWorkspaceId !== null || selectContextRepoProject(state) !== null,
	);
	return useMemo(() => leftRailItems(panels, placeable), [panels, placeable]);
}
