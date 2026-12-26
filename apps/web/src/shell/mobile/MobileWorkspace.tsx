import { RiChatNewLine, RiTerminalBoxLine } from "@remixicon/react";
import type { GitDiffScope } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { cn } from "@thinkrail/ui/utils";
import { Suspense, useCallback, useEffect, useState } from "react";
import type { OpenChanges } from "../../chat/fileTargets";
import type { SuggestionShortcut } from "../../chat/SuggestionChips";
import { useShownChat } from "../../chat/sharedChatWire";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { chatDisplayName, terminalName } from "../../lib";
import { FilesPanel } from "../../panels/FilesPanel";
import { openChatInTab, startChatInTab } from "../../panels/openChat";
import { openChangesTab, openFileAtLine, openFileInTab } from "../../panels/openTabs";
import { TerminalWorkbenchBody } from "../../panels/TerminalWorkbench";
import { useWorkspaceReview } from "../../panels/useWorkspaceReview";
import { useLoadWorkspaceTurns } from "../../panels/useWorkspaceTurns";
import {
	type ChatRequest,
	isChatWorkspace,
	selectAllows,
	selectAttentionCenterTab,
	selectChatTitle,
	selectContextProject,
	selectDiffScope,
	selectHiddenTools,
	selectKnownChatTitle,
	selectPendingChatRequest,
	selectReportedFirstPrompt,
	selectWorkspaceById,
	selectWorkspaceChatTab,
	type TerminalTab,
	useAppStore,
	workspaceName,
} from "../../store";
import { ExtensionPanelBody } from "../ExtensionPanelBody";
import { useChatActions } from "../extensionEntryPoints";
import { type LayoutCenterTab, layoutTabName } from "../layout";
import {
	ChatResourceBody,
	EditorResourceBody,
	MissingResource,
	PlanPane,
	ResourcesRailPane,
	ResourceTabResourceBody,
	RestoringChat,
	useWorkspaceResources,
} from "../workspaceResources";
import { MobileChats, MobileNewChat } from "./MobileChats";
import { MobileEmpty, MobileScreenFrame } from "./MobileScreen";
import {
	type MobileChatTab,
	type MobileTab,
	type MobileTool,
	type MobileToolState,
	mobileBack,
	mobileChatTab,
	mobileShownSession,
	mobileStack,
	mobileToolOver,
} from "./screens";
import { runMobileBack } from "./transitions";
import { KEYBOARD_UP_HIDDEN } from "./viewport";

const NO_SHORTCUTS: readonly SuggestionShortcut[] = [];
const NO_KEYS: readonly string[] = [];
const IGNORE_FOCUS = () => {};

const TOOL_LABEL = {
	chats: "shell.mobile.chip.chats",
	files: "shell.mobile.chip.files",
	terminal: "shell.mobile.chip.terminal",
	plan: "shell.mobile.chip.plan",
	resources: "shell.mobile.chip.resources",
} as const satisfies Record<MobileTool, MessageKey>;

function useLocation(workspaceId: string): string {
	const t = useT();
	const workspace = useAppStore((state) => selectWorkspaceById(state, workspaceId));
	const project = useAppStore(selectContextProject);
	if (!workspace) return "";
	if (isChatWorkspace(workspace)) return t("panels.chats.title");
	return t("shell.mobile.location", {
		project: project?.name ?? "",
		workspace: workspaceName(t, workspace),
	});
}

/** The active workspace as stacked screens: its chat, an open tool over it, a selected resource on top. */
export function MobileWorkspace({
	workspaceId,
	tab,
	tool: openTool,
	onTool,
}: {
	workspaceId: string;
	tab: MobileTab;
	tool: MobileToolState | null;
	onTool: (tool: MobileToolState | null) => void;
}) {
	const { terminals } = useWorkspaceResources(workspaceId, IGNORE_FOCUS);
	const repositoryId = useRepository(workspaceId) ? workspaceId : null;
	useWorkspaceReview(repositoryId);
	useLoadWorkspaceTurns(repositoryId);
	const document = useAppStore((state) => state.layoutDocumentsByWorkspace[workspaceId]);
	const centerTab = useAppStore((state) => selectAttentionCenterTab(state, workspaceId));
	const preferredSessionId = useAppStore(
		(state) => selectWorkspaceChatTab(state, workspaceId)?.sessionId ?? null,
	);
	const underTool = openTool?.workspaceId === workspaceId ? openTool.sessionId : null;
	const chat = mobileChatTab(document, centerTab, underTool ?? preferredSessionId);
	const request = useAppStore(selectPendingChatRequest);
	const requested = request !== null;
	const sessionId = request ? request.sessionId : (chat?.sessionId ?? null);
	const tool = mobileToolOver(openTool, workspaceId, sessionId, requested, document);
	useEffect(() => {
		onTool(mobileToolOver(openTool, workspaceId, sessionId, requested, document));
	}, [document, onTool, openTool, requested, sessionId, workspaceId]);
	const stack = mobileStack({ tab, creationId: null, workspaceId, chat, request, centerTab, tool });
	const top = stack.at(-1);
	useShownChat(mobileShownSession(stack));
	const back = () => runMobileBack(mobileBack(stack), () => onTool(null));
	if (top?.kind === "resource") {
		return (
			<MobileResourceScreen
				workspaceId={workspaceId}
				tab={top.tab}
				terminals={terminals}
				onBack={back}
			/>
		);
	}
	if (top?.kind === "tool") {
		return (
			<MobileToolScreen
				workspaceId={workspaceId}
				tool={top.tool}
				sessionId={sessionId}
				requested={requested}
				terminals={terminals}
				onBack={back}
				onClose={() => onTool(null)}
			/>
		);
	}
	return (
		<MobileChatScreen
			workspaceId={workspaceId}
			chat={request ? null : chat}
			request={request}
			onBack={back}
			onTool={(next) => onTool({ workspaceId, tool: next, sessionId, overRequest: requested })}
		/>
	);
}

function openChangesScreen(
	workspaceId: string,
	scope: GitDiffScope | null,
	path: string | null,
): void {
	void openChangesTab(
		workspaceId,
		scope ?? selectDiffScope(useAppStore.getState(), workspaceId),
		{ revealPath: path },
		"keep",
	);
}

function useRepository(workspaceId: string): boolean {
	return useAppStore((state) => {
		const workspace = selectWorkspaceById(state, workspaceId);
		return workspace !== null && !isChatWorkspace(workspace);
	});
}

function MobileChips({
	workspaceId,
	onTool,
}: {
	workspaceId: string;
	onTool: (tool: MobileTool) => void;
}) {
	const t = useT();
	const repository = useRepository(workspaceId);
	const runsTerminals = useAppStore((state) =>
		selectAllows(state, "terminal.attach", { workspaceId }),
	);
	const readsWorkspace = useAppStore(
		(state) => !selectHiddenTools(state, workspaceId).includes("files"),
	);
	const tools = (["files", "terminal", "plan", "resources"] as const).filter(
		(tool) => (tool !== "files" || readsWorkspace) && (tool !== "terminal" || runsTerminals),
	);
	return (
		<Toolbar
			aria-label={t("shell.mobile.chips")}
			data-testid="mobile-chips"
			className={cn(
				"flex shrink-0 gap-8 overflow-x-auto border-b border-border-default bg-container-header-bg px-8 py-8",
				KEYBOARD_UP_HIDDEN,
			)}
		>
			{repository ? (
				<>
					<Button
						variant="outline"
						size="l"
						data-testid="mobile-chip-chats"
						onClick={() => onTool("chats")}
					>
						{t(TOOL_LABEL.chats)}
					</Button>
					{readsWorkspace ? (
						<Button
							variant="outline"
							size="l"
							data-testid="mobile-chip-changes"
							onClick={() => openChangesScreen(workspaceId, null, null)}
						>
							{t("shell.mobile.chip.changes")}
						</Button>
					) : null}
				</>
			) : null}
			{tools.map((tool) => (
				<Button
					key={tool}
					variant="outline"
					size="l"
					data-testid={`mobile-chip-${tool}`}
					onClick={() => onTool(tool)}
				>
					{t(TOOL_LABEL[tool])}
				</Button>
			))}
		</Toolbar>
	);
}

function MobileChatScreen({
	workspaceId,
	chat,
	request,
	onBack,
	onTool,
}: {
	workspaceId: string;
	chat: MobileChatTab | null;
	request: ChatRequest | null;
	onBack: () => void;
	onTool: (tool: MobileTool) => void;
}) {
	const t = useT();
	const location = useLocation(workspaceId);
	const requestedId = request?.sessionId ?? null;
	const title = useAppStore((state) => {
		if (requestedId) {
			return chatDisplayName(
				t,
				selectKnownChatTitle(state, workspaceId, requestedId),
				selectReportedFirstPrompt(state, workspaceId, requestedId),
			);
		}
		if (chat) return selectChatTitle(t, state, workspaceId, chat.sessionId);
		const workspace = selectWorkspaceById(state, workspaceId);
		return workspace ? workspaceName(t, workspace) : "";
	});
	const deleted = useAppStore(
		(state) =>
			requestedId !== null && state.deletedSessionsByWorkspace[workspaceId]?.[requestedId] === true,
	);
	const chatStarting = useAppStore((state) => (state.chatStartsByWorkspace[workspaceId] ?? 0) > 0);
	const startsChats = useAppStore((state) =>
		selectAllows(state, "session.create", { workspaceId }),
	);
	const repository = useRepository(workspaceId);
	const chatActions = useChatActions();
	const openFile = useCallback(
		(path: string, line?: number) => {
			if (line === undefined) void openFileInTab(workspaceId, path, "preview");
			else void openFileAtLine(workspaceId, path, { line }, "preview");
		},
		[workspaceId],
	);
	const openChanges = useCallback<OpenChanges>(
		(scope, path) => {
			if (repository) openChangesScreen(workspaceId, scope, path);
			else if (path !== null) openFile(path);
		},
		[openFile, repository, workspaceId],
	);
	return (
		<MobileScreenFrame
			screen="chat"
			title={title}
			subtitle={location}
			onBack={onBack}
			action={
				(chat || requestedId) && repository ? <MobileNewChat workspaceId={workspaceId} /> : null
			}
			below={<MobileChips workspaceId={workspaceId} onTool={onTool} />}
		>
			{deleted ? (
				<MobileEmpty text={t("shell.mobile.chatDeleted")} />
			) : request && requestedId ? (
				<RestoringChat
					key={request.navTick}
					failed={request.failed}
					onRetry={() => void openChatInTab(workspaceId, requestedId)}
				/>
			) : chat ? (
				<ChatResourceBody
					key={chat.sessionId}
					workspaceId={workspaceId}
					tab={chat}
					onOpenFile={openFile}
					landingChord=""
					suggestionShortcuts={NO_SHORTCUTS}
					composerKeys={NO_KEYS}
					chatActions={chatActions}
					onOpenResources={() => onTool("resources")}
					onOpenChanges={openChanges}
				/>
			) : (
				<MobileEmpty
					text={
						request
							? request.failed
								? t("panels.openChat.sessionCreateFailed")
								: t("shell.workbench.ready.startingChat")
							: t("shell.mobile.noChat")
					}
				>
					{startsChats ? (
						<Button
							variant="outline"
							size="l"
							iconLeft={RiChatNewLine}
							loading={chatStarting}
							disabled={chatStarting}
							data-testid="mobile-start-chat"
							onClick={() => void startChatInTab(workspaceId)}
						>
							{chatStarting
								? t("shell.workbench.ready.startingChat")
								: t("shell.workbench.ready.newChat")}
						</Button>
					) : null}
				</MobileEmpty>
			)}
		</MobileScreenFrame>
	);
}

function MobileToolScreen({
	workspaceId,
	tool,
	sessionId,
	requested,
	terminals,
	onBack,
	onClose,
}: {
	workspaceId: string;
	tool: MobileTool;
	sessionId: string | null;
	/** The chat under the tool is only asked for: nothing of it shows yet. */
	requested: boolean;
	terminals: readonly TerminalTab[];
	onBack: () => void;
	onClose: () => void;
}) {
	const t = useT();
	const location = useLocation(workspaceId);
	return (
		<MobileScreenFrame
			screen="tool"
			title={t(TOOL_LABEL[tool])}
			subtitle={location}
			onBack={onBack}
			action={
				tool === "chats" ? <MobileNewChat workspaceId={workspaceId} onStart={onClose} /> : null
			}
		>
			<ErrorBoundary
				label={t("shell.workbench.panel.tool", { tool })}
				reportId={`mobile_${tool}_tool`}
				resetKeys={[workspaceId, tool]}
			>
				{tool === "chats" ? (
					<MobileChats workspaceId={workspaceId} currentSessionId={sessionId} onClose={onClose} />
				) : tool === "files" ? (
					<FilesPanel key={workspaceId} workspaceId={workspaceId} />
				) : tool === "terminal" ? (
					<MobileTerminal key={workspaceId} workspaceId={workspaceId} terminals={terminals} />
				) : requested ? (
					<MissingResource kind={tool === "plan" ? "plan" : "resource"} />
				) : tool === "resources" ? (
					sessionId ? (
						<Suspense fallback={null}>
							<ResourcesRailPane key={sessionId} workspaceId={workspaceId} sessionId={sessionId} />
						</Suspense>
					) : (
						<MobileEmpty text={t("shell.workbench.resourcesRailEmpty")} />
					)
				) : sessionId ? (
					<Suspense fallback={<MissingResource kind="plan" />}>
						<MobilePlan workspaceId={workspaceId} sessionId={sessionId} />
					</Suspense>
				) : (
					<MobileEmpty text={t("shell.workbench.planRailEmpty")} />
				)}
			</ErrorBoundary>
		</MobileScreenFrame>
	);
}

function MobilePlan({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
	const openChanges = useCallback<OpenChanges>(
		(scope, path) => openChangesScreen(workspaceId, scope, path),
		[workspaceId],
	);
	return (
		<PlanPane
			workspaceId={workspaceId}
			sessionId={sessionId}
			landingChord=""
			onOpenChanges={openChanges}
		/>
	);
}

function MobileTerminal({
	workspaceId,
	terminals,
}: {
	workspaceId: string;
	terminals: readonly TerminalTab[];
}) {
	const t = useT();
	const active = useAppStore((state) => state.activeTerminalByWorkspace[workspaceId] ?? null);
	const [picked, setPicked] = useState<string | null>(null);
	const shown =
		terminals.find((terminal) => terminal.tabKey === picked) ??
		terminals.find((terminal) => terminal.tabKey === active) ??
		terminals[0];
	const add = () =>
		useAppStore.getState().addTerminal(workspaceId, undefined, undefined, undefined, false);
	if (!shown) {
		return (
			<MobileEmpty text={t("shell.mobile.terminal.empty")}>
				<Button
					variant="outline"
					size="l"
					iconLeft={RiTerminalBoxLine}
					data-testid="mobile-terminal-new"
					onClick={add}
				>
					{t("shell.mobile.terminal.new")}
				</Button>
			</MobileEmpty>
		);
	}
	return (
		<>
			{terminals.length > 1 ? (
				<div className="flex shrink-0 gap-4 overflow-x-auto border-b border-border-default px-8 py-4">
					{terminals.map((terminal) => (
						<Button
							key={terminal.tabKey}
							variant="ghost"
							size="m"
							selected={terminal.tabKey === shown.tabKey}
							onClick={() => setPicked(terminal.tabKey)}
						>
							{terminalName(t, terminal.title)}
						</Button>
					))}
				</div>
			) : null}
			<div className="min-h-0 flex-1">
				<TerminalWorkbenchBody key={shown.tabKey} tab={shown} onAdd={add} />
			</div>
		</>
	);
}

function MobileResourceScreen({
	workspaceId,
	tab,
	terminals,
	onBack,
}: {
	workspaceId: string;
	tab: LayoutCenterTab;
	terminals: readonly TerminalTab[];
	onBack: () => void;
}) {
	const t = useT();
	const location = useLocation(workspaceId);
	return (
		<MobileScreenFrame
			screen="resource"
			title={layoutTabName(t, tab)}
			subtitle={location}
			onBack={onBack}
		>
			<MobileResourceBody workspaceId={workspaceId} tab={tab} terminals={terminals} />
		</MobileScreenFrame>
	);
}

function MobileResourceBody({
	workspaceId,
	tab,
	terminals,
}: {
	workspaceId: string;
	tab: LayoutCenterTab;
	terminals: readonly TerminalTab[];
}) {
	const t = useT();
	switch (tab.kind) {
		case "file":
		case "diff":
		case "changes":
			return <EditorResourceBody workspaceId={workspaceId} tab={tab} />;
		case "extension":
			return <ExtensionPanelBody workspaceId={workspaceId} tab={tab} />;
		case "resource":
			return <ResourceTabResourceBody workspaceId={workspaceId} tab={tab} />;
		case "document":
			return (
				<ErrorBoundary
					label={t("shell.workbench.panel.plan")}
					reportId="plan"
					resetKeys={[workspaceId, tab.id]}
				>
					<Suspense fallback={<MissingResource kind="plan" />}>
						<MobilePlan workspaceId={workspaceId} sessionId={tab.sourceId} />
					</Suspense>
				</ErrorBoundary>
			);
		case "terminal": {
			const terminal = terminals.find((candidate) => candidate.tabKey === tab.tabKey);
			const add = () =>
				useAppStore.getState().addTerminal(workspaceId, undefined, undefined, undefined, false);
			return terminal ? (
				<TerminalWorkbenchBody tab={terminal} onAdd={add} />
			) : (
				<MissingResource kind="terminal" />
			);
		}
		case "chat":
			return null;
	}
}
