import type {
	AccessPrincipalSummary,
	AccessState,
	AccessViewToken,
	AppConfig,
	AppSurvey,
	ChatContinuation,
	ComposerGrowthLimit,
	ExtensionCatalogEntry,
	ExtUiRequest,
	FontChoice,
	GitDiffScope,
	HostPlatform,
	HostUpdateNotice,
	LayoutPreset,
	LocalLocalesSnapshot,
	LoginFrame,
	LoginPush,
	McpListResult,
	McpStatusSnapshot,
	PiEvent,
	PresenceChanged,
	PresenceViewer,
	Project,
	ProviderStatusReport,
	ProviderWarning,
	RefreshedModels,
	ResourceKind,
	ResourceMeta,
	ResourceRecord,
	ReviewChangedPayload,
	ReviewSnapshot,
	ServerWelcomeAccess,
	SessionEventPayload,
	SessionQueueState,
	SessionResources,
	SessionState,
	SessionStateRecord,
	SessionStats,
	SessionSummary,
	SlashCommandInfo,
	SpecGraphNode,
	SpeechStatus,
	SystemThemePair,
	TerminalTabInfo,
	TerminalWindowsShell,
	ThemeId,
	ThemeMode,
	ThinkingLevel,
	TurnChangeSet,
	UserFontsSnapshot,
	UserThemesSnapshot,
	WireModel,
	Workspace,
	WorkspaceArtifactsSnapshot,
	WorkspaceCreation,
	WorkspaceCreationRemoved,
	WorkspaceFsChangedPayload,
	WorkspaceKickoff,
} from "@thinkrail/contracts";
import {
	canMarkCompletionUnread,
	compareProjectRank,
	customMessageText,
	DEFAULT_CONFIG,
	type ExtensionSettingValues,
	isBackgroundCommandCompletionMessage,
	isChatHandoffMessage,
	isContinueInWorkspaceRequestMessage,
	isControlMessage,
	isLineWidth,
	isLocalePreference,
	isProjectsFolder,
	isPullRequestFilter,
	isQuestionPanelHeight,
	isReviewAutoFixRounds,
	isSettledRemovalDays,
	isSettleIdleDays,
	isSubagentCompletionMessage,
	isSubagentMaxConcurrent,
	isTerminalWindowsShell,
	isTodoReviewFixMessage,
	isWorktreeDirectory,
	type KeybindingOverrides,
	normalizeFontSettings,
	normalizeThemePreference,
	type PullRequestFilter,
	readToolResponseMessage,
	sameModel,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { create } from "zustand";
import type { LoginState } from "../auth";
import { assistantFailure } from "../chat/assistantFailure";
import type { ChatMessageOrder } from "../chat/chatPreferences";
import type { HydratedRuntime } from "../chat/hydrate";
import { insertRoundCloser, settledRunSlice } from "../chat/roundCloser";
import type {
	ChatAttachment,
	ChatTurn,
	CompactionState,
	ExtUiDialogRequest,
	ToolResultState,
} from "../chat/types";
import {
	ancestorPaths,
	defaultTerminalIndex,
	defaultTerminalTitle,
	isPreviewCompatibleTabKind,
	type LayoutAttention,
	layoutResourceIdentity,
	matchesSkillInvocationCommand,
	nullProto,
	parseSkillInvocation,
	type ReturnedText,
	randomId,
	randomUuid,
	readLayoutNavigationClock,
	shallowEqualArrays,
	stillReturned,
	tupleKey,
	userText,
	withRestoredDraft,
	withReturnedText,
} from "../lib";
import type {
	LayoutAuxiliaryRegion,
	LayoutCenterTab,
	LayoutToolId,
	WorkbenchFrame,
	WorkspaceLayoutDocument,
	WorkspaceViewState,
} from "../shell/layout";
import type { ConnectionStatus } from "../transport";
import {
	appendOlderResources,
	type ChatResourceRead,
	type ChatResourceScope,
	type ChatResourceSnapshots,
	carryOlderResources,
	staleChatResources,
} from "./chatResources";
import {
	EMPTY_MCP_PROJECTION,
	foldMcpList,
	foldMcpSnapshot,
	type McpRead,
	type McpWorkspaceProjection,
	withoutMcpSession,
} from "./mcp";
import {
	newPromptImagesState,
	type PromptImagesState,
	withRestoredImages,
} from "./promptImageState";
import {
	artifactsWatermark,
	type HistoryTarget,
	isChatResourceConnectionCurrent,
	isChatResourceReadCurrent,
	isChatResourceScopeAlive,
	isConnectedGeneration,
	type ModelRef,
	SETTLED_SHELF_PAGE,
	selectActiveWorkspaceProjectId,
	selectAttentionCenterTab,
	selectChatAttended,
	selectChatFirstPrompt,
	selectFilesTreeView,
	selectLayoutIdentityPlacement,
	selectLayoutResourcePlacement,
	selectRepoProjects,
	selectSupportsMcp,
	selectWorkspaceById,
	selectWorkspaceNavTick,
	selectWorkspaceSessionIds,
	selectWorkspaceSettledReason,
	selectWorkspaceTick,
	supportsChatResources,
	supportsWorkspaceSettlePastAttention,
	supportsWorkspaceSettling,
} from "./selectors";

export interface DesktopHosts {
	/** The shell shows its Hosts column beside this page. */
	readonly column: boolean;
	readonly addServer: (() => void) | null;
}

export type ExtensionCatalogRead = ExtensionCatalogEntry[] | "loading" | "failed";

export interface FileTab {
	kind: "file";
	id: string;
	workspaceId: string;
	name: string;
	path: string;
	content: string;
	meta?: ResourceMeta;
	rendererId?: string;
	viewState?: unknown;
	loadedTick?: number;
	reveal?: FileReveal;
}
export interface FileReveal {
	line: number;
	column?: number;
	length?: number;
	tick: number;
}
export interface FileClipboard {
	workspaceId: string;
	path: string;
	cut?: true;
}

export type ArtifactsView = "outputs" | "smart" | "list" | "tree";

export type PanelSectionId = "chats" | "projects";

export interface ArtifactsPreferences {
	seen: Record<string, number>;
	showIgnored: boolean;
	view: ArtifactsView | null;
	treeExpanded: Record<string, readonly string[]>;
}
export interface ChatTab {
	kind: "chat";
	id: string;
	workspaceId: string;
	name: string;
	sessionId: string;
}
export interface DocTab {
	kind: "doc";
	id: string;
	workspaceId: string;
	name: string;
	content: string;
	docPath: string;
	sourceId: string;
}
export type DiffTabView = "split" | "inline";
interface DiffTabBase {
	kind: "diff";
	id: string;
	workspaceId: string;
	name: string;
	path: string;
	rendererId?: string;
	viewState?: unknown;
	view?: DiffTabView;
	loadedTick?: number;
}
export interface GitDiffTab extends DiffTabBase {
	before?: undefined;
	scope: GitDiffScope;
	loadedTarget: string;
	original: string;
	modified: string;
	meta?: { original: ResourceMeta; modified: ResourceMeta };
	originalOid?: string | null;
	ignoreWhitespace?: boolean;
}
export interface FileComparisonTab extends DiffTabBase {
	before: string;
}
export type DiffTab = GitDiffTab | FileComparisonTab;

export function isFileComparison<T extends { kind: string; before?: string | undefined }>(
	tab: T,
): tab is T & { kind: "diff"; before: string } {
	return tab.kind === "diff" && tab.before !== undefined;
}
export type ChangesLayout = "stacked" | "single";
export type MarkdownOutlineSide = "left" | "right";
export type ResourcesCardEdge = "header" | "bottom";
export const DENSITY_STOPS = [-2, -1, 0, 1, 2] as const;
export type Density = (typeof DENSITY_STOPS)[number];
export function isDensity(value: unknown): value is Density {
	return DENSITY_STOPS.some((stop) => stop === value);
}
type FilesMode = "all" | "changed";
export type FilesScrollView = "all" | "changedList" | "changedTree";
export interface FilesTreeView {
	expanded: readonly string[];
	changedCollapsed: readonly string[];
	scroll: Partial<Record<FilesScrollView, { top: number; scope: string }>>;
	seenActivePath: string | null;
}
const TURNS_PER_WORKSPACE = 30;
export interface ChangesTabReveal {
	path: string;
	tick: number;
	commentId?: string;
}
export interface ChangesTabSection {
	rendererId?: string;
	viewState?: unknown;
	reviewDrafts?: Readonly<Record<string, unknown>>;
}
export interface ChangesTab {
	kind: "changes";
	id: string;
	workspaceId: string;
	name: string;
	scope: GitDiffScope;
	view?: DiffTabView;
	ignoreWhitespace?: boolean;
	viewed: string[];
	activePath: string | null;
	collapsed: Record<string, boolean>;
	reveal: ChangesTabReveal | null;
	sections: Record<string, ChangesTabSection>;
	kept: Record<string, string[]>;
}
export interface PlanTab {
	kind: "plan";
	id: string;
	workspaceId: string;
	name: string;
	sessionId: string;
}
export interface ExtensionTab {
	kind: "extension";
	id: string;
	workspaceId: string;
	name: string;
	extension: string;
	panel: string;
	titleKey: string;
	params: Readonly<Record<string, string>>;
}
export interface ResourceTab {
	kind: "resource";
	id: string;
	workspaceId: string;
	name: string;
	sessionId: string;
	resource: "command" | "subagent" | "mcp";
	resourceId: string;
}
export type EditorTab =
	| FileTab
	| ChatTab
	| DocTab
	| DiffTab
	| ChangesTab
	| PlanTab
	| ExtensionTab
	| ResourceTab;

export function chatTabId(workspaceId: string, sessionId: string): string {
	return tupleKey("chat", workspaceId, sessionId);
}

export function createChangesTab(
	workspaceId: string,
	id: string,
	name: string,
	scope: GitDiffScope,
): ChangesTab {
	return {
		kind: "changes",
		id,
		workspaceId,
		name,
		scope,
		viewed: [],
		activePath: null,
		collapsed: {},
		reveal: null,
		sections: {},
		kept: {},
	};
}

function editorResourceIdentity(tab: EditorTab): string {
	if (tab.kind === "doc") {
		return tupleKey("layout-resource", "document", "todo-plan", tab.sourceId);
	}
	if (tab.kind === "plan") {
		return tupleKey("layout-resource", "document", "todo-plan", tab.sessionId);
	}
	return layoutResourceIdentity(tab);
}

export function resourceTabId(
	workspaceId: string,
	sessionId: string,
	resource: ResourceTab["resource"],
	resourceId: string,
): string {
	return tupleKey("resource", workspaceId, sessionId, resource, resourceId);
}

export function planSummarySessionIds(tabs: readonly EditorTab[]): string[] {
	const seen = new Set<string>();
	for (const tab of tabs) {
		const sessionId = tab.kind === "resource" ? null : editorSessionId(tab);
		if (sessionId) seen.add(sessionId);
	}
	return [...seen];
}

export function editorSessionId(tab: EditorTab): string | null {
	if (tab.kind === "chat" || tab.kind === "plan" || tab.kind === "resource") return tab.sessionId;
	return tab.kind === "doc" ? tab.sourceId : null;
}

function availableEditorTabId(tabs: readonly EditorTab[], tab: EditorTab): string {
	const identity = editorResourceIdentity(tab);
	const existing = tabs.find((candidate) => editorResourceIdentity(candidate) === identity);
	if (existing) return existing.id;
	if (!tabs.some((candidate) => candidate.id === tab.id)) return tab.id;
	let fallback = randomId("editor-cache");
	while (tabs.some((candidate) => candidate.id === fallback)) fallback = randomId("editor-cache");
	return fallback;
}

export type TabIntent = "preview" | "keep";

export interface LocalLayoutPreferences {
	defaultPresetId: string;
	maxSideGroups: number;
	maxBottomGroups: number;
}

export const DEFAULT_LOCAL_LAYOUT_PREFERENCES: LocalLayoutPreferences = {
	defaultPresetId: "balanced",
	maxSideGroups: 6,
	maxBottomGroups: 3,
};

export interface LocalLayoutStatePayload {
	frame: WorkbenchFrame;
	viewsByWorkspace: Record<string, WorkspaceViewState>;
	documentsByWorkspace: Record<string, WorkspaceLayoutDocument>;
	attentionByWorkspace: Record<string, LayoutAttention>;
	preferences: LocalLayoutPreferences;
	panelsToRestore?: readonly LayoutAuxiliaryRegion[];
	/** Extension tabs' saved views by workspace and tab identity, restored with the layout. */
	panelViewsByWorkspace?: Record<string, Record<string, unknown>>;
}

export interface CenterNavigationStamp {
	groupId: string;
	clock: number;
}

export interface RouteChatTarget {
	workspaceId: string;
	sessionId: string;
	navTick: number;
	navigation: CenterNavigationStamp | null;
	validated: boolean;
}

/** The chat a person asked for, by a route, a pick or New chat, until it is on screen. */
export interface ChatRequest {
	workspaceId: string;
	/** Null while a new chat is being created. */
	sessionId: string | null;
	navTick: number;
	navigation: CenterNavigationStamp | null;
	/** Its last load failed, or the host has no such chat there. */
	failed: boolean;
}

export interface ComposerFocusRequest {
	workspaceId: string;
	sessionId: string | null;
	navTick: number;
	dismissHistory?: true;
}

export type TabOpenFocus = "content" | "none";

export interface LayoutOpenOptions {
	targetGroupId?: string;
	activate?: boolean;
	navigation?: CenterNavigationStamp | null;
	countNavigation?: boolean;
	claimPreview?: boolean;
	focus?: TabOpenFocus;
}

export type LayoutIntent =
	| {
			id: string;
			kind: "open";
			workspaceId: string;
			tab: EditorTab;
			intent: TabIntent;
			targetGroupId?: string;
			activate?: boolean;
			claimPreview?: boolean;
			navigation?: CenterNavigationStamp | null;
			countNavigation?: boolean;
			focus?: TabOpenFocus;
	  }
	| { id: string; kind: "close"; workspaceId: string; tabId: string }
	| {
			id: string;
			kind: "select";
			workspaceId: string;
			tabId: string;
			resource?: EditorTab;
			keep?: boolean;
			focus?: boolean;
			historyRequestId?: string;
			navigation?: CenterNavigationStamp | null;
			countNavigation?: boolean;
	  }
	| { id: string; kind: "reveal-tool"; workspaceId: string; tool: LayoutToolId; focus?: false }
	| { id: string; kind: "remove-session"; workspaceId: string; sessionId: string }
	| {
			id: string;
			kind: "place-terminal";
			workspaceId: string;
			tabKey: string;
			title: string;
			targetGroupId?: string;
			targetArea?: "center" | LayoutAuxiliaryRegion;
			newPaneBelow?: true;
			reveal?: false;
			navigation?: CenterNavigationStamp | null;
			countNavigation?: boolean;
	  }
	| { id: string; kind: "close-terminal"; workspaceId: string; tabKey: string }
	| { id: string; kind: "select-terminal"; workspaceId: string; tabKey: string }
	| { id: string; kind: "toggle-side"; workspaceId: string; side: "left" | "right" }
	| { id: string; kind: "toggle-bottom"; workspaceId: string }
	| { id: string; kind: "toggle-all-panels"; workspaceId: string }
	| { id: string; kind: "hide-all-panels"; workspaceId: string };
export type RevealOptions = { focus: false };
export type LayoutIntentInput = LayoutIntent extends infer Intent
	? Intent extends { id: string }
		? Omit<Intent, "id">
		: never
	: never;

export const SettingsSection = {
	Providers: "providers",
	Models: "models",
	Mcp: "mcp",
	Github: "github",
	Appearance: "appearance",
	Language: "language",
	LineWidth: "line-width",
	Chat: "chat",
	Layout: "layout",
	Keyboard: "keyboard",
	Updates: "updates",
	Terminal: "terminal",
	Workspaces: "workspaces",
	Templates: "templates",
	Review: "review",
	Notifications: "notifications",
	Privacy: "privacy",
	Feedback: "feedback",
	Extensions: "extensions",
	Skills: "skills",
	Environment: "environment",
	Voice: "voice",
	Artifacts: "artifacts",
	Subagents: "subagents",
	Text: "text",
	People: "people",
} as const;
export type SettingsSection = (typeof SettingsSection)[keyof typeof SettingsSection];

export const RETIRED_SETTINGS_SECTIONS: Readonly<
	Partial<Record<SettingsSection, SettingsSection>>
> = {
	[SettingsSection.Artifacts]: SettingsSection.Layout,
	[SettingsSection.LineWidth]: SettingsSection.Text,
	[SettingsSection.Review]: SettingsSection.Models,
};

export const CLIENT_PREFERENCE_DEFAULTS = {
	density: 0,
	doubleShiftSearch: true,
	markdownOutlineSide: "right",
	terminalCopyOnSelect: false,
	composerCollapse: true,
	resourcesCardPinned: false,
	resourcesCardEdge: "header",
} as const satisfies {
	density: Density;
	doubleShiftSearch: boolean;
	markdownOutlineSide: MarkdownOutlineSide;
	terminalCopyOnSelect: boolean;
	composerCollapse: boolean;
	resourcesCardPinned: boolean;
	resourcesCardEdge: ResourcesCardEdge;
};

export interface CreationChatHandoff {
	workspaceId: string;
	sessionId?: string;
	kickoffError?: string;
	sentPrompt?: { text: string; attachments: ChatAttachment[] };
}

export interface WorkspaceRetryDraft {
	projectId: string;
	baseRef: string;
	kickoff?: WorkspaceKickoff;
}

export interface Toast {
	id: string;
	variant: "error" | "success" | "info" | "warning";
	message: string;
	title?: string;
	durationMs?: number;
	action?: { label: string; onClick: () => void };
	slot?: string;
}

const MAX_TOASTS = 5;

export interface TerminalTab {
	tabKey: string;
	workspaceId: string;
	title: string;
	initialCommand?: string;
	reservationPending?: true;
}

export interface ClosedChat {
	sessionId: string;
	title: string;
	firstPrompt?: string;
	closedAt: number;
}

export interface ChatLocationRequest {
	workspaceId: string;
	projectId: string;
	sessionId: string;
	messageIndex: number;
	anchorText: string;
	/** Reveal this tool call's row; the message is the fallback when the chat does not show it. */
	toolCallId?: string;
	/** The message is the nearest shown ancestor of the requested entry; the chat says so. */
	approximate?: boolean;
	navigation?: CenterNavigationStamp | null;
}

export interface PendingMarkUnread {
	candidates: Record<string, string>;
	attendedSessionId: string | null;
}

export interface MarkedUnread {
	workspaceId: string;
	completionId: string;
	held: boolean;
}

export interface ChatReadingAnchor {
	rowId: string;
	offset: number;
}

export interface ComposerEdit {
	id: string;
	kind: "replace" | "paste";
	text: string;
}

export interface SettledRun {
	turns: ChatTurn[];
	end: number;
	from: number;
	startedAt: number | null;
	settledAt: number;
}

export interface SessionRuntime {
	turns: ChatTurn[];
	turnIdByMessageIndex?: (string | null)[];
	toolResults: Record<string, ToolResultState>;
	toolResponses: Record<string, unknown>;
	currentAssistantId: string | null;
	attemptAssistantId: string | null;
	isStreaming: boolean;
	runStartedAt: number | null;
	idleTurnCount: number | null;
	settlementTick: number;
	settledRun?: SettledRun | null;
	statsRefreshTick: number;
	queue: SessionQueueState;
	model: WireModel | null;
	thinkingLevel: ThinkingLevel;
	eventRevision: number;
	syncedConnectionGeneration: number;
	runningSnapshotGeneration: number;
	/** A read begun before this event revision may no longer install. */
	snapshotFloor: number;
	stats: SessionStats | null;
	commands: SlashCommandInfo[];
	draft: string;
	composerEdit: ComposerEdit | null;
	promptImages: PromptImagesState;
	/** Why the draft holds a message that was sent and came back. A new one each time. */
	sendNotice: SendNotice | null;
	/** The messages back in the draft, in its order; one no longer found there is dropped with the next return. */
	returnedTexts: readonly ReturnedText[];
	readingAnchor: ChatReadingAnchor | null;
	composerFocusWonOver: string | null;
	pendingExtUi: ExtUiDialogRequest | null;
	extUiQueue: ExtUiDialogRequest[];
	extUiStatus: Record<string, string>;
	extUiWidget: Record<string, string[]>;
	notice: ProviderWarning | null;
	hostState: SessionState | null;
}

/** Why a sent message is back in the composer: `unconfirmed` and `unanswered` may have run, the others did not. */
export type SendNotice =
	| { kind: "unconfirmed" | "unanswered" | "unreachable" }
	| { kind: "refused"; reason: string };

export const mayHaveRun = (notice: SendNotice | null): boolean =>
	notice?.kind === "unconfirmed" || notice?.kind === "unanswered";

/** A new object each time, so dismissing the earlier notice does not clear this one. */
const strongerNotice = (current: SendNotice | null, next: SendNotice): SendNotice => ({
	...(current && mayHaveRun(current) && !mayHaveRun(next) ? current : next),
});

function withReturnedMessage(
	{ draft, returnedTexts }: SessionRuntime,
	text: string,
	sentAt: number | undefined,
): Pick<SessionRuntime, "draft" | "returnedTexts"> {
	if (!text.trim()) return { draft, returnedTexts };
	if (sentAt === undefined) return { draft: withRestoredDraft(text, draft), returnedTexts };
	const placed = withReturnedText(draft, returnedTexts, { text, sentAt });
	return { draft: placed.draft, returnedTexts: placed.returned };
}

const EMPTY_QUEUE: SessionQueueState = { steering: [], followUp: [] };

function newRuntime(
	model: WireModel | null,
	thinkingLevel: ThinkingLevel,
	syncedConnectionGeneration = 0,
): SessionRuntime {
	return {
		turns: [],
		toolResults: {},
		toolResponses: {},
		currentAssistantId: null,
		attemptAssistantId: null,
		isStreaming: false,
		runStartedAt: null,
		idleTurnCount: null,
		settlementTick: 0,
		statsRefreshTick: 0,
		queue: EMPTY_QUEUE,
		model,
		thinkingLevel,
		eventRevision: 0,
		syncedConnectionGeneration,
		runningSnapshotGeneration: 0,
		snapshotFloor: 0,
		stats: null,
		commands: [],
		draft: "",
		composerEdit: null,
		promptImages: newPromptImagesState(),
		sendNotice: null,
		returnedTexts: [],
		readingAnchor: null,
		composerFocusWonOver: null,
		pendingExtUi: null,
		extUiQueue: [],
		extUiStatus: {},
		extUiWidget: {},
		notice: null,
		hostState: null,
	};
}

export const EMPTY_RUNTIME: SessionRuntime = newRuntime(null, "medium");

type AssistantTurn = Extract<ChatTurn, { kind: "assistant" }>;

function isAssistantTurn(turn: ChatTurn): turn is AssistantTurn {
	return turn.kind === "assistant";
}

function clearTurnStreaming(turns: ChatTurn[]): ChatTurn[] {
	if (!turns.some((t) => t.kind === "assistant" && t.streaming)) return turns;
	return turns.map((t) => (t.kind === "assistant" && t.streaming ? { ...t, streaming: false } : t));
}

function consumeFailureRecoveries(turns: ChatTurn[]): ChatTurn[] {
	if (!turns.some((turn) => turn.kind === "error" && turn.recovery)) return turns;
	return turns.map((turn) => {
		if (turn.kind !== "error" || !turn.recovery) return turn;
		const { recovery, ...rest } = turn;
		return rest;
	});
}

/** A refused message waits for no echo, so a later message with the same text cannot replace it. */
function withoutEchoMark(turn: ChatTurn): ChatTurn {
	if (turn.kind !== "user") return turn;
	const { optimistic: _refused, ...rest } = turn;
	return rest;
}

function removeSupersededAssistant(
	turns: ChatTurn[],
	attemptAssistantId: string | null,
): ChatTurn[] {
	if (!attemptAssistantId) return turns;
	const index = turns.findIndex(
		(turn) =>
			turn.id === attemptAssistantId &&
			turn.kind === "assistant" &&
			assistantFailure(turn.message) !== null,
	);
	return index < 0 ? turns : [...turns.slice(0, index), ...turns.slice(index + 1)];
}

function compactionOutcome(event: Extract<PiEvent, { type: "compaction_end" }>): CompactionState {
	if (event.aborted) return { status: "cancelled" };
	if (event.errorMessage) return { status: "failed", detail: event.errorMessage };
	const tokensBefore = event.result?.tokensBefore;
	const tokensAfter = event.result?.estimatedTokensAfter;
	return {
		status: "done",
		...(typeof tokensBefore === "number" ? { tokensBefore } : {}),
		...(typeof tokensAfter === "number" ? { tokensAfter } : {}),
		...(event.willRetry ? { resuming: true } : {}),
	};
}

function clearCompactionResuming(turns: ChatTurn[]): ChatTurn[] {
	if (!turns.some((t) => t.kind === "compaction" && t.resuming)) return turns;
	return turns.map((t) => {
		if (t.kind !== "compaction" || !t.resuming) return t;
		const { resuming, ...rest } = t;
		return rest;
	});
}

function settleCompactionTurn(
	turns: ChatTurn[],
	event: Extract<PiEvent, { type: "compaction_end" }>,
): ChatTurn[] {
	const outcome = compactionOutcome(event);
	const index = turns.findLastIndex((t) => t.kind === "compaction" && t.status === "running");
	if (index < 0) return [...turns, { kind: "compaction", id: randomUuid(), ...outcome }];
	return turns.map((t, i) => (i === index ? { kind: "compaction", id: t.id, ...outcome } : t));
}

function reconcileCompactionTurns(
	current: ChatTurn[],
	hydrated: ChatTurn[],
	isStreaming: boolean,
): ChatTurn[] {
	const live = current.findLast(
		(turn) => turn.kind === "compaction" && turn.status === "done" && turn.summary === undefined,
	);
	if (live?.kind !== "compaction") return hydrated;
	const index = hydrated.findLastIndex(
		(turn) =>
			turn.kind === "compaction" &&
			turn.summary !== undefined &&
			(live.tokensBefore === undefined || turn.tokensBefore === live.tokensBefore),
	);
	if (index < 0) return hydrated;
	return hydrated.map((turn, turnIndex) =>
		turnIndex === index && turn.kind === "compaction"
			? {
					...turn,
					id: live.id,
					...(live.tokensAfter !== undefined ? { tokensAfter: live.tokensAfter } : {}),
					...(isStreaming && live.resuming ? { resuming: true as const } : {}),
				}
			: turn,
	);
}

function repliesNewerThan(hydrated: ChatTurn[], current: ChatTurn[]): AssistantTurn[] {
	const newest = hydrated
		.filter(isAssistantTurn)
		.reduce((latest, turn) => Math.max(latest, turn.message.timestamp), 0);
	return current.filter(isAssistantTurn).filter((turn) => turn.message.timestamp > newest);
}

type RetrySource = Extract<ChatTurn, { kind: "retry" }>["source"];

function appendRetryTurn(
	rt: SessionRuntime,
	source: RetrySource,
	event: { attempt: number; maxAttempts: number; delayMs: number },
): SessionRuntime {
	return {
		...rt,
		turns: [
			...rt.turns.filter((t) => !(t.kind === "retry" && t.source === source)),
			{
				kind: "retry",
				id: randomUuid(),
				source,
				attempt: event.attempt,
				maxAttempts: event.maxAttempts,
				delayMs: event.delayMs,
			},
		],
	};
}

function clearRetryTurns(rt: SessionRuntime, source: RetrySource): SessionRuntime {
	return rt.turns.some((t) => t.kind === "retry" && t.source === source)
		? { ...rt, turns: rt.turns.filter((t) => !(t.kind === "retry" && t.source === source)) }
		: rt;
}

const STATS_ENTRY_TYPES = new Set(["usage", "compaction", "branch_summary", "context_edit"]);

function invalidatesSessionStats(event: PiEvent): boolean {
	return (
		event.type === "message_end" ||
		event.type === "compaction_end" ||
		event.type === "agent_settled" ||
		(event.type === "entry_appended" && STATS_ENTRY_TYPES.has(event.entryType))
	);
}

export function reduceSessionEvent(rt: SessionRuntime, event: PiEvent): SessionRuntime {
	switch (event.type) {
		case "agent_start":
			return {
				...rt,
				turns: consumeFailureRecoveries(rt.turns),
				isStreaming: true,
				runStartedAt: rt.isStreaming && rt.runStartedAt !== null ? rt.runStartedAt : Date.now(),
				attemptAssistantId: null,
			};
		case "queue_update":
			return {
				...rt,
				queue: {
					steering: event.steering,
					followUp: event.followUp,
					...(event.hasImages ? { hasImages: true as const } : {}),
				},
			};
		case "message_start": {
			if (event.message.role === "assistant")
				return {
					...rt,
					currentAssistantId: randomUuid(),
					attemptAssistantId: null,
					turns: clearTurnStreaming(rt.turns),
				};
			if (event.message.role === "user") {
				const message = event.message;
				const text = userText(message.content);
				if (isControlMessage(text)) return rt;
				const invocation = parseSkillInvocation(text);
				const optimistic = rt.turns.findLast(
					(turn) =>
						turn.kind === "user" &&
						turn.optimistic === true &&
						(userText(turn.message.content) === text ||
							(invocation !== null &&
								matchesSkillInvocationCommand(userText(turn.message.content), invocation))),
				);
				if (optimistic?.kind === "user") {
					const confirmed: ChatTurn = {
						kind: "user",
						id: optimistic.id,
						message,
						...(optimistic.attachmentNames ? { attachmentNames: optimistic.attachmentNames } : {}),
					};
					return {
						...rt,
						turns: [...rt.turns.filter((turn) => turn !== optimistic), confirmed],
					};
				}
				return {
					...rt,
					turns: [...rt.turns, { kind: "user", id: randomUuid(), message }],
				};
			}
			return rt;
		}
		case "message_update": {
			const ame = event.assistantMessageEvent;
			const snapshot =
				"partial" in ame
					? ame.partial
					: ame.type === "done"
						? ame.message
						: ame.type === "error"
							? ame.error
							: null;
			if (!snapshot) return rt;
			const id = rt.currentAssistantId ?? randomUuid();
			const streaming = !(ame.type === "done" || ame.type === "error");
			const turn: ChatTurn = { kind: "assistant", id, message: snapshot, streaming };
			return {
				...rt,
				currentAssistantId: streaming ? id : null,
				attemptAssistantId: streaming ? rt.attemptAssistantId : id,
				turns: rt.turns.some((t) => t.id === id)
					? rt.turns.map((t) => (t.id === id ? turn : t))
					: [...rt.turns, turn],
			};
		}
		case "message_end": {
			if (event.message.role === "toolResult" && event.message.answeredBy) {
				const { toolCallId, answeredBy } = event.message;
				const held = rt.toolResults[toolCallId];
				return {
					...rt,
					toolResults: {
						...rt.toolResults,
						[toolCallId]: {
							status: held?.status ?? (event.message.isError ? "error" : "done"),
							raw: held?.raw ?? { content: event.message.content, details: event.message.details },
							answeredBy,
						},
					},
				};
			}
			const toolResponse = readToolResponseMessage(event.message);
			if (toolResponse) {
				const { toolCallId, response } = toolResponse;
				const held = rt.toolResults[toolCallId];
				const answeredBy = event.message.role === "custom" ? event.message.answeredBy : undefined;
				return {
					...rt,
					toolResponses: { ...rt.toolResponses, [toolCallId]: response },
					...(held && answeredBy
						? { toolResults: { ...rt.toolResults, [toolCallId]: { ...held, answeredBy } } }
						: {}),
				};
			}
			if (isBackgroundCommandCompletionMessage(event.message)) {
				return {
					...rt,
					turns: [
						...rt.turns,
						{
							kind: "backgroundCommandCompletion",
							id: randomUuid(),
							details: event.message.details,
							timestamp: event.message.timestamp,
						},
					],
				};
			}
			if (isSubagentCompletionMessage(event.message)) {
				return {
					...rt,
					turns: [
						...rt.turns,
						{
							kind: "subagentCompletion",
							id: randomUuid(),
							details: event.message.details,
							text: customMessageText(event.message.content),
							timestamp: event.message.timestamp,
						},
					],
				};
			}
			if (isTodoReviewFixMessage(event.message)) {
				return {
					...rt,
					turns: [
						...rt.turns,
						{
							kind: "reviewFix",
							id: randomUuid(),
							details: event.message.details,
							text: customMessageText(event.message.content),
							timestamp: event.message.timestamp,
						},
					],
				};
			}
			if (isContinueInWorkspaceRequestMessage(event.message)) {
				return {
					...rt,
					turns: [
						...rt.turns,
						{
							kind: "continuationRequest",
							id: randomUuid(),
							details: event.message.details,
							timestamp: event.message.timestamp,
						},
					],
				};
			}
			if (isChatHandoffMessage(event.message)) {
				return {
					...rt,
					turns: [
						...rt.turns,
						{
							kind: "handoff",
							id: randomUuid(),
							details: event.message.details,
							timestamp: event.message.timestamp,
						},
					],
				};
			}
			if (event.message.role !== "assistant") return rt;
			const { timestamp } = event.message;
			const missedStart =
				rt.isStreaming &&
				!rt.turns.some((turn) => isAssistantTurn(turn) && turn.message.timestamp === timestamp);
			if (!rt.currentAssistantId && !missedStart) return rt;
			const id = rt.currentAssistantId ?? randomUuid();
			const turn: ChatTurn = { kind: "assistant", id, message: event.message, streaming: false };
			return {
				...rt,
				currentAssistantId: null,
				attemptAssistantId: id,
				turns: rt.turns.some((t) => t.id === id)
					? rt.turns.map((t) => (t.id === id ? turn : t))
					: [...rt.turns, turn],
			};
		}
		case "tool_execution_start":
			return {
				...rt,
				toolResults: {
					...rt.toolResults,
					[event.toolCallId]: { status: "running", raw: undefined },
				},
			};
		case "tool_execution_update":
			return {
				...rt,
				toolResults: {
					...rt.toolResults,
					[event.toolCallId]: { status: "running", raw: event.partialResult },
				},
			};
		case "tool_execution_end": {
			const answeredBy = rt.toolResults[event.toolCallId]?.answeredBy;
			return {
				...rt,
				toolResults: {
					...rt.toolResults,
					[event.toolCallId]: {
						status: event.isError ? "error" : "done",
						raw: event.result,
						...(answeredBy ? { answeredBy } : {}),
					},
				},
			};
		}
		case "agent_end":
			return rt;
		case "agent_settled": {
			const settledAt = Date.now();
			const failure = assistantFailure(event.terminal);
			const closer: ChatTurn = failure
				? {
						kind: "error",
						id: randomUuid(),
						text: failure.message,
						failure: failure.failure,
						recovery: "try-again",
					}
				: { kind: "system", id: randomUuid(), endedAt: settledAt };
			const turns = insertRoundCloser(
				clearCompactionResuming(clearTurnStreaming(rt.turns)).filter(
					(turn) => turn.kind !== "retry",
				),
				closer,
			);
			return {
				...rt,
				turns,
				isStreaming: false,
				runStartedAt: null,
				idleTurnCount: turns.length,
				settlementTick: rt.settlementTick + 1,
				settledRun: {
					...settledRunSlice(turns, turns.indexOf(closer), rt.idleTurnCount),
					startedAt: rt.runStartedAt,
					settledAt,
				},
				currentAssistantId: null,
				attemptAssistantId: null,
			};
		}
		case "compaction_start":
			return {
				...rt,
				turns: [...rt.turns, { kind: "compaction", id: randomUuid(), status: "running" }],
			};
		case "compaction_end": {
			const settled = settleCompactionTurn(rt.turns, event);
			return event.reason === "overflow" && event.willRetry
				? {
						...rt,
						turns: removeSupersededAssistant(settled, rt.attemptAssistantId),
						attemptAssistantId: null,
					}
				: { ...rt, turns: settled };
		}
		case "auto_retry_start":
			return appendRetryTurn(
				{
					...rt,
					turns: removeSupersededAssistant(rt.turns, rt.attemptAssistantId),
					attemptAssistantId: null,
				},
				"turn",
				event,
			);
		case "auto_retry_end":
			return clearRetryTurns(rt, "turn");
		case "summarization_retry_scheduled":
			return appendRetryTurn(rt, "summarization", event);
		case "summarization_retry_finished":
			return clearRetryTurns(rt, "summarization");
		case "thinking_level_changed":
			return { ...rt, thinkingLevel: event.level };
		default:
			return rt;
	}
}

function pasteComposerEdit(rt: SessionRuntime, id: string, text: string): SessionRuntime {
	const pending = rt.composerEdit;
	return {
		...rt,
		composerEdit: { id, kind: pending?.kind ?? "paste", text: `${pending?.text ?? ""}${text}` },
	};
}

function reduceExtUi(
	rt: SessionRuntime,
	request: Exclude<ExtUiRequest, { kind: "setTitle" }>,
): SessionRuntime {
	switch (request.kind) {
		case "setEditorText":
			return { ...rt, composerEdit: { id: request.id, kind: "replace", text: request.text } };
		case "pasteToEditor":
			return pasteComposerEdit(rt, request.id, request.text);
		case "dismiss":
			if (rt.pendingExtUi?.id === request.id) {
				const [next, ...rest] = rt.extUiQueue;
				return { ...rt, pendingExtUi: next ?? null, extUiQueue: rest };
			}
			if (rt.extUiQueue.some((q) => q.id === request.id))
				return { ...rt, extUiQueue: rt.extUiQueue.filter((q) => q.id !== request.id) };
			return rt;
		case "select":
		case "confirm":
		case "input":
		case "editor":
			if (
				rt.pendingExtUi?.id === request.id ||
				rt.extUiQueue.some((candidate) => candidate.id === request.id)
			) {
				return rt;
			}
			return rt.pendingExtUi
				? { ...rt, extUiQueue: [...rt.extUiQueue, request] }
				: { ...rt, pendingExtUi: request };
		case "notify": {
			const kind = request.level === "error" ? "error" : "system";
			return {
				...rt,
				turns: [...rt.turns, { kind, id: randomUuid(), text: request.message }],
			};
		}
		case "setStatus": {
			if (request.text === null)
				return { ...rt, extUiStatus: omitKey(rt.extUiStatus, request.key) };
			return { ...rt, extUiStatus: { ...rt.extUiStatus, [request.key]: request.text } };
		}
		case "setWidget": {
			if (request.content === null)
				return { ...rt, extUiWidget: omitKey(rt.extUiWidget, request.key) };
			return { ...rt, extUiWidget: { ...rt.extUiWidget, [request.key]: request.content } };
		}
		case "notice":
			return rt.notice === request.notice ? rt : { ...rt, notice: request.notice };
		default:
			return rt;
	}
}

function withHostState(runtime: SessionRuntime, hostState: SessionState | null): SessionRuntime {
	let next = runtime.hostState === hostState ? runtime : { ...runtime, hostState };
	const dialogId =
		hostState?.needsInput?.kind === "dialog" ? hostState.needsInput.request.id : null;
	if (dialogId === null) {
		if (!next.pendingExtUi && next.extUiQueue.length === 0) return next;
		return { ...next, pendingExtUi: null, extUiQueue: [] };
	}
	while (next.pendingExtUi && next.pendingExtUi.id !== dialogId) {
		next = reduceExtUi(next, {
			id: next.pendingExtUi.id,
			sessionId: next.pendingExtUi.sessionId,
			kind: "dismiss",
		});
	}
	return next;
}

export type ReviewFocusSurface = { kind: "inline" } | { kind: "diff"; scope: GitDiffScope };
export type OnboardingWizardGate = "pending" | "shown" | "hidden";
export interface ProviderStatusSnapshot {
	version: number;
	report: ProviderStatusReport | null;
	failed: boolean;
}

interface AppState {
	resourceSnapshots: ChatResourceSnapshots;
	resourceRevision: number;
	invalidateChatResources: (scope: ChatResourceScope) => void;
	installChatResources: (read: ChatResourceRead, snapshot: SessionResources) => void;
	failChatResources: (read: ChatResourceRead, error: string, retrying: boolean) => void;
	appendChatResourceHistory: (
		read: ChatResourceScope & { connectionGeneration: number },
		kind: ResourceKind,
		after: string,
		page: readonly ResourceRecord[],
	) => void;
	clearChatResources: (scope: ChatResourceScope) => void;
	mcpByWorkspace: Record<string, McpWorkspaceProjection>;
	mcpRevision: number;
	installMcpList: (read: McpRead, result: McpListResult) => void;
	applyMcpStatus: (snapshot: McpStatusSnapshot) => void;
	status: ConnectionStatus;
	connectionGeneration: number;
	welcomeGeneration: number;
	protocolVersion: number | null;
	welcomeProtocolVersion: number | null;
	hostPlatform: HostPlatform | null;
	hostAppVersion: string | null;
	hostUpdate: HostUpdateNotice | null;
	/** Who this connection acts as, from its welcome; `null` from a host older than v149. `installAccessState` names an owner. */
	accessPrincipal: AccessPrincipalSummary | null;
	/** View tokens (`/view/~<token>/…`) this client holds, by workspace and folder; reset by every welcome. */
	viewTokens: Record<string, AccessViewToken>;
	installViewToken: (key: string, token: AccessViewToken) => void;
	/** People & devices, for a principal with host `admin`; reset by every welcome. */
	accessState: AccessState | null;
	installAccessState: (state: AccessState | null) => void;
	/** Who looks at each chat and who types there (`presence.changed`), by session; reset by every welcome. */
	presence: Record<string, PresenceViewer[]>;
	/** What is typed in the message box of each chat's Plan page. */
	planDrafts: Record<string, string>;
	applyPresence: (change: PresenceChanged) => void;
	projects: Project[];
	recentProjects: Project[];
	workspaces: Record<string, Workspace[]>;
	removedWorkspaceIds: Record<string, true>;
	/** Continue-in-workspace operations this client heard about, by operation id (host-owned phases). */
	chatContinuations: Record<string, ChatContinuation>;
	/** The operations this client started: the one that follows the new chat when the host reports `started`. */
	initiatedContinuations: Record<string, true>;
	expandedProjectIds: Record<string, true>;
	collapsedPanelSections: Record<string, true>;
	workspaceSettlingSupported: boolean;
	workspaceSettleAttentionSupported: boolean;
	settledShelfExpanded: Record<string, true>;
	settledShelfShown: Record<string, number>;
	/** The open settled-removal review: one project's candidates, or every loaded project's (`null`). */
	settledRemovalReview: { projectId: string | null } | null;
	selectedProjectId: string | null;
	activeWorkspaceId: string | null;
	/** The active workspace counts as live while this holds, whatever the idle window says. */
	activeWorkspaceLiveLatch: boolean;
	workspaceSelectionHistory: string[];
	routeChatTarget: RouteChatTarget | null;
	routeChatTargetGeneration: number;
	chatRequest: ChatRequest | null;
	composerFocusRequest: ComposerFocusRequest | null;
	/** What the desktop's shell told this page about its hosts; `null` in a browser tab. */
	desktopHosts: DesktopHosts | null;
	setDesktopHosts: (hosts: DesktopHosts) => void;
	workbenchFrame: WorkbenchFrame | null;
	workspaceViewsByWorkspace: Record<string, WorkspaceViewState>;
	layoutStateReady: boolean;
	localLayoutPreferences: LocalLayoutPreferences;
	layoutDocumentsByWorkspace: Record<string, WorkspaceLayoutDocument>;
	layoutAttentionByWorkspace: Record<string, LayoutAttention>;
	layoutProjectionEpoch: number;
	/** The panes `view.toggleAllPanels` hid and brings back next; runtime only, never persisted. */
	panelsToRestore: readonly LayoutAuxiliaryRegion[];
	layoutIntents: LayoutIntent[];
	tabsByWorkspace: Record<string, EditorTab[]>;
	activeTabByWorkspace: Record<string, string | null>;
	previewTabByWorkspace: Record<string, string>;
	navTickByWorkspace: Record<string, number>;
	closedChatsByWorkspace: Record<string, ClosedChat[]>;
	chatStartsByWorkspace: Record<string, number>;
	workspaceCreations: Record<string, WorkspaceCreation>;
	activeCreationId: string | null;
	creationChatToOpen: CreationChatHandoff | null;
	sentCreationPrompts: Record<string, { text: string; attachments: ChatAttachment[] }>;
	workspaceRetryDraft: WorkspaceRetryDraft | null;
	deletedSessionsByWorkspace: Record<string, Record<string, true>>;
	terminalsByWorkspace: Record<string, TerminalTab[]>;
	activeTerminalByWorkspace: Record<string, string | null>;
	sessions: Record<string, SessionRuntime>;
	sessionStateByWorkspace: Record<string, Record<string, SessionStateRecord>>;
	sessionStateClock: number;
	sessionStateSnapshotInstalled: boolean;
	renderedCompletionBySession: Record<string, string>;
	markingUnreadWorkspaces: Record<string, PendingMarkUnread>;
	markedUnreadBySession: Record<string, MarkedUnread>;
	obscuredChatSessions: Record<string, true>;
	extUiOrphans: ExtUiRequest[];
	models: WireModel[];
	hiddenModels: ModelRef[];
	providerVersion: number;
	providerStatusVersion: number;
	providerStatus: ProviderStatusSnapshot;
	templatesVersion: number;
	/** Bumped on `packages.changed`; the Extensions page re-lists installed pi packages when it moves. */
	packagesVersion: number;
	extensionCatalog: ExtensionCatalogRead;
	modelsRefreshing: boolean;
	modelsFresh: boolean;
	changesRequest: {
		workspaceId: string;
		path: string | null;
		navTick: number;
		navigation: CenterNavigationStamp | null;
	} | null;
	chatLocationRequest: ChatLocationRequest | null;
	historyOpenRequest: { id: string; sessionId: string } | null;
	specRequest: {
		workspaceId: string;
		path: string;
		line?: number;
		navigation: CenterNavigationStamp | null;
	} | null;
	filesRevealRequest: { workspaceId: string; path: string } | null;
	specsByWorkspace: Record<string, SpecGraphNode[]>;
	artifactsByWorkspace: Record<string, WorkspaceArtifactsSnapshot>;
	artifactsTickByWorkspace: Record<string, number>;
	artifactsSeenByWorkspace: Record<string, number>;
	artifactsShowIgnored: boolean;
	artifactsView: ArtifactsView | null;
	artifactsTreeExpandedByWorkspace: Record<string, readonly string[]>;
	reviewsByWorkspace: Record<string, ReviewSnapshot>;
	reviewFocusRequest: {
		workspaceId: string;
		commentId: string;
		surface: ReviewFocusSurface;
		moveFocus: boolean;
	} | null;
	fsChangesByWorkspace: Record<string, { tick: number; paths: string[]; truncated: boolean }>;
	skillChangeTickByWorkspace: Record<string, number>;
	skillsSyncedTickBySession: Record<string, number>;
	activeLogin: LoginState | null;
	loginStarting: boolean;
	unheldLoginFrame: LoginPush | null;
	settingsOpen: boolean;
	settingsSection: SettingsSection;
	settingsTarget: string | null;
	settingsSectionOpen: boolean;
	surveyInvitationOpen: boolean;
	surveyWindowOpen: boolean;
	inAppSurvey: AppSurvey | null;
	notificationPromptOpen: boolean;
	searchOpen: boolean;
	searchSession: number;
	shortcutsOpen: boolean;
	doubleShiftSearch: boolean;
	theme: ThemeId;
	themeMode: ThemeMode;
	systemThemePair: SystemThemePair | undefined;
	analyticsEnabled: boolean;
	analyticsConsentConfirmed: boolean;
	notificationsEnabled: boolean;
	subagentsEnabled: boolean;
	disabledSubagents: string[];
	subagentMaxConcurrent: number;
	settleIdleDays: number | null;
	worktreeDirectory: string | undefined;
	settledRemovalDays: number | null;
	projectsFolder: string;
	jbcentralQuotaEnabled: boolean;
	jbcentralQuotaRefreshSeconds: number;
	terminalReplayKb: number;
	terminalCopyOnSelect: boolean;
	composerCollapse: boolean;
	resourcesCardPinned: boolean;
	resourcesCardEdge: ResourcesCardEdge;
	terminalWindowsShell: TerminalWindowsShell;
	composerGrowthLimit: ComposerGrowthLimit;
	questionPanelHeight: number;
	chatLineWidth: number;
	fileLineWidth: number;
	chatLineWidthBounded: boolean;
	fileLineWidthBounded: boolean;
	voiceInputEnabled: boolean;
	chatMessageOrder: ChatMessageOrder;
	diffWrapLines: boolean;
	markdownOutlineVisible: boolean | null;
	markdownOutlineSide: MarkdownOutlineSide;
	density: Density;
	defaultModel: WireModel | undefined;
	defaultEffort: ThinkingLevel | undefined;
	reviewModel: WireModel | undefined;
	reviewEffort: ThinkingLevel | undefined;
	favoriteModels: WireModel[];
	recentModels: WireModel[];
	reviewAutoFix: boolean;
	reviewAutoFixRounds: number;
	agentReviewEnabled: boolean;
	repeatHints: boolean;
	disabledExtensions: string[];
	extensionSettings: ExtensionSettingValues;
	keybindingOverrides: KeybindingOverrides;
	pullRequestFilters: Record<string, PullRequestFilter>;
	otherAgentSkills: boolean;
	disabledPackages: string[];
	locale: string;
	localLocales: LocalLocalesSnapshot | null;
	installLocalLocales: (snapshot: LocalLocalesSnapshot | null) => void;
	userThemes: UserThemesSnapshot | null;
	installUserThemes: (snapshot: UserThemesSnapshot | null) => void;
	interfaceFont: FontChoice;
	codeFont: FontChoice;
	codeFontSize: number;
	terminalFontSize: number | null;
	codeLigatures: boolean;
	fontWeightOffset: number;
	userFonts: UserFontsSnapshot | null;
	installUserFonts: (snapshot: UserFontsSnapshot | null) => void;
	/** Voice input as the host reports it; `null` before a v107 welcome or from an older host. */
	speech: SpeechStatus | null;
	installSpeechStatus: (status: SpeechStatus | null) => void;
	onboardingDismissed: boolean;
	onboardingWizard: OnboardingWizardGate;
	customLayoutPresets: LayoutPreset[];
	toasts: Toast[];
	setStatus: (status: ConnectionStatus) => void;
	setOnboardingWizard: (gate: OnboardingWizardGate) => void;
	installWelcomeSnapshot: (
		protocolVersion: number,
		projects: Project[],
		recentProjects: Project[],
		config?: AppConfig,
		hostPlatform?: HostPlatform,
		hostUpdate?: HostUpdateNotice,
		hostAppVersion?: string,
		speech?: SpeechStatus,
		access?: ServerWelcomeAccess,
	) => void;
	applyHostUpdate: (hostUpdate: HostUpdateNotice) => void;
	installProjectSnapshot: (projects: Project[], recentProjects: Project[]) => void;
	applyProjectUpdated: (project: Project) => void;
	setWorkspaces: (
		projectId: string,
		workspaces: Workspace[],
		options?: { withoutStats?: boolean },
	) => void;
	mergeWorkspaceDiffStats: (projectId: string, workspaces: readonly Workspace[]) => void;
	addWorkspace: (workspace: Workspace) => void;
	updateWorkspace: (workspace: Workspace) => void;
	removeWorkspace: (projectId: string, workspaceId: string) => void;
	applyWorkspaceRemoved: (projectId: string, workspaceId: string) => void;
	applyChatContinuation: (continuation: ChatContinuation) => void;
	noteInitiatedContinuation: (operationId: string) => void;
	forgetInitiatedContinuation: (operationId: string) => void;
	selectProject: (projectId: string, opts?: { reveal?: boolean }) => void;
	toggleProjectExpanded: (projectId: string) => void;
	toggleSettledShelf: (projectId: string, expanded?: boolean) => void;
	showMoreSettled: (projectId: string, count: number) => void;
	setSettledRemovalReview: (review: { projectId: string | null } | null) => void;
	expandProject: (projectId: string) => void;
	hydrateExpandedProjects: (projectIds: readonly string[]) => void;
	togglePanelSection: (section: PanelSectionId) => void;
	expandPanelSection: (section: PanelSectionId) => void;
	hydrateCollapsedPanelSections: (sections: readonly PanelSectionId[]) => void;
	selectMain: () => void;
	activateWorkspace: (workspace: Pick<Workspace, "id" | "projectId">) => void;
	activateWorkspaceFromRoute: (
		workspace: Pick<Workspace, "id" | "projectId">,
		sessionId?: string,
	) => void;
	validateRouteChatTarget: (sessionId: string) => void;
	clearRouteChatTarget: () => void;
	requestChat: (
		workspaceId: string,
		sessionId: string | null,
		navigation: CenterNavigationStamp | null,
	) => ChatRequest;
	/** Marks exactly this request; one made since then stays as it is. */
	failChatRequest: (request: ChatRequest | null) => void;
	clearChatRequest: () => void;
	requestComposerFocus: (
		workspaceId: string,
		sessionId?: string,
		options?: { dismissHistory?: boolean },
	) => void;
	clearComposerFocusRequest: () => void;
	serveComposerFocusRequest: (sessionId: string, waitingToolCallId: string | null) => void;
	hydrateLocalLayoutState: (payload: LocalLayoutStatePayload) => void;
	applyLocalLayoutState: (payload: LocalLayoutStatePayload, invalidateProjection?: boolean) => void;
	setLocalLayoutPreferences: (preferences: LocalLayoutPreferences) => void;
	setLayoutAttention: (workspaceId: string, attention: LayoutAttention) => void;
	syncLegacySelection: (
		workspaceId: string,
		selection: { kind: "editor"; tabId: string } | { kind: "terminal"; tabKey: string } | null,
	) => void;
	enqueueLayoutIntent: (intent: LayoutIntentInput) => string;
	consumeLayoutIntent: (id: string) => void;
	openTab: (
		tab: EditorTab,
		intent: TabIntent,
		syncLayout?: boolean,
		options?: LayoutOpenOptions,
	) => void;
	openDoc: (tab: DocTab | PlanTab | ExtensionTab) => void;
	closeTab: (
		id: string,
		syncLayout?: boolean,
		countNavigation?: boolean,
		workspaceId?: string,
	) => void;
	setActiveTab: (id: string, intent?: TabIntent, syncLayout?: boolean) => void;
	beginCenterNavigation: (
		workspaceId: string,
		preferredGroupId?: string,
	) => CenterNavigationStamp | null;
	noteNavigation: (workspaceId: string) => void;
	setTabRenderer: (workspaceId: string, id: string, rendererId: string) => void;
	revealFileTab: (
		workspaceId: string,
		path: string,
		at: Omit<FileReveal, "tick">,
		rendererId?: string,
	) => void;
	clearFileTabReveal: (workspaceId: string, id: string, tick: number) => void;
	setTabViewState: (workspaceId: string, id: string, viewState: unknown) => void;
	setDiffTabView: (id: string, view: DiffTabView) => void;
	setDiffTabIgnoreWhitespace: (id: string, ignoreWhitespace: boolean) => void;
	setChangesTabView: (workspaceId: string, id: string, view: DiffTabView) => void;
	setChangesTabIgnoreWhitespace: (
		workspaceId: string,
		id: string,
		ignoreWhitespace: boolean,
	) => void;
	setChangesTabViewed: (
		workspaceId: string,
		id: string,
		paths: string | readonly string[],
		viewed: boolean,
	) => void;
	setChangesTabActivePath: (workspaceId: string, id: string, path: string | null) => void;
	setChangesTabCollapsed: (
		workspaceId: string,
		id: string,
		overrides: Record<string, boolean | null>,
	) => void;
	requestChangesTabReveal: (
		workspaceId: string,
		id: string,
		path: string,
		commentId?: string,
	) => void;
	consumeChangesTabReveal: (
		workspaceId: string,
		id: string,
		target: { path: string; commentId?: string; moveFocus?: boolean } | null,
	) => void;
	setChangesTabSectionRenderer: (
		workspaceId: string,
		id: string,
		path: string,
		rendererId: string,
	) => void;
	setChangesTabSectionViewState: (
		workspaceId: string,
		id: string,
		path: string,
		viewState: unknown,
	) => void;
	setChangesTabSectionReviewDraft: (
		workspaceId: string,
		id: string,
		path: string,
		key: string,
		update: (current: unknown) => unknown,
	) => void;
	setChangesTabHunkKept: (
		workspaceId: string,
		id: string,
		path: string,
		key: string,
		kept: boolean,
		hunkKeys: readonly string[],
	) => void;
	changesView: "list" | "tree";
	setChangesView: (view: "list" | "tree") => void;
	filesMode: FilesMode;
	setFilesMode: (mode: FilesMode) => void;
	fileClipboard: FileClipboard | null;
	setFileClipboard: (clipboard: FileClipboard | null) => void;
	filesTreeByWorkspace: Record<string, FilesTreeView>;
	hydrateFilesTree: (views: Record<string, FilesTreeView>) => void;
	setFilesTreeExpanded: (workspaceId: string, paths: readonly string[], expanded: boolean) => void;
	collapseAllFiles: (workspaceId: string) => void;
	revealInFiles: (workspaceId: string, path: string) => void;
	revealFolderInFiles: (workspaceId: string, path: string) => void;
	clearFilesRevealRequest: () => void;
	setChangedTreeCollapsed: (
		workspaceId: string,
		paths: readonly string[],
		collapsed: boolean,
	) => void;
	setFilesTreeScroll: (
		workspaceId: string,
		view: FilesScrollView,
		top: number,
		scope: string,
	) => void;
	changesLayout: ChangesLayout;
	setChangesLayout: (layout: ChangesLayout) => void;
	diffScopeByWorkspace: Record<string, GitDiffScope>;
	setDiffScope: (workspaceId: string, scope: GitDiffScope) => void;
	/** Each extension tab's saved view, keyed by the tab's resource identity. */
	panelViewStatesByWorkspace: Record<string, Record<string, unknown>>;
	savePanelViewState: (workspaceId: string, key: string, state: unknown) => void;
	/** Forgets a closed tab's view, whether or not the tab had a cache. */
	dropPanelViewState: (workspaceId: string, key: string) => void;
	noteFsChanged: (payload: WorkspaceFsChangedPayload) => void;
	turnsByWorkspace: Record<string, TurnChangeSet[]>;
	setWorkspaceTurns: (
		workspaceId: string,
		turns: TurnChangeSet[],
		baseline: readonly TurnChangeSet[],
		connectionGeneration: number,
	) => void;
	applyTurnChanged: (turn: TurnChangeSet) => void;
	markSkillsSynced: (sessionId: string, syncedTick: number) => void;
	updateFileTabContent: (
		workspaceId: string,
		id: string,
		content: string,
		meta: ResourceMeta | undefined,
		tick: number,
	) => void;
	updateDiffTabContent: (
		workspaceId: string,
		id: string,
		original: string,
		modified: string,
		meta: { original: ResourceMeta; modified: ResourceMeta } | undefined,
		originalOid: string | null | undefined,
		tick: number,
		loadedTarget: string,
	) => void;
	clearWorkspaceTabs: (workspaceId: string) => void;
	addTerminal: (
		workspaceId: string,
		initialCommand?: string,
		targetGroupId?: string,
		targetArea?: "center" | LayoutAuxiliaryRegion,
		reveal?: boolean,
		requestedTabKey?: string,
		newPaneBelow?: boolean,
	) => void;
	setWorkspaceTerminals: (workspaceId: string, tabs: TerminalTabInfo[]) => void;
	confirmTerminalReservation: (workspaceId: string, tabKey: string) => void;
	rejectTerminalReservation: (workspaceId: string, tabKey: string) => void;
	consumeTerminalInitialCommand: (workspaceId: string, tabKey: string) => void;
	closeTerminalTab: (workspaceId: string, tabKey: string, syncLayout?: boolean) => void;
	setActiveTerminalTab: (workspaceId: string, tabKey: string, syncLayout?: boolean) => void;
	beginChatStart: (workspaceId: string) => void;
	endChatStart: (workspaceId: string) => void;
	setWorkspaceCreations: (creations: WorkspaceCreation[]) => void;
	applyWorkspaceCreation: (
		creation: WorkspaceCreation,
		sentPrompt?: { text: string; attachments: ChatAttachment[] },
	) => void;
	applyWorkspaceCreationRemoved: (removed: WorkspaceCreationRemoved) => void;
	selectCreation: (id: string) => void;
	landOnFinishedCreation: (projectId: string, id: string) => void;
	consumeCreationChat: () => CreationChatHandoff | null;
	openWorkspaceRetry: (draft: WorkspaceRetryDraft) => void;
	clearWorkspaceRetry: () => void;
	openChatSession: (
		workspaceId: string,
		sessionId: string,
		model: WireModel | null,
		thinkingLevel: ThinkingLevel,
		syncedTick?: number,
		options?: LayoutOpenOptions,
	) => void;
	closeChatRuntime: (sessionId: string) => void;
	closeChatToHistory: (
		sessionId: string,
		syncLayout?: boolean,
		workspaceId?: string,
		countNavigation?: boolean,
	) => void;
	deleteChat: (workspaceId: string, sessionId: string, countNavigation?: boolean) => void;
	reconcileWorkspaceSessions: (
		workspaceId: string,
		baselineSessionIds: readonly string[],
		authoritativeSessionIds: readonly string[],
	) => void;
	installSessionStateSnapshot: (records: readonly SessionStateRecord[]) => void;
	applySessionState: (record: SessionStateRecord) => void;
	noteRenderedCompletion: (sessionId: string, completionId: string) => void;
	beginMarkWorkspaceUnread: (workspaceId: string) => boolean;
	finishMarkWorkspaceUnread: (workspaceId: string, record: SessionStateRecord | null) => void;
	releaseUnattendedUnreadHolds: () => void;
	setChatObscured: (sessionId: string, obscured: boolean) => void;
	reopenChat: (workspaceId: string, sessionId: string, options?: LayoutOpenOptions) => void;
	restorePlacedChatCache: (
		workspaceId: string,
		tabId: string,
		sessionId: string,
		title: string,
	) => void;
	noteClosedChats: (workspaceId: string, entries: ClosedChat[]) => void;
	hydrateSession: (
		summary: SessionSummary,
		hydrated: HydratedRuntime,
		activate?: boolean,
		syncedTick?: number,
		options?: LayoutOpenOptions,
	) => void;
	installSessionRuntime: (
		summary: SessionSummary,
		hydrated: HydratedRuntime,
		syncedTick?: number,
	) => void;
	/** The client stopped hearing these chats' events (`client.subscribe`): each re-reads its transcript when shown again. */
	markTranscriptsStale: (sessionIds: readonly string[]) => void;
	reconcileSession: (
		summary: SessionSummary,
		hydrated: HydratedRuntime,
		expectedEventRevision: number,
		connectionGeneration: number,
	) => boolean;
	/** Returns the added turn's id, for `appendErrorTurn` should the host refuse the message. */
	appendUserMessage: (sessionId: string, text: string, attachments?: ChatAttachment[]) => string;
	appendErrorTurn: (sessionId: string, text: string, refusedTurnId?: string) => void;
	returnPromptToComposer: (
		sessionId: string,
		prompt: {
			text: string;
			attachments: readonly ChatAttachment[];
			notice?: SendNotice | null;
			/** When it was sent, which places it among other returned messages; without it, on top. */
			sentAt?: number;
			sentTurnId?: string | undefined;
		},
	) => void;
	/** Clears exactly this notice; one that came since then stays. */
	dismissSendNotice: (sessionId: string, notice: SendNotice | null) => void;
	appendCompactionFailureUnlessObserved: (
		sessionId: string,
		observedTurnIds: ReadonlySet<string>,
		detail: string,
	) => void;
	handlePiEvent: (event: PiEvent, sessionId: string) => void;
	handlePiEvents: (payloads: readonly SessionEventPayload[]) => void;
	setModelsForProviderVersion: (providerVersion: number, models: WireModel[]) => void;
	hydrateHiddenModels: (hidden: ModelRef[]) => void;
	setModelVisibility: (model: ModelRef, visible: boolean) => void;
	toggleModelVisibility: (model: ModelRef) => void;
	noteProviderChanged: () => void;
	invalidateProviderStatus: () => void;
	installProviderStatus: (version: number, report: ProviderStatusReport | null) => void;
	bumpTemplatesVersion: () => void;
	bumpPackagesVersion: () => void;
	installExtensionCatalog: (catalog: ExtensionCatalogEntry[] | "failed") => void;
	beginModelsRefresh: () => number;
	finishModelsRefresh: (providerVersion: number, result: RefreshedModels | null) => void;
	dropModelsFreshness: () => void;
	setCurrentModel: (sessionId: string, model: WireModel) => void;
	setThinkingLevel: (sessionId: string, level: ThinkingLevel) => void;
	setStats: (sessionId: string, stats: SessionStats) => void;
	invalidateSessionStats: (sessionId: string) => void;
	setCommands: (sessionId: string, commands: SlashCommandInfo[]) => void;
	setChatDraft: (sessionId: string, text: string) => void;
	updatePlanDraft: (sessionId: string, update: (draft: string) => string) => void;
	consumeComposerEdit: (sessionId: string, editId: string) => void;
	pasteIntoComposer: (sessionId: string, text: string) => void;
	updateChatPromptImages: (
		sessionId: string,
		update: (current: PromptImagesState) => PromptImagesState,
	) => void;
	setChatReadingAnchor: (sessionId: string, anchor: ChatReadingAnchor | null) => void;
	dismissSessionNotice: (sessionId: string) => void;
	silenceNotice: (notice: ProviderWarning) => void;
	clearPendingExtUi: (sessionId: string, id: string) => void;
	applyExtUi: (request: ExtUiRequest) => void;
	reserveLogin: () => boolean;
	finishLoginStart: () => void;
	beginLogin: (
		loginId: string,
		providerId: string,
		target?: LoginPush["target"],
		method?: LoginState["method"],
	) => void;
	applyLoginFrame: (push: LoginPush) => void;
	clearLoginInput: () => void;
	clearLogin: (loginId?: string) => void;
	clearSettledLogin: (providerId: string) => void;
	openSettings: (section?: SettingsSection, settingId?: string) => void;
	closeSettings: () => void;
	setSettingsSection: (section: SettingsSection) => void;
	closeSettingsSection: () => void;
	consumeSettingsTarget: () => string | null;
	showSurveyInvitation: () => void;
	hideSurveyInvitation: () => void;
	openSurveyWindow: () => void;
	closeSurveyWindow: () => void;
	setInAppSurvey: (survey: AppSurvey | null) => void;
	openNotificationPrompt: () => void;
	closeNotificationPrompt: () => void;
	openSearch: () => void;
	closeSearch: () => void;
	openShortcuts: () => void;
	closeShortcuts: () => void;
	setDoubleShiftSearch: (enabled: boolean) => void;
	setTerminalCopyOnSelect: (enabled: boolean) => void;
	setComposerCollapse: (enabled: boolean) => void;
	setResourcesCardPinned: (pinned: boolean) => void;
	setResourcesCardEdge: (edge: ResourcesCardEdge) => void;
	setChatMessageOrder: (order: ChatMessageOrder) => void;
	setDiffWrapLines: (wrap: boolean) => void;
	setMarkdownOutlineVisible: (visible: boolean) => void;
	setMarkdownOutlineSide: (side: MarkdownOutlineSide) => void;
	setDensity: (density: Density) => void;
	applyConfig: (config: AppConfig) => void;
	requestToolView: (workspaceId: string, tool: LayoutToolId, options?: RevealOptions) => void;
	requestChangesView: (workspaceId: string, path: string | null, scope?: GitDiffScope) => void;
	revealChanges: (workspaceId: string, options?: RevealOptions) => void;
	clearChangesRequest: () => void;
	requestChatLocation: (req: ChatLocationRequest) => void;
	clearChatLocation: () => void;
	requestHistoryOpen: (target: HistoryTarget) => void;
	clearHistoryOpen: () => void;
	requestSpecView: (workspaceId: string, path: string, line?: number) => void;
	clearSpecRequest: () => void;
	setWorkspaceSpecs: (workspaceId: string, nodes: SpecGraphNode[]) => void;
	setWorkspaceArtifacts: (workspaceId: string, snapshot: WorkspaceArtifactsSnapshot) => void;
	noteArtifactsChanged: (workspaceId: string) => void;
	markArtifactsSeen: (workspaceId: string, watermark: number) => void;
	setArtifactsShowIgnored: (show: boolean) => void;
	setArtifactsView: (view: ArtifactsView) => void;
	setArtifactsTreeExpanded: (
		workspaceId: string,
		paths: readonly string[],
		expanded: boolean,
	) => void;
	collapseAllArtifacts: (workspaceId: string) => void;
	hydrateArtifactsPreferences: (preferences: ArtifactsPreferences) => void;
	setWorkspaceReview: (workspaceId: string, snapshot: ReviewSnapshot) => void;
	requestReviewFocus: (workspaceId: string, commentId: string, surface: ReviewFocusSurface) => void;
	clearReviewFocus: (commentId?: string) => void;
	applyReviewChanged: (payload: ReviewChangedPayload) => void;
	pushToast: (toast: Omit<Toast, "id">) => string;
	dismissToast: (id: string) => void;
}

function sortOpenProjects(projects: Project[]): Project[] {
	return [...projects].sort(compareProjectRank);
}

function sortRecentProjects(projects: Project[]): Project[] {
	return [...projects].sort((a, b) => b.lastOpened - a.lastOpened);
}

function normalizeWorkspaceTurns(turns: readonly TurnChangeSet[]): TurnChangeSet[] {
	return [...new Map(turns.map((turn) => [turn.id, turn])).values()]
		.sort((a, b) => a.startedAt - b.startedAt)
		.slice(-TURNS_PER_WORKSPACE);
}

function configPatch(config: AppConfig) {
	const themePreference = normalizeThemePreference(config);
	return {
		...themePreference,
		systemThemePair: themePreference.systemThemePair,
		analyticsEnabled:
			typeof config.analyticsEnabled === "boolean"
				? config.analyticsEnabled
				: DEFAULT_CONFIG.analyticsEnabled,
		analyticsConsentConfirmed:
			typeof config.analyticsConsentConfirmed === "boolean"
				? config.analyticsConsentConfirmed
				: DEFAULT_CONFIG.analyticsConsentConfirmed,
		notificationsEnabled:
			typeof config.notificationsEnabled === "boolean"
				? config.notificationsEnabled
				: DEFAULT_CONFIG.notificationsEnabled,
		subagentsEnabled: config.subagentsEnabled ?? DEFAULT_CONFIG.subagentsEnabled,
		disabledSubagents: config.disabledSubagents ?? [],
		subagentMaxConcurrent: isSubagentMaxConcurrent(config.subagentMaxConcurrent)
			? config.subagentMaxConcurrent
			: DEFAULT_CONFIG.subagentMaxConcurrent,
		settleIdleDays: isSettleIdleDays(config.settleIdleDays)
			? config.settleIdleDays
			: DEFAULT_CONFIG.settleIdleDays,
		worktreeDirectory: isWorktreeDirectory(config.worktreeDirectory)
			? config.worktreeDirectory
			: undefined,
		settledRemovalDays: isSettledRemovalDays(config.settledRemovalDays)
			? config.settledRemovalDays
			: DEFAULT_CONFIG.settledRemovalDays,
		projectsFolder: isProjectsFolder(config.projectsFolder)
			? config.projectsFolder
			: DEFAULT_CONFIG.projectsFolder,
		jbcentralQuotaEnabled: config.jbcentralQuotaEnabled ?? DEFAULT_CONFIG.jbcentralQuotaEnabled,
		jbcentralQuotaRefreshSeconds:
			config.jbcentralQuotaRefreshSeconds ?? DEFAULT_CONFIG.jbcentralQuotaRefreshSeconds,
		terminalReplayKb: config.terminalReplayKb,
		terminalWindowsShell: isTerminalWindowsShell(config.terminalWindowsShell)
			? config.terminalWindowsShell
			: DEFAULT_CONFIG.terminalWindowsShell,
		composerGrowthLimit: config.composerGrowthLimit ?? DEFAULT_CONFIG.composerGrowthLimit,
		questionPanelHeight: isQuestionPanelHeight(config.questionPanelHeight)
			? config.questionPanelHeight
			: DEFAULT_CONFIG.questionPanelHeight,
		chatLineWidth: isLineWidth(config.chatLineWidth)
			? config.chatLineWidth
			: DEFAULT_CONFIG.chatLineWidth,
		fileLineWidth: isLineWidth(config.fileLineWidth)
			? config.fileLineWidth
			: DEFAULT_CONFIG.fileLineWidth,
		chatLineWidthBounded:
			typeof config.chatLineWidthBounded === "boolean"
				? config.chatLineWidthBounded
				: DEFAULT_CONFIG.chatLineWidthBounded,
		fileLineWidthBounded:
			typeof config.fileLineWidthBounded === "boolean"
				? config.fileLineWidthBounded
				: DEFAULT_CONFIG.fileLineWidthBounded,
		voiceInputEnabled:
			typeof config.voiceInputEnabled === "boolean"
				? config.voiceInputEnabled
				: DEFAULT_CONFIG.voiceInputEnabled,
		customLayoutPresets: config.customLayoutPresets ?? DEFAULT_CONFIG.customLayoutPresets,
		defaultModel: config.defaultModel,
		defaultEffort: config.defaultEffort,
		reviewModel: config.reviewModel,
		reviewEffort: config.reviewEffort,
		favoriteModels: config.favoriteModels ?? DEFAULT_CONFIG.favoriteModels,
		recentModels: config.recentModels ?? DEFAULT_CONFIG.recentModels,
		reviewAutoFix: config.reviewAutoFix ?? DEFAULT_CONFIG.reviewAutoFix,
		reviewAutoFixRounds: isReviewAutoFixRounds(config.reviewAutoFixRounds)
			? config.reviewAutoFixRounds
			: DEFAULT_CONFIG.reviewAutoFixRounds,
		agentReviewEnabled: config.agentReviewEnabled ?? DEFAULT_CONFIG.agentReviewEnabled,
		repeatHints: config.repeatHints ?? DEFAULT_CONFIG.repeatHints,
		disabledExtensions: Array.isArray(config.disabledExtensions)
			? config.disabledExtensions
			: DEFAULT_CONFIG.disabledExtensions,
		extensionSettings:
			config.extensionSettings && typeof config.extensionSettings === "object"
				? config.extensionSettings
				: DEFAULT_CONFIG.extensionSettings,
		keybindingOverrides:
			config.keybindings &&
			typeof config.keybindings === "object" &&
			!Array.isArray(config.keybindings)
				? config.keybindings
				: DEFAULT_CONFIG.keybindings,
		pullRequestFilters: Object.fromEntries(
			Object.entries(config.pullRequestFilters ?? {}).filter((entry) =>
				isPullRequestFilter(entry[1]),
			),
		),
		otherAgentSkills: typeof config.otherAgentSkills === "boolean" ? config.otherAgentSkills : true,
		disabledPackages: Array.isArray(config.disabledPackages)
			? config.disabledPackages
			: DEFAULT_CONFIG.disabledPackages,
		locale: isLocalePreference(config.locale) ? config.locale : DEFAULT_CONFIG.locale,
		onboardingDismissed: config.onboardingDismissed === true,
		...normalizeFontSettings(config),
	};
}

function upsertProject(projects: Project[], project: Project): Project[] {
	return projects.some((candidate) => candidate.id === project.id)
		? projects.map((candidate) => (candidate.id === project.id ? project : candidate))
		: [...projects, project];
}

function withExpandedProject(
	record: Record<string, true>,
	projectId: string,
): Record<string, true> {
	return record[projectId] ? record : { ...record, [projectId]: true };
}

function withWorkspaceSelected(history: string[], workspaceId: string): string[] {
	return history[0] === workspaceId
		? history
		: [workspaceId, ...history.filter((id) => id !== workspaceId)];
}

/** No route enters a removed workspace or a chat whose deletion did not finish; the open one stays open. */
function refusesEntry(
	state: Pick<AppState, "workspaces" | "activeWorkspaceId" | "removedWorkspaceIds">,
	workspaceId: string,
): boolean {
	if (state.removedWorkspaceIds[workspaceId]) return true;
	return (
		state.activeWorkspaceId !== workspaceId &&
		selectWorkspaceById(state, workspaceId)?.deletionPending === true
	);
}

function workspaceActivationPatch(
	state: Pick<
		AppState,
		| "removedWorkspaceIds"
		| "workspaceSelectionHistory"
		| "workspaces"
		| "sessionStateByWorkspace"
		| "workspaceSettlingSupported"
		| "workspaceSettleAttentionSupported"
		| "settleIdleDays"
		| "activeWorkspaceId"
		| "activeWorkspaceLiveLatch"
	>,
	workspace: Pick<Workspace, "id" | "projectId">,
):
	| Pick<
			AppState,
			| "selectedProjectId"
			| "activeWorkspaceId"
			| "activeCreationId"
			| "workspaceSelectionHistory"
			| "activeWorkspaceLiveLatch"
	  >
	| Record<string, never> {
	if (refusesEntry(state, workspace.id)) return {};
	const record = state.workspaces[workspace.projectId]?.find((w) => w.id === workspace.id);
	const activeWorkspaceLiveLatch =
		state.activeWorkspaceId === workspace.id
			? state.activeWorkspaceLiveLatch
			: record === undefined ||
				selectWorkspaceSettledReason(
					{ ...state, activeWorkspaceId: null, activeWorkspaceLiveLatch: false },
					record,
					Date.now(),
				) === null;
	return {
		selectedProjectId: workspace.projectId,
		activeWorkspaceId: workspace.id,
		activeCreationId: null,
		activeWorkspaceLiveLatch,
		workspaceSelectionHistory: withWorkspaceSelected(state.workspaceSelectionHistory, workspace.id),
	};
}

function recentWorkspaceFallback(
	state: Pick<
		AppState,
		| "projects"
		| "workspaces"
		| "activeWorkspaceId"
		| "removedWorkspaceIds"
		| "workspaceSelectionHistory"
	>,
	excludedWorkspaceId: string,
): Workspace | null {
	const openProjectIds = new Set(state.projects.map((project) => project.id));
	for (const workspaceId of state.workspaceSelectionHistory) {
		if (workspaceId === excludedWorkspaceId || state.removedWorkspaceIds[workspaceId]) continue;
		const workspace = selectWorkspaceById(state, workspaceId);
		if (workspace && openProjectIds.has(workspace.projectId) && !workspace.deletionPending) {
			return workspace;
		}
	}
	return null;
}

function pruneExpandedProjects(
	state: Pick<AppState, "expandedProjectIds">,
	projects: Project[],
): Pick<AppState, "expandedProjectIds"> | Record<string, never> {
	const open = new Set(projects.map((project) => project.id));
	const kept = Object.keys(state.expandedProjectIds).filter((id) => open.has(id));
	if (kept.length === Object.keys(state.expandedProjectIds).length) return {};
	return {
		expandedProjectIds: Object.fromEntries(kept.map((id) => [id, true as const])),
	};
}

function reconcileProjectNavigation(
	state: Pick<AppState, "selectedProjectId" | "activeWorkspaceId" | "workspaces">,
	projects: Project[],
):
	| Pick<AppState, "selectedProjectId" | "activeWorkspaceId" | "activeCreationId">
	| Record<string, never> {
	const currentProjectId = selectActiveWorkspaceProjectId(state) ?? state.selectedProjectId;
	if (!currentProjectId || projects.some((project) => project.id === currentProjectId)) return {};
	return {
		selectedProjectId: selectRepoProjects({ projects })[0]?.id ?? null,
		activeWorkspaceId: null,
		activeCreationId: null,
	};
}

function withPathMembership(
	list: readonly string[],
	paths: readonly string[],
	member: boolean,
): readonly string[] {
	const current = new Set(list);
	const changed = paths.filter((path) => current.has(path) !== member);
	if (changed.length === 0) return list;
	if (member) return [...list, ...changed];
	const removed = new Set(changed);
	return list.filter((path) => !removed.has(path));
}

function revealFilesPatch(
	state: Pick<AppState, "layoutIntents">,
	workspaceId: string,
	filesMode: FilesMode,
	options?: RevealOptions,
): Pick<AppState, "layoutIntents" | "filesMode"> {
	return {
		layoutIntents: appendLayoutIntent(state.layoutIntents, {
			kind: "reveal-tool",
			workspaceId,
			tool: "files",
			...options,
		}),
		filesMode,
	};
}

function patchFilesTreeView(
	state: Pick<AppState, "filesTreeByWorkspace" | "removedWorkspaceIds">,
	workspaceId: string,
	update: (view: FilesTreeView) => FilesTreeView,
): Pick<AppState, "filesTreeByWorkspace"> | Record<string, never> {
	if (state.removedWorkspaceIds[workspaceId]) return {};
	const view = selectFilesTreeView(state, workspaceId);
	const next = update(view);
	if (next === view) return {};
	return { filesTreeByWorkspace: { ...state.filesTreeByWorkspace, [workspaceId]: next } };
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
	const { [key]: _dropped, ...rest } = record;
	return rest;
}

function hydratedPanelViews(
	current: AppState["panelViewStatesByWorkspace"],
	restored: Record<string, Record<string, unknown>>,
): AppState["panelViewStatesByWorkspace"] {
	const next = { ...current };
	for (const [workspaceId, views] of Object.entries(restored)) {
		next[workspaceId] = { ...views, ...current[workspaceId] };
	}
	return next;
}

function withoutPanelViewStates(
	states: AppState["panelViewStatesByWorkspace"],
	workspaceId: string,
	drop: (key: string) => boolean,
): AppState["panelViewStatesByWorkspace"] {
	const current = states[workspaceId];
	if (!current) return states;
	const kept = Object.entries(current).filter(([key]) => !drop(key));
	if (kept.length === Object.keys(current).length) return states;
	return { ...states, [workspaceId]: Object.fromEntries(kept) };
}

function appendLayoutIntent(intents: LayoutIntent[], input: LayoutIntentInput): LayoutIntent[] {
	return [...intents, { ...input, id: randomId("layout-intent") }];
}

function layoutOpenIntentFields(options: LayoutOpenOptions) {
	return {
		...(options.targetGroupId ? { targetGroupId: options.targetGroupId } : {}),
		...(options.activate === false ? { activate: false } : {}),
		...(Object.hasOwn(options, "navigation") ? { navigation: options.navigation } : {}),
		...(options.countNavigation !== undefined ? { countNavigation: options.countNavigation } : {}),
		...(options.claimPreview ? { claimPreview: true } : {}),
		...(options.focus ? { focus: options.focus } : {}),
	};
}

function navigationCountedAtRequest(options: LayoutOpenOptions): boolean {
	return Object.hasOwn(options, "navigation");
}

function isSessionDeleted(
	state: Pick<AppState, "deletedSessionsByWorkspace">,
	workspaceId: string,
	sessionId: string,
): boolean {
	return state.deletedSessionsByWorkspace[workspaceId]?.[sessionId] === true;
}

function patchResourceTab(
	state: Pick<AppState, "tabsByWorkspace">,
	workspaceId: string,
	id: string,
	patch: (tab: FileTab | DiffTab) => FileTab | DiffTab,
): Partial<AppState> {
	const tabs = state.tabsByWorkspace[workspaceId] ?? [];
	if (!tabs.some((tab) => tab.id === id && (tab.kind === "file" || tab.kind === "diff"))) {
		return {};
	}
	return {
		tabsByWorkspace: {
			...state.tabsByWorkspace,
			[workspaceId]: tabs.map((tab) =>
				tab.id === id && (tab.kind === "file" || tab.kind === "diff") ? patch(tab) : tab,
			),
		},
	};
}

function patchDiffTab(
	state: Pick<AppState, "activeWorkspaceId" | "tabsByWorkspace">,
	id: string,
	patch: (tab: DiffTab) => DiffTab,
): Partial<AppState> {
	const wsId = state.activeWorkspaceId;
	if (!wsId) return {};
	const tabs = state.tabsByWorkspace[wsId] ?? [];
	if (!tabs.some((t) => t.id === id && t.kind === "diff")) return {};
	return {
		tabsByWorkspace: {
			...state.tabsByWorkspace,
			[wsId]: tabs.map((t) => (t.id === id && t.kind === "diff" ? patch(t) : t)),
		},
	};
}

function patchChangesTab(
	state: Pick<AppState, "tabsByWorkspace">,
	workspaceId: string,
	id: string,
	patch: (tab: ChangesTab) => ChangesTab,
): Partial<AppState> {
	const tabs = state.tabsByWorkspace[workspaceId] ?? [];
	const index = tabs.findIndex((tab) => tab.id === id && tab.kind === "changes");
	const current = tabs[index];
	if (current?.kind !== "changes") return {};
	const next = patch(current);
	if (next === current) return {};
	return { tabsByWorkspace: { ...state.tabsByWorkspace, [workspaceId]: tabs.with(index, next) } };
}

function recordChangesTabProgress(
	state: Pick<
		AppState,
		"tabsByWorkspace" | "previewTabByWorkspace" | "layoutIntents" | "layoutDocumentsByWorkspace"
	>,
	workspaceId: string,
	id: string,
	patch: (tab: ChangesTab) => ChangesTab,
): Partial<AppState> {
	const patched = patchChangesTab(state, workspaceId, id, patch);
	const tab = patched.tabsByWorkspace?.[workspaceId]?.find((candidate) => candidate.id === id);
	if (tab?.kind !== "changes") return patched;
	const placement = selectLayoutResourcePlacement(state, workspaceId, tab);
	return {
		...patched,
		previewTabByWorkspace:
			state.previewTabByWorkspace[workspaceId] === id
				? omitKey(state.previewTabByWorkspace, workspaceId)
				: state.previewTabByWorkspace,
		layoutIntents: appendLayoutIntent(state.layoutIntents, {
			kind: "select",
			workspaceId,
			tabId: placement?.tabId ?? id,
			keep: true,
			focus: false,
			countNavigation: false,
		}),
	};
}

function sameSpecNode(a: SpecGraphNode, b: SpecGraphNode): boolean {
	return (
		a.id === b.id &&
		a.type === b.type &&
		a.title === b.title &&
		a.status === b.status &&
		a.path === b.path &&
		a.parent === b.parent &&
		shallowEqualArrays(a.dependsOn, b.dependsOn) &&
		shallowEqualArrays(a.references, b.references) &&
		shallowEqualArrays(a.implements, b.implements) &&
		shallowEqualArrays(a.tags, b.tags)
	);
}

function bumpNav(s: AppState, workspaceId: string): Record<string, number> {
	return { ...s.navTickByWorkspace, [workspaceId]: selectWorkspaceNavTick(s, workspaceId) + 1 };
}

function advanceCenterNavigation(
	s: AppState,
	workspaceId: string,
	preferredGroupId?: string,
): {
	stamp: CenterNavigationStamp | null;
	patch: Pick<AppState, "navTickByWorkspace" | "layoutAttentionByWorkspace">;
} {
	const attention = s.layoutAttentionByWorkspace[workspaceId];
	if (!attention) {
		return {
			stamp: null,
			patch: {
				navTickByWorkspace: bumpNav(s, workspaceId),
				layoutAttentionByWorkspace: s.layoutAttentionByWorkspace,
			},
		};
	}
	const fallbackGroupId =
		readLayoutNavigationClock(attention, attention.lastFocusedCenterGroupId) !== undefined
			? attention.lastFocusedCenterGroupId
			: (Object.keys(attention.navigationClockByGroup).find(
					(candidate) => readLayoutNavigationClock(attention, candidate) !== undefined,
				) ?? attention.lastFocusedCenterGroupId);
	const groupId =
		preferredGroupId && readLayoutNavigationClock(attention, preferredGroupId) !== undefined
			? preferredGroupId
			: fallbackGroupId;
	const clock = (readLayoutNavigationClock(attention, groupId) ?? 0) + 1;
	return {
		stamp: { groupId, clock },
		patch: {
			navTickByWorkspace: bumpNav(s, workspaceId),
			layoutAttentionByWorkspace: {
				...s.layoutAttentionByWorkspace,
				[workspaceId]: {
					...attention,
					lastFocusedCenterGroupId: groupId,
					navigationClockByGroup: nullProto<Record<string, number>>(
						attention.navigationClockByGroup,
						{ [groupId]: clock },
					),
				},
			},
		},
	};
}

export function captureCenterNavigation(
	state: { layoutAttentionByWorkspace: Record<string, LayoutAttention> },
	workspaceId: string,
): CenterNavigationStamp | null {
	const attention = state.layoutAttentionByWorkspace[workspaceId];
	if (!attention) return null;
	const groupId = attention.lastFocusedCenterGroupId;
	return {
		groupId,
		clock: readLayoutNavigationClock(attention, groupId) ?? 0,
	};
}

export function layoutOpenOptionsForNavigation(
	state: {
		layoutAttentionByWorkspace: Record<string, LayoutAttention>;
		activeWorkspaceId?: string | null;
	},
	workspaceId: string,
	stamp: CenterNavigationStamp | null,
): LayoutOpenOptions {
	if (!stamp) {
		return state.activeWorkspaceId !== undefined && state.activeWorkspaceId !== workspaceId
			? { activate: false, navigation: stamp }
			: { navigation: stamp };
	}
	const attention = state.layoutAttentionByWorkspace[workspaceId];
	const clock = attention ? readLayoutNavigationClock(attention, stamp.groupId) : undefined;
	const destinationSurvived = clock !== undefined;
	const workspaceStillActive =
		state.activeWorkspaceId === undefined || state.activeWorkspaceId === workspaceId;
	const activate =
		workspaceStillActive &&
		(!destinationSurvived ||
			(clock === stamp.clock && attention?.lastFocusedCenterGroupId === stamp.groupId));
	return {
		targetGroupId: stamp.groupId,
		...(activate ? {} : { activate: false }),
		navigation: stamp,
	};
}

export function shouldAdvanceAcceptedNavigation(
	attention: LayoutAttention,
	navigation: CenterNavigationStamp | null | undefined,
): boolean {
	if (navigation === undefined || navigation === null) return true;
	return readLayoutNavigationClock(attention, navigation.groupId) === undefined;
}

/** The requested chat that owns the screen: until it is the selected tab, or a newer navigation replaced it. */
export function selectPendingChatRequest(
	state: Pick<
		AppState,
		| "chatRequest"
		| "activeWorkspaceId"
		| "navTickByWorkspace"
		| "activeTabByWorkspace"
		| "tabsByWorkspace"
		| "layoutDocumentsByWorkspace"
		| "layoutAttentionByWorkspace"
	>,
): ChatRequest | null {
	const request = state.chatRequest;
	if (!request || state.activeWorkspaceId !== request.workspaceId) return null;
	const { workspaceId, sessionId, navigation } = request;
	const isRequested = (tab: EditorTab | LayoutCenterTab | null | undefined) =>
		tab?.kind === "chat" && tab.sessionId === sessionId;
	if (isRequested(selectAttentionCenterTab(state, workspaceId))) return null;
	const opening = state.tabsByWorkspace[workspaceId]?.find(
		(tab) => tab.id === state.activeTabByWorkspace[workspaceId],
	);
	const current = navigation
		? layoutOpenOptionsForNavigation(state, workspaceId, navigation).activate !== false
		: selectWorkspaceNavTick(state, workspaceId) === request.navTick || isRequested(opening);
	return current ? request : null;
}

export function isCenterNavigationCurrent(
	state: { layoutAttentionByWorkspace: Record<string, LayoutAttention> },
	workspaceId: string,
	stamp: CenterNavigationStamp | null,
): boolean {
	if (!stamp) return true;
	const attention = state.layoutAttentionByWorkspace[workspaceId];
	const clock = attention ? readLayoutNavigationClock(attention, stamp.groupId) : undefined;
	return clock === undefined || clock === stamp.clock;
}

function layoutIntentTargetsSession(
	intent: LayoutIntent,
	workspaceId: string,
	sessionId: string,
): boolean {
	if (intent.workspaceId !== workspaceId) return false;
	if (intent.kind === "open") return editorSessionId(intent.tab) === sessionId;
	if (intent.kind === "select" && intent.resource) {
		return editorSessionId(intent.resource) === sessionId;
	}
	return false;
}

function withoutChat(
	s: AppState,
	workspaceId: string,
	sessionId: string,
	countNavigation: boolean,
): AppState {
	if (s.removedWorkspaceIds[workspaceId]) return s;
	const alreadyDeleted = isSessionDeleted(s, workspaceId, sessionId);
	const tabs = s.tabsByWorkspace[workspaceId] ?? [];
	const sessionTabs = tabs.filter((candidate) => editorSessionId(candidate) === sessionId);
	const closed = s.closedChatsByWorkspace[workspaceId] ?? [];
	const inHistory = closed.some((chat) => chat.sessionId === sessionId);
	const hasRuntime = s.sessions[sessionId] !== undefined;
	const hasResources = s.resourceSnapshots[workspaceId]?.[sessionId] !== undefined;
	const hasMcpStatus = s.mcpByWorkspace[workspaceId]?.sessions[sessionId] !== undefined;
	const hasHostState = s.sessionStateByWorkspace[workspaceId]?.[sessionId] !== undefined;
	const hasRenderedCompletion = Object.hasOwn(s.renderedCompletionBySession, sessionId);
	const isObscured = Boolean(s.obscuredChatSessions[sessionId]);
	const hasSkillBaseline = Object.hasOwn(s.skillsSyncedTickBySession, sessionId);
	const targetsLocation =
		s.chatLocationRequest?.workspaceId === workspaceId &&
		s.chatLocationRequest.sessionId === sessionId;
	const targetsRoute =
		s.routeChatTarget?.workspaceId === workspaceId && s.routeChatTarget.sessionId === sessionId;
	const targetsHistory = s.historyOpenRequest?.sessionId === sessionId;
	const hasStaleLayoutIntent = s.layoutIntents.some((intent) =>
		layoutIntentTargetsSession(intent, workspaceId, sessionId),
	);
	if (
		alreadyDeleted &&
		sessionTabs.length === 0 &&
		!inHistory &&
		!hasRuntime &&
		!hasResources &&
		!hasMcpStatus &&
		!hasHostState &&
		!hasRenderedCompletion &&
		!isObscured &&
		!hasSkillBaseline &&
		!targetsLocation &&
		!targetsRoute &&
		!targetsHistory &&
		!hasStaleLayoutIntent
	) {
		return s;
	}

	const removedTabIds = new Set(sessionTabs.map((candidate) => candidate.id));
	const remaining =
		sessionTabs.length > 0 ? tabs.filter((candidate) => !removedTabIds.has(candidate.id)) : tabs;
	const wasActive =
		s.activeTabByWorkspace[workspaceId] !== null &&
		removedTabIds.has(s.activeTabByWorkspace[workspaceId] ?? "");
	const survivingLayoutIntents = hasStaleLayoutIntent
		? s.layoutIntents.filter(
				(intent) => !layoutIntentTargetsSession(intent, workspaceId, sessionId),
			)
		: s.layoutIntents;
	return {
		...s,
		layoutIntents: alreadyDeleted
			? survivingLayoutIntents
			: appendLayoutIntent(survivingLayoutIntents, {
					kind: "remove-session",
					workspaceId,
					sessionId,
				}),
		...(!alreadyDeleted
			? {
					deletedSessionsByWorkspace: nullProto<Record<string, Record<string, true>>>(
						s.deletedSessionsByWorkspace,
						{
							[workspaceId]: nullProto<Record<string, true>>(
								s.deletedSessionsByWorkspace[workspaceId],
								{ [sessionId]: true },
							),
						},
					),
				}
			: {}),
		...(sessionTabs.length > 0
			? { tabsByWorkspace: { ...s.tabsByWorkspace, [workspaceId]: remaining } }
			: {}),
		...(wasActive
			? {
					activeTabByWorkspace: {
						...s.activeTabByWorkspace,
						[workspaceId]: remaining.at(-1)?.id ?? null,
					},
					navTickByWorkspace: countNavigation ? bumpNav(s, workspaceId) : s.navTickByWorkspace,
				}
			: {}),
		...(inHistory
			? {
					closedChatsByWorkspace: {
						...s.closedChatsByWorkspace,
						[workspaceId]: closed.filter((chat) => chat.sessionId !== sessionId),
					},
				}
			: {}),
		...(hasRuntime ? { sessions: omitKey(s.sessions, sessionId) } : {}),
		...(s.planDrafts[sessionId] !== undefined
			? { planDrafts: omitKey(s.planDrafts, sessionId) }
			: {}),
		...(hasResources
			? {
					resourceSnapshots: {
						...s.resourceSnapshots,
						[workspaceId]: omitKey(s.resourceSnapshots[workspaceId] ?? {}, sessionId),
					},
				}
			: {}),
		...(hasMcpStatus
			? { mcpByWorkspace: withoutMcpSession(s.mcpByWorkspace, workspaceId, sessionId) }
			: {}),
		...(hasHostState
			? {
					sessionStateByWorkspace: {
						...s.sessionStateByWorkspace,
						[workspaceId]: omitKey(s.sessionStateByWorkspace[workspaceId] ?? {}, sessionId),
					},
				}
			: {}),
		...(hasRenderedCompletion
			? { renderedCompletionBySession: omitKey(s.renderedCompletionBySession, sessionId) }
			: {}),
		...(isObscured ? { obscuredChatSessions: omitKey(s.obscuredChatSessions, sessionId) } : {}),
		...(hasSkillBaseline
			? { skillsSyncedTickBySession: omitKey(s.skillsSyncedTickBySession, sessionId) }
			: {}),
		...(targetsLocation ? { chatLocationRequest: null } : {}),
		...(targetsRoute ? { routeChatTarget: null } : {}),
		...(s.chatRequest?.workspaceId === workspaceId && s.chatRequest.sessionId === sessionId
			? { chatRequest: { ...s.chatRequest, failed: true } }
			: {}),
		...(targetsHistory ? { historyOpenRequest: null } : {}),
	};
}

function sameSpecGraph(prev: SpecGraphNode[] | undefined, next: SpecGraphNode[]): boolean {
	if (!prev || prev.length !== next.length) return false;
	return prev.every((node, i) => {
		const candidate = next[i];
		return candidate !== undefined && sameSpecNode(node, candidate);
	});
}

function sameReviewSnapshot(prev: ReviewSnapshot | undefined, next: ReviewSnapshot): boolean {
	return prev !== undefined && JSON.stringify(prev) === JSON.stringify(next);
}

function sameSessionStateRecord(
	previous: SessionStateRecord | undefined,
	next: SessionStateRecord,
): boolean {
	return previous !== undefined && JSON.stringify(previous) === JSON.stringify(next);
}

const EXT_UI_ORPHAN_LIMIT = 64;
const REPLAYABLE_EXT_UI: ReadonlySet<ExtUiRequest["kind"]> = new Set([
	"notify",
	"setStatus",
	"setWidget",
	"setTitle",
	"setEditorText",
	"pasteToEditor",
	"notice",
]);

function isDialogRequest(
	request: ExtUiRequest,
): request is Extract<ExtUiRequest, { kind: "select" | "confirm" | "input" | "editor" }> {
	return (
		request.kind === "select" ||
		request.kind === "confirm" ||
		request.kind === "input" ||
		request.kind === "editor"
	);
}

function dialogIsAuthorized(
	state: SessionState | null | undefined,
	request: ExtUiRequest,
): boolean {
	return (
		isDialogRequest(request) &&
		state?.needsInput?.kind === "dialog" &&
		state.needsInput.request.id === request.id
	);
}

function bufferExtUiOrphan(s: AppState, request: ExtUiRequest): Partial<AppState> {
	const stateAuthorizesDialog = Object.values(s.sessionStateByWorkspace).some((records) =>
		dialogIsAuthorized(records[request.sessionId]?.state, request),
	);
	if (!REPLAYABLE_EXT_UI.has(request.kind) && !stateAuthorizesDialog) return {};
	if (s.extUiOrphans.some((frame) => frame.id === request.id)) return {};
	return { extUiOrphans: [...s.extUiOrphans, request].slice(-EXT_UI_ORPHAN_LIMIT) };
}

function installedRuntime(
	s: AppState,
	summary: SessionSummary,
	hydrated: HydratedRuntime,
	syncedTick: number | undefined,
): Pick<AppState, "sessions"> & Partial<Pick<AppState, "skillsSyncedTickBySession">> {
	const runtime: SessionRuntime = {
		...newRuntime(summary.model, summary.thinkingLevel, s.connectionGeneration),
		turns: hydrated.turns,
		toolResults: hydrated.toolResults,
		toolResponses: hydrated.toolResponses,
		isStreaming: summary.isStreaming,
		idleTurnCount: summary.isStreaming ? null : hydrated.turns.length,
		hostState:
			summary.state ??
			s.sessionStateByWorkspace[summary.workspaceId]?.[summary.sessionId]?.state ??
			null,
		...(summary.queue ? { queue: summary.queue } : {}),
		...(hydrated.turnIdByMessageIndex
			? { turnIdByMessageIndex: hydrated.turnIdByMessageIndex }
			: {}),
	};
	return {
		sessions: { ...s.sessions, [summary.sessionId]: runtime },
		...(syncedTick !== undefined
			? {
					skillsSyncedTickBySession: {
						...s.skillsSyncedTickBySession,
						[summary.sessionId]: syncedTick,
					},
				}
			: {}),
	};
}

function replayExtUiOrphans(
	sessionId: string,
	set: (updater: (s: AppState) => Partial<AppState>) => void,
	get: () => AppState,
): void {
	if (!get().sessions[sessionId]) return;
	const state = Object.values(get().sessionStateByWorkspace).find(
		(records) => records[sessionId] !== undefined,
	)?.[sessionId]?.state;
	const sessionFrames = get().extUiOrphans.filter((frame) => frame.sessionId === sessionId);
	if (sessionFrames.length === 0) return;
	const replay = sessionFrames.filter(
		(frame) => !isDialogRequest(frame) || dialogIsAuthorized(state, frame),
	);
	set((s) => ({ extUiOrphans: s.extUiOrphans.filter((frame) => frame.sessionId !== sessionId) }));
	for (const frame of replay) get().applyExtUi(frame);
}

function renameSessionTabs(
	s: AppState,
	wsId: string,
	sessionTabs: readonly (ChatTab | PlanTab)[],
	title: string,
): Pick<AppState, "layoutIntents" | "tabsByWorkspace"> | null {
	let layoutIntents = s.layoutIntents;
	const cached = s.tabsByWorkspace[wsId] ?? [];
	let tabs = cached;
	for (const tab of sessionTabs) {
		const cacheChanged = tab.name !== title;
		const renamed = cacheChanged ? { ...tab, name: title } : tab;
		const identity = editorResourceIdentity(tab);
		const matchesQueuedOpen = (
			intent: LayoutIntent,
		): intent is Extract<LayoutIntent, { kind: "open" }> =>
			intent.kind === "open" &&
			intent.workspaceId === wsId &&
			editorResourceIdentity(intent.tab) === identity;
		const queuedOpen = layoutIntents.find(matchesQueuedOpen);
		const placement = selectLayoutIdentityPlacement(s, wsId, identity);
		const queuedChanged = queuedOpen !== undefined && queuedOpen.tab.name !== title;
		const placementChanged = placement !== null && placement.tab.name !== title;
		if (!cacheChanged && !queuedChanged && !placementChanged) continue;
		if (queuedOpen) {
			if (queuedChanged || placementChanged) {
				layoutIntents = layoutIntents.map((intent) =>
					matchesQueuedOpen(intent)
						? {
								...intent,
								tab: {
									...intent.tab,
									...(placementChanged && placement ? { id: placement.tabId } : {}),
									name: title,
								},
							}
						: intent,
				);
			}
		} else if (placementChanged && placement) {
			layoutIntents = appendLayoutIntent(layoutIntents, {
				kind: "open",
				workspaceId: wsId,
				tab: { ...renamed, id: placement.tabId },
				intent: "keep",
				activate: false,
			});
		}
		if (cacheChanged)
			tabs = tabs.map((candidate) => (candidate.id === tab.id ? renamed : candidate));
	}
	if (layoutIntents === s.layoutIntents && tabs === cached) return null;
	return {
		layoutIntents,
		tabsByWorkspace: tabs === cached ? s.tabsByWorkspace : { ...s.tabsByWorkspace, [wsId]: tabs },
	};
}

function renameChat(s: AppState, sessionId: string, title: string): Partial<AppState> | null {
	let found = false;
	let patch: Partial<AppState> = {};
	for (const [wsId, tabs] of Object.entries(s.tabsByWorkspace)) {
		const sessionTabs = tabs.filter(
			(tab): tab is ChatTab | PlanTab =>
				(tab.kind === "chat" || tab.kind === "plan") && tab.sessionId === sessionId,
		);
		if (sessionTabs.length === 0) continue;
		if (sessionTabs.some((tab) => tab.kind === "chat")) found = true;
		const renamed = renameSessionTabs({ ...s, ...patch }, wsId, sessionTabs, title);
		if (renamed) patch = { ...patch, ...renamed };
	}
	for (const [wsId, chats] of Object.entries(s.closedChatsByWorkspace)) {
		if (!chats.some((chat) => chat.sessionId === sessionId)) continue;
		found = true;
		patch = {
			...patch,
			closedChatsByWorkspace: {
				...s.closedChatsByWorkspace,
				[wsId]: chats.map((chat) => (chat.sessionId === sessionId ? { ...chat, title } : chat)),
			},
		};
		break;
	}
	return found ? patch : null;
}

function withRuntime(
	s: AppState,
	sessionId: string,
	update: (rt: SessionRuntime) => SessionRuntime,
): Partial<AppState> {
	const rt = s.sessions[sessionId];
	if (!rt) return {};
	const next = update(rt);
	return next === rt ? {} : { sessions: { ...s.sessions, [sessionId]: next } };
}

function loginWorkspaceRemoved(
	state: Pick<AppState, "removedWorkspaceIds">,
	target: LoginPush["target"] | undefined,
): boolean {
	return (
		target?.workspaceId !== undefined && state.removedWorkspaceIds[target.workspaceId] === true
	);
}

function newLoginState(
	loginId: string,
	providerId: string,
	target: LoginPush["target"] | undefined,
): LoginState {
	return { loginId, providerId, status: "active", ...(target ? { target } : {}) };
}

function foldLoginFrame(state: LoginState, frame: LoginFrame): LoginState {
	switch (frame.kind) {
		case "authUrl":
			return {
				...state,
				url: frame.url,
				...(frame.instructions ? { instructions: frame.instructions } : {}),
			};
		case "deviceCode":
			return {
				...state,
				deviceCode: {
					userCode: frame.userCode,
					verificationUri: frame.verificationUri,
					...(frame.expiresInSeconds ? { expiresInSeconds: frame.expiresInSeconds } : {}),
				},
			};
		case "select": {
			const { progress: _p, ...rest } = state;
			return { ...rest, input: { kind: "select", message: frame.message, options: frame.options } };
		}
		case "prompt": {
			const { progress: _p, ...rest } = state;
			return {
				...rest,
				input: {
					kind: "prompt",
					message: frame.message,
					...(frame.placeholder ? { placeholder: frame.placeholder } : {}),
					...(frame.allowEmpty ? { allowEmpty: true } : {}),
					...(frame.secret ? { secret: true } : {}),
				},
			};
		}
		case "progress":
			return { ...state, progress: frame.message };
		case "success": {
			const { input: _i, progress: _p, ...rest } = state;
			return { ...rest, status: "success" };
		}
		case "error": {
			const { input: _i, progress: _p, ...rest } = state;
			return { ...rest, status: "error", error: frame.message };
		}
	}
}

function nextTerminalTitle(list: TerminalTab[]): string {
	const used = list.flatMap((tab) => defaultTerminalIndex(tab.title) ?? []);
	return defaultTerminalTitle(Math.max(0, ...used) + 1);
}

export const useAppStore = create<AppState>((set, get) => ({
	status: "connecting",
	connectionGeneration: 0,
	welcomeGeneration: 0,
	protocolVersion: null,
	welcomeProtocolVersion: null,
	hostPlatform: null,
	hostAppVersion: null,
	hostUpdate: null,
	accessPrincipal: null,
	viewTokens: {},
	installViewToken: (key, token) =>
		set((state) => ({ viewTokens: { ...state.viewTokens, [key]: token } })),
	accessState: null,
	installAccessState: (accessState) =>
		set(({ accessPrincipal }) => {
			const owner = accessState?.people.find((person) => person.owner);
			if (accessPrincipal?.kind !== "owner" || !owner) return { accessState };
			return {
				accessState,
				accessPrincipal: { ...accessPrincipal, personId: owner.id, name: owner.name },
			};
		}),
	presence: {},
	planDrafts: {},
	applyPresence: ({ sessionId, viewers }) =>
		set((state) => {
			if (viewers.length > 0) return { presence: { ...state.presence, [sessionId]: viewers } };
			if (!(sessionId in state.presence)) return state;
			const { [sessionId]: _gone, ...rest } = state.presence;
			return { presence: rest };
		}),
	projects: [],
	recentProjects: [],
	workspaces: {},
	removedWorkspaceIds: nullProto<Record<string, true>>(),
	chatContinuations: {},
	initiatedContinuations: {},
	expandedProjectIds: nullProto<Record<string, true>>(),
	collapsedPanelSections: nullProto<Record<string, true>>(),
	workspaceSettlingSupported: false,
	workspaceSettleAttentionSupported: false,
	settledShelfExpanded: nullProto<Record<string, true>>(),
	settledShelfShown: nullProto<Record<string, number>>(),
	settledRemovalReview: null,
	selectedProjectId: null,
	activeWorkspaceId: null,
	activeWorkspaceLiveLatch: false,
	workspaceSelectionHistory: [],
	routeChatTarget: null,
	routeChatTargetGeneration: 0,
	chatRequest: null,
	composerFocusRequest: null,
	desktopHosts: null,
	setDesktopHosts: (desktopHosts) => set({ desktopHosts }),
	workbenchFrame: null,
	workspaceViewsByWorkspace: {},
	layoutStateReady: false,
	localLayoutPreferences: { ...DEFAULT_LOCAL_LAYOUT_PREFERENCES },
	layoutDocumentsByWorkspace: {},
	layoutAttentionByWorkspace: {},
	layoutProjectionEpoch: 0,
	panelsToRestore: [],
	layoutIntents: [],
	tabsByWorkspace: {},
	activeTabByWorkspace: {},
	previewTabByWorkspace: {},
	navTickByWorkspace: {},
	closedChatsByWorkspace: {},
	chatStartsByWorkspace: {},
	workspaceCreations: {},
	activeCreationId: null,
	creationChatToOpen: null,
	sentCreationPrompts: {},
	workspaceRetryDraft: null,
	deletedSessionsByWorkspace: nullProto<Record<string, Record<string, true>>>(),
	terminalsByWorkspace: {},
	activeTerminalByWorkspace: {},
	sessions: {},
	sessionStateByWorkspace: {},
	sessionStateClock: 0,
	sessionStateSnapshotInstalled: false,
	renderedCompletionBySession: {},
	markingUnreadWorkspaces: {},
	markedUnreadBySession: {},
	obscuredChatSessions: {},
	extUiOrphans: [],
	models: [],
	hiddenModels: [],
	providerVersion: 0,
	providerStatusVersion: 0,
	providerStatus: { version: -1, report: null, failed: false },
	templatesVersion: 0,
	packagesVersion: 0,
	extensionCatalog: "loading",
	modelsRefreshing: false,
	modelsFresh: false,
	changesRequest: null,
	specRequest: null,
	filesRevealRequest: null,
	specsByWorkspace: {},
	artifactsByWorkspace: {},
	artifactsTickByWorkspace: {},
	artifactsSeenByWorkspace: {},
	artifactsShowIgnored: true,
	artifactsView: null,
	artifactsTreeExpandedByWorkspace: {},
	reviewsByWorkspace: {},
	reviewFocusRequest: null,
	changesView: "tree",
	filesMode: "all",
	fileClipboard: null,
	filesTreeByWorkspace: {},
	changesLayout: "stacked",
	diffScopeByWorkspace: {},
	panelViewStatesByWorkspace: {},
	chatLocationRequest: null,
	historyOpenRequest: null,
	fsChangesByWorkspace: {},
	turnsByWorkspace: {},
	skillChangeTickByWorkspace: {},
	skillsSyncedTickBySession: {},
	activeLogin: null,
	loginStarting: false,
	unheldLoginFrame: null,
	settingsOpen: false,
	settingsSection: SettingsSection.Providers,
	settingsTarget: null,
	settingsSectionOpen: false,
	surveyInvitationOpen: false,
	surveyWindowOpen: false,
	inAppSurvey: null,
	notificationPromptOpen: false,
	searchOpen: false,
	searchSession: 0,
	shortcutsOpen: false,
	doubleShiftSearch: CLIENT_PREFERENCE_DEFAULTS.doubleShiftSearch,
	theme: DEFAULT_CONFIG.theme,
	themeMode: DEFAULT_CONFIG.themeMode,
	systemThemePair: DEFAULT_CONFIG.systemThemePair,
	analyticsEnabled: DEFAULT_CONFIG.analyticsEnabled,
	analyticsConsentConfirmed: DEFAULT_CONFIG.analyticsConsentConfirmed,
	notificationsEnabled: DEFAULT_CONFIG.notificationsEnabled,
	subagentsEnabled: DEFAULT_CONFIG.subagentsEnabled,
	disabledSubagents: DEFAULT_CONFIG.disabledSubagents,
	subagentMaxConcurrent: DEFAULT_CONFIG.subagentMaxConcurrent,
	settleIdleDays: DEFAULT_CONFIG.settleIdleDays,
	worktreeDirectory: undefined,
	settledRemovalDays: DEFAULT_CONFIG.settledRemovalDays,
	projectsFolder: DEFAULT_CONFIG.projectsFolder,
	jbcentralQuotaEnabled: DEFAULT_CONFIG.jbcentralQuotaEnabled,
	jbcentralQuotaRefreshSeconds: DEFAULT_CONFIG.jbcentralQuotaRefreshSeconds,
	terminalReplayKb: DEFAULT_CONFIG.terminalReplayKb,
	terminalCopyOnSelect: CLIENT_PREFERENCE_DEFAULTS.terminalCopyOnSelect,
	composerCollapse: CLIENT_PREFERENCE_DEFAULTS.composerCollapse,
	resourcesCardPinned: CLIENT_PREFERENCE_DEFAULTS.resourcesCardPinned,
	resourcesCardEdge: CLIENT_PREFERENCE_DEFAULTS.resourcesCardEdge,
	terminalWindowsShell: DEFAULT_CONFIG.terminalWindowsShell,
	composerGrowthLimit: DEFAULT_CONFIG.composerGrowthLimit,
	questionPanelHeight: DEFAULT_CONFIG.questionPanelHeight,
	chatLineWidth: DEFAULT_CONFIG.chatLineWidth,
	fileLineWidth: DEFAULT_CONFIG.fileLineWidth,
	chatLineWidthBounded: DEFAULT_CONFIG.chatLineWidthBounded,
	fileLineWidthBounded: DEFAULT_CONFIG.fileLineWidthBounded,
	voiceInputEnabled: DEFAULT_CONFIG.voiceInputEnabled,
	chatMessageOrder: "oldest-first",
	diffWrapLines: false,
	markdownOutlineVisible: null,
	markdownOutlineSide: CLIENT_PREFERENCE_DEFAULTS.markdownOutlineSide,
	density: CLIENT_PREFERENCE_DEFAULTS.density,
	customLayoutPresets: DEFAULT_CONFIG.customLayoutPresets,
	defaultModel: DEFAULT_CONFIG.defaultModel,
	defaultEffort: DEFAULT_CONFIG.defaultEffort,
	reviewModel: DEFAULT_CONFIG.reviewModel,
	reviewEffort: DEFAULT_CONFIG.reviewEffort,
	favoriteModels: DEFAULT_CONFIG.favoriteModels,
	recentModels: DEFAULT_CONFIG.recentModels,
	reviewAutoFix: DEFAULT_CONFIG.reviewAutoFix,
	reviewAutoFixRounds: DEFAULT_CONFIG.reviewAutoFixRounds,
	agentReviewEnabled: DEFAULT_CONFIG.agentReviewEnabled,
	repeatHints: DEFAULT_CONFIG.repeatHints,
	disabledExtensions: DEFAULT_CONFIG.disabledExtensions,
	extensionSettings: DEFAULT_CONFIG.extensionSettings,
	keybindingOverrides: DEFAULT_CONFIG.keybindings,
	pullRequestFilters: DEFAULT_CONFIG.pullRequestFilters,
	otherAgentSkills: DEFAULT_CONFIG.otherAgentSkills,
	disabledPackages: DEFAULT_CONFIG.disabledPackages,
	locale: DEFAULT_CONFIG.locale,
	localLocales: null,
	installLocalLocales: (snapshot) => set({ localLocales: snapshot }),
	userThemes: null,
	installUserThemes: (snapshot) => set({ userThemes: snapshot }),
	interfaceFont: DEFAULT_CONFIG.interfaceFont,
	codeFont: DEFAULT_CONFIG.codeFont,
	codeFontSize: DEFAULT_CONFIG.codeFontSize,
	terminalFontSize: DEFAULT_CONFIG.terminalFontSize,
	codeLigatures: DEFAULT_CONFIG.codeLigatures,
	fontWeightOffset: DEFAULT_CONFIG.fontWeightOffset,
	userFonts: null,
	installUserFonts: (snapshot) => set({ userFonts: snapshot }),
	speech: null,
	installSpeechStatus: (speech) => set({ speech }),
	onboardingDismissed: DEFAULT_CONFIG.onboardingDismissed,
	onboardingWizard: "pending",
	toasts: [],
	resourceSnapshots: {},
	resourceRevision: 0,
	mcpByWorkspace: {},
	mcpRevision: 0,
	installMcpList: (read, result) =>
		set((state) => {
			if (
				!selectSupportsMcp(state) ||
				!isConnectedGeneration(state, read.connectionGeneration) ||
				state.removedWorkspaceIds[read.workspaceId]
			)
				return {};
			const deleted = state.deletedSessionsByWorkspace[read.workspaceId] ?? {};
			return {
				mcpByWorkspace: {
					...state.mcpByWorkspace,
					[read.workspaceId]: foldMcpList(
						state.mcpByWorkspace[read.workspaceId],
						{
							...result,
							statuses: result.statuses.filter((snapshot) => !deleted[snapshot.sessionId]),
						},
						read,
					),
				},
			};
		}),
	applyMcpStatus: (snapshot) =>
		set((state) => {
			if (
				!selectSupportsMcp(state) ||
				state.status !== "connected" ||
				!isChatResourceScopeAlive(state, snapshot)
			)
				return {};
			const projection = state.mcpByWorkspace[snapshot.workspaceId] ?? EMPTY_MCP_PROJECTION;
			const revision = state.mcpRevision + 1;
			const held = foldMcpSnapshot(
				projection.sessions[snapshot.sessionId],
				snapshot,
				state.connectionGeneration,
				revision,
			);
			if (!held) return {};
			return {
				mcpRevision: revision,
				mcpByWorkspace: {
					...state.mcpByWorkspace,
					[snapshot.workspaceId]: {
						...projection,
						sessions: { ...projection.sessions, [snapshot.sessionId]: held },
					},
				},
			};
		}),
	invalidateChatResources: (scope) =>
		set((state) => {
			if (
				!isChatResourceScopeAlive(state, scope) ||
				!supportsChatResources(state.protocolVersion) ||
				state.status !== "connected"
			)
				return {};
			const previous = state.resourceSnapshots[scope.workspaceId]?.[scope.sessionId];
			const revision = state.resourceRevision + 1;
			return {
				resourceRevision: revision,
				resourceSnapshots: {
					...state.resourceSnapshots,
					[scope.workspaceId]: {
						...state.resourceSnapshots[scope.workspaceId],
						[scope.sessionId]: {
							snapshot: previous?.snapshot ?? null,
							...(previous?.older ? { older: previous.older } : {}),
							connectionGeneration: previous?.connectionGeneration ?? null,
							revision,
							fresh: false,
							error: null,
						},
					},
				},
			};
		}),
	installChatResources: (read, snapshot) =>
		set((state) => {
			if (
				!isChatResourceReadCurrent(state, read) ||
				snapshot.workspaceId !== read.workspaceId ||
				snapshot.sessionId !== read.sessionId
			)
				return {};
			const previous = state.resourceSnapshots[read.workspaceId]?.[read.sessionId];
			const older =
				previous?.connectionGeneration === read.connectionGeneration
					? carryOlderResources(previous, snapshot)
					: undefined;
			return {
				resourceSnapshots: {
					...state.resourceSnapshots,
					[read.workspaceId]: {
						...state.resourceSnapshots[read.workspaceId],
						[read.sessionId]: {
							snapshot,
							...(older ? { older } : {}),
							connectionGeneration: read.connectionGeneration,
							revision: read.revision,
							fresh: true,
							error: null,
						},
					},
				},
			};
		}),
	appendChatResourceHistory: (read, kind, after, page) =>
		set((state) => {
			const projection = state.resourceSnapshots[read.workspaceId]?.[read.sessionId];
			if (
				!projection ||
				projection.connectionGeneration !== read.connectionGeneration ||
				!isChatResourceConnectionCurrent(state, read)
			)
				return {};
			const older = appendOlderResources(projection, kind, after, page);
			if (!older) return {};
			return {
				resourceSnapshots: {
					...state.resourceSnapshots,
					[read.workspaceId]: {
						...state.resourceSnapshots[read.workspaceId],
						[read.sessionId]: { ...projection, older },
					},
				},
			};
		}),
	failChatResources: (read, error, retrying) =>
		set((state) => {
			const previous = state.resourceSnapshots[read.workspaceId]?.[read.sessionId];
			if (!previous || !isChatResourceReadCurrent(state, read)) return {};
			return {
				resourceSnapshots: {
					...state.resourceSnapshots,
					[read.workspaceId]: {
						...state.resourceSnapshots[read.workspaceId],
						[read.sessionId]: { ...previous, fresh: false, error, retrying },
					},
				},
			};
		}),
	clearChatResources: (scope) =>
		set((state) => ({
			resourceSnapshots: {
				...state.resourceSnapshots,
				[scope.workspaceId]: omitKey(
					state.resourceSnapshots[scope.workspaceId] ?? {},
					scope.sessionId,
				),
			},
		})),
	setOnboardingWizard: (onboardingWizard) => set({ onboardingWizard }),
	setStatus: (status) =>
		set((state) => ({
			status,
			protocolVersion: null,
			resourceSnapshots: staleChatResources(state.resourceSnapshots),
			connectionGeneration:
				status === "connected" ? state.connectionGeneration + 1 : state.connectionGeneration,
			sessionStateSnapshotInstalled: false,
		})),
	installWelcomeSnapshot: (
		protocolVersion,
		projects,
		recentProjects,
		config,
		hostPlatform,
		hostUpdate,
		hostAppVersion,
		speech,
		access,
	) =>
		set((state) => {
			const openProjects = sortOpenProjects(projects.filter((project) => project.closed !== true));
			return {
				protocolVersion,
				welcomeProtocolVersion: protocolVersion,
				workspaceSettlingSupported: supportsWorkspaceSettling(protocolVersion),
				workspaceSettleAttentionSupported: supportsWorkspaceSettlePastAttention(protocolVersion),
				resourceSnapshots: supportsChatResources(protocolVersion)
					? staleChatResources(state.resourceSnapshots)
					: {},
				mcpByWorkspace: selectSupportsMcp({ protocolVersion }) ? state.mcpByWorkspace : {},
				projects: openProjects,
				recentProjects: sortRecentProjects(recentProjects),
				hostPlatform: hostPlatform ?? null,
				hostUpdate: hostUpdate ?? null,
				hostAppVersion: hostAppVersion ?? null,
				speech: speech ?? null,
				accessPrincipal: access?.principal ?? null,
				viewTokens: {},
				accessState: null,
				presence: {},
				...(config ? configPatch(config) : {}),
				...reconcileProjectNavigation(state, openProjects),
				...pruneExpandedProjects(state, openProjects),
				welcomeGeneration: state.welcomeGeneration + 1,
				providerStatusVersion: state.providerStatusVersion + 1,
				...(state.welcomeProtocolVersion === protocolVersion
					? {}
					: { extensionCatalog: "loading" as const }),
			};
		}),
	applyHostUpdate: (hostUpdate) => set({ hostUpdate }),
	installProjectSnapshot: (projects, recentProjects) =>
		set((state) => {
			const openProjects = sortOpenProjects(projects.filter((project) => project.closed !== true));
			return {
				projects: openProjects,
				recentProjects: sortRecentProjects(recentProjects),
				...reconcileProjectNavigation(state, openProjects),
				...pruneExpandedProjects(state, openProjects),
			};
		}),
	applyProjectUpdated: (project) =>
		set((state) => {
			const projects =
				project.closed === true
					? state.projects.filter((candidate) => candidate.id !== project.id)
					: sortOpenProjects(upsertProject(state.projects, project));
			return {
				projects,
				recentProjects: sortRecentProjects(upsertProject(state.recentProjects, project)),
				...reconcileProjectNavigation(state, projects),
				...pruneExpandedProjects(state, projects),
			};
		}),
	setWorkspaces: (projectId, workspaces, options) =>
		set((s) => {
			const held = new Map(s.workspaces[projectId]?.map((workspace) => [workspace.id, workspace]));
			const listed = workspaces.filter((workspace) => !s.removedWorkspaceIds[workspace.id]);
			return {
				workspaces: {
					...s.workspaces,
					[projectId]: options?.withoutStats
						? listed.map((workspace) => {
								const diffStats = held.get(workspace.id)?.diffStats;
								return diffStats ? { ...workspace, diffStats } : workspace;
							})
						: listed,
				},
			};
		}),
	mergeWorkspaceDiffStats: (projectId, workspaces) =>
		set((s) => {
			const list = s.workspaces[projectId];
			if (!list) return {};
			const replied = new Map(workspaces.map((workspace) => [workspace.id, workspace.diffStats]));
			if (!list.some((workspace) => replied.has(workspace.id))) return {};
			return {
				workspaces: {
					...s.workspaces,
					[projectId]: list.map((workspace) => {
						if (!replied.has(workspace.id)) return workspace;
						const diffStats = replied.get(workspace.id);
						if (diffStats) return { ...workspace, diffStats };
						const { diffStats: _omitted, ...rest } = workspace;
						return rest;
					}),
				},
			};
		}),
	addWorkspace: (workspace) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspace.id]) return {};
			const list = s.workspaces[workspace.projectId];
			if (!list) return {};
			return {
				workspaces: {
					...s.workspaces,
					[workspace.projectId]: list.some((w) => w.id === workspace.id)
						? list.map((w) => (w.id === workspace.id ? { ...w, ...workspace } : w))
						: [...list, workspace],
				},
			};
		}),
	updateWorkspace: (workspace) =>
		set((s) => {
			const list = s.workspaces[workspace.projectId];
			const previous = list?.find((w) => w.id === workspace.id);
			if (!list || !previous) return {};
			const worked =
				s.activeWorkspaceId === workspace.id &&
				(workspace.lastActiveAt ?? 0) > (previous.lastActiveAt ?? 0);
			return {
				workspaces: {
					...s.workspaces,
					[workspace.projectId]: list.map((w) =>
						w.id === workspace.id
							? { ...workspace, ...(w.diffStats ? { diffStats: w.diffStats } : {}) }
							: w,
					),
				},
				...(worked && !s.activeWorkspaceLiveLatch ? { activeWorkspaceLiveLatch: true } : {}),
			};
		}),
	removeWorkspace: (projectId, workspaceId) =>
		set((s) => {
			const list = s.workspaces[projectId];
			if (!list) return {};
			return {
				workspaces: { ...s.workspaces, [projectId]: list.filter((w) => w.id !== workspaceId) },
			};
		}),
	applyChatContinuation: (continuation) =>
		set((s) => ({
			chatContinuations: { ...s.chatContinuations, [continuation.operationId]: continuation },
		})),
	noteInitiatedContinuation: (operationId) =>
		set((s) => ({ initiatedContinuations: { ...s.initiatedContinuations, [operationId]: true } })),
	forgetInitiatedContinuation: (operationId) =>
		set((s) => ({ initiatedContinuations: omitKey(s.initiatedContinuations, operationId) })),
	applyWorkspaceRemoved: (projectId, workspaceId) => {
		const s = get();
		const wasActive = s.activeWorkspaceId === workspaceId;
		const fallbackWorkspace = wasActive ? recentWorkspaceFallback(s, workspaceId) : null;
		const name = s.workspaces[projectId]?.find((w) => w.id === workspaceId)?.name;
		set((state) => {
			const removedSessions = new Set(selectWorkspaceSessionIds(state, workspaceId));
			return {
				removedWorkspaceIds: nullProto<Record<string, true>>(state.removedWorkspaceIds, {
					[workspaceId]: true,
				}),
				workspaceSelectionHistory: state.workspaceSelectionHistory.filter(
					(id) => id !== workspaceId,
				),
				fsChangesByWorkspace: omitKey(state.fsChangesByWorkspace, workspaceId),
				turnsByWorkspace: omitKey(state.turnsByWorkspace, workspaceId),
				resourceSnapshots: omitKey(state.resourceSnapshots, workspaceId),
				mcpByWorkspace: omitKey(state.mcpByWorkspace, workspaceId),
				activeLogin:
					state.activeLogin?.target?.workspaceId === workspaceId ? null : state.activeLogin,
				sessionStateByWorkspace: omitKey(state.sessionStateByWorkspace, workspaceId),
				skillChangeTickByWorkspace: omitKey(state.skillChangeTickByWorkspace, workspaceId),
				specsByWorkspace: omitKey(state.specsByWorkspace, workspaceId),
				artifactsByWorkspace: omitKey(state.artifactsByWorkspace, workspaceId),
				artifactsTickByWorkspace: omitKey(state.artifactsTickByWorkspace, workspaceId),
				artifactsSeenByWorkspace: omitKey(state.artifactsSeenByWorkspace, workspaceId),
				artifactsTreeExpandedByWorkspace: omitKey(
					state.artifactsTreeExpandedByWorkspace,
					workspaceId,
				),
				diffScopeByWorkspace: omitKey(state.diffScopeByWorkspace, workspaceId),
				panelViewStatesByWorkspace: omitKey(state.panelViewStatesByWorkspace, workspaceId),
				filesTreeByWorkspace: omitKey(state.filesTreeByWorkspace, workspaceId),
				fileClipboard:
					state.fileClipboard?.workspaceId === workspaceId ? null : state.fileClipboard,
				reviewsByWorkspace: omitKey(state.reviewsByWorkspace, workspaceId),
				changesRequest:
					state.changesRequest?.workspaceId === workspaceId ? null : state.changesRequest,
				specRequest: state.specRequest?.workspaceId === workspaceId ? null : state.specRequest,
				filesRevealRequest:
					state.filesRevealRequest?.workspaceId === workspaceId ? null : state.filesRevealRequest,
				chatLocationRequest:
					state.chatLocationRequest?.workspaceId === workspaceId ? null : state.chatLocationRequest,
				routeChatTarget:
					state.routeChatTarget?.workspaceId === workspaceId ? null : state.routeChatTarget,
				composerFocusRequest:
					state.composerFocusRequest?.workspaceId === workspaceId
						? null
						: state.composerFocusRequest,
				historyOpenRequest:
					state.historyOpenRequest && removedSessions.has(state.historyOpenRequest.sessionId)
						? null
						: state.historyOpenRequest,
				reviewFocusRequest:
					state.reviewFocusRequest?.workspaceId === workspaceId ? null : state.reviewFocusRequest,
			};
		});
		s.removeWorkspace(projectId, workspaceId);
		s.clearWorkspaceTabs(workspaceId);
		if (wasActive) {
			if (fallbackWorkspace) set((state) => workspaceActivationPatch(state, fallbackWorkspace));
			else s.selectProject(projectId);
			toast.info(t("store.workspace.removed", { name: name ?? "?" }));
		}
	},
	selectProject: (selectedProjectId, opts) =>
		set((state) => ({
			selectedProjectId,
			activeWorkspaceId: null,
			activeCreationId: null,
			...(opts?.reveal
				? {
						expandedProjectIds: withExpandedProject(state.expandedProjectIds, selectedProjectId),
						collapsedPanelSections: state.collapsedPanelSections.projects
							? omitKey(state.collapsedPanelSections, "projects")
							: state.collapsedPanelSections,
					}
				: {}),
		})),
	toggleProjectExpanded: (projectId) =>
		set((state) => ({
			expandedProjectIds: state.expandedProjectIds[projectId]
				? omitKey(state.expandedProjectIds, projectId)
				: withExpandedProject(state.expandedProjectIds, projectId),
		})),
	expandProject: (projectId) =>
		set((state) => {
			const expandedProjectIds = withExpandedProject(state.expandedProjectIds, projectId);
			return expandedProjectIds === state.expandedProjectIds ? {} : { expandedProjectIds };
		}),
	toggleSettledShelf: (projectId, expanded) =>
		set((state) => {
			const next = expanded ?? !state.settledShelfExpanded[projectId];
			if (next === (state.settledShelfExpanded[projectId] === true)) return {};
			return {
				settledShelfExpanded: next
					? withExpandedProject(state.settledShelfExpanded, projectId)
					: omitKey(state.settledShelfExpanded, projectId),
			};
		}),
	showMoreSettled: (projectId, count) =>
		set((state) => {
			const shown = Math.max(state.settledShelfShown[projectId] ?? SETTLED_SHELF_PAGE, count);
			if (shown === (state.settledShelfShown[projectId] ?? SETTLED_SHELF_PAGE)) return {};
			return { settledShelfShown: { ...state.settledShelfShown, [projectId]: shown } };
		}),
	setSettledRemovalReview: (review) => set(() => ({ settledRemovalReview: review })),
	hydrateExpandedProjects: (projectIds) =>
		set(() => ({
			expandedProjectIds: Object.fromEntries(projectIds.map((id) => [id, true as const])),
		})),
	togglePanelSection: (section) =>
		set((state) => ({
			collapsedPanelSections: state.collapsedPanelSections[section]
				? omitKey(state.collapsedPanelSections, section)
				: { ...state.collapsedPanelSections, [section]: true as const },
		})),
	expandPanelSection: (section) =>
		set((state) =>
			state.collapsedPanelSections[section]
				? { collapsedPanelSections: omitKey(state.collapsedPanelSections, section) }
				: {},
		),
	hydrateCollapsedPanelSections: (sections) =>
		set(() => ({
			collapsedPanelSections: Object.fromEntries(
				sections.map((section) => [section, true as const]),
			),
		})),
	selectMain: () =>
		set({
			selectedProjectId: null,
			activeWorkspaceId: null,
			activeCreationId: null,
			routeChatTarget: null,
		}),
	activateWorkspace: (workspace) => {
		if (refusesEntry(get(), workspace.id)) return;
		set((state) => workspaceActivationPatch(state, workspace));
	},
	activateWorkspaceFromRoute: (workspace, sessionId) =>
		set((state) => {
			if (refusesEntry(state, workspace.id)) return {};
			const advanced = advanceCenterNavigation(state, workspace.id);
			const target = sessionId
				? {
						workspaceId: workspace.id,
						sessionId,
						navTick: selectWorkspaceNavTick(state, workspace.id) + 1,
						navigation: advanced.stamp,
					}
				: null;
			return {
				...advanced.patch,
				...workspaceActivationPatch(state, workspace),
				routeChatTarget: target && { ...target, validated: false },
				chatRequest: target && { ...target, failed: false },
				routeChatTargetGeneration: sessionId
					? state.routeChatTargetGeneration + 1
					: state.routeChatTargetGeneration,
			};
		}),
	validateRouteChatTarget: (sessionId) =>
		set((state) => {
			const target = state.routeChatTarget;
			if (!target || target.sessionId !== sessionId || target.validated) return state;
			return { routeChatTarget: { ...target, validated: true } };
		}),
	clearRouteChatTarget: () =>
		set((state) => (state.routeChatTarget ? { routeChatTarget: null } : state)),
	requestChat: (workspaceId, sessionId, navigation) => {
		const navTick = selectWorkspaceNavTick(get(), workspaceId);
		const chatRequest = { workspaceId, sessionId, navTick, navigation, failed: false };
		set({ chatRequest });
		return chatRequest;
	},
	failChatRequest: (request) =>
		set((state) =>
			request && state.chatRequest === request
				? { chatRequest: { ...request, failed: true } }
				: state,
		),
	clearChatRequest: () => set((state) => (state.chatRequest ? { chatRequest: null } : state)),
	requestComposerFocus: (workspaceId, sessionId, options) =>
		set((state) => ({
			composerFocusRequest: {
				workspaceId,
				sessionId: sessionId ?? null,
				navTick: selectWorkspaceNavTick(state, workspaceId),
				...(options?.dismissHistory ? { dismissHistory: true as const } : {}),
			},
		})),
	clearComposerFocusRequest: () =>
		set((state) => (state.composerFocusRequest ? { composerFocusRequest: null } : state)),
	serveComposerFocusRequest: (sessionId, waitingToolCallId) =>
		set((state) => ({
			composerFocusRequest: null,
			...withRuntime(state, sessionId, (rt) =>
				rt.composerFocusWonOver === waitingToolCallId
					? rt
					: { ...rt, composerFocusWonOver: waitingToolCallId },
			),
		})),
	hydrateLocalLayoutState: (payload) => {
		set((state) =>
			state.layoutStateReady
				? {}
				: {
						workbenchFrame: payload.frame,
						workspaceViewsByWorkspace: payload.viewsByWorkspace,
						layoutDocumentsByWorkspace: payload.documentsByWorkspace,
						layoutAttentionByWorkspace: payload.attentionByWorkspace,
						localLayoutPreferences: payload.preferences,
						layoutStateReady: true,
						...(payload.panelViewsByWorkspace
							? {
									panelViewStatesByWorkspace: hydratedPanelViews(
										state.panelViewStatesByWorkspace,
										payload.panelViewsByWorkspace,
									),
								}
							: {}),
					},
		);
	},
	applyLocalLayoutState: (payload, invalidateProjection = false) => {
		set((state) => ({
			workbenchFrame: payload.frame,
			workspaceViewsByWorkspace: payload.viewsByWorkspace,
			layoutDocumentsByWorkspace: payload.documentsByWorkspace,
			layoutAttentionByWorkspace: payload.attentionByWorkspace,
			localLayoutPreferences: payload.preferences,
			layoutProjectionEpoch: state.layoutProjectionEpoch + (invalidateProjection ? 1 : 0),
			panelsToRestore: payload.panelsToRestore ?? state.panelsToRestore,
		}));
	},
	setLocalLayoutPreferences: (preferences) => set({ localLayoutPreferences: preferences }),
	setLayoutAttention: (workspaceId, attention) => {
		set((state) =>
			state.removedWorkspaceIds[workspaceId]
				? {}
				: {
						layoutAttentionByWorkspace: {
							...state.layoutAttentionByWorkspace,
							[workspaceId]: attention,
						},
					},
		);
	},
	syncLegacySelection: (workspaceId, selection) =>
		set((state) => {
			if (state.removedWorkspaceIds[workspaceId]) return {};
			if (selection?.kind === "terminal") {
				if (
					!state.terminalsByWorkspace[workspaceId]?.some(
						(terminal) => terminal.tabKey === selection.tabKey,
					)
				) {
					return {};
				}
				if (
					state.activeTerminalByWorkspace[workspaceId] === selection.tabKey &&
					state.activeTabByWorkspace[workspaceId] === null
				) {
					return {};
				}
				return {
					activeTerminalByWorkspace: {
						...state.activeTerminalByWorkspace,
						[workspaceId]: selection.tabKey,
					},
					activeTabByWorkspace: { ...state.activeTabByWorkspace, [workspaceId]: null },
				};
			}
			if (selection?.kind === "editor") {
				if (!state.tabsByWorkspace[workspaceId]?.some((tab) => tab.id === selection.tabId)) {
					return {};
				}
				if (
					state.activeTabByWorkspace[workspaceId] === selection.tabId &&
					state.activeTerminalByWorkspace[workspaceId] === null
				) {
					return {};
				}
				return {
					activeTabByWorkspace: {
						...state.activeTabByWorkspace,
						[workspaceId]: selection.tabId,
					},
					activeTerminalByWorkspace: {
						...state.activeTerminalByWorkspace,
						[workspaceId]: null,
					},
				};
			}
			if (
				state.activeTabByWorkspace[workspaceId] === null &&
				state.activeTerminalByWorkspace[workspaceId] === null
			) {
				return {};
			}
			return {
				activeTabByWorkspace: { ...state.activeTabByWorkspace, [workspaceId]: null },
				activeTerminalByWorkspace: {
					...state.activeTerminalByWorkspace,
					[workspaceId]: null,
				},
			};
		}),
	enqueueLayoutIntent: (intent) => {
		const id = randomId("layout-intent");
		set((state) =>
			state.removedWorkspaceIds[intent.workspaceId]
				? {}
				: { layoutIntents: [...state.layoutIntents, { ...intent, id }] },
		);
		return id;
	},
	consumeLayoutIntent: (id) =>
		set((state) => ({ layoutIntents: state.layoutIntents.filter((intent) => intent.id !== id) })),
	openTab: (tab, intent, syncLayout = true, options = {}) =>
		set((s) => {
			const wsId = tab.workspaceId;
			const sessionId = editorSessionId(tab);
			if (
				s.removedWorkspaceIds[wsId] ||
				(sessionId !== null && isSessionDeleted(s, wsId, sessionId))
			) {
				return {};
			}
			const tabs = s.tabsByWorkspace[wsId] ?? [];
			const resolvedId = availableEditorTabId(tabs, tab);
			const resolvedTab = resolvedId === tab.id ? tab : { ...tab, id: resolvedId };
			const previewCompatible = isPreviewCompatibleTabKind(resolvedTab.kind);
			const effectiveIntent = previewCompatible ? intent : "keep";
			const claimPreview = previewCompatible && options.claimPreview === true;
			const preview = s.previewTabByWorkspace[wsId];
			const activeTabByWorkspace =
				options.activate === false
					? s.activeTabByWorkspace
					: { ...s.activeTabByWorkspace, [wsId]: resolvedTab.id };
			const openIntent: LayoutIntentInput = {
				kind: "open",
				workspaceId: wsId,
				tab: resolvedTab,
				intent: effectiveIntent,
				...layoutOpenIntentFields(claimPreview ? options : { ...options, claimPreview: false }),
			};
			const existingIndex = tabs.findIndex((candidate) => candidate.id === resolvedTab.id);
			if (existingIndex >= 0) {
				const existing = tabs[existingIndex];
				return {
					...(syncLayout
						? {
								layoutIntents: appendLayoutIntent(s.layoutIntents, openIntent),
							}
						: {}),
					tabsByWorkspace:
						existing === resolvedTab
							? s.tabsByWorkspace
							: { ...s.tabsByWorkspace, [wsId]: tabs.with(existingIndex, resolvedTab) },
					activeTabByWorkspace,
					previewTabByWorkspace:
						effectiveIntent === "keep" &&
						(preview === resolvedTab.id || (claimPreview && preview !== undefined))
							? omitKey(s.previewTabByWorkspace, wsId)
							: s.previewTabByWorkspace,
				};
			}
			const at =
				!s.layoutDocumentsByWorkspace[wsId] &&
				(effectiveIntent === "preview" || claimPreview) &&
				preview
					? tabs.findIndex((t) => t.id === preview)
					: -1;
			return {
				...(syncLayout
					? {
							layoutIntents: appendLayoutIntent(s.layoutIntents, openIntent),
						}
					: {}),
				tabsByWorkspace: {
					...s.tabsByWorkspace,
					[wsId]: at === -1 ? [...tabs, resolvedTab] : tabs.with(at, resolvedTab),
				},
				activeTabByWorkspace,
				previewTabByWorkspace:
					effectiveIntent === "preview"
						? { ...s.previewTabByWorkspace, [wsId]: resolvedTab.id }
						: claimPreview && preview
							? omitKey(s.previewTabByWorkspace, wsId)
							: s.previewTabByWorkspace,
			};
		}),
	openDoc: (tab) =>
		set((s) => {
			const sessionId = editorSessionId(tab);
			if (
				s.removedWorkspaceIds[tab.workspaceId] ||
				(sessionId !== null && isSessionDeleted(s, tab.workspaceId, sessionId))
			) {
				return {};
			}
			const tabs = s.tabsByWorkspace[tab.workspaceId] ?? [];
			const existing = tabs.find(
				(candidate) => editorResourceIdentity(candidate) === editorResourceIdentity(tab),
			);
			const id = availableEditorTabId(tabs, tab);
			const resolvedTab = id === tab.id ? tab : { ...tab, id };
			const navigation = advanceCenterNavigation(s, tab.workspaceId);
			return {
				...navigation.patch,
				layoutIntents: appendLayoutIntent(s.layoutIntents, {
					kind: "open",
					workspaceId: tab.workspaceId,
					tab: resolvedTab,
					intent: "keep",
					...(navigation.stamp ? { targetGroupId: navigation.stamp.groupId } : {}),
					navigation: navigation.stamp,
				}),
				tabsByWorkspace: {
					...s.tabsByWorkspace,
					[tab.workspaceId]: existing
						? tabs.map((candidate) => (candidate === existing ? resolvedTab : candidate))
						: [...tabs, resolvedTab],
				},
				activeTabByWorkspace: { ...s.activeTabByWorkspace, [tab.workspaceId]: resolvedTab.id },
			};
		}),
	closeTab: (id, syncLayout = true, countNavigation = true, workspaceId) =>
		set((s) => {
			const wsId = workspaceId ?? s.activeWorkspaceId;
			if (!wsId || s.removedWorkspaceIds[wsId]) return {};
			const closed = (s.tabsByWorkspace[wsId] ?? []).find((t) => t.id === id);
			const tabs = (s.tabsByWorkspace[wsId] ?? []).filter((t) => t.id !== id);
			const wasActive = s.activeTabByWorkspace[wsId] === id;
			const viewKey = closed?.kind === "extension" ? editorResourceIdentity(closed) : null;
			return {
				...(viewKey !== null
					? {
							panelViewStatesByWorkspace: withoutPanelViewStates(
								s.panelViewStatesByWorkspace,
								wsId,
								(key) => key === viewKey,
							),
						}
					: {}),
				...(syncLayout
					? {
							layoutIntents: appendLayoutIntent(s.layoutIntents, {
								kind: "close",
								workspaceId: wsId,
								tabId: id,
							}),
						}
					: {}),
				tabsByWorkspace: { ...s.tabsByWorkspace, [wsId]: tabs },
				activeTabByWorkspace: {
					...s.activeTabByWorkspace,
					[wsId]: wasActive ? (tabs.at(-1)?.id ?? null) : (s.activeTabByWorkspace[wsId] ?? null),
				},
				navTickByWorkspace: wasActive && countNavigation ? bumpNav(s, wsId) : s.navTickByWorkspace,
				...(s.previewTabByWorkspace[wsId] === id
					? { previewTabByWorkspace: omitKey(s.previewTabByWorkspace, wsId) }
					: {}),
			};
		}),
	setActiveTab: (id, intent, syncLayout = true) =>
		set((s) => {
			const wsId = s.activeWorkspaceId;
			if (!wsId) return {};
			return {
				...(syncLayout
					? {
							layoutIntents: appendLayoutIntent(s.layoutIntents, {
								kind: "select",
								workspaceId: wsId,
								tabId: id,
								...(intent === "keep" ? { keep: true } : {}),
							}),
						}
					: {}),
				activeTabByWorkspace: { ...s.activeTabByWorkspace, [wsId]: id },
				navTickByWorkspace: bumpNav(s, wsId),
				...(intent === "keep" && s.previewTabByWorkspace[wsId] === id
					? { previewTabByWorkspace: omitKey(s.previewTabByWorkspace, wsId) }
					: {}),
			};
		}),
	beginCenterNavigation: (workspaceId, preferredGroupId) => {
		let stamp: CenterNavigationStamp | null = null;
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const advanced = advanceCenterNavigation(s, workspaceId, preferredGroupId);
			stamp = advanced.stamp;
			return advanced.patch;
		});
		return stamp;
	},
	noteNavigation: (workspaceId) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId] ? {} : { navTickByWorkspace: bumpNav(s, workspaceId) },
		),
	setTabRenderer: (workspaceId, id, rendererId) =>
		set((s) =>
			patchResourceTab(s, workspaceId, id, (tab) => {
				const next = { ...tab, rendererId };
				delete next.viewState;
				return next;
			}),
		),
	revealFileTab: (workspaceId, path, at, rendererId) =>
		set((s) => {
			const tab = (s.tabsByWorkspace[workspaceId] ?? []).find(
				(candidate): candidate is FileTab => candidate.kind === "file" && candidate.path === path,
			);
			if (!tab) return {};
			return patchResourceTab(s, workspaceId, tab.id, (current) => {
				if (current.kind !== "file") return current;
				const next: FileTab = {
					...current,
					reveal: { ...at, tick: (current.reveal?.tick ?? 0) + 1 },
				};
				if (rendererId && current.rendererId !== rendererId) {
					next.rendererId = rendererId;
					delete next.viewState;
				}
				return next;
			});
		}),
	clearFileTabReveal: (workspaceId, id, tick) =>
		set((s) => {
			const tab = (s.tabsByWorkspace[workspaceId] ?? []).find((candidate) => candidate.id === id);
			if (tab?.kind !== "file" || tab.reveal?.tick !== tick) return {};
			return patchResourceTab(s, workspaceId, id, (current) => {
				if (current.kind !== "file") return current;
				const next: FileTab = { ...current };
				delete next.reveal;
				return next;
			});
		}),
	setTabViewState: (workspaceId, id, viewState) =>
		set((s) =>
			patchResourceTab(s, workspaceId, id, (tab) => {
				const next = { ...tab, viewState };
				if (viewState === undefined) delete next.viewState;
				return next;
			}),
		),
	setDiffTabView: (id, view) => set((s) => patchDiffTab(s, id, (tab) => ({ ...tab, view }))),
	setDiffTabIgnoreWhitespace: (id, ignoreWhitespace) =>
		set((s) =>
			patchDiffTab(s, id, (tab) => (isFileComparison(tab) ? tab : { ...tab, ignoreWhitespace })),
		),
	setChangesTabView: (workspaceId, id, view) =>
		set((s) => patchChangesTab(s, workspaceId, id, (tab) => ({ ...tab, view }))),
	setChangesTabIgnoreWhitespace: (workspaceId, id, ignoreWhitespace) =>
		set((s) => patchChangesTab(s, workspaceId, id, (tab) => ({ ...tab, ignoreWhitespace }))),
	setChangesTabViewed: (workspaceId, id, paths, viewed) =>
		set((s) =>
			recordChangesTabProgress(s, workspaceId, id, (tab) => {
				const next = new Set(tab.viewed);
				for (const path of typeof paths === "string" ? [paths] : paths) {
					if (viewed) next.add(path);
					else next.delete(path);
				}
				return next.size === tab.viewed.length ? tab : { ...tab, viewed: [...next] };
			}),
		),
	setChangesTabActivePath: (workspaceId, id, path) =>
		set((s) =>
			patchChangesTab(s, workspaceId, id, (tab) =>
				tab.activePath === path ? tab : { ...tab, activePath: path },
			),
		),
	setChangesTabCollapsed: (workspaceId, id, overrides) =>
		set((s) =>
			patchChangesTab(s, workspaceId, id, (tab) => {
				const collapsed = { ...tab.collapsed };
				for (const [path, value] of Object.entries(overrides)) {
					if (value === null) delete collapsed[path];
					else collapsed[path] = value;
				}
				return { ...tab, collapsed };
			}),
		),
	requestChangesTabReveal: (workspaceId, id, path, commentId) =>
		set((s) =>
			patchChangesTab(s, workspaceId, id, (tab) => ({
				...tab,
				reveal: { path, tick: (tab.reveal?.tick ?? 0) + 1, ...(commentId ? { commentId } : {}) },
			})),
		),
	consumeChangesTabReveal: (workspaceId, id, target) =>
		set((s) => {
			const patched = patchChangesTab(s, workspaceId, id, (tab) => {
				if (!target) return tab.reveal ? { ...tab, reveal: null } : tab;
				return {
					...tab,
					reveal: null,
					activePath: target.path,
					collapsed:
						tab.collapsed[target.path] === false
							? tab.collapsed
							: { ...tab.collapsed, [target.path]: false },
				};
			});
			const scope = s.tabsByWorkspace[workspaceId]?.find(
				(tab): tab is ChangesTab => tab.id === id && tab.kind === "changes",
			)?.scope;
			return target?.commentId && scope && !s.removedWorkspaceIds[workspaceId]
				? {
						...patched,
						reviewFocusRequest: {
							workspaceId,
							commentId: target.commentId,
							surface: { kind: "diff", scope },
							moveFocus: target.moveFocus === true,
						},
					}
				: patched;
		}),
	setChangesTabSectionRenderer: (workspaceId, id, path, rendererId) =>
		set((s) =>
			patchChangesTab(s, workspaceId, id, (tab) => ({
				...tab,
				sections: {
					...tab.sections,
					[path]: { ...tab.sections[path], rendererId, viewState: undefined },
				},
			})),
		),
	setChangesTabSectionViewState: (workspaceId, id, path, viewState) =>
		set((s) =>
			patchChangesTab(s, workspaceId, id, (tab) =>
				JSON.stringify(tab.sections[path]?.viewState) === JSON.stringify(viewState)
					? tab
					: {
							...tab,
							sections: { ...tab.sections, [path]: { ...tab.sections[path], viewState } },
						},
			),
		),
	setChangesTabSectionReviewDraft: (workspaceId, id, path, key, update) =>
		set((s) => {
			const current = s.tabsByWorkspace[workspaceId]?.find((tab) => tab.id === id);
			const hasScratch =
				current?.kind === "changes" &&
				Object.values(current.sections).some((section) => section.reviewDrafts !== undefined);
			return (hasScratch ? patchChangesTab : recordChangesTabProgress)(
				s,
				workspaceId,
				id,
				(tab) => {
					const section = tab.sections[path];
					const previous = section?.reviewDrafts?.[key];
					const next = update(previous);
					if (Object.is(previous, next)) return tab;
					const reviewDrafts = { ...section?.reviewDrafts };
					if (next === undefined) delete reviewDrafts[key];
					else reviewDrafts[key] = next;
					return {
						...tab,
						sections: { ...tab.sections, [path]: { ...section, reviewDrafts } },
					};
				},
			);
		}),
	setChangesTabHunkKept: (workspaceId, id, path, key, kept, hunkKeys) =>
		set((s) =>
			recordChangesTabProgress(s, workspaceId, id, (tab) => {
				const next = new Set(tab.kept[path] ?? []);
				if (next.has(key) === kept) return tab;
				if (kept) next.add(key);
				else next.delete(key);
				const completed = kept && hunkKeys.length > 0 && hunkKeys.every((hunk) => next.has(hunk));
				return {
					...tab,
					kept: { ...tab.kept, [path]: [...next] },
					viewed: completed && !tab.viewed.includes(path) ? [...tab.viewed, path] : tab.viewed,
				};
			}),
		),
	setChangesView: (view) => set({ changesView: view }),
	setFilesMode: (filesMode) => set({ filesMode }),
	setFileClipboard: (fileClipboard) => set({ fileClipboard }),
	hydrateFilesTree: (filesTreeByWorkspace) => set({ filesTreeByWorkspace }),
	setFilesTreeExpanded: (workspaceId, paths, expanded) =>
		set((s) =>
			patchFilesTreeView(s, workspaceId, (view) => {
				const next = withPathMembership(view.expanded, paths, expanded);
				return next === view.expanded ? view : { ...view, expanded: next };
			}),
		),
	revealInFiles: (workspaceId, path) =>
		set((s) =>
			patchFilesTreeView(s, workspaceId, (view) => {
				const expanded = withPathMembership(view.expanded, ancestorPaths(path), true);
				return expanded === view.expanded && view.seenActivePath === path
					? view
					: { ...view, expanded, seenActivePath: path };
			}),
		),
	revealFolderInFiles: (workspaceId, path) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			return {
				...patchFilesTreeView(s, workspaceId, (view) => {
					const expanded = withPathMembership(view.expanded, [...ancestorPaths(path), path], true);
					return expanded === view.expanded ? view : { ...view, expanded };
				}),
				...revealFilesPatch(s, workspaceId, "all"),
				filesRevealRequest: { workspaceId, path },
			};
		}),
	clearFilesRevealRequest: () => set({ filesRevealRequest: null }),
	collapseAllFiles: (workspaceId) =>
		set((s) =>
			patchFilesTreeView(s, workspaceId, (view) =>
				view.expanded.length === 0 ? view : { ...view, expanded: [] },
			),
		),
	setChangedTreeCollapsed: (workspaceId, paths, collapsed) =>
		set((s) =>
			patchFilesTreeView(s, workspaceId, (view) => {
				const next = withPathMembership(view.changedCollapsed, paths, collapsed);
				return next === view.changedCollapsed ? view : { ...view, changedCollapsed: next };
			}),
		),
	setFilesTreeScroll: (workspaceId, scrollView, top, scope) =>
		set((s) =>
			patchFilesTreeView(s, workspaceId, (view) => {
				const current = view.scroll[scrollView];
				if (current?.top === top && current.scope === scope) return view;
				return { ...view, scroll: { ...view.scroll, [scrollView]: { top, scope } } };
			}),
		),
	setChangesLayout: (changesLayout) => set({ changesLayout }),
	setDiffScope: (workspaceId, scope) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId]
				? {}
				: { diffScopeByWorkspace: { ...s.diffScopeByWorkspace, [workspaceId]: scope } },
		),
	savePanelViewState: (workspaceId, key, state) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			if (selectLayoutIdentityPlacement(s, workspaceId, key) === null) return {};
			const current = s.panelViewStatesByWorkspace[workspaceId] ?? {};
			if (state === undefined && current[key] === undefined) return {};
			return {
				panelViewStatesByWorkspace: {
					...s.panelViewStatesByWorkspace,
					[workspaceId]: state === undefined ? omitKey(current, key) : { ...current, [key]: state },
				},
			};
		}),
	dropPanelViewState: (workspaceId, key) =>
		set((s) => {
			const panelViewStatesByWorkspace = withoutPanelViewStates(
				s.panelViewStatesByWorkspace,
				workspaceId,
				(candidate) => candidate === key,
			);
			return panelViewStatesByWorkspace === s.panelViewStatesByWorkspace
				? {}
				: { panelViewStatesByWorkspace };
		}),
	setWorkspaceTurns: (workspaceId, turns, baseline, connectionGeneration) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId] || !isConnectedGeneration(s, connectionGeneration)) {
				return {};
			}
			const baselineTurns = new Set(baseline);
			const pushed = (s.turnsByWorkspace[workspaceId] ?? []).filter(
				(turn) => !baselineTurns.has(turn),
			);
			return {
				turnsByWorkspace: {
					...s.turnsByWorkspace,
					[workspaceId]: normalizeWorkspaceTurns([...turns, ...pushed]),
				},
			};
		}),
	applyTurnChanged: (turn) =>
		set((s) => {
			if (s.removedWorkspaceIds[turn.workspaceId]) return {};
			return {
				turnsByWorkspace: {
					...s.turnsByWorkspace,
					[turn.workspaceId]: normalizeWorkspaceTurns([
						...(s.turnsByWorkspace[turn.workspaceId] ?? []),
						turn,
					]),
				},
			};
		}),
	noteFsChanged: (payload) =>
		set((s) => {
			if (s.removedWorkspaceIds[payload.workspaceId]) return {};
			const prev = s.fsChangesByWorkspace[payload.workspaceId];
			const tick = (prev?.tick ?? 0) + 1;
			const skillChanged = payload.skillChange !== "none";
			return {
				fsChangesByWorkspace: {
					...s.fsChangesByWorkspace,
					[payload.workspaceId]: { tick, paths: payload.paths, truncated: payload.truncated },
				},
				...(skillChanged
					? {
							skillChangeTickByWorkspace: {
								...s.skillChangeTickByWorkspace,
								[payload.workspaceId]: tick,
							},
						}
					: {}),
			};
		}),
	markSkillsSynced: (sessionId, syncedTick) =>
		set((s) => {
			const runtime = s.sessions[sessionId];
			if (!runtime) return {};
			const synced = Math.max(s.skillsSyncedTickBySession[sessionId] ?? 0, syncedTick);
			return {
				skillsSyncedTickBySession: { ...s.skillsSyncedTickBySession, [sessionId]: synced },
				sessions: {
					...s.sessions,
					[sessionId]: { ...runtime, statsRefreshTick: runtime.statsRefreshTick + 1 },
				},
			};
		}),
	updateFileTabContent: (workspaceId, id, content, meta, tick) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const tabs = s.tabsByWorkspace[workspaceId] ?? [];
			if (!tabs.some((tab) => tab.id === id && tab.kind === "file")) return {};
			return {
				tabsByWorkspace: {
					...s.tabsByWorkspace,
					[workspaceId]: tabs.map((tab) =>
						tab.id === id && tab.kind === "file"
							? {
									...tab,
									content,
									...(meta === undefined ? {} : { meta }),
									loadedTick: tick,
								}
							: tab,
					),
				},
			};
		}),
	updateDiffTabContent: (
		workspaceId,
		id,
		original,
		modified,
		meta,
		originalOid,
		tick,
		loadedTarget,
	) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const tabs = s.tabsByWorkspace[workspaceId] ?? [];
			if (!tabs.some((tab) => tab.id === id && tab.kind === "diff")) return {};
			return {
				tabsByWorkspace: {
					...s.tabsByWorkspace,
					[workspaceId]: tabs.map((tab) =>
						tab.id === id && tab.kind === "diff"
							? {
									...tab,
									original,
									modified,
									...(meta === undefined ? {} : { meta }),
									...(originalOid === undefined ? {} : { originalOid }),
									loadedTick: tick,
									loadedTarget,
								}
							: tab,
					),
				},
			};
		}),
	clearWorkspaceTabs: (workspaceId) =>
		set((s) => {
			const sessions = { ...s.sessions };
			const skillsSyncedTickBySession = { ...s.skillsSyncedTickBySession };
			const planDrafts = { ...s.planDrafts };
			for (const sessionId of selectWorkspaceSessionIds(s, workspaceId)) {
				delete sessions[sessionId];
				delete planDrafts[sessionId];
				delete skillsSyncedTickBySession[sessionId];
			}
			return {
				resourceSnapshots: omitKey(s.resourceSnapshots, workspaceId),
				workspaceViewsByWorkspace: omitKey(s.workspaceViewsByWorkspace, workspaceId),
				layoutDocumentsByWorkspace: omitKey(s.layoutDocumentsByWorkspace, workspaceId),
				layoutAttentionByWorkspace: omitKey(s.layoutAttentionByWorkspace, workspaceId),
				layoutIntents: s.layoutIntents.filter((intent) => intent.workspaceId !== workspaceId),
				tabsByWorkspace: omitKey(s.tabsByWorkspace, workspaceId),
				activeTabByWorkspace: omitKey(s.activeTabByWorkspace, workspaceId),
				previewTabByWorkspace: omitKey(s.previewTabByWorkspace, workspaceId),
				navTickByWorkspace: omitKey(s.navTickByWorkspace, workspaceId),
				closedChatsByWorkspace: omitKey(s.closedChatsByWorkspace, workspaceId),
				chatStartsByWorkspace: omitKey(s.chatStartsByWorkspace, workspaceId),
				terminalsByWorkspace: omitKey(s.terminalsByWorkspace, workspaceId),
				activeTerminalByWorkspace: omitKey(s.activeTerminalByWorkspace, workspaceId),
				sessions,
				planDrafts,
				skillsSyncedTickBySession,
			};
		}),
	addTerminal: (
		workspaceId,
		initialCommand,
		targetGroupId,
		targetArea = "center",
		reveal = true,
		requestedTabKey,
		newPaneBelow = false,
	) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const list = s.terminalsByWorkspace[workspaceId] ?? [];
			const tabKey = requestedTabKey ?? randomId("terminal");
			if (list.some((tab) => tab.tabKey === tabKey)) return {};
			const navigation =
				targetGroupId && targetArea === "center"
					? advanceCenterNavigation(s, workspaceId, targetGroupId)
					: null;
			const tab: TerminalTab = {
				tabKey,
				workspaceId,
				title: nextTerminalTitle(list),
				reservationPending: true,
				...(initialCommand ? { initialCommand } : {}),
			};
			return {
				...(navigation?.patch ?? {}),
				layoutIntents: appendLayoutIntent(s.layoutIntents, {
					kind: "place-terminal",
					workspaceId,
					tabKey,
					title: tab.title,
					...(targetGroupId
						? {
								targetGroupId,
								...(targetArea !== "center" ? { targetArea } : {}),
								...(targetArea !== "center" && newPaneBelow ? { newPaneBelow: true as const } : {}),
								...(targetArea === "center" ? { navigation: navigation?.stamp ?? null } : {}),
							}
						: {}),
					...(reveal ? {} : { reveal: false as const }),
				}),
				terminalsByWorkspace: { ...s.terminalsByWorkspace, [workspaceId]: [...list, tab] },
				activeTerminalByWorkspace: { ...s.activeTerminalByWorkspace, [workspaceId]: tabKey },
			};
		}),
	setWorkspaceTerminals: (workspaceId, tabs) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const local = s.terminalsByWorkspace[workspaceId] ?? [];
			const known = new Set(tabs.map((tab) => tab.tabKey));
			const pending = local.filter((tab) => !known.has(tab.tabKey) && tab.reservationPending);
			const merged: TerminalTab[] = [
				...tabs.map((tab) => {
					const existing = local.find((candidate) => candidate.tabKey === tab.tabKey);
					return {
						tabKey: tab.tabKey,
						workspaceId,
						title: tab.title,
						...(existing?.initialCommand ? { initialCommand: existing.initialCommand } : {}),
					};
				}),
				...pending,
			];
			const active = s.activeTerminalByWorkspace[workspaceId] ?? null;
			const activeSurvives = merged.some((tab) => tab.tabKey === active);
			return {
				terminalsByWorkspace: { ...s.terminalsByWorkspace, [workspaceId]: merged },
				activeTerminalByWorkspace: {
					...s.activeTerminalByWorkspace,
					[workspaceId]: activeSurvives ? active : (merged.at(-1)?.tabKey ?? null),
				},
			};
		}),
	confirmTerminalReservation: (workspaceId, tabKey) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const list = s.terminalsByWorkspace[workspaceId] ?? [];
			if (!list.some((tab) => tab.tabKey === tabKey && tab.reservationPending)) return s;
			return {
				terminalsByWorkspace: {
					...s.terminalsByWorkspace,
					[workspaceId]: list.map(({ reservationPending, ...rest }) =>
						rest.tabKey === tabKey
							? rest
							: { ...rest, ...(reservationPending ? { reservationPending } : {}) },
					),
				},
			};
		}),
	rejectTerminalReservation: (workspaceId, tabKey) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const list = s.terminalsByWorkspace[workspaceId] ?? [];
			if (!list.some((tab) => tab.tabKey === tabKey && tab.reservationPending)) return s;
			const terminals = list.filter((tab) => tab.tabKey !== tabKey);
			const active = s.activeTerminalByWorkspace[workspaceId] ?? null;
			return {
				terminalsByWorkspace: { ...s.terminalsByWorkspace, [workspaceId]: terminals },
				activeTerminalByWorkspace: {
					...s.activeTerminalByWorkspace,
					[workspaceId]: active === tabKey ? (terminals.at(-1)?.tabKey ?? null) : active,
				},
				layoutIntents: s.layoutIntents.filter(
					(intent) =>
						intent.kind !== "place-terminal" ||
						intent.workspaceId !== workspaceId ||
						intent.tabKey !== tabKey,
				),
			};
		}),
	consumeTerminalInitialCommand: (workspaceId, tabKey) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const list = s.terminalsByWorkspace[workspaceId] ?? [];
			if (!list.some((t) => t.tabKey === tabKey && t.initialCommand)) return s;
			return {
				terminalsByWorkspace: {
					...s.terminalsByWorkspace,
					[workspaceId]: list.map(({ initialCommand, ...rest }) =>
						rest.tabKey === tabKey
							? rest
							: { ...rest, ...(initialCommand ? { initialCommand } : {}) },
					),
				},
			};
		}),
	closeTerminalTab: (workspaceId, tabKey, syncLayout = true) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const list = (s.terminalsByWorkspace[workspaceId] ?? []).filter((t) => t.tabKey !== tabKey);
			const wasActive = s.activeTerminalByWorkspace[workspaceId] === tabKey;
			return {
				...(syncLayout
					? {
							layoutIntents: appendLayoutIntent(s.layoutIntents, {
								kind: "close-terminal",
								workspaceId,
								tabKey,
							}),
						}
					: {}),
				terminalsByWorkspace: { ...s.terminalsByWorkspace, [workspaceId]: list },
				activeTerminalByWorkspace: {
					...s.activeTerminalByWorkspace,
					[workspaceId]: wasActive
						? (list.at(-1)?.tabKey ?? null)
						: (s.activeTerminalByWorkspace[workspaceId] ?? null),
				},
			};
		}),
	setActiveTerminalTab: (workspaceId, tabKey, syncLayout = true) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId]
				? {}
				: {
						...(syncLayout
							? {
									layoutIntents: appendLayoutIntent(s.layoutIntents, {
										kind: "select-terminal",
										workspaceId,
										tabKey,
									}),
								}
							: {}),
						activeTerminalByWorkspace: { ...s.activeTerminalByWorkspace, [workspaceId]: tabKey },
					},
		),
	setWorkspaceCreations: (creations) => {
		const state = get();
		const workspaceCreations = Object.fromEntries(creations.map((c) => [c.id, c]));
		const lostActive =
			state.activeCreationId !== null && !workspaceCreations[state.activeCreationId]
				? state.workspaceCreations[state.activeCreationId]
				: undefined;
		set({
			workspaceCreations,
			sentCreationPrompts: Object.fromEntries(
				Object.entries(state.sentCreationPrompts).filter(([id]) => workspaceCreations[id]),
			),
			activeCreationId: lostActive ? null : state.activeCreationId,
		});
		if (!lostActive) return;
		const finished = state.workspaces[lostActive.projectId]?.find((w) => w.id === lostActive.id);
		if (finished) get().activateWorkspace(finished);
		else get().selectProject(lostActive.projectId);
	},
	applyWorkspaceCreation: (creation, sentPrompt) => {
		const previous = get().workspaceCreations[creation.id];
		set((state) => ({
			workspaceCreations: { ...state.workspaceCreations, [creation.id]: creation },
			...(sentPrompt
				? { sentCreationPrompts: { ...state.sentCreationPrompts, [creation.id]: sentPrompt } }
				: {}),
		}));
		if (previous?.state === "running" && creation.state === "failed")
			toast.error(
				creation.failure?.message ?? creation.name,
				t("panels.newWorkspace.createFailed"),
			);
	},
	applyWorkspaceCreationRemoved: (removed) => {
		const state = get();
		if (!state.workspaceCreations[removed.id] && state.activeCreationId !== removed.id) return;
		const wasActive = state.activeCreationId === removed.id;
		const sentPrompt = state.sentCreationPrompts[removed.id];
		set({
			workspaceCreations: omitKey(state.workspaceCreations, removed.id),
			sentCreationPrompts: omitKey(state.sentCreationPrompts, removed.id),
			activeCreationId: wasActive ? null : state.activeCreationId,
		});
		if (!wasActive) {
			if (removed.kickoffError)
				toast.error(removed.kickoffError, t("panels.newWorkspace.chatStartFailed"));
			return;
		}
		if (!removed.workspace) {
			get().selectProject(removed.projectId);
			return;
		}
		get().activateWorkspace(removed.workspace);
		if (removed.sessionId || removed.kickoffError)
			set({
				creationChatToOpen: {
					workspaceId: removed.workspace.id,
					...(removed.sessionId ? { sessionId: removed.sessionId } : {}),
					...(removed.kickoffError ? { kickoffError: removed.kickoffError } : {}),
					...(sentPrompt ? { sentPrompt } : {}),
				},
			});
	},
	landOnFinishedCreation: (projectId, id) => {
		const state = get();
		if (state.activeWorkspaceId !== null || state.activeCreationId !== null) return;
		if (state.selectedProjectId !== projectId) return;
		const finished = state.workspaces[projectId]?.find((w) => w.id === id);
		if (finished) state.activateWorkspace(finished);
	},
	selectCreation: (id) =>
		set((state) => {
			const creation = state.workspaceCreations[id];
			if (!creation) return {};
			return {
				selectedProjectId: creation.projectId,
				activeWorkspaceId: null,
				activeCreationId: id,
				routeChatTarget: null,
			};
		}),
	consumeCreationChat: () => {
		const handoff = get().creationChatToOpen;
		if (handoff) set({ creationChatToOpen: null });
		return handoff;
	},
	openWorkspaceRetry: (draft) => set({ workspaceRetryDraft: draft }),
	clearWorkspaceRetry: () => set({ workspaceRetryDraft: null }),
	beginChatStart: (workspaceId) =>
		set((s) => ({
			chatStartsByWorkspace: {
				...s.chatStartsByWorkspace,
				[workspaceId]: (s.chatStartsByWorkspace[workspaceId] ?? 0) + 1,
			},
		})),
	endChatStart: (workspaceId) =>
		set((s) => {
			const remaining = (s.chatStartsByWorkspace[workspaceId] ?? 0) - 1;
			return {
				chatStartsByWorkspace:
					remaining > 0
						? { ...s.chatStartsByWorkspace, [workspaceId]: remaining }
						: omitKey(s.chatStartsByWorkspace, workspaceId),
			};
		}),
	openChatSession: (workspaceId, sessionId, model, thinkingLevel, syncedTick, options = {}) => {
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId] || isSessionDeleted(s, workspaceId, sessionId)) {
				return {};
			}
			const tabs = s.tabsByWorkspace[workspaceId] ?? [];
			const existing = tabs.find(
				(candidate): candidate is ChatTab =>
					candidate.kind === "chat" && candidate.sessionId === sessionId,
			);
			const preferred: ChatTab = existing ?? {
				kind: "chat",
				id: chatTabId(workspaceId, sessionId),
				workspaceId,
				name: "",
				sessionId,
			};
			const id = existing?.id ?? availableEditorTabId(tabs, preferred);
			const tab: ChatTab = id === preferred.id ? preferred : { ...preferred, id };
			const fresh = !s.sessions[sessionId];
			const history = s.closedChatsByWorkspace[workspaceId] ?? [];
			const inHistory = history.some((entry) => entry.sessionId === sessionId);
			return {
				layoutIntents: appendLayoutIntent(s.layoutIntents, {
					kind: "open",
					workspaceId,
					tab,
					intent: "keep",
					...layoutOpenIntentFields(options),
				}),
				tabsByWorkspace: existing
					? s.tabsByWorkspace
					: { ...s.tabsByWorkspace, [workspaceId]: [...tabs, tab] },
				closedChatsByWorkspace: inHistory
					? {
							...s.closedChatsByWorkspace,
							[workspaceId]: history.filter((entry) => entry.sessionId !== sessionId),
						}
					: s.closedChatsByWorkspace,
				activeTabByWorkspace:
					options.activate === false
						? s.activeTabByWorkspace
						: { ...s.activeTabByWorkspace, [workspaceId]: id },
				navTickByWorkspace:
					options.activate === false || navigationCountedAtRequest(options)
						? s.navTickByWorkspace
						: bumpNav(s, workspaceId),
				sessions: fresh
					? {
							...s.sessions,
							[sessionId]: {
								...newRuntime(model, thinkingLevel, s.connectionGeneration),
								hostState: s.sessionStateByWorkspace[workspaceId]?.[sessionId]?.state ?? null,
							},
						}
					: s.sessions,
				...(fresh
					? {
							skillsSyncedTickBySession: {
								...s.skillsSyncedTickBySession,
								[sessionId]: syncedTick ?? selectWorkspaceTick(s, workspaceId),
							},
						}
					: {}),
			};
		});
		replayExtUiOrphans(sessionId, set, get);
	},
	closeChatRuntime: (sessionId) =>
		set((s) => {
			if (!s.sessions[sessionId]) return {};
			return {
				sessions: omitKey(s.sessions, sessionId),
				skillsSyncedTickBySession: omitKey(s.skillsSyncedTickBySession, sessionId),
			};
		}),
	closeChatToHistory: (sessionId, syncLayout = true, workspaceId, countNavigation = true) =>
		set((s) => {
			const wsId = workspaceId ?? s.activeWorkspaceId;
			if (!wsId || s.removedWorkspaceIds[wsId]) return {};
			const tabs = s.tabsByWorkspace[wsId] ?? [];
			const tab = tabs.find((t) => t.kind === "chat" && t.sessionId === sessionId);
			if (!tab) return {};
			const remaining = tabs.filter((t) => t.id !== tab.id);
			const wasActive = s.activeTabByWorkspace[wsId] === tab.id;
			const firstPrompt = selectChatFirstPrompt(s, wsId, sessionId);
			const entry: ClosedChat = {
				sessionId,
				title: tab.name,
				...(firstPrompt ? { firstPrompt } : {}),
				closedAt: Date.now(),
			};
			const targetsLocation =
				s.chatLocationRequest?.workspaceId === wsId &&
				s.chatLocationRequest.sessionId === sessionId;
			const targetsHistory = s.historyOpenRequest?.sessionId === sessionId;
			return {
				...(syncLayout
					? {
							layoutIntents: appendLayoutIntent(s.layoutIntents, {
								kind: "close",
								workspaceId: wsId,
								tabId: tab.id,
							}),
						}
					: {}),
				tabsByWorkspace: { ...s.tabsByWorkspace, [wsId]: remaining },
				navTickByWorkspace: wasActive && countNavigation ? bumpNav(s, wsId) : s.navTickByWorkspace,
				activeTabByWorkspace: {
					...s.activeTabByWorkspace,
					[wsId]: wasActive
						? (remaining.at(-1)?.id ?? null)
						: (s.activeTabByWorkspace[wsId] ?? null),
				},
				closedChatsByWorkspace: {
					...s.closedChatsByWorkspace,
					[wsId]: [entry, ...(s.closedChatsByWorkspace[wsId] ?? [])],
				},
				...(targetsLocation ? { chatLocationRequest: null } : {}),
				...(targetsHistory ? { historyOpenRequest: null } : {}),
			};
		}),
	deleteChat: (workspaceId, sessionId, countNavigation = true) =>
		set((s) => withoutChat(s, workspaceId, sessionId, countNavigation)),
	reconcileWorkspaceSessions: (workspaceId, baselineSessionIds, authoritativeSessionIds) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const authoritative = new Set(authoritativeSessionIds);
			let next = s;
			for (const sessionId of baselineSessionIds) {
				if (!authoritative.has(sessionId)) {
					next = withoutChat(next, workspaceId, sessionId, false);
				}
			}
			return next;
		}),
	installSessionStateSnapshot: (records) =>
		set((s) => {
			const sessionStateByWorkspace: Record<string, Record<string, SessionStateRecord>> = {};
			const stateBySession = new Map<string, SessionState>();
			for (const record of records) {
				if (
					s.removedWorkspaceIds[record.workspaceId] ||
					isSessionDeleted(s, record.workspaceId, record.sessionId)
				) {
					continue;
				}
				const workspaceStates = sessionStateByWorkspace[record.workspaceId] ?? {};
				workspaceStates[record.sessionId] = record;
				sessionStateByWorkspace[record.workspaceId] = workspaceStates;
				stateBySession.set(record.sessionId, record.state);
			}
			const sessions = Object.fromEntries(
				Object.entries(s.sessions).map(([sessionId, runtime]) => [
					sessionId,
					withHostState(runtime, stateBySession.get(sessionId) ?? null),
				]),
			);
			const extUiOrphans = s.extUiOrphans.filter(
				(frame) =>
					!isDialogRequest(frame) || dialogIsAuthorized(stateBySession.get(frame.sessionId), frame),
			);
			return {
				sessionStateByWorkspace,
				sessions,
				extUiOrphans,
				sessionStateClock: s.sessionStateClock + 1,
				sessionStateSnapshotInstalled: true,
			};
		}),
	applySessionState: (record) =>
		set((s) => {
			if (
				s.removedWorkspaceIds[record.workspaceId] ||
				isSessionDeleted(s, record.workspaceId, record.sessionId)
			) {
				return {};
			}
			const workspaceStates = s.sessionStateByWorkspace[record.workspaceId] ?? {};
			const runtime = s.sessions[record.sessionId];
			const extUiOrphans = s.extUiOrphans.filter(
				(frame) =>
					frame.sessionId !== record.sessionId ||
					!isDialogRequest(frame) ||
					dialogIsAuthorized(record.state, frame),
			);
			const orphansChanged = extUiOrphans.length !== s.extUiOrphans.length;
			if (sameSessionStateRecord(workspaceStates[record.sessionId], record)) {
				if ((!runtime || runtime.hostState === record.state) && !orphansChanged) return {};
				return {
					...(runtime && runtime.hostState !== record.state
						? {
								sessions: {
									...s.sessions,
									[record.sessionId]: withHostState(runtime, record.state),
								},
							}
						: {}),
					...(orphansChanged ? { extUiOrphans } : {}),
				};
			}
			const sessionStateClock = s.sessionStateClock + 1;
			return {
				sessionStateClock,
				sessionStateByWorkspace: {
					...s.sessionStateByWorkspace,
					[record.workspaceId]: { ...workspaceStates, [record.sessionId]: record },
				},
				...(orphansChanged ? { extUiOrphans } : {}),
				...(runtime
					? {
							sessions: {
								...s.sessions,
								[record.sessionId]: withHostState(runtime, record.state),
							},
						}
					: {}),
			};
		}),
	noteRenderedCompletion: (sessionId, completionId) =>
		set((s) => {
			if (s.sessions[sessionId]?.hostState?.completion?.completionId !== completionId) return {};
			if (s.renderedCompletionBySession[sessionId] === completionId) return {};
			return {
				renderedCompletionBySession: {
					...s.renderedCompletionBySession,
					[sessionId]: completionId,
				},
			};
		}),
	beginMarkWorkspaceUnread: (workspaceId) => {
		if (get().markingUnreadWorkspaces[workspaceId]) return false;
		set((s) => {
			const candidates: Record<string, string> = {};
			for (const record of Object.values(s.sessionStateByWorkspace[workspaceId] ?? {})) {
				const completionId = record.state.completion?.completionId;
				if (completionId && canMarkCompletionUnread(record.state)) {
					candidates[record.sessionId] = completionId;
				}
			}
			const attendedSessionId =
				Object.keys(candidates).find((sessionId) =>
					selectChatAttended(s, workspaceId, sessionId),
				) ?? null;
			return {
				markingUnreadWorkspaces: {
					...s.markingUnreadWorkspaces,
					[workspaceId]: { candidates, attendedSessionId },
				},
			};
		});
		return true;
	},
	finishMarkWorkspaceUnread: (workspaceId, record) => {
		set((s) => {
			const completionId = record?.state.completion?.completionId;
			const pending = s.markingUnreadWorkspaces[workspaceId];
			return {
				markingUnreadWorkspaces: omitKey(s.markingUnreadWorkspaces, workspaceId),
				...(record && completionId
					? {
							markedUnreadBySession: {
								...s.markedUnreadBySession,
								[record.sessionId]: {
									workspaceId: record.workspaceId,
									completionId,
									held: pending?.attendedSessionId === record.sessionId,
								},
							},
						}
					: {}),
			};
		});
		if (record) get().applySessionState(record);
	},
	releaseUnattendedUnreadHolds: () =>
		set((s) => {
			let markingUnreadWorkspaces = s.markingUnreadWorkspaces;
			for (const [workspaceId, pending] of Object.entries(s.markingUnreadWorkspaces)) {
				if (
					pending.attendedSessionId !== null &&
					!selectChatAttended(s, workspaceId, pending.attendedSessionId)
				) {
					markingUnreadWorkspaces = {
						...markingUnreadWorkspaces,
						[workspaceId]: { ...pending, attendedSessionId: null },
					};
				}
			}
			let markedUnreadBySession = s.markedUnreadBySession;
			for (const [sessionId, mark] of Object.entries(s.markedUnreadBySession)) {
				if (mark.held && !selectChatAttended(s, mark.workspaceId, sessionId)) {
					markedUnreadBySession = {
						...markedUnreadBySession,
						[sessionId]: { ...mark, held: false },
					};
				}
			}
			return markingUnreadWorkspaces === s.markingUnreadWorkspaces &&
				markedUnreadBySession === s.markedUnreadBySession
				? {}
				: { markingUnreadWorkspaces, markedUnreadBySession };
		}),
	setChatObscured: (sessionId, obscured) =>
		set((s) => {
			if (obscured === Boolean(s.obscuredChatSessions[sessionId])) return {};
			return {
				obscuredChatSessions: obscured
					? { ...s.obscuredChatSessions, [sessionId]: true }
					: omitKey(s.obscuredChatSessions, sessionId),
			};
		}),
	reopenChat: (wsId, sessionId, options = {}) =>
		set((s) => {
			if (s.removedWorkspaceIds[wsId] || isSessionDeleted(s, wsId, sessionId)) return {};
			const closed = s.closedChatsByWorkspace[wsId] ?? [];
			const entry = closed.find((c) => c.sessionId === sessionId);
			if (!entry) return {};
			const tabs = s.tabsByWorkspace[wsId] ?? [];
			const existing = tabs.find(
				(candidate): candidate is ChatTab =>
					candidate.kind === "chat" && candidate.sessionId === sessionId,
			);
			const preferred: ChatTab = {
				kind: "chat",
				id: existing?.id ?? chatTabId(wsId, sessionId),
				workspaceId: wsId,
				name: entry.title,
				sessionId,
			};
			const id = existing?.id ?? availableEditorTabId(tabs, preferred);
			const tab: ChatTab = id === preferred.id ? preferred : { ...preferred, id };
			return {
				layoutIntents: appendLayoutIntent(s.layoutIntents, {
					kind: "open",
					workspaceId: wsId,
					tab,
					intent: "keep",
					...layoutOpenIntentFields(options),
				}),
				tabsByWorkspace: existing
					? existing.name === tab.name
						? s.tabsByWorkspace
						: {
								...s.tabsByWorkspace,
								[wsId]: tabs.map((candidate) => (candidate === existing ? tab : candidate)),
							}
					: { ...s.tabsByWorkspace, [wsId]: [...tabs, tab] },
				activeTabByWorkspace:
					options.activate === false
						? s.activeTabByWorkspace
						: { ...s.activeTabByWorkspace, [wsId]: id },
				navTickByWorkspace:
					options.activate === false || navigationCountedAtRequest(options)
						? s.navTickByWorkspace
						: bumpNav(s, wsId),
				closedChatsByWorkspace: {
					...s.closedChatsByWorkspace,
					[wsId]: closed.filter((c) => c.sessionId !== sessionId),
				},
			};
		}),
	restorePlacedChatCache: (workspaceId, tabId, sessionId, title) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId] || isSessionDeleted(s, workspaceId, sessionId)) {
				return {};
			}
			const tabs = s.tabsByWorkspace[workspaceId] ?? [];
			const placed = tabs.find(
				(tab): tab is ChatTab => tab.kind === "chat" && tab.sessionId === sessionId,
			);
			const idAvailable = (candidateId: string) =>
				!tabs.some((candidate) => candidate !== placed && candidate.id === candidateId);
			const canonicalId = chatTabId(workspaceId, sessionId);
			const available = [tabId, placed?.id, canonicalId].find(
				(candidateId): candidateId is string =>
					candidateId !== undefined && idAvailable(candidateId),
			);
			let id = available ?? randomId("chat-cache");
			while (!idAvailable(id)) id = randomId("chat-cache");
			const closed = s.closedChatsByWorkspace[workspaceId] ?? [];
			const inHistory = closed.some((chat) => chat.sessionId === sessionId);
			const metadataChanged = placed?.name !== title || placed.id !== id;
			if (placed && !inHistory && !metadataChanged) return {};
			const tab: ChatTab = { kind: "chat", id, workspaceId, name: title, sessionId };
			const retargeted = placed !== undefined && placed.id !== id;
			return {
				tabsByWorkspace: placed
					? metadataChanged
						? {
								...s.tabsByWorkspace,
								[workspaceId]: tabs.map((candidate) => (candidate === placed ? tab : candidate)),
							}
						: s.tabsByWorkspace
					: { ...s.tabsByWorkspace, [workspaceId]: [...tabs, tab] },
				closedChatsByWorkspace: inHistory
					? {
							...s.closedChatsByWorkspace,
							[workspaceId]: closed.filter((chat) => chat.sessionId !== sessionId),
						}
					: s.closedChatsByWorkspace,
				activeTabByWorkspace:
					retargeted && s.activeTabByWorkspace[workspaceId] === placed?.id
						? { ...s.activeTabByWorkspace, [workspaceId]: id }
						: s.activeTabByWorkspace,
				previewTabByWorkspace:
					retargeted && s.previewTabByWorkspace[workspaceId] === placed?.id
						? { ...s.previewTabByWorkspace, [workspaceId]: id }
						: s.previewTabByWorkspace,
			};
		}),
	noteClosedChats: (workspaceId, entries) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const existing = s.closedChatsByWorkspace[workspaceId] ?? [];
			const open = new Set(
				(s.tabsByWorkspace[workspaceId] ?? [])
					.filter((tab): tab is ChatTab => tab.kind === "chat")
					.map((tab) => tab.sessionId),
			);
			const incoming = new Map(
				entries
					.filter(
						(entry) =>
							!isSessionDeleted(s, workspaceId, entry.sessionId) &&
							!open.has(entry.sessionId) &&
							!selectLayoutIdentityPlacement(
								s,
								workspaceId,
								layoutResourceIdentity({ kind: "chat", sessionId: entry.sessionId }),
							),
					)
					.map((entry) => [entry.sessionId, entry]),
			);
			let changed = false;
			const refreshed = existing.map((entry) => {
				const replacement = incoming.get(entry.sessionId);
				if (!replacement) return entry;
				incoming.delete(entry.sessionId);
				const firstPrompt = replacement.firstPrompt ?? entry.firstPrompt;
				if (replacement.title === entry.title && firstPrompt === entry.firstPrompt) return entry;
				changed = true;
				return { ...entry, title: replacement.title, ...(firstPrompt ? { firstPrompt } : {}) };
			});
			if (incoming.size > 0) changed = true;
			if (!changed) return {};
			return {
				closedChatsByWorkspace: {
					...s.closedChatsByWorkspace,
					[workspaceId]: [...refreshed, ...incoming.values()].sort(
						(a, b) => b.closedAt - a.closedAt,
					),
				},
			};
		}),
	hydrateSession: (summary, hydrated, activate = false, syncedTick, options = {}) => {
		set((s) => {
			if (
				s.removedWorkspaceIds[summary.workspaceId] ||
				isSessionDeleted(s, summary.workspaceId, summary.sessionId)
			) {
				return {};
			}
			const installed = s.sessions[summary.sessionId] !== undefined;
			if (installed && !activate) return {};
			const wsId = summary.workspaceId;
			const tabs = s.tabsByWorkspace[wsId] ?? [];
			const existing = tabs.find(
				(candidate): candidate is ChatTab =>
					candidate.kind === "chat" && candidate.sessionId === summary.sessionId,
			);
			const preferred: ChatTab = {
				kind: "chat",
				id: existing?.id ?? chatTabId(wsId, summary.sessionId),
				workspaceId: wsId,
				name: summary.title,
				sessionId: summary.sessionId,
			};
			const id = existing?.id ?? availableEditorTabId(tabs, preferred);
			const tab: ChatTab = id === preferred.id ? preferred : { ...preferred, id };
			const hasActive = s.activeTabByWorkspace[wsId] != null;
			const takesFocus = options.activate !== false && (activate || !hasActive);
			const closed = s.closedChatsByWorkspace[wsId] ?? [];
			return {
				...(activate
					? {
							layoutIntents: appendLayoutIntent(s.layoutIntents, {
								kind: "open",
								workspaceId: wsId,
								tab,
								intent: "keep",
								...layoutOpenIntentFields(options),
							}),
						}
					: {}),
				...(installed ? {} : installedRuntime(s, summary, hydrated, syncedTick)),
				tabsByWorkspace: existing
					? existing.name === tab.name
						? s.tabsByWorkspace
						: {
								...s.tabsByWorkspace,
								[wsId]: tabs.map((candidate) => (candidate === existing ? tab : candidate)),
							}
					: { ...s.tabsByWorkspace, [wsId]: [...tabs, tab] },
				activeTabByWorkspace: takesFocus
					? { ...s.activeTabByWorkspace, [wsId]: id }
					: s.activeTabByWorkspace,
				navTickByWorkspace:
					takesFocus && !navigationCountedAtRequest(options)
						? bumpNav(s, wsId)
						: s.navTickByWorkspace,
				closedChatsByWorkspace: closed.some((c) => c.sessionId === summary.sessionId)
					? {
							...s.closedChatsByWorkspace,
							[wsId]: closed.filter((c) => c.sessionId !== summary.sessionId),
						}
					: s.closedChatsByWorkspace,
			};
		});
		replayExtUiOrphans(summary.sessionId, set, get);
	},
	installSessionRuntime: (summary, hydrated, syncedTick) => {
		set((s) => {
			const wsId = summary.workspaceId;
			if (
				s.removedWorkspaceIds[wsId] ||
				isSessionDeleted(s, wsId, summary.sessionId) ||
				s.sessions[summary.sessionId]
			) {
				return {};
			}
			const closed = s.closedChatsByWorkspace[wsId] ?? [];
			const open = (s.tabsByWorkspace[wsId] ?? []).some(
				(tab) => tab.kind === "chat" && tab.sessionId === summary.sessionId,
			);
			const listed = open || closed.some((chat) => chat.sessionId === summary.sessionId);
			const entry: ClosedChat = {
				sessionId: summary.sessionId,
				title: summary.title,
				...(summary.firstPrompt ? { firstPrompt: summary.firstPrompt } : {}),
				closedAt: summary.updatedAt,
			};
			return {
				...installedRuntime(s, summary, hydrated, syncedTick),
				...(listed
					? {}
					: {
							closedChatsByWorkspace: {
								...s.closedChatsByWorkspace,
								[wsId]: [...closed, entry].sort((a, b) => b.closedAt - a.closedAt),
							},
						}),
			};
		});
		replayExtUiOrphans(summary.sessionId, set, get);
	},
	markTranscriptsStale: (sessionIds) =>
		set((s) => {
			const stale = sessionIds.filter((sessionId) => s.sessions[sessionId] !== undefined);
			if (stale.length === 0) return s;
			const sessions = { ...s.sessions };
			for (const sessionId of stale) {
				const runtime = sessions[sessionId];
				if (runtime) {
					sessions[sessionId] = {
						...runtime,
						syncedConnectionGeneration: 0,
						runningSnapshotGeneration: 0,
						eventRevision: runtime.eventRevision + 1,
						snapshotFloor: runtime.eventRevision + 1,
					};
				}
			}
			return { sessions };
		}),
	reconcileSession: (summary, hydrated, expectedEventRevision, connectionGeneration) => {
		let applied = false;
		set((s) => {
			const current = s.sessions[summary.sessionId];
			if (
				!current ||
				(current.eventRevision !== expectedEventRevision &&
					!(summary.isStreaming && expectedEventRevision >= current.snapshotFloor)) ||
				s.removedWorkspaceIds[summary.workspaceId] ||
				isSessionDeleted(s, summary.workspaceId, summary.sessionId) ||
				!selectWorkspaceSessionIds(s, summary.workspaceId).includes(summary.sessionId)
			) {
				return {};
			}
			const { turnIdByMessageIndex: _previousMessageIndex, ...preserved } = current;
			void _previousMessageIndex;
			const running = summary.isStreaming;
			const kept = running ? repliesNewerThan(hydrated.turns, current.turns) : [];
			const turns = [...reconcileCompactionTurns(current.turns, hydrated.turns, running), ...kept];
			const keepsCurrent = kept.some((turn) => turn.id === current.currentAssistantId);
			const runtime: SessionRuntime = {
				...preserved,
				turns,
				toolResults: running
					? { ...current.toolResults, ...hydrated.toolResults }
					: hydrated.toolResults,
				toolResponses: running
					? { ...current.toolResponses, ...hydrated.toolResponses }
					: hydrated.toolResponses,
				currentAssistantId: keepsCurrent ? current.currentAssistantId : null,
				attemptAssistantId:
					running && current.attemptAssistantId
						? (turns.findLast(isAssistantTurn)?.id ?? null)
						: null,
				isStreaming: running,
				runStartedAt: running ? current.runStartedAt : null,
				idleTurnCount: running ? null : turns.length,
				queue: summary.queue ?? EMPTY_QUEUE,
				model: summary.model,
				thinkingLevel: summary.thinkingLevel,
				hostState:
					summary.state ??
					s.sessionStateByWorkspace[summary.workspaceId]?.[summary.sessionId]?.state ??
					current.hostState,
				eventRevision: current.eventRevision + 1,
				...(running
					? { runningSnapshotGeneration: connectionGeneration }
					: {
							syncedConnectionGeneration: Math.max(
								current.syncedConnectionGeneration,
								connectionGeneration,
							),
						}),
				...(hydrated.turnIdByMessageIndex
					? { turnIdByMessageIndex: hydrated.turnIdByMessageIndex }
					: {}),
			};
			applied = true;
			return { sessions: { ...s.sessions, [summary.sessionId]: runtime } };
		});
		return applied;
	},
	appendUserMessage: (sessionId, text, attachments) => {
		const id = randomUuid();
		set((s) =>
			withRuntime(s, sessionId, (rt) => ({
				...rt,
				turns: [
					...consumeFailureRecoveries(rt.turns),
					{
						kind: "user",
						id,
						optimistic: true,
						message: {
							role: "user",
							content:
								attachments && attachments.length > 0
									? [
											...(text ? [{ type: "text" as const, text }] : []),
											...attachments.map((a) => a.content),
										]
									: text,
							timestamp: Date.now(),
						},
						...(attachments && attachments.length > 0
							? { attachmentNames: attachments.map((a) => a.name) }
							: {}),
					},
				],
			})),
		);
		return id;
	},
	appendErrorTurn: (sessionId, text, refusedTurnId) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => ({
				...rt,
				turns: [
					...rt.turns.map((turn) => (turn.id === refusedTurnId ? withoutEchoMark(turn) : turn)),
					{ kind: "error", id: randomUuid(), text },
				],
			})),
		),
	returnPromptToComposer: (sessionId, { text, attachments, notice, sentAt, sentTurnId }) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => ({
				...rt,
				...withReturnedMessage(rt, text, sentAt),
				promptImages: withRestoredImages(rt.promptImages, attachments, sentAt),
				sendNotice: notice ? strongerNotice(rt.sendNotice, notice) : rt.sendNotice,
				turns: rt.turns.filter(
					(turn) => turn.id !== sentTurnId || turn.kind !== "user" || !turn.optimistic,
				),
			})),
		),
	dismissSendNotice: (sessionId, notice) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) =>
				rt.sendNotice === notice ? { ...rt, sendNotice: null } : rt,
			),
		),
	appendCompactionFailureUnlessObserved: (sessionId, observedTurnIds, detail) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => {
				const lifecycleObserved = rt.turns.some(
					(turn) => turn.kind === "compaction" && !observedTurnIds.has(turn.id),
				);
				return lifecycleObserved
					? rt
					: {
							...rt,
							turns: [
								...rt.turns,
								{ kind: "compaction", id: randomUuid(), status: "failed", detail },
							],
						};
			}),
		),
	handlePiEvent: (event, sessionId) => get().handlePiEvents([{ event, sessionId }]),
	handlePiEvents: (payloads) =>
		set((s) => {
			let state = s;
			let sessions = s.sessions;
			for (const { event, sessionId } of payloads) {
				if (event.type === "session_info_changed") {
					const title = event.name?.trim() ?? "";
					const renamed = renameChat(state, sessionId, title);
					if (renamed && Object.keys(renamed).length > 0) state = { ...state, ...renamed };
				}
				const runtime = sessions[sessionId];
				if (!runtime) continue;
				if (sessions === s.sessions) sessions = { ...sessions };
				const next = reduceSessionEvent(runtime, event);
				const eventRevision = runtime.eventRevision + 1;
				sessions[sessionId] = {
					...next,
					eventRevision,
					snapshotFloor: event.type === "agent_settled" ? eventRevision : runtime.snapshotFloor,
					statsRefreshTick: runtime.statsRefreshTick + (invalidatesSessionStats(event) ? 1 : 0),
				};
			}
			if (sessions !== s.sessions) state = { ...state, sessions };
			return state;
		}),
	setModelsForProviderVersion: (providerVersion, models) =>
		set((s) => (s.providerVersion === providerVersion ? { models, modelsFresh: false } : s)),
	hydrateHiddenModels: (hiddenModels) => set({ hiddenModels }),
	setModelVisibility: (model, visible) =>
		set((s) => {
			const hidden = s.hiddenModels.some((h) => sameModel(h, model));
			if (visible !== hidden) return s;
			return {
				hiddenModels: visible
					? s.hiddenModels.filter((h) => !sameModel(h, model))
					: [...s.hiddenModels, { provider: model.provider, id: model.id }],
			};
		}),
	toggleModelVisibility: (model) =>
		get().setModelVisibility(
			model,
			get().hiddenModels.some((h) => sameModel(h, model)),
		),
	noteProviderChanged: () =>
		set((s) => ({
			models: [],
			modelsFresh: false,
			modelsRefreshing: false,
			providerVersion: s.providerVersion + 1,
			providerStatusVersion: s.providerStatusVersion + 1,
		})),
	invalidateProviderStatus: () =>
		set((s) => ({ providerStatusVersion: s.providerStatusVersion + 1 })),
	installProviderStatus: (version, report) =>
		set((s) =>
			s.providerStatusVersion === version
				? {
						providerStatus: {
							version,
							report: report ?? s.providerStatus.report,
							failed: report === null,
						},
					}
				: s,
		),
	bumpTemplatesVersion: () => set((s) => ({ templatesVersion: s.templatesVersion + 1 })),
	bumpPackagesVersion: () => set((s) => ({ packagesVersion: s.packagesVersion + 1 })),
	installExtensionCatalog: (extensionCatalog) => set({ extensionCatalog }),
	beginModelsRefresh: () => {
		const providerVersion = get().providerVersion;
		set({ modelsRefreshing: true });
		return providerVersion;
	},
	dropModelsFreshness: () => set({ modelsFresh: false }),
	finishModelsRefresh: (providerVersion, result) =>
		set((s) =>
			s.providerVersion === providerVersion
				? {
						modelsRefreshing: false,
						models: result?.models ?? s.models,
						modelsFresh: result ? result.complete : s.modelsFresh,
					}
				: s,
		),
	setCurrentModel: (sessionId, model) =>
		set((s) => withRuntime(s, sessionId, (rt) => ({ ...rt, model }))),
	setThinkingLevel: (sessionId, level) =>
		set((s) => withRuntime(s, sessionId, (rt) => ({ ...rt, thinkingLevel: level }))),
	setStats: (sessionId, stats) => set((s) => withRuntime(s, sessionId, (rt) => ({ ...rt, stats }))),
	invalidateSessionStats: (sessionId) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => ({ ...rt, statsRefreshTick: rt.statsRefreshTick + 1 })),
		),
	setCommands: (sessionId, commands) =>
		set((s) => withRuntime(s, sessionId, (rt) => ({ ...rt, commands }))),
	setChatDraft: (sessionId, draft) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => ({
				...rt,
				draft,
				returnedTexts: stillReturned(draft, rt.returnedTexts),
			})),
		),
	updatePlanDraft: (sessionId, update) =>
		set((s) => {
			const { [sessionId]: draft = "", ...others } = s.planDrafts;
			const next = update(draft);
			if (next === draft) return s;
			return { planDrafts: next === "" ? others : { ...others, [sessionId]: next } };
		}),
	consumeComposerEdit: (sessionId, editId) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) =>
				rt.composerEdit?.id === editId ? { ...rt, composerEdit: null } : rt,
			),
		),
	pasteIntoComposer: (sessionId, text) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => pasteComposerEdit(rt, randomId("composer-paste"), text)),
		),
	updateChatPromptImages: (sessionId, update) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => {
				const promptImages = update(rt.promptImages);
				if (promptImages === rt.promptImages) return rt;
				const heldForUpload = promptImages.upload !== null && rt.promptImages.upload === null;
				return { ...rt, promptImages, returnedTexts: heldForUpload ? [] : rt.returnedTexts };
			}),
		),
	setChatReadingAnchor: (sessionId, readingAnchor) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) =>
				rt.readingAnchor?.rowId === readingAnchor?.rowId &&
				rt.readingAnchor?.offset === readingAnchor?.offset
					? rt
					: { ...rt, readingAnchor },
			),
		),
	dismissSessionNotice: (sessionId) =>
		set((s) => withRuntime(s, sessionId, (rt) => (rt.notice ? { ...rt, notice: null } : rt))),
	silenceNotice: (notice) =>
		set((s) => {
			const silenced = Object.entries(s.sessions).filter(([, rt]) => rt.notice === notice);
			const orphans = s.extUiOrphans.filter(
				(frame) => frame.kind !== "notice" || frame.notice !== notice,
			);
			const sessions = silenced.length > 0 ? { ...s.sessions } : s.sessions;
			for (const [id, rt] of silenced) sessions[id] = { ...rt, notice: null };
			return {
				...(sessions !== s.sessions ? { sessions } : {}),
				...(orphans.length !== s.extUiOrphans.length ? { extUiOrphans: orphans } : {}),
			};
		}),
	clearPendingExtUi: (sessionId, id) =>
		set((s) =>
			withRuntime(s, sessionId, (rt) => {
				if (rt.pendingExtUi?.id !== id) return rt;
				const [next, ...rest] = rt.extUiQueue;
				return { ...rt, pendingExtUi: next ?? null, extUiQueue: rest };
			}),
		),
	applyExtUi: (request) =>
		set((s): Partial<AppState> => {
			if (request.kind === "setTitle") {
				const title = typeof request.title === "string" ? request.title : "";
				return renameChat(s, request.sessionId, title) ?? bufferExtUiOrphan(s, request);
			}
			if (!s.sessions[request.sessionId]) return bufferExtUiOrphan(s, request);
			return withRuntime(s, request.sessionId, (rt) => reduceExtUi(rt, request));
		}),
	reserveLogin: () => {
		const state = get();
		if (state.loginStarting || state.activeLogin !== null) return false;
		set({ loginStarting: true });
		return true;
	},
	finishLoginStart: () => set({ loginStarting: false }),
	beginLogin: (loginId, providerId, target, method) =>
		set((s) => {
			if (loginWorkspaceRemoved(s, target)) return {};
			if (s.activeLogin?.loginId === loginId)
				return method && !s.activeLogin.method ? { activeLogin: { ...s.activeLogin, method } } : {};
			if (s.activeLogin?.status === "active") return {};
			const early = s.unheldLoginFrame?.loginId === loginId ? s.unheldLoginFrame.frame : null;
			const fresh = {
				...newLoginState(loginId, providerId, target),
				...(method ? { method } : {}),
			};
			return {
				activeLogin: early ? foldLoginFrame(fresh, early) : fresh,
				unheldLoginFrame: null,
			};
		}),
	applyLoginFrame: (push) =>
		set((s) => {
			if (loginWorkspaceRemoved(s, push.target)) return {};
			const statusChanged =
				push.frame.kind === "success" && !push.target
					? { providerStatusVersion: s.providerStatusVersion + 1 }
					: {};
			const cur = s.activeLogin;
			if (cur && cur.loginId !== push.loginId && cur.status === "active") return statusChanged;
			const terminal = push.frame.kind === "success" || push.frame.kind === "error";
			if (terminal && cur?.loginId !== push.loginId)
				return { unheldLoginFrame: push, ...statusChanged };
			const base =
				cur && cur.loginId === push.loginId
					? cur
					: newLoginState(push.loginId, push.providerId, push.target);
			return { activeLogin: foldLoginFrame(base, push.frame), ...statusChanged };
		}),
	clearLoginInput: () =>
		set((s) => {
			if (!s.activeLogin?.input) return {};
			const { input: _drop, ...rest } = s.activeLogin;
			return { activeLogin: rest };
		}),
	clearLogin: (loginId) =>
		set((s) =>
			loginId === undefined || s.activeLogin?.loginId === loginId ? { activeLogin: null } : {},
		),
	clearSettledLogin: (providerId) =>
		set((s) => {
			const login = s.activeLogin;
			if (!login || login.target || login.providerId !== providerId) return {};
			return login.status === "active" ? {} : { activeLogin: null };
		}),
	openSettings: (section, settingId) =>
		set((state) => ({
			settingsOpen: true,
			settingsSection: section ?? state.settingsSection,
			settingsTarget: settingId ?? null,
			settingsSectionOpen: section !== undefined || settingId !== undefined,
		})),
	closeSettings: () => set({ settingsOpen: false, settingsTarget: null }),
	setSettingsSection: (section) => set({ settingsSection: section, settingsSectionOpen: true }),
	closeSettingsSection: () => set({ settingsSectionOpen: false }),
	consumeSettingsTarget: () => {
		const target = get().settingsTarget;
		if (target !== null) set({ settingsTarget: null });
		return target;
	},
	openNotificationPrompt: () =>
		set((state) => (state.notificationPromptOpen ? state : { notificationPromptOpen: true })),
	closeNotificationPrompt: () => set({ notificationPromptOpen: false }),
	openSearch: () => set((state) => ({ searchOpen: true, searchSession: state.searchSession + 1 })),
	closeSearch: () => set((state) => (state.searchOpen ? { searchOpen: false } : state)),
	openShortcuts: () => set((state) => (state.shortcutsOpen ? state : { shortcutsOpen: true })),
	closeShortcuts: () => set((state) => (state.shortcutsOpen ? { shortcutsOpen: false } : state)),
	setDoubleShiftSearch: (doubleShiftSearch) =>
		set((state) => (state.doubleShiftSearch === doubleShiftSearch ? state : { doubleShiftSearch })),
	showSurveyInvitation: () =>
		set((state) => (state.surveyInvitationOpen ? state : { surveyInvitationOpen: true })),
	hideSurveyInvitation: () => set({ surveyInvitationOpen: false }),
	openSurveyWindow: () =>
		set({ surveyWindowOpen: true, surveyInvitationOpen: false, settingsOpen: false }),
	closeSurveyWindow: () => set({ surveyWindowOpen: false }),
	setInAppSurvey: (survey) => set({ inAppSurvey: survey }),
	setChatMessageOrder: (chatMessageOrder) => set({ chatMessageOrder }),
	setDiffWrapLines: (diffWrapLines) => set({ diffWrapLines }),
	setMarkdownOutlineVisible: (markdownOutlineVisible) => set({ markdownOutlineVisible }),
	setMarkdownOutlineSide: (markdownOutlineSide) => set({ markdownOutlineSide }),
	setDensity: (density) => set((state) => (state.density === density ? state : { density })),
	setTerminalCopyOnSelect: (terminalCopyOnSelect) =>
		set((state) =>
			state.terminalCopyOnSelect === terminalCopyOnSelect ? state : { terminalCopyOnSelect },
		),
	setComposerCollapse: (composerCollapse) =>
		set((state) => (state.composerCollapse === composerCollapse ? state : { composerCollapse })),
	setResourcesCardPinned: (resourcesCardPinned) =>
		set((state) =>
			state.resourcesCardPinned === resourcesCardPinned ? state : { resourcesCardPinned },
		),
	setResourcesCardEdge: (resourcesCardEdge) =>
		set((state) => (state.resourcesCardEdge === resourcesCardEdge ? state : { resourcesCardEdge })),
	applyConfig: (config) => set(configPatch(config)),
	requestToolView: (workspaceId, tool, options) =>
		set((state) =>
			state.removedWorkspaceIds[workspaceId]
				? {}
				: {
						layoutIntents: appendLayoutIntent(state.layoutIntents, {
							kind: "reveal-tool",
							workspaceId,
							tool,
							...options,
						}),
					},
		),
	requestChangesView: (workspaceId, path, scope) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const advanced = advanceCenterNavigation(s, workspaceId);
			return {
				...revealFilesPatch(s, workspaceId, "changed"),
				changesRequest: {
					workspaceId,
					path,
					navTick: selectWorkspaceNavTick(s, workspaceId) + 1,
					navigation: advanced.stamp,
				},
				...(scope
					? { diffScopeByWorkspace: { ...s.diffScopeByWorkspace, [workspaceId]: scope } }
					: {}),
				...advanced.patch,
			};
		}),
	revealChanges: (workspaceId, options) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId]
				? {}
				: revealFilesPatch(s, workspaceId, "changed", options),
		),
	clearChangesRequest: () => set({ changesRequest: null }),
	requestChatLocation: (req) =>
		set((state) => {
			if (
				refusesEntry(state, req.workspaceId) ||
				isSessionDeleted(state, req.workspaceId, req.sessionId)
			) {
				return {};
			}
			const hydrated = state.layoutAttentionByWorkspace[req.workspaceId] !== undefined;
			const advanced = hydrated ? advanceCenterNavigation(state, req.workspaceId) : null;
			return {
				...(advanced?.patch ?? {}),
				chatLocationRequest: {
					...req,
					...(advanced ? { navigation: advanced.stamp } : {}),
				},
				...workspaceActivationPatch(state, { id: req.workspaceId, projectId: req.projectId }),
			};
		}),
	clearChatLocation: () => set({ chatLocationRequest: null }),
	requestHistoryOpen: (target) =>
		set((s) => {
			if (
				refusesEntry(s, target.workspaceId) ||
				isSessionDeleted(s, target.workspaceId, target.sessionId)
			) {
				return {};
			}
			const cache = s.tabsByWorkspace[target.workspaceId]?.find(
				(candidate): candidate is ChatTab =>
					candidate.kind === "chat" && candidate.sessionId === target.sessionId,
			);
			const resource: ChatTab =
				cache ??
				({
					kind: "chat",
					id: target.tabId,
					workspaceId: target.workspaceId,
					name: "",
					sessionId: target.sessionId,
				} satisfies ChatTab);
			const resourcePlacement = selectLayoutResourcePlacement(s, target.workspaceId, resource);
			const navigation = advanceCenterNavigation(
				s,
				target.workspaceId,
				resourcePlacement?.area === "center" ? resourcePlacement.groupId : undefined,
			);
			const historyRequestId = randomId("history-open");
			return {
				...navigation.patch,
				layoutIntents: appendLayoutIntent(s.layoutIntents, {
					kind: "select",
					workspaceId: target.workspaceId,
					tabId: resourcePlacement?.tabId ?? target.tabId,
					resource,
					focus: false,
					historyRequestId,
					navigation: navigation.stamp,
				}),
				historyOpenRequest: { id: historyRequestId, sessionId: target.sessionId },
				activeTabByWorkspace: cache
					? { ...s.activeTabByWorkspace, [target.workspaceId]: cache.id }
					: s.activeTabByWorkspace,
			};
		}),
	clearHistoryOpen: () => set({ historyOpenRequest: null }),
	requestSpecView: (workspaceId, path, line) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const advanced = advanceCenterNavigation(s, workspaceId);
			return {
				layoutIntents: appendLayoutIntent(s.layoutIntents, {
					kind: "reveal-tool",
					workspaceId,
					tool: "specs",
				}),
				specRequest: {
					workspaceId,
					path,
					...(line === undefined ? {} : { line }),
					navigation: advanced.stamp,
				},
				...advanced.patch,
			};
		}),
	clearSpecRequest: () => set({ specRequest: null }),
	setWorkspaceSpecs: (workspaceId, nodes) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId] || sameSpecGraph(s.specsByWorkspace[workspaceId], nodes)
				? {}
				: { specsByWorkspace: { ...s.specsByWorkspace, [workspaceId]: nodes } },
		),
	setWorkspaceArtifacts: (workspaceId, snapshot) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId]
				? {}
				: {
						artifactsByWorkspace: { ...s.artifactsByWorkspace, [workspaceId]: snapshot },
						...(s.artifactsSeenByWorkspace[workspaceId] === undefined
							? {
									artifactsSeenByWorkspace: {
										...s.artifactsSeenByWorkspace,
										[workspaceId]: artifactsWatermark(snapshot, true),
									},
								}
							: {}),
					},
		),
	noteArtifactsChanged: (workspaceId) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId]
				? {}
				: {
						artifactsTickByWorkspace: {
							...s.artifactsTickByWorkspace,
							[workspaceId]: (s.artifactsTickByWorkspace[workspaceId] ?? 0) + 1,
						},
					},
		),
	markArtifactsSeen: (workspaceId, watermark) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId] ||
			watermark <= (s.artifactsSeenByWorkspace[workspaceId] ?? 0)
				? {}
				: {
						artifactsSeenByWorkspace: { ...s.artifactsSeenByWorkspace, [workspaceId]: watermark },
					},
		),
	setArtifactsShowIgnored: (artifactsShowIgnored) => set({ artifactsShowIgnored }),
	setArtifactsView: (artifactsView) => set({ artifactsView }),
	setArtifactsTreeExpanded: (workspaceId, paths, expanded) =>
		set((s) => {
			if (s.removedWorkspaceIds[workspaceId]) return {};
			const current = s.artifactsTreeExpandedByWorkspace[workspaceId] ?? [];
			const next = withPathMembership(current, paths, expanded);
			return next === current
				? {}
				: {
						artifactsTreeExpandedByWorkspace: {
							...s.artifactsTreeExpandedByWorkspace,
							[workspaceId]: next,
						},
					};
		}),
	collapseAllArtifacts: (workspaceId) =>
		set((s) =>
			s.artifactsTreeExpandedByWorkspace[workspaceId]?.length
				? {
						artifactsTreeExpandedByWorkspace: omitKey(
							s.artifactsTreeExpandedByWorkspace,
							workspaceId,
						),
					}
				: {},
		),
	hydrateArtifactsPreferences: ({ seen, showIgnored, view, treeExpanded }) =>
		set((s) => ({
			artifactsSeenByWorkspace: { ...seen, ...s.artifactsSeenByWorkspace },
			artifactsShowIgnored: showIgnored,
			artifactsView: view,
			artifactsTreeExpandedByWorkspace: {
				...treeExpanded,
				...s.artifactsTreeExpandedByWorkspace,
			},
		})),
	requestReviewFocus: (workspaceId, commentId, surface) =>
		set((state) =>
			state.removedWorkspaceIds[workspaceId]
				? {}
				: { reviewFocusRequest: { workspaceId, commentId, surface, moveFocus: true } },
		),
	clearReviewFocus: (commentId) =>
		set((state) =>
			commentId !== undefined && state.reviewFocusRequest?.commentId !== commentId
				? {}
				: { reviewFocusRequest: null },
		),
	setWorkspaceReview: (workspaceId, snapshot) =>
		set((s) =>
			s.removedWorkspaceIds[workspaceId] ||
			sameReviewSnapshot(s.reviewsByWorkspace[workspaceId], snapshot)
				? {}
				: { reviewsByWorkspace: { ...s.reviewsByWorkspace, [workspaceId]: snapshot } },
		),
	applyReviewChanged: (payload) =>
		set((s) => {
			if (s.removedWorkspaceIds[payload.workspaceId]) return {};
			const next = { review: payload.review, comments: payload.comments };
			return sameReviewSnapshot(s.reviewsByWorkspace[payload.workspaceId], next)
				? {}
				: { reviewsByWorkspace: { ...s.reviewsByWorkspace, [payload.workspaceId]: next } };
		}),
	pushToast: (toast) => {
		const twin = get().toasts.find(
			(t) =>
				!t.action &&
				!toast.action &&
				t.variant === toast.variant &&
				t.title === toast.title &&
				t.message === toast.message &&
				t.durationMs === toast.durationMs,
		);
		if (twin) return twin.id;
		const id = randomUuid();
		set((s) => {
			const kept =
				toast.slot === undefined ? s.toasts : s.toasts.filter((t) => t.slot !== toast.slot);
			const next = [...kept, { ...toast, id }];
			let actionlessToDrop = Math.max(0, next.length - MAX_TOASTS);
			return {
				toasts: next.filter((candidate) => {
					if (candidate.action || actionlessToDrop === 0) return true;
					actionlessToDrop -= 1;
					return false;
				}),
			};
		});
		return id;
	},
	dismissToast: (id) =>
		set((s) =>
			s.toasts.some((t) => t.id === id) ? { toasts: s.toasts.filter((t) => t.id !== id) } : {},
		),
}));

useAppStore.subscribe((state, previous) => {
	const request = state.filesRevealRequest;
	if (
		request !== null &&
		state.activeWorkspaceId !== previous.activeWorkspaceId &&
		request.workspaceId !== state.activeWorkspaceId
	) {
		state.clearFilesRevealRequest();
	}
});

useAppStore.subscribe((state) => {
	const unattended =
		Object.entries(state.markingUnreadWorkspaces).some(
			([workspaceId, pending]) =>
				pending.attendedSessionId !== null &&
				!selectChatAttended(state, workspaceId, pending.attendedSessionId),
		) ||
		Object.entries(state.markedUnreadBySession).some(
			([sessionId, mark]) => mark.held && !selectChatAttended(state, mark.workspaceId, sessionId),
		);
	if (unattended) state.releaseUnattendedUnreadHolds();
});

export const toast = {
	error: (message: string, title?: string) =>
		useAppStore.getState().pushToast({ variant: "error", message, ...(title ? { title } : {}) }),
	success: (message: string, title?: string) =>
		useAppStore.getState().pushToast({ variant: "success", message, ...(title ? { title } : {}) }),
	info: (message: string, title?: string) =>
		useAppStore.getState().pushToast({ variant: "info", message, ...(title ? { title } : {}) }),
	warning: (message: string, title?: string) =>
		useAppStore.getState().pushToast({ variant: "warning", message, ...(title ? { title } : {}) }),
};
