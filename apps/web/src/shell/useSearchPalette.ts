import { t as globalT, useT } from "@thinkrail/locales/react";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { openFindInFiles } from "../findInFiles";
import { chatDisplayName, copyText, readNativePageZoomBridge } from "../lib";
import { canStartProjectlessChat, startProjectlessChat } from "../panels/chatActions";
import { enterDefaultWorkspace } from "../panels/defaultWorkspace";
import { startChatInTab } from "../panels/openChat";
import { KEYBOARD_OPEN, openFileInTab } from "../panels/openTabs";
import { availableSettings, useSettingsCatalogContext } from "../panels/settingsCatalog";
import { settingsNavGroups } from "../panels/settingsNav";
import { startAboutThinkrailChat, startConfigureThinkrailChat } from "../panels/setupPrompt";
import {
	canSettleWorkspace,
	markWorkspaceRead,
	markWorkspaceUnread,
	openWorkspaceIn,
	revealWorkspace,
	settleWorkspace,
	unsettleWorkspace,
	useEditors,
} from "../panels/workspaceActions";
import {
	commandItems,
	type PaletteAsk,
	type PaletteHost,
	type PaletteItem,
	type PaletteStart,
	type SearchPaletteProps,
	type SearchScope,
	waitingItems,
} from "../search";
import {
	isChatsContainer,
	isChatWorkspace,
	isDefaultWorkspace,
	type SettingsSection,
	selectActiveWorkspace,
	selectAllows,
	selectChatWorkspaceFirstPrompt,
	selectChatWorkspaceTitle,
	selectContextProject,
	selectContextRepoProject,
	selectHasTextSearchScope,
	selectHiddenTools,
	selectHistoryTarget,
	selectHostAdmin,
	selectHostReachable,
	selectHostSearchAvailable,
	selectMayAddProjects,
	selectRecordFirstPrompts,
	selectSettledRemovalCandidates,
	selectSupportsOnboarding,
	selectWorkspaceById,
	selectWorkspaceReadAction,
	selectWorkspaceSettleBlocked,
	selectWorkspaceSettledReason,
	supportsWorkspaceReadState,
	toast,
	useAppStore,
	workspaceName,
} from "../store";
import { errorText, supportsPullRequestReview, supportsTextSearch } from "../transport";
import {
	focusCenterGroup,
	focusChatComposer,
	focusProjects,
	focusTerminal,
	openChatHistory,
	showFiles,
	toggleAllPanels,
	toggleBottomPanel,
	toggleLeftSide,
	toggleRightSide,
} from "./chordActions";
import {
	openExtensionPanel,
	openExtensionPanelInProject,
	useOpenableExtensionPanels,
} from "./extensionPanelHost";
import { useResolvedKeybindings } from "./keybindingState";
import { collectCenterGroups } from "./layout";
import { type HostHitTargets, openHostHit } from "./openHostHit";
import {
	buildCommands,
	buildSettingsItems,
	emptyStateActionIds,
	type PaletteCatalogDeps,
} from "./paletteCatalog";
import { paletteNavigator } from "./paletteNavigation";
import { focusAdjacentRegion } from "./regions";
import { hasNativeShortcuts } from "./useAppShortcuts";
import { activeTabActions, runActiveTabAction } from "./workbenchCommands";
import { paletteWorkItems, watchWorkspaceBackfill } from "./workItemsSource";

const LOCAL_SCOPES: readonly SearchScope[] = ["all", "work", "commands"];
const HOST_SCOPES: readonly SearchScope[] = ["all", "work", "files", "specs", "commands"];
const CHAT_SCOPES: readonly SearchScope[] = ["all", "work", "files", "commands"];
const projectTarget = (projectId: string | undefined) => (projectId ? { projectId } : {});

function useWorkspaceBackfill(): void {
	useEffect(watchWorkspaceBackfill, []);
}

const hostHitTargets: HostHitTargets = {
	navigateToWorkspace: paletteNavigator.navigateToWorkspace,
	loadWorkspaceRow: paletteNavigator.loadWorkspaceRow,
	openFile: (workspaceId, path) =>
		openFileInTab(workspaceId, path, "keep", undefined, KEYBOARD_OPEN),
	openSpec: (workspaceId, path, line) =>
		useAppStore.getState().requestSpecView(workspaceId, path, line),
	openChatLocation: (location) => useAppStore.getState().requestChatLocation(location),
	openPlan: (workspaceId) => useAppStore.getState().requestToolView(workspaceId, "plan"),
};

/** Whether Ask the agent may start its chat: in the active workspace or the project's Default, or, while no Default is loaded, by who may create workspaces there. */
export function mayAskTheAgent(
	state: ReturnType<typeof useAppStore.getState>,
	projectId: string | null,
): boolean {
	const workspaceId =
		state.activeWorkspaceId ??
		(projectId ? state.workspaces[projectId]?.find(isDefaultWorkspace)?.id : undefined);
	if (workspaceId) return selectAllows(state, "session.create", { workspaceId });
	return projectId !== null && selectAllows(state, "workspace.create", { projectId });
}

export async function askTheAgent(
	workspaceId: string | null,
	projectId: string | null,
	text: string,
	stillWanted: () => boolean = paletteNavigator.beginPick(),
): Promise<void> {
	const target =
		workspaceId ??
		(projectId ? ((await enterDefaultWorkspace(projectId, stillWanted))?.id ?? null) : null);
	if (target) await startChatInTab(target, { prompt: `${text}\n\n${globalT("search.ask.note")}` });
}

export interface SearchPaletteOptions {
	readonly openNewWorkspace: (projectId: string | null, initialPrompt?: string) => boolean;
	readonly openReviewPullRequest: () => boolean;
	readonly toggleProjectsHome: () => void;
	readonly pickAndOpenProject: () => Promise<void>;
	readonly enterHostPath: () => void;
	readonly startNewProject: () => void;
	readonly hasUpdateSettings: boolean;
	readonly renderFilePreview: PaletteHost["renderFilePreview"];
}

export function useSearchPalette(options: SearchPaletteOptions): SearchPaletteProps {
	const t = useT();
	const status = useAppStore((s) => s.status);
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const projects = useAppStore((s) => s.projects);
	const workspaces = useAppStore((s) => s.workspaces);
	const sessionStateByWorkspace = useAppStore((s) => s.sessionStateByWorkspace);
	const layoutDocumentsByWorkspace = useAppStore((s) => s.layoutDocumentsByWorkspace);
	const closedChatsByWorkspace = useAppStore((s) => s.closedChatsByWorkspace);
	const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
	const activeWorkspace = useAppStore(selectActiveWorkspace);
	const contextProject = useAppStore(selectContextProject);
	const contextRepoProject = useAppStore(selectContextRepoProject);
	const textSearchScoped = useAppStore(selectHasTextSearchScope);
	const canStartChat = useAppStore(canStartProjectlessChat);
	const canCreateWorkspace = useAppStore((s) =>
		selectAllows(s, "workspace.create", projectTarget(selectContextRepoProject(s)?.id)),
	);
	const canChatInWorkspace = useAppStore(
		(s) =>
			s.activeWorkspaceId !== null &&
			selectAllows(s, "session.create", { workspaceId: s.activeWorkspaceId }),
	);
	const mayAsk = useAppStore((s) => mayAskTheAgent(s, selectContextRepoProject(s)?.id ?? null));
	const historySessionId = useAppStore((s) => selectHistoryTarget(s)?.sessionId ?? null);
	const readAction = useAppStore((s) =>
		activeWorkspaceId && supportsWorkspaceReadState(s.protocolVersion)
			? selectWorkspaceReadAction(s, activeWorkspaceId)
			: null,
	);
	const [now] = useState(Date.now);
	const settled = useAppStore((s) => {
		const workspace = selectActiveWorkspace(s);
		return workspace ? selectWorkspaceSettledReason(s, workspace, now) !== null : false;
	});
	const settleBlocked = useAppStore(
		(s) => s.activeWorkspaceId !== null && selectWorkspaceSettleBlocked(s, s.activeWorkspaceId),
	);
	const settleAttentionSupported = useAppStore((s) => s.workspaceSettleAttentionSupported);
	const settledRemovalReviewable = useAppStore((s) => {
		const projectId = selectActiveWorkspace(s)?.projectId;
		return selectSettledRemovalCandidates(s, now).some(
			(row) => row.workspace.projectId === projectId,
		);
	});
	useWorkspaceBackfill();
	const firstPrompts = useAppStore(useShallow(selectRecordFirstPrompts));
	const hostAdmin = useAppStore(selectHostAdmin);
	const mayAddProjects = useAppStore(selectMayAddProjects);
	const addServer = useAppStore((s) => s.desktopHosts?.addServer ?? null);
	const settingsGroups = useMemo(
		() => settingsNavGroups(protocolVersion, options.hasUpdateSettings, hostAdmin),
		[protocolVersion, options.hasUpdateSettings, hostAdmin],
	);
	const catalogContext = useSettingsCatalogContext();
	const settingEntries = useMemo(
		() => availableSettings(settingsGroups, catalogContext),
		[settingsGroups, catalogContext],
	);
	const editors = useEditors();
	const terminalsAvailable = useAppStore(
		(s) =>
			s.activeWorkspaceId !== null &&
			selectAllows(s, "terminal.attach", { workspaceId: s.activeWorkspaceId }),
	);
	const hiddenTools = useAppStore(
		useShallow((s) => (s.activeWorkspaceId ? selectHiddenTools(s, s.activeWorkspaceId) : [])),
	);
	const [nativeShortcuts] = useState(hasNativeShortcuts);
	const keybindings = useResolvedKeybindings();
	const [pageZoom] = useState(readNativePageZoomBridge);
	const [tabActions] = useState(activeTabActions);
	const openablePanels = useOpenableExtensionPanels();

	const online = useAppStore(selectHostReachable);
	const hostSearch = useAppStore(selectHostSearchAvailable);
	const host = useMemo<PaletteHost | undefined>(() => {
		if (!hostSearch) return undefined;
		const names = new Map(
			projects.map((project) => [
				project.id,
				isChatsContainer(project) ? t("search.item.noProject") : project.name,
			]),
		);
		const workspaceNames = new Map<string, string>();
		for (const list of Object.values(workspaces)) {
			for (const workspace of list) {
				if (!isChatWorkspace(workspace))
					workspaceNames.set(workspace.id, workspaceName(t, workspace));
			}
		}
		const chatName = (workspaceId: string) => {
			const state = useAppStore.getState();
			const workspace = selectWorkspaceById(state, workspaceId);
			if (!workspace || !isChatWorkspace(workspace)) return undefined;
			return chatDisplayName(
				t,
				selectChatWorkspaceTitle(state, workspaceId),
				selectChatWorkspaceFirstPrompt(state, workspaceId),
			);
		};
		return {
			context: {
				...(contextProject ? { projectId: contextProject.id } : {}),
				...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
			},
			openHit: (hit) => {
				void openHostHit(hit, hostHitTargets).catch((err: unknown) =>
					toast.error(errorText(err, globalT("search.item.openFailed"))),
				);
			},
			projectName: (projectId) => names.get(projectId),
			workspaceName: (workspaceId) => workspaceNames.get(workspaceId) ?? chatName(workspaceId),
			renderFilePreview: options.renderFilePreview,
		};
	}, [
		hostSearch,
		projects,
		workspaces,
		contextProject,
		activeWorkspaceId,
		t,
		options.renderFilePreview,
	]);

	const openNewWorkspace = options.openNewWorkspace;
	const start = useMemo<PaletteStart | undefined>(() => {
		const projectId = canCreateWorkspace ? (contextRepoProject?.id ?? null) : null;
		return projectId || canStartChat
			? { openDialog: (text) => openNewWorkspace(projectId, text) }
			: undefined;
	}, [contextRepoProject, canCreateWorkspace, canStartChat, openNewWorkspace]);

	const ask = useMemo<PaletteAsk | undefined>(() => {
		const projectId = contextRepoProject?.id ?? null;
		if (!hostSearch || !mayAsk) return undefined;
		const target =
			activeWorkspace ??
			(projectId ? workspaces[projectId]?.find(isDefaultWorkspace) : undefined) ??
			null;
		return {
			ask: (text) => void askTheAgent(activeWorkspaceId, projectId, text),
			...(target ? { target: workspaceName(t, target) } : {}),
		};
	}, [hostSearch, activeWorkspaceId, activeWorkspace, contextRepoProject, mayAsk, workspaces, t]);

	const binding = useMemo(() => {
		const store = () => useAppStore.getState();
		const activeLayout = activeWorkspaceId ? layoutDocumentsByWorkspace[activeWorkspaceId] : null;
		const deps: PaletteCatalogDeps = {
			t,
			contextProjectId: contextRepoProject?.id ?? null,
			canStartChat,
			canCreateWorkspace,
			canChatInWorkspace,
			reviewAvailable: supportsPullRequestReview(protocolVersion),
			activeWorkspace,
			terminalsAvailable,
			editors,
			historyAvailable: historySessionId !== null,
			mayAddProjects,
			canCreateProject: selectSupportsOnboarding({ protocolVersion }),
			addServer,
			nativeShortcuts,
			keybindings,
			pageZoom,
			findInFilesAvailable: supportsTextSearch(protocolVersion) && textSearchScoped,
			changesAvailable:
				activeWorkspace !== null &&
				!isChatWorkspace(activeWorkspace) &&
				!hiddenTools.includes("files"),
			hiddenTools,
			centerGroupCount: activeLayout ? collectCenterGroups(activeLayout.center).length : 0,
			readAction,
			canSettle: activeWorkspace !== null && canSettleWorkspace(protocolVersion, activeWorkspace),
			settled,
			settleBlocked,
			settleAttentionSupported,
			settledRemovalReviewable,
			settingsGroups,
			settingEntries,
			tabActions,
			extensionPanels: openablePanels,
			actions: {
				newWorkspace: options.openNewWorkspace,
				reviewPullRequest: () => void options.openReviewPullRequest(),
				newProjectlessChat: () => void startProjectlessChat(),
				openDefaultWorkspace: (projectId) =>
					void enterDefaultWorkspace(projectId, paletteNavigator.beginPick()),
				openProject: () => void options.pickAndOpenProject(),
				openProjectPath: options.enterHostPath,
				createProject: options.startNewProject,
				newChat: (workspaceId) => void startChatInTab(workspaceId),
				newTerminal: (workspaceId) => store().addTerminal(workspaceId),
				toggleLeft: () => toggleLeftSide(options.toggleProjectsHome),
				toggleRight: toggleRightSide,
				toggleBottom: toggleBottomPanel,
				toggleAllPanels,
				showTool: (workspaceId, tool) => store().requestToolView(workspaceId, tool),
				openExtensionPanel,
				openExtensionPanelInProject: (projectId, panel) =>
					void openExtensionPanelInProject(projectId, panel),
				showFiles,
				focusRegion: focusAdjacentRegion,
				focusComposer: focusChatComposer,
				focusProjects: () => focusProjects(options.toggleProjectsHome),
				focusTerminal,
				focusGroup: focusCenterGroup,
				openHistory: openChatHistory,
				findInFiles: openFindInFiles,
				markRead: markWorkspaceRead,
				markUnread: markWorkspaceUnread,
				settle: settleWorkspace,
				unsettle: unsettleWorkspace,
				reviewSettledRemoval: (projectId) => store().setSettledRemovalReview({ projectId }),
				reveal: revealWorkspace,
				copyPath: (workspace) => void copyText(workspace.worktreePath),
				openIn: openWorkspaceIn,
				openSettings: (section?: SettingsSection, settingId?: string) =>
					store().openSettings(section, settingId),
				openShortcuts: () => store().openShortcuts(),
				setupThinkrail: () => void startConfigureThinkrailChat(),
				aboutThinkrail: () => void startAboutThinkrailChat(),
				runTabAction: runActiveTabAction,
			},
		};
		const workItems = paletteWorkItems({
			t,
			state: {
				projects,
				workspaces,
				sessionStateByWorkspace,
				layoutDocumentsByWorkspace,
				closedChatsByWorkspace,
				activeWorkspaceId,
			},
			contextProjectId: contextProject?.id ?? null,
			firstPrompts,
			transcriptPreviews: hostSearch,
		});
		const rootItems: PaletteItem[] = [
			...commandItems(t, buildCommands(deps), online),
			...buildSettingsItems(deps),
			...workItems,
		];
		const waiting = waitingItems(workItems);
		const byId = new Map(rootItems.map((item) => [item.id, item]));
		const actions = emptyStateActionIds()
			.map((id) => byId.get(id))
			.filter((item): item is PaletteItem => item !== undefined);
		return { rootItems, waiting, actions };
	}, [
		t,
		online,
		settingsGroups,
		settingEntries,
		activeWorkspace,
		historySessionId,
		readAction,
		protocolVersion,
		settled,
		settleBlocked,
		settleAttentionSupported,
		settledRemovalReviewable,
		nativeShortcuts,
		keybindings,
		pageZoom,
		tabActions,
		openablePanels,
		options,
		contextProject,
		contextRepoProject,
		canStartChat,
		canCreateWorkspace,
		canChatInWorkspace,
		mayAddProjects,
		addServer,
		textSearchScoped,
		hiddenTools,
		terminalsAvailable,
		editors,
		projects,
		workspaces,
		sessionStateByWorkspace,
		closedChatsByWorkspace,
		layoutDocumentsByWorkspace,
		activeWorkspaceId,
		firstPrompts,
		hostSearch,
	]);

	return {
		onClose: () => useAppStore.getState().closeSearch(),
		scopes:
			hostSearch && contextProject
				? isChatsContainer(contextProject)
					? CHAT_SCOPES
					: HOST_SCOPES
				: LOCAL_SCOPES,
		...(host ? { host } : {}),
		...(start ? { start } : {}),
		...(ask ? { ask } : {}),
		...(online
			? hostSearch
				? {}
				: { notice: { kind: "info", text: t("search.palette.olderHost") } }
			: {
					notice: {
						kind: "offline",
						text: t(
							status === "disconnected" ? "search.palette.offline" : "search.palette.connecting",
						),
					},
				}),
		...binding,
	};
}
