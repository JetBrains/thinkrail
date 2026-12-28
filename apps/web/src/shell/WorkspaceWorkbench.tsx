import {
	RiGitBranchLine as GitBranch,
	RiChatNewLine as MessageSquarePlus,
	RiTerminalBoxLine as SquareTerminal,
} from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import {
	Fragment,
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { prepareChatTitle } from "../chat/chatTitle";
import type { SuggestionShortcut } from "../chat/SuggestionChips";
import { useAutoPlanSummary } from "../chat/useChatTodos";
import { AttentionDot } from "../components/AttentionDot";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { QuietScrollArea } from "../components/QuietScrollArea";
import {
	keybindingAria,
	keybindingKeys,
	keybindingLabel,
	type ResolvedKeybindings,
	SUGGESTION_KEYS,
} from "../keybindings";
import { chatDisplayName, layoutResourceIdentity } from "../lib";
import { ArtifactsPanel } from "../panels/ArtifactsPanel";
import { FilesPanel } from "../panels/FilesPanel";
import { revealInFileManager } from "../panels/fileTreeActions";
import { startChatInTab } from "../panels/openChat";
import { openFileAtLine, openFileInTab } from "../panels/openTabs";
import { ProjectTree } from "../panels/ProjectTree";
import { useFileManagerReveal } from "../panels/RevealMenuItems";
import { ReviewPanel } from "../panels/ReviewPanel";
import { reviewFlagForPaths, reviewFlags, tabReviewPaths } from "../panels/reviewModel";
import { SpecsPanel } from "../panels/SpecsPanel";
import { TerminalWorkbenchBody, useTerminalClose } from "../panels/TerminalWorkbench";
import { useWorkspaceArtifacts } from "../panels/useWorkspaceArtifacts";
import { useWorkspaceReview } from "../panels/useWorkspaceReview";
import { useWorkspaceSpecs } from "../panels/useWorkspaceSpecs";
import { useLoadWorkspaceTurns } from "../panels/useWorkspaceTurns";
import {
	type EditorTab,
	isChatWorkspace,
	isDefaultWorkspace,
	isExternalWorkspace,
	planSummarySessionIds,
	selectAllows,
	selectArtifactsUnseen,
	selectCanRenameChat,
	selectChatWorkspaceFirstPrompt,
	selectChatWorkspaceTitle,
	selectContextProject,
	selectHiddenTools,
	selectRailPlanSessionId,
	selectReviewDraftCount,
	selectSessionNeedsAttention,
	selectUnnamedChatFirstPrompts,
	selectWorkspaceById,
	selectWorkspaceNavTick,
	toast,
	useAppStore,
	workspaceName,
} from "../store";
import { errorText, getTransport } from "../transport";
import { releaseClosedTab } from "./closedTab";
import { ExtensionPanelBody } from "./ExtensionPanelBody";
import { useChatActions, useChatTabActions, useLeftRailItems } from "./extensionEntryPoints";
import { useResolvedKeybindings } from "./keybindingState";
import {
	collectAllGroups,
	findTabLocation,
	type LayoutCenterTab,
	type LayoutTab,
	type LayoutTabFocusRequest,
	type LayoutToolId,
	Workbench,
	type WorkbenchChromeShortcuts,
	withoutTerminals,
	withoutTools,
} from "./layout";
import {
	commitWorkspaceLayout,
	emptyWorkspaceProjection,
	workspaceProjectionReference,
} from "./layoutState";
import { hasNativeShortcuts } from "./useAppShortcuts";
import { useIdleEditorPreload } from "./useIdleEditorPreload";
import { WorkspaceChatHistory } from "./WorkspaceChatHistory";
import { registerTabCommands } from "./workbenchCommands";
import {
	ChatResourceBody,
	ChatUnavailable,
	ChatView,
	EditorResourceBody,
	MissingResource,
	PlanPane,
	ResourcesRailPane,
	ResourceTabResourceBody,
	useWorkspaceResources,
} from "./workspaceResources";

function ChatTabAttention({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
	const needsAttention = useAppStore((state) =>
		selectSessionNeedsAttention(state, workspaceId, sessionId),
	);
	return needsAttention ? <AttentionDot /> : null;
}

function PlanSummaryAutoDraft({
	workspaceId,
	sessionId,
}: {
	workspaceId: string;
	sessionId: string;
}) {
	useAutoPlanSummary(workspaceId, sessionId);
	return null;
}

const PlanRailPane = lazy(() => import("../panels/PlanRailPane"));
const ContextRailPane = lazy(() => import("../panels/ContextRailPane"));

const NO_EDITOR_TABS: EditorTab[] = [];

function workbenchChromeShortcuts(keybindings: ResolvedKeybindings): WorkbenchChromeShortcuts {
	const keys = (id: string) => keybindingKeys(keybindings, id);
	return {
		hide: {
			left: keys("view.toggleLeft"),
			right: keys("view.toggleRight"),
			bottom: keys("view.toggleBottom"),
		},
		tools: { projects: keys("focus.projects"), files: keys("view.files") },
		terminal: keys("focus.terminal"),
	};
}

function suggestionShortcuts(keybindings: ResolvedKeybindings): SuggestionShortcut[] {
	return SUGGESTION_KEYS.send.map((send, index) => ({
		caps: keybindingKeys(keybindings, send),
		aria: keybindingAria(keybindings, send, SUGGESTION_KEYS.edit[index] ?? ""),
	}));
}

export function WorkspaceWorkbench({ workspaceId }: { workspaceId: string }) {
	const t = useT();
	const reveal = useFileManagerReveal();
	const revealLabel = t(reveal.label);
	const revealOffline = reveal.state === "offline" ? t("panels.reveal.offline") : undefined;
	const revealHidden = reveal.state === "unsupported";
	const fileReveal = useMemo(
		() =>
			revealHidden
				? undefined
				: {
						label: revealLabel,
						unavailableReason: revealOffline,
						run: (path: string) => revealInFileManager(workspaceId, path),
					},
		[revealHidden, revealLabel, revealOffline, workspaceId],
	);
	const canRenameChat = useAppStore(selectCanRenameChat);
	const document = useAppStore((state) => state.layoutDocumentsByWorkspace[workspaceId]);
	const attention = useAppStore((state) => state.layoutAttentionByWorkspace[workspaceId]);
	const frame = useAppStore((state) => state.workbenchFrame);
	const projectionEpoch = useAppStore((state) => state.layoutProjectionEpoch);
	const layoutPreferences = useAppStore((state) => state.localLayoutPreferences);
	const workspace = useAppStore((state) => selectWorkspaceById(state, workspaceId));
	const contextProject = useAppStore(selectContextProject);
	const editorTabs = useAppStore((state) => state.tabsByWorkspace[workspaceId] ?? NO_EDITOR_TABS);
	const planSessionIds = useMemo(() => planSummarySessionIds(editorTabs), [editorTabs]);
	const chatStarting = useAppStore((state) => (state.chatStartsByWorkspace[workspaceId] ?? 0) > 0);
	const deletedSessions = useAppStore((state) => state.deletedSessionsByWorkspace[workspaceId]);
	const terminalClose = useTerminalClose();
	const isChat = workspace != null && isChatWorkspace(workspace);
	const chatTitle = useAppStore((state) =>
		isChat
			? chatDisplayName(
					t,
					selectChatWorkspaceTitle(state, workspaceId),
					selectChatWorkspaceFirstPrompt(state, workspaceId),
				)
			: "",
	);
	const repositoryId = isChat ? null : workspaceId;
	const specs = useWorkspaceSpecs(repositoryId);
	const artifacts = useWorkspaceArtifacts(workspaceId);
	const artifactsUnseen = useAppStore((state) => selectArtifactsUnseen(state, workspaceId));
	const review = useWorkspaceReview(repositoryId);
	useLoadWorkspaceTurns(repositoryId);
	useIdleEditorPreload(workspaceId);
	const reviewComments = useAppStore((state) => state.reviewsByWorkspace[workspaceId]?.comments);
	const railPlanSessionId = useAppStore((state) => selectRailPlanSessionId(state, workspaceId));
	const reviewDraftCount = useAppStore((state) => selectReviewDraftCount(state, workspaceId));
	const reviewFlagByPath = useMemo(() => reviewFlags(reviewComments), [reviewComments]);
	useEffect(() => {
		void ChatView.preload();
	}, []);
	const [focusRequest, setFocusRequest] = useState<LayoutTabFocusRequest | null>(null);
	const keybindings = useResolvedKeybindings();
	const [nativeShortcuts] = useState(hasNativeShortcuts);
	const chromeShortcuts = useMemo(() => workbenchChromeShortcuts(keybindings), [keybindings]);
	const landingChord = keybindingLabel(keybindings, "region.next");
	const chipShortcuts = useMemo(() => suggestionShortcuts(keybindings), [keybindings]);
	const composerKeys = useMemo(
		() => keybindingKeys(keybindings, "focus.composer", { browser: !nativeShortcuts }),
		[keybindings, nativeShortcuts],
	);
	const chatActions = useChatActions();
	const chatTabActions = useChatTabActions(workspaceId, chatActions);
	const railItems = useLeftRailItems();
	const requestRenameChat = useCallback(
		(sessionId: string, titleInput: string, currentTitle: string) => {
			const prepared = prepareChatTitle(titleInput);
			if ("reason" in prepared || prepared.title === currentTitle) return;
			void getTransport()
				.request("session.rename", { workspaceId, sessionId, title: prepared.title })
				.catch((error) => toast.error(errorText(error), t("shell.workbench.chatRenameFailed")));
		},
		[t, workspaceId],
	);
	const openChatFile = useCallback(
		(path: string, line?: number) => {
			if (line === undefined) void openFileInTab(workspaceId, path, "preview");
			else void openFileAtLine(workspaceId, path, { line }, "preview");
		},
		[workspaceId],
	);

	const openContext = useCallback(
		() => useAppStore.getState().requestToolView(workspaceId, "context"),
		[workspaceId],
	);

	const { commit, changeAttention, terminals } = useWorkspaceResources(
		workspaceId,
		setFocusRequest,
	);

	const terminalByKey = useMemo(
		() => new Map(terminals.map((tab) => [tab.tabKey, tab])),
		[terminals],
	);
	const pendingProjection = useMemo(
		() =>
			(document && attention) || !frame
				? null
				: emptyWorkspaceProjection(frame, workspaceProjectionReference(workspaceId)),
		[attention, document, frame, workspaceId],
	);
	const chatFirstPrompts = useAppStore(
		useShallow((state) => selectUnnamedChatFirstPrompts(state, workspaceId)),
	);
	const runsTerminals = useAppStore((state) =>
		selectAllows(state, "terminal.attach", { workspaceId }),
	);
	const hiddenTools = useAppStore(useShallow((state) => selectHiddenTools(state, workspaceId)));
	const startsChats = useAppStore((state) =>
		selectAllows(state, "session.create", { workspaceId }),
	);
	const rendered = useMemo(() => {
		const projected = document && attention ? { document, attention } : pendingProjection;
		if (!projected) return null;
		const offered = withoutTools(projected.document, hiddenTools);
		return {
			...projected,
			document: runsTerminals ? offered : withoutTerminals(offered),
		};
	}, [attention, document, hiddenTools, pendingProjection, runsTerminals]);

	const renderResourceBody = useCallback(
		(tab: LayoutCenterTab | Extract<LayoutTab, { kind: "terminal" }>) => {
			if (tab.kind === "chat") {
				return (
					<ChatResourceBody
						workspaceId={workspaceId}
						tab={tab}
						onOpenFile={openChatFile}
						landingChord={landingChord}
						suggestionShortcuts={chipShortcuts}
						composerKeys={composerKeys}
						chatActions={chatActions}
						onOpenContext={openContext}
					/>
				);
			}
			if (tab.kind === "document") {
				if (deletedSessions?.[tab.sourceId]) return <MissingResource kind="plan" />;
				return (
					<ErrorBoundary
						label={t("shell.workbench.panel.plan")}
						reportId="plan"
						resetKeys={[workspaceId, tab.id]}
					>
						<Suspense fallback={<MissingResource kind="plan" />}>
							<PlanPane
								workspaceId={workspaceId}
								sessionId={tab.sourceId}
								landingChord={landingChord}
							/>
						</Suspense>
					</ErrorBoundary>
				);
			}
			if (tab.kind === "extension") {
				return <ExtensionPanelBody workspaceId={workspaceId} tab={tab} />;
			}
			if (tab.kind === "resource") {
				if (deletedSessions?.[tab.sessionId]) return <MissingResource kind="resource" />;
				return <ResourceTabResourceBody workspaceId={workspaceId} tab={tab} />;
			}
			if (tab.kind === "terminal") {
				const terminal = terminalByKey.get(tab.tabKey);
				const location = document ? findTabLocation(document, tab.id) : null;
				return (
					<ErrorBoundary
						label={t("shell.workbench.panel.terminal")}
						reportId="terminal"
						resetKeys={[workspaceId, tab.id]}
					>
						{terminal ? (
							<TerminalWorkbenchBody
								tab={terminal}
								onAdd={() =>
									useAppStore
										.getState()
										.addTerminal(workspaceId, undefined, location?.groupId, location?.area)
								}
							/>
						) : (
							<MissingResource kind="terminal" />
						)}
					</ErrorBoundary>
				);
			}
			return <EditorResourceBody workspaceId={workspaceId} tab={tab} />;
		},
		[
			chatActions,
			chipShortcuts,
			composerKeys,
			deletedSessions,
			document,
			landingChord,
			openChatFile,
			openContext,
			t,
			terminalByKey,
			workspaceId,
		],
	);
	const renderTabBody = useCallback(
		(tab: LayoutCenterTab | Extract<LayoutTab, { kind: "terminal" }>) => (
			<Fragment key={workspaceId}>{renderResourceBody(tab)}</Fragment>
		),
		[renderResourceBody, workspaceId],
	);

	const toolBodies = useMemo<Record<LayoutToolId, ReactNode>>(() => {
		const bodies: Record<LayoutToolId, ReactNode> = {
			projects: (
				<QuietScrollArea
					data-testid="left-nav"
					className="h-full"
					viewportClassName="p-panel-inset"
				>
					<ProjectTree
						newWorkspaceShortcut={keybindingKeys(keybindings, "workspace.new", {
							browser: !nativeShortcuts,
						})}
						chatActions={chatActions}
					/>
				</QuietScrollArea>
			),
			specs: isChat ? (
				<ChatUnavailable />
			) : (
				<QuietScrollArea className="h-full" viewportClassName="p-panel-inset">
					<SpecsPanel workspaceId={workspaceId} failed={specs.failed} onRetry={specs.reload} />
				</QuietScrollArea>
			),
			files: <FilesPanel key={workspaceId} workspaceId={workspaceId} />,
			artifacts: (
				<ArtifactsPanel
					key={workspaceId}
					workspaceId={workspaceId}
					failed={artifacts.failed}
					onRetry={artifacts.reload}
				/>
			),
			review: isChat ? (
				<ChatUnavailable />
			) : (
				<ReviewPanel key={workspaceId} workspaceId={workspaceId} failed={review.failed} />
			),
			plan: railPlanSessionId ? (
				<ErrorBoundary
					label={t("shell.workbench.panel.planRail")}
					reportId="plan_rail"
					resetKeys={[workspaceId, railPlanSessionId]}
				>
					<Suspense fallback={<MissingResource kind="plan" />}>
						<PlanRailPane workspaceId={workspaceId} sessionId={railPlanSessionId} />
					</Suspense>
				</ErrorBoundary>
			) : (
				<div
					data-testid="plan-rail-empty"
					className="flex h-full items-center justify-center p-16 text-text-subtle tr-text-ui"
				>
					{t("shell.workbench.planRailEmpty")}
				</div>
			),
			context: railPlanSessionId ? (
				<Suspense fallback={null}>
					<ContextRailPane
						workspaceId={workspaceId}
						sessionId={railPlanSessionId}
						chatActions={chatActions}
					/>
				</Suspense>
			) : (
				<div
					data-testid="context-rail-empty"
					className="flex h-full items-center justify-center p-16 text-text-subtle tr-text-ui"
				>
					{t("shell.workbench.contextRailEmpty")}
				</div>
			),
			resources: railPlanSessionId ? (
				<Suspense fallback={null}>
					<ResourcesRailPane
						key={railPlanSessionId}
						workspaceId={workspaceId}
						sessionId={railPlanSessionId}
					/>
				</Suspense>
			) : (
				<div
					data-testid="resources-rail-empty"
					className="flex h-full items-center justify-center p-16 text-text-subtle tr-text-ui"
				>
					{t("shell.workbench.resourcesRailEmpty")}
				</div>
			),
		};
		for (const tool of Object.keys(bodies) as LayoutToolId[]) {
			bodies[tool] = (
				<ErrorBoundary
					label={t("shell.workbench.panel.tool", { tool })}
					reportId={`${tool}_tool`}
					resetKeys={[workspaceId, tool]}
				>
					{bodies[tool]}
				</ErrorBoundary>
			);
		}
		return bodies;
	}, [
		artifacts.failed,
		artifacts.reload,
		chatActions,
		isChat,
		keybindings,
		nativeShortcuts,
		railPlanSessionId,
		review.failed,
		specs.failed,
		specs.reload,
		t,
		workspaceId,
	]);
	const renderToolBody = useCallback((tool: LayoutToolId) => toolBodies[tool], [toolBodies]);

	const isDefault = workspace != null && isDefaultWorkspace(workspace);
	const isExternal = workspace != null && isExternalWorkspace(workspace);

	const startChat = useCallback(
		(groupId: string) => {
			const currentAttention = useAppStore.getState().layoutAttentionByWorkspace[workspaceId];
			if (!currentAttention) return;
			changeAttention({ ...currentAttention, lastFocusedCenterGroupId: groupId });
			void startChatInTab(workspaceId, { preferredGroupId: groupId });
		},
		[changeAttention, workspaceId],
	);

	const renderTabAdornment = useCallback(
		(tab: LayoutTab): ReactNode => {
			if (tab.kind === "chat") {
				return <ChatTabAttention workspaceId={workspaceId} sessionId={tab.sessionId} />;
			}
			if (tab.kind === "tool" && tab.tool === "artifacts" && artifactsUnseen) {
				return (
					<span
						aria-hidden="true"
						data-testid="artifacts-new-dot"
						className="m-4 block size-6 rounded-full bg-primary"
					/>
				);
			}
			if (tab.kind === "tool" && tab.tool === "review" && reviewDraftCount > 0) {
				return (
					<span
						data-testid="review-pending-badge"
						className="inline-flex min-w-16 items-center justify-center rounded-full bg-primary px-2 tr-text-label-pill text-text-on-primary"
					>
						{reviewDraftCount}
					</span>
				);
			}
			if (tab.kind !== "file" && tab.kind !== "diff") return null;
			const flag = reviewFlagForPaths(reviewFlagByPath, tabReviewPaths(tab));
			return flag ? (
				<span
					data-testid="review-tab-flag"
					data-flag={flag}
					className={
						flag === "draft"
							? "shrink-0 tr-text-eyebrow text-primary"
							: "shrink-0 tr-text-eyebrow text-text-subtle"
					}
				>
					{t("shell.workbench.reviewFlag")}
				</span>
			) : null;
		},
		[artifactsUnseen, reviewDraftCount, reviewFlagByPath, t, workspaceId],
	);

	const renderEmptyCenter = useCallback(
		(groupId: string): ReactNode => (
			<div
				data-testid="workspace-ready"
				className="flex h-full flex-col items-center justify-center gap-4 px-16 text-center"
			>
				<span className="tr-text-eyebrow text-text-muted">
					{isChat
						? t("panels.chats.title")
						: isDefault
							? t("shell.workbench.ready.defaultEyebrow")
							: isExternal
								? t("shell.workbench.ready.externalEyebrow")
								: t("shell.workbench.ready.worktreeEyebrow")}
				</span>
				{workspace && isChat ? (
					<h2 className="max-w-full truncate tr-title-entity text-text-default">{chatTitle}</h2>
				) : workspace ? (
					<>
						<h2 className="max-w-full truncate tr-title-entity text-text-default">
							{isDefault ? (contextProject?.name ?? workspaceName(t, workspace)) : workspace.name}
						</h2>
						<p className="flex max-w-full items-center gap-4 tr-text-metadata text-text-muted">
							<GitBranch className="size-14 shrink-0" />
							{isDefault || isExternal ? (
								<span className="truncate">
									{t("shell.workbench.ready.onBranch", { branch: workspace.branch })}
								</span>
							) : (
								<>
									<span className="truncate">{workspace.branch}</span>
									<span className="shrink-0 text-text-muted">
										{t("shell.workbench.ready.fromBase", { base: workspace.baseBranch })}
									</span>
								</>
							)}
						</p>
					</>
				) : null}
				<p className="mt-4 tr-text-ui text-text-muted">
					{isChat
						? t("panels.newWorkspace.descriptionChat")
						: isDefault
							? t("shell.workbench.ready.defaultDescription")
							: t("shell.workbench.ready.worktreeDescription")}
				</p>
				{startsChats ? (
					<Button
						variant="outline"
						size="m"
						iconLeft={MessageSquarePlus}
						loading={chatStarting}
						data-testid="start-chat"
						data-starting={chatStarting || undefined}
						disabled={chatStarting}
						onClick={() => startChat(groupId)}
						className="mt-4"
					>
						{chatStarting
							? t("shell.workbench.ready.startingChat")
							: t("shell.workbench.ready.newChat")}
					</Button>
				) : null}
			</div>
		),
		[
			chatStarting,
			chatTitle,
			contextProject,
			isChat,
			isDefault,
			isExternal,
			startChat,
			startsChats,
			t,
			workspace,
		],
	);

	const renderCenterActions = useCallback(
		(groupId: string): ReactNode => (
			<>
				<WorkspaceChatHistory
					key={workspaceId}
					workspaceId={workspaceId}
					targetGroupId={groupId}
					{...(canRenameChat ? { onRenameChat: requestRenameChat } : {})}
				/>
				{runsTerminals ? (
					<IconButton
						variant="ghost"
						size="m"
						icon={SquareTerminal}
						label={t("shell.workbench.newTerminal")}
						data-testid="new-terminal"
						onClick={() => useAppStore.getState().addTerminal(workspaceId, undefined, groupId)}
						className="shrink-0 self-center"
					/>
				) : null}
			</>
		),
		[canRenameChat, requestRenameChat, runsTerminals, t, workspaceId],
	);

	if (!rendered) {
		return (
			<div className="flex h-full items-center justify-center bg-container-content-bg tr-text-ui text-text-muted">
				{t("shell.workbench.restoringLayout")}
			</div>
		);
	}

	return (
		<div data-testid="workspace-workbench" data-layout-status="settled" className="contents">
			{planSessionIds.map((sessionId) => (
				<PlanSummaryAutoDraft
					key={`plan-summary-draft:${workspaceId}:${sessionId}`}
					workspaceId={workspaceId}
					sessionId={sessionId}
				/>
			))}
			<Workbench
				workspaceId={workspaceId}
				worktreePath={workspace?.worktreePath ?? ""}
				document={rendered.document}
				attention={rendered.attention}
				maxSideGroups={layoutPreferences.maxSideGroups}
				maxBottomGroups={layoutPreferences.maxBottomGroups}
				projectionEpoch={projectionEpoch}
				{...(focusRequest ? { focusRequest } : {})}
				registerTabCommands={registerTabCommands}
				chromeShortcuts={chromeShortcuts}
				leftRailItems={railItems}
				renderTabBody={renderTabBody}
				renderTabAdornment={renderTabAdornment}
				{...(fileReveal ? { fileReveal } : {})}
				renderToolBody={renderToolBody}
				renderEmptyCenter={renderEmptyCenter}
				renderCenterActions={renderCenterActions}
				onCommit={commit}
				onAttentionChange={changeAttention}
				onUserNavigation={() => useAppStore.getState().noteNavigation(workspaceId)}
				readNavigationTick={() => selectWorkspaceNavTick(useAppStore.getState(), workspaceId)}
				{...(canRenameChat ? { onRenameChat: requestRenameChat } : {})}
				chatFirstPrompts={chatFirstPrompts}
				{...(chatTabActions ? { chatActions: chatTabActions } : {})}
				onRequestClose={(tab, prepare) => {
					if (tab.kind === "terminal") {
						const close = () => {
							const state = useAppStore.getState();
							if (state.removedWorkspaceIds[workspaceId]) return;
							const latest = state.layoutDocumentsByWorkspace[workspaceId];
							const prepared = prepare(latest);
							if (!latest || prepared.document !== latest) {
								void commitWorkspaceLayout(
									workspaceId,
									prepared.document,
									latest ? { baseDocument: latest } : {},
								).catch(() => {});
							}
							const finalState = useAppStore.getState();
							const finalDocument = finalState.layoutDocumentsByWorkspace[workspaceId];
							const finalAttention = finalState.layoutAttentionByWorkspace[workspaceId];
							prepared.onAccepted(
								finalDocument && finalAttention
									? { document: finalDocument, attention: finalAttention }
									: undefined,
							);
						};
						const terminal = terminalByKey.get(tab.tabKey);
						if (terminal) terminalClose.requestClose(terminal, close);
						else close();
						return;
					}
					const prepared = prepare();
					const closedIdentity = layoutResourceIdentity(tab);
					void commitWorkspaceLayout(
						workspaceId,
						prepared.document,
						document ? { baseDocument: document } : {},
					)
						.then(() => {
							const state = useAppStore.getState();
							const current = state.layoutDocumentsByWorkspace[workspaceId];
							if (
								current &&
								collectAllGroups(current)
									.flatMap((group) => group.tabs)
									.some((candidate) => layoutResourceIdentity(candidate) === closedIdentity)
							) {
								return;
							}
							const currentAttention = state.layoutAttentionByWorkspace[workspaceId];
							prepared.onAccepted(
								current && currentAttention
									? { document: current, attention: currentAttention }
									: undefined,
							);
							releaseClosedTab(workspaceId, tab);
						})
						.catch(() => {});
				}}
				{...(startsChats ? { onNewChat: startChat } : {})}
				{...(runsTerminals
					? {
							onNewTerminal: (groupId, area, options) =>
								useAppStore
									.getState()
									.addTerminal(
										workspaceId,
										undefined,
										groupId,
										area,
										true,
										undefined,
										options?.newPaneBelow === true,
									),
						}
					: {})}
				onGestureCanceled={() => toast.info(t("shell.workbench.gestureCanceled"))}
			/>
			{terminalClose.confirmation}
		</div>
	);
}
