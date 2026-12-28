import {
	RiCircleLine as Circle,
	RiCircleFill,
	RiSearchLine,
	RiSettings3Line as Settings,
} from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { LocalKeymapProvider } from "@thinkrail/ui/local-keys";
import { useEffect, useState } from "react";
import { useContinuations } from "../chat/continuations";
import { REVIEW_PULL_REQUEST_PROMPT } from "../chat/pullRequestArguments";
import { badgedName } from "../components/CountBadge";
import { WaitingCount } from "../components/WaitingCount";
import { openFindInFiles } from "../findInFiles";
import { NotificationPermissionPrompt, useAttentionNotifications } from "../notifications";
import { AnalyticsConsentDialog } from "../panels/AnalyticsConsentDialog";
import { useAccessRequestBadge, useAccessRequestNotice } from "../panels/accessRequests";
import { canStartProjectlessChat } from "../panels/chatActions";
import { NewWorkspaceDialog } from "../panels/NewWorkspaceDialog";
import { SettingsDialog } from "../panels/SettingsDialog";
import { SettledRemovalDialog } from "../panels/SettledRemovalDialog";
import { SurveyInvitationDialog } from "../panels/SurveyInvitationDialog";
import { SurveyWindow } from "../panels/SurveyWindow";
import { useSettledRemovalNotice } from "../panels/settledRemovalNotice";
import { Toaster } from "../panels/Toaster";
import { useBranchStatus } from "../panels/useBranchStatus";
import { useCreationChatHandoff, WorkspaceCreationView } from "../panels/WorkspaceCreation";
import {
	isChatWorkspace,
	SettingsSection,
	selectActiveWorkspace,
	selectAnalyticsConsentPromptOpen,
	selectContextProject,
	selectContextRepoProject,
	selectHiddenTools,
	selectOnboardingActive,
	useAppStore,
} from "../store";
import { runHostUpdate, supportsHostUpdateRun } from "../transport";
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
import { CONNECTION_STATUS_DOT, CONNECTION_STATUS_LABEL } from "./connectionStatus";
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
import { MobileShell, useMobileShell } from "./mobile";
import { NativeWindowControls } from "./NativeWindowControls";
import { PROJECT_HOME_PROJECTS_REGION_ID, ProjectHome } from "./ProjectHome";
import { installPageZoomToast } from "./pageZoomToast";
import { useProjectsBesideHosts } from "./projectsBesideHosts";
import { RecentSwitcherHost, recentSwitcher } from "./RecentSwitcherHost";
import { installRegionTracker, pressRegionKey } from "./regions";
import { SearchPaletteHost } from "./SearchPaletteHost";
import { ShortcutsDialogHost } from "./ShortcutsDialog";
import { hasNativeShortcuts, readSettingsShortcutLabel } from "./useAppShortcuts";
import { useCollapsibleRegion } from "./useCollapsibleRegion";
import { useGlobalHotkeys } from "./useGlobalHotkeys";
import { useNativeWindowControls } from "./useNativeWindowControls";
import { useShellAppearance } from "./useShellAppearance";
import { WorkspaceWorkbench } from "./WorkspaceWorkbench";
import { runActiveTabAction } from "./workbenchCommands";

export function Shell() {
	const mobile = useMobileShell();
	return (
		<LocalKeymapProvider value={useLocalKeymap()}>
			{mobile ? <MobileShell /> : <ShellLayout />}
		</LocalKeymapProvider>
	);
}

function ShellLayout() {
	const t = useT();
	useLocalLayoutState();
	useAttentionNotifications();
	useSettledRemovalNotice();
	useAccessRequestNotice();
	const accessRequests = useAccessRequestBadge();
	useContinuations();
	const status = useAppStore((s) => s.status);
	const analyticsConsentOpen = useAppStore(selectAnalyticsConsentPromptOpen);
	const onboardingActive = useAppStore(selectOnboardingActive);
	const StatusDot = status === "connected" ? RiCircleFill : Circle;
	const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
	const activeWorkspace = useAppStore(selectActiveWorkspace);
	const readsFiles = useAppStore(
		(s) =>
			s.activeWorkspaceId !== null && !selectHiddenTools(s, s.activeWorkspaceId).includes("files"),
	);
	const contextProject = useAppStore(selectContextProject);
	const contextRepoProject = useAppStore(selectContextRepoProject);
	const activeChat = activeWorkspace !== null && isChatWorkspace(activeWorkspace);
	const {
		review: openReview,
		url: openReviewUrl,
		status: branchStatus,
		noteOpenReview,
		refreshBranchStatus,
	} = useBranchStatus(activeChat ? null : activeWorkspace, status, { pollChecks: true });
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
	useCreationChatHandoff();
	const canStartChat = useAppStore(canStartProjectlessChat);
	const openNewWork = (initialPrompt?: string): boolean => {
		if (!contextRepoProject && !canStartChat) return false;
		if (newWorkspace !== null || workspaceRetryDraft !== null) return false;
		setNewWorkspace({
			projectId: contextRepoProject?.id ?? null,
			...(initialPrompt === undefined ? {} : { initialPrompt }),
		});
		return true;
	};

	const homeProjects = useCollapsibleRegion<HTMLDivElement>(PROJECT_HOME_PROJECTS_REGION_ID);
	useProjectsBesideHosts(homeProjects);
	const searchShortcut = useKeybindingLabel("search.open");
	const [nativeShortcuts] = useState(hasNativeShortcuts);
	const newWorkspaceShortcut = useKeybindingLabel("workspace.new", { browser: !nativeShortcuts });
	const shortcutEntries = useShortcutSearchEntries(nativeShortcuts);

	useShellAppearance();
	const [settingsShortcut] = useState(readSettingsShortcutLabel);
	useEffect(installRegionTracker, []);
	useEffect(installFocusRecovery, []);
	useEffect(installEscapeLeavesField, []);
	useEffect(installPageZoomToast, []);
	useGlobalHotkeys({
		onProjects: () => toggleLeftSide(homeProjects.toggle),
		...(hasActiveWorkspace
			? {
					onWorkspace: toggleRightSide,
					onBottom: toggleBottomPanel,
					onAllPanels: toggleAllPanels,
					onFocusGroup: focusCenterGroup,
					onTerminal: focusTerminal,
					...(readsFiles ? { onFiles: () => showFiles("all") } : {}),
					...(readsFiles && !activeChat ? { onChanges: () => showFiles("changed") } : {}),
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
						aria-label={t(CONNECTION_STATUS_LABEL[status])}
						className="inline-flex items-center gap-8 tr-text-ui text-text-muted"
					>
						<StatusDot
							aria-hidden="true"
							className={`size-8 shrink-0 fill-current ${CONNECTION_STATUS_DOT[status]}`}
						/>
						<span aria-hidden="true" className="hidden sm:inline">
							{t(CONNECTION_STATUS_LABEL[status])}
						</span>
					</span>
					<span className="relative inline-flex">
						<IconButton
							variant="ghost"
							size="m"
							icon={Settings}
							label={badgedName(t, t("shell.topbar.settings"), accessRequests)}
							tooltip={badgedName(
								t,
								settingsShortcut
									? t("shell.topbar.settingsWithShortcut", { shortcut: settingsShortcut })
									: t("shell.topbar.settings"),
								accessRequests,
							)}
							data-testid="open-settings"
							onClick={() => useAppStore.getState().openSettings()}
						/>
						{accessRequests ? (
							<WaitingCount
								count={accessRequests.count}
								testId="access-requests-badge"
								className="pointer-events-none absolute -top-2 -right-4"
							/>
						) : null}
					</span>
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
					{...(activeCreation ? { main: <WorkspaceCreationView creation={activeCreation} /> } : {})}
				/>
			)}
			{onboardingActive ? null : analyticsConsentOpen ? (
				<AnalyticsConsentDialog />
			) : (
				<SurveyInvitationDialog />
			)}
			<SurveyWindow />
			<SettledRemovalDialog />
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
