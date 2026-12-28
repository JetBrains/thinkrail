import { RiCircleFill, RiCircleLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { useState } from "react";
import { useContinuations } from "../../chat/continuations";
import { useChatInterest } from "../../chat/sharedChatWire";
import { QuietScrollArea } from "../../components/QuietScrollArea";
import { NotificationPermissionPrompt, useAttentionNotifications } from "../../notifications";
import { AnalyticsConsentDialog } from "../../panels/AnalyticsConsentDialog";
import { useAccessRequestBadge, useAccessRequestNotice } from "../../panels/accessRequests";
import { NewWorkspaceDialog } from "../../panels/NewWorkspaceDialog";
import { ProjectTree } from "../../panels/ProjectTree";
import { SettingsDialog } from "../../panels/SettingsDialog";
import { SettledRemovalDialog } from "../../panels/SettledRemovalDialog";
import { SurveyInvitationDialog } from "../../panels/SurveyInvitationDialog";
import { SurveyWindow } from "../../panels/SurveyWindow";
import { useSettledRemovalNotice } from "../../panels/settledRemovalNotice";
import { Toaster } from "../../panels/Toaster";
import { WelcomePanel } from "../../panels/WelcomePanel";
import { useCreationChatHandoff, WorkspaceCreationView } from "../../panels/WorkspaceCreation";
import { selectAnalyticsConsentPromptOpen, selectOnboardingActive, useAppStore } from "../../store";
import { CONNECTION_STATUS_DOT, CONNECTION_STATUS_LABEL } from "../connectionStatus";
import { useChatActions } from "../extensionEntryPoints";
import { KeyboardSettings } from "../KeyboardSettings";
import { LayoutSettings } from "../LayoutSettings";
import { useLocalLayoutState } from "../layoutState";
import { useShellAppearance } from "../useShellAppearance";
import { MobileInboxList, useInboxItems } from "./MobileInbox";
import { MobileScreenFrame } from "./MobileScreen";
import { MobileTabBar } from "./MobileTabBar";
import { MobileWorkspace } from "./MobileWorkspace";
import {
	type MobileTab,
	type MobileTabPress,
	type MobileToolState,
	mobileBack,
	mobileStack,
	mobileTabPress,
} from "./screens";
import { runMobileBack } from "./transitions";

const NO_KEYS: readonly string[] = [];

function MobileConnectionStatus() {
	const t = useT();
	const status = useAppStore((s) => s.status);
	const Dot = status === "connected" ? RiCircleFill : RiCircleLine;
	return (
		<span
			data-testid="connection-status"
			data-status={status}
			role="status"
			aria-label={t(CONNECTION_STATUS_LABEL[status])}
			className="inline-flex shrink-0 items-center gap-8 px-8 tr-text-metadata text-text-muted"
		>
			<Dot
				aria-hidden="true"
				className={`size-8 shrink-0 fill-current ${CONNECTION_STATUS_DOT[status]}`}
			/>
			<span aria-hidden="true">{t(CONNECTION_STATUS_LABEL[status])}</span>
		</span>
	);
}

function MobileProjectsScreen() {
	const t = useT();
	const onboardingActive = useAppStore(selectOnboardingActive);
	const chatActions = useChatActions();
	return (
		<MobileScreenFrame
			screen="projects"
			title={t("shell.mobile.projects.title")}
			trailing={<MobileConnectionStatus />}
		>
			{onboardingActive ? (
				<WelcomePanel />
			) : (
				<QuietScrollArea
					data-testid="mobile-projects"
					className="h-full bg-container-sidebar-bg"
					viewportClassName="p-panel-inset"
				>
					<ProjectTree newWorkspaceShortcut={NO_KEYS} chatActions={chatActions} />
				</QuietScrollArea>
			)}
		</MobileScreenFrame>
	);
}

function MobileCreationScreen({ creationId, onBack }: { creationId: string; onBack: () => void }) {
	const creation = useAppStore((s) => s.workspaceCreations[creationId]);
	if (!creation) return null;
	return (
		<MobileScreenFrame screen="creation" title={creation.name} onBack={onBack}>
			<WorkspaceCreationView creation={creation} />
		</MobileScreenFrame>
	);
}

/** The phone projection of the app: the same panels, store and transport as the desktop shell, as stacked screens over a bottom tab bar. */
export function MobileShell() {
	const t = useT();
	useShellAppearance();
	useLocalLayoutState();
	useAttentionNotifications();
	useSettledRemovalNotice();
	useAccessRequestNotice();
	useContinuations();
	useCreationChatHandoff();
	useChatInterest();
	const [tab, setTab] = useState<MobileTab>("projects");
	const [tool, setTool] = useState<MobileToolState | null>(null);
	const workspaceId = useAppStore((s) => s.activeWorkspaceId);
	const creationId = useAppStore((s) => (s.activeWorkspaceId === null ? s.activeCreationId : null));
	const settingsOpen = useAppStore((s) => s.settingsOpen);
	const onboardingActive = useAppStore(selectOnboardingActive);
	const analyticsConsentOpen = useAppStore(selectAnalyticsConsentPromptOpen);
	const workspaceRetryDraft = useAppStore((s) => s.workspaceRetryDraft);
	const inbox = useInboxItems();
	const accessRequests = useAccessRequestBadge();
	const closeTool = () => setTool(null);
	const press = (pressed: MobileTabPress) => {
		const next = mobileTabPress(pressed, { workspaceId, creationId });
		if (next.tab === null) {
			useAppStore.getState().openSettings();
			return;
		}
		runMobileBack(next.leave, closeTool);
		setTab(next.tab);
	};
	const rootStack = mobileStack({
		tab,
		creationId,
		workspaceId: null,
		chat: null,
		centerTab: null,
		tool: null,
	});
	const root = rootStack.at(-1);
	return (
		<div
			data-testid="mobile-shell"
			className="flex h-full min-h-0 flex-col bg-container-workspace-bg"
		>
			<div aria-hidden className="h-safe-area-top shrink-0 bg-container-header-bg" />
			<div className="flex min-h-0 flex-1">
				<div aria-hidden className="w-safe-area-left shrink-0" />
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{workspaceId !== null ? (
						<MobileWorkspace workspaceId={workspaceId} tab={tab} tool={tool} onTool={setTool} />
					) : root?.kind === "creation" ? (
						<MobileCreationScreen
							creationId={root.creationId}
							onBack={() => runMobileBack(mobileBack(rootStack), closeTool)}
						/>
					) : root?.kind === "inbox" ? (
						<MobileScreenFrame
							screen="inbox"
							title={t("shell.mobile.inbox.title")}
							trailing={<MobileConnectionStatus />}
						>
							<MobileInboxList items={inbox} />
						</MobileScreenFrame>
					) : (
						<MobileProjectsScreen />
					)}
				</div>
				<div aria-hidden className="w-safe-area-right shrink-0" />
			</div>
			<MobileTabBar
				active={settingsOpen ? "settings" : tab}
				inboxCount={inbox.length}
				settingsBadge={accessRequests}
				onPress={press}
			/>
			<SettingsDialog layoutSettings={<LayoutSettings />} keyboardSettings={<KeyboardSettings />} />
			{workspaceRetryDraft !== null ? (
				<NewWorkspaceDialog
					open
					projectId={workspaceRetryDraft.projectId}
					retryDraft={workspaceRetryDraft}
					onOpenChange={(isOpen) => {
						if (!isOpen) useAppStore.getState().clearWorkspaceRetry();
					}}
				/>
			) : null}
			{onboardingActive ? null : analyticsConsentOpen ? (
				<AnalyticsConsentDialog />
			) : (
				<SurveyInvitationDialog />
			)}
			<SurveyWindow />
			<SettledRemovalDialog />
			<NotificationPermissionPrompt />
			<Toaster />
		</div>
	);
}
