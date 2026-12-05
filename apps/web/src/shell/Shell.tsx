import {
	RiCircleLine as Circle,
	RiCircleFill,
	RiSearchLine,
	RiSettings3Line as Settings,
} from "@remixicon/react";
import { isRepositoryWorkspace } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { LocalKeymapProvider } from "@thinkrail/ui/local-keys";
import { useEffect, useState } from "react";
import { useContinuations } from "../chat/continuations";
import { REVIEW_PULL_REQUEST_PROMPT } from "../chat/pullRequestArguments";
import { openFindInFiles } from "../findInFiles";
import {
	applyFontPreference,
	DEFAULT_FONT_PREFERENCE,
	installUserFonts,
	writeFontsHint,
} from "../fonts";
import { NotificationPermissionPrompt, useAttentionNotifications } from "../notifications";
import { AnalyticsConsentDialog } from "../panels/AnalyticsConsentDialog";
import { canStartProjectlessChat } from "../panels/chatActions";
import { openGroupWorkspace } from "../panels/groupWorkspace";
import { NewWorkspaceDialog } from "../panels/NewWorkspaceDialog";
import { ProjectGroupHome } from "../panels/ProjectGroupHome";
import { SettingsDialog } from "../panels/SettingsDialog";
import { SurveyInvitationDialog } from "../panels/SurveyInvitationDialog";
import { SurveyWindow } from "../panels/SurveyWindow";
import { Toaster } from "../panels/Toaster";
import { useBranchStatus } from "../panels/useBranchStatus";
import { useCreationChatHandoff, WorkspaceCreationView } from "../panels/WorkspaceCreation";
import {
	isChatWorkspace,
	SettingsSection,
	selectActiveProjectGroupId,
	selectActiveWorkspace,
	selectAnalyticsConsentPromptOpen,
	selectContextProject,
	selectContextRepoProject,
	selectOnboardingActive,
	toast,
	useAppStore,
} from "../store";
import {
	applyThemePreference,
	clearUserThemes,
	installUserThemes,
	onSystemAppearanceChange,
	readThemeHint,
	writeThemeHint,
} from "../themes";
import {
	type ConnectionStatus,
	errorText,
	hostUrl,
	runHostUpdate,
	supportsFonts,
	supportsHostUpdateRun,
	supportsUserThemes,
} from "../transport";
import { UpdateInstallSurfaces, UpdateReadyButton, UpdateSettings, useUpdates } from "../updates";
import { AppShortcuts } from "./AppShortcuts";
import { BrandLogo } from "./BrandLogo";
import {
	closeActiveItem,
	focusCenterGroup,
	focusChatComposer,
	focusProjects,
	focusTerminal,
	showFiles,
	toggleAllPanels,
	toggleBottomPanel,
	toggleLeftSide,
	toggleRightSide,
} from "./chordActions";
import { ExtensionOverlays } from "./ExtensionOverlays";
import { installEscapeLeavesField } from "./escapeLeavesField";
import { FindInFilesHost } from "./FindInFilesHost";
import { installFocusRecovery } from "./focusRecovery";
import { JbcentralQuotaTopbar } from "./JbcentralQuotaTopbar";
import { KeyboardSettings, useShortcutSearchEntries } from "./KeyboardSettings";
import { useKeybindingLabel, useLocalKeymap } from "./keybindingState";
import { LayoutSettings } from "./LayoutSettings";
import { useLocalLayoutState } from "./layoutState";
import { LocationBar } from "./locationBar";
import { NativeWindowControls } from "./NativeWindowControls";
import { PROJECT_HOME_PROJECTS_REGION_ID, ProjectHome } from "./ProjectHome";
import { RecentSwitcherHost, recentSwitcher } from "./RecentSwitcherHost";
import { installRegionTracker, pressRegionKey } from "./regions";
import { SearchPaletteHost } from "./SearchPaletteHost";
import { ShortcutsDialogHost } from "./ShortcutsDialog";
import { hasNativeShortcuts, readSettingsShortcutLabel } from "./useAppShortcuts";
import { useCollapsibleRegion } from "./useCollapsibleRegion";
import { useGlobalHotkeys } from "./useGlobalHotkeys";
import { useNativeWindowControls } from "./useNativeWindowControls";
import { WorkspaceWorkbench } from "./WorkspaceWorkbench";
import { runActiveTabAction } from "./workbenchCommands";

const STATUS_LABEL = {
	connected: "shell.connection.connected",
	connecting: "shell.connection.connecting",
	disconnected: "shell.connection.disconnected",
} satisfies Record<ConnectionStatus, MessageKey>;

const STATUS_DOT: Record<ConnectionStatus, string> = {
	connected: "text-feedback-success",
	connecting: "text-feedback-warning",
	disconnected: "text-feedback-error",
};

export function Shell() {
	return (
		<LocalKeymapProvider value={useLocalKeymap()}>
			<ShellLayout />
		</LocalKeymapProvider>
	);
}

function ShellLayout() {
	const t = useT();
	useLocalLayoutState();
	useAttentionNotifications();
	useContinuations();
	const status = useAppStore((s) => s.status);
	const analyticsConsentOpen = useAppStore(selectAnalyticsConsentPromptOpen);
	const onboardingActive = useAppStore(selectOnboardingActive);
	const StatusDot = status === "connected" ? RiCircleFill : Circle;
	const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
	const activeWorkspace = useAppStore(selectActiveWorkspace);
	const contextProject = useAppStore(selectContextProject);
	const contextRepoProject = useAppStore(selectContextRepoProject);
	const activeChat = activeWorkspace !== null && isChatWorkspace(activeWorkspace);
	const {
		review: openReview,
		url: openReviewUrl,
		status: branchStatus,
		noteOpenReview,
		refreshBranchStatus,
	} = useBranchStatus(
		activeChat || (activeWorkspace && !isRepositoryWorkspace(activeWorkspace))
			? null
			: activeWorkspace,
		status,
		{ pollChecks: true },
	);
	const locationReview =
		openReview && openReviewUrl ? { ...openReview, url: openReviewUrl } : openReview;
	const hasActiveWorkspace = activeWorkspaceId != null;
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const updates = useUpdates(supportsHostUpdateRun(protocolVersion) ? runHostUpdate : null);
	const windowControls = useNativeWindowControls();
	const [newWorkspace, setNewWorkspace] = useState<{
		projectId: string | null;
		initialPrompt?: string;
	} | null>(null);
	const activeCreation = useAppStore((s) =>
		s.activeCreationId ? s.workspaceCreations[s.activeCreationId] : undefined,
	);
	const workspaceRetryDraft = useAppStore((s) => s.workspaceRetryDraft);
	const activeGroupId = useAppStore(selectActiveProjectGroupId);
	useCreationChatHandoff();
	const canStartChat = useAppStore(canStartProjectlessChat);
	const openNewWork = (initialPrompt?: string): boolean => {
		const groupId = activeGroupId ?? (contextProject?.kind === "group" ? contextProject.id : null);
		if (groupId) {
			void openGroupWorkspace(groupId, "chat", initialPrompt).catch((error) =>
				toast.error(errorText(error)),
			);
			return true;
		}
		if (!contextRepoProject && !canStartChat) return false;
		if (newWorkspace !== null || workspaceRetryDraft !== null) return false;
		setNewWorkspace({
			projectId: contextRepoProject?.id ?? null,
			...(initialPrompt === undefined ? {} : { initialPrompt }),
		});
		return true;
	};

	const homeProjects = useCollapsibleRegion<HTMLDivElement>(PROJECT_HOME_PROJECTS_REGION_ID);
	const searchShortcut = useKeybindingLabel("search.open");
	const [nativeShortcuts] = useState(hasNativeShortcuts);
	const newWorkspaceShortcut = useKeybindingLabel("workspace.new", { browser: !nativeShortcuts });
	const shortcutEntries = useShortcutSearchEntries(nativeShortcuts);

	const [themeHint] = useState(readThemeHint);
	const [settingsShortcut] = useState(readSettingsShortcutLabel);
	const welcomeGeneration = useAppStore((s) => s.welcomeGeneration);
	const theme = useAppStore((s) => s.theme);
	const themeMode = useAppStore((s) => s.themeMode);
	const systemThemePair = useAppStore((s) => s.systemThemePair);
	const userThemes = useAppStore((s) => s.userThemes);
	const userThemesUnsupported = welcomeGeneration > 0 && !supportsUserThemes(protocolVersion);
	useEffect(() => {
		if (userThemes) installUserThemes(userThemes.files);
		else if (userThemesUnsupported) clearUserThemes();
		const preference =
			welcomeGeneration === 0
				? themeHint
				: { theme, themeMode, ...(systemThemePair ? { systemThemePair } : {}) };
		const apply = () => applyThemePreference(preference);
		apply();
		if (welcomeGeneration > 0) writeThemeHint(preference);
		return preference.themeMode === "system" ? onSystemAppearanceChange(apply) : undefined;
	}, [
		themeHint,
		welcomeGeneration,
		theme,
		themeMode,
		systemThemePair,
		userThemes,
		userThemesUnsupported,
	]);
	const interfaceFont = useAppStore((s) => s.interfaceFont);
	const codeFont = useAppStore((s) => s.codeFont);
	const codeFontSize = useAppStore((s) => s.codeFontSize);
	const terminalFontSize = useAppStore((s) => s.terminalFontSize);
	const codeLigatures = useAppStore((s) => s.codeLigatures);
	const fontWeightOffset = useAppStore((s) => s.fontWeightOffset);
	const userFonts = useAppStore((s) => s.userFonts);
	const fontsSupported = supportsFonts(protocolVersion);
	useEffect(() => {
		if (welcomeGeneration === 0) return;
		if (!fontsSupported) {
			installUserFonts([]);
			applyFontPreference(DEFAULT_FONT_PREFERENCE);
			writeFontsHint(DEFAULT_FONT_PREFERENCE, []);
			return;
		}
		const preference = {
			interfaceFont,
			codeFont,
			codeFontSize,
			terminalFontSize,
			codeLigatures,
			fontWeightOffset,
		};
		if (userFonts) installUserFonts(userFonts.files, hostUrl);
		applyFontPreference(preference);
		if (userFonts) writeFontsHint(preference, userFonts.files);
	}, [
		welcomeGeneration,
		fontsSupported,
		interfaceFont,
		codeFont,
		codeFontSize,
		terminalFontSize,
		codeLigatures,
		fontWeightOffset,
		userFonts,
	]);
	useEffect(installRegionTracker, []);
	useEffect(installFocusRecovery, []);
	useEffect(installEscapeLeavesField, []);
	useGlobalHotkeys({
		onProjects: () => toggleLeftSide(homeProjects.toggle),
		...(hasActiveWorkspace
			? {
					onWorkspace: toggleRightSide,
					onBottom: toggleBottomPanel,
					onAllPanels: toggleAllPanels,
					onFocusGroup: focusCenterGroup,
					onTerminal: focusTerminal,
					onFiles: () => showFiles("all"),
					...(activeChat ? {} : { onChanges: () => showFiles("changed") }),
					onSplitRight: runActiveTabAction,
					onMoveTab: runActiveTabAction,
				}
			: {}),
		onCloseTab: closeActiveItem,
		...(contextRepoProject || canStartChat ? { onNewWorkspace: () => void openNewWork() } : {}),
		onSearch: () => useAppStore.getState().openSearch(),
		onShortcuts: () => useAppStore.getState().openShortcuts(),
		onFindInFiles: openFindInFiles,
		onNextRegion: () => pressRegionKey(1),
		onPreviousRegion: () => pressRegionKey(-1),
		onComposer: focusChatComposer,
		onFocusProjects: () => focusProjects(homeProjects.toggle),
		onRecentWorkspace: (binding, event) =>
			recentSwitcher.start(binding === "workspace.recentPrevious" ? -1 : 1, {
				ctrl: event.ctrlKey,
				meta: event.metaKey,
				alt: event.altKey,
			}),
	});
	return (
		<div data-testid="shell" className="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr]">
			<header
				data-testid="topbar"
				data-region="topbar"
				data-region-kind="topbar"
				className="relative window-drag flex h-topbar-row min-w-0 select-none items-center border-b border-border-default bg-container-header-bg px-16"
			>
				<div
					aria-hidden="true"
					data-testid="window-chrome-inset-left"
					className="w-window-chrome-inset-left shrink-0"
				/>
				<div className="flex min-w-0 flex-1 items-center gap-12 self-stretch pr-12">
					<BrandLogo />
					{contextProject ? (
						<LocationBar
							project={contextProject}
							workspace={activeWorkspace}
							review={activeWorkspace ? locationReview : null}
							branchStatus={branchStatus}
							noteOpenReview={noteOpenReview}
							refreshBranchStatus={refreshBranchStatus}
							newWorkspaceShortcut={newWorkspaceShortcut}
							onNewWorkspace={() => openNewWork()}
						/>
					) : null}
				</div>
				<div
					data-testid="topbar-actions"
					className="window-no-drag ml-auto flex shrink-0 items-center gap-12"
				>
					{updates ? (
						<UpdateReadyButton
							updates={updates}
							onOpen={() => useAppStore.getState().openSettings(SettingsSection.Updates)}
						/>
					) : null}
					<IconButton
						variant="ghost"
						size="m"
						icon={RiSearchLine}
						label={t("shell.search.open")}
						tooltip={
							searchShortcut
								? t("shell.search.openWithShortcut", { shortcut: searchShortcut })
								: t("shell.search.open")
						}
						data-testid="open-search"
						onClick={() => useAppStore.getState().openSearch()}
					/>
					<JbcentralQuotaTopbar />
					<span
						data-testid="connection-status"
						data-status={status}
						role="status"
						aria-label={t(STATUS_LABEL[status])}
						className="inline-flex items-center gap-8 tr-text-ui text-text-muted"
					>
						<StatusDot
							aria-hidden="true"
							className={`size-8 shrink-0 fill-current ${STATUS_DOT[status]}`}
						/>
						<span aria-hidden="true" className="hidden sm:inline">
							{t(STATUS_LABEL[status])}
						</span>
					</span>
					<IconButton
						variant="ghost"
						size="m"
						icon={Settings}
						label={t("shell.topbar.settings")}
						tooltip={
							settingsShortcut
								? t("shell.topbar.settingsWithShortcut", { shortcut: settingsShortcut })
								: t("shell.topbar.settings")
						}
						data-testid="open-settings"
						onClick={() => useAppStore.getState().openSettings()}
					/>
				</div>
				<div
					aria-hidden="true"
					data-testid="window-chrome-inset-right"
					className="w-window-chrome-inset-right shrink-0"
				/>
				{windowControls ? (
					<NativeWindowControls
						state={windowControls.state}
						onMinimize={windowControls.minimize}
						onToggleMaximize={windowControls.toggleMaximize}
						onClose={windowControls.close}
					/>
				) : null}
				<SettingsDialog
					layoutSettings={<LayoutSettings />}
					keyboardSettings={<KeyboardSettings />}
					searchEntries={shortcutEntries}
					updateSettings={updates ? <UpdateSettings updates={updates} /> : undefined}
				/>
				{newWorkspace !== null ? (
					<NewWorkspaceDialog
						open
						projectId={newWorkspace.projectId}
						{...(newWorkspace.initialPrompt === undefined
							? {}
							: { initialPrompt: newWorkspace.initialPrompt })}
						onOpenChange={(isOpen) => {
							if (!isOpen) setNewWorkspace(null);
						}}
					/>
				) : workspaceRetryDraft !== null ? (
					<NewWorkspaceDialog
						open
						projectId={workspaceRetryDraft.projectId}
						retryDraft={workspaceRetryDraft}
						onOpenChange={(isOpen) => {
							if (!isOpen) useAppStore.getState().clearWorkspaceRetry();
						}}
					/>
				) : null}
			</header>
			{hasActiveWorkspace && activeWorkspaceId ? (
				<div data-testid="workspace-shell-layout" className="h-full min-h-0 min-w-0">
					<WorkspaceWorkbench workspaceId={activeWorkspaceId} />
				</div>
			) : (
				<ProjectHome
					projects={homeProjects}
					{...(activeCreation
						? { main: <WorkspaceCreationView creation={activeCreation} /> }
						: activeGroupId
							? { main: <ProjectGroupHome groupId={activeGroupId} /> }
							: {})}
				/>
			)}
			{onboardingActive ? null : analyticsConsentOpen ? (
				<AnalyticsConsentDialog />
			) : (
				<SurveyInvitationDialog />
			)}
			<SurveyWindow />
			<SearchPaletteHost
				onNewWorkspace={(_projectId, initialPrompt) => openNewWork(initialPrompt)}
				onReviewPullRequest={() => openNewWork(REVIEW_PULL_REQUEST_PROMPT)}
				onToggleProjectsHome={homeProjects.toggle}
				hasUpdateSettings={updates !== null}
			/>
			<FindInFilesHost />
			<RecentSwitcherHost />
			<ShortcutsDialogHost />
			<NotificationPermissionPrompt />
			<Toaster />
			<UpdateInstallSurfaces updates={updates} />
			<AppShortcuts />
			<ExtensionOverlays />
		</div>
	);
}
