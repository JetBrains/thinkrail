import type { ChatAttachmentResult } from "./attachments";
import type {
	AppConfig,
	AppConfigUpdate,
	AppSurvey,
	AuthoredFile,
	AuthoringReload,
	AuthoringScope,
	AuthoringTargets,
	BackgroundCommandCompletionDetails,
	BackgroundCommandOutputResult,
	BranchList,
	BranchStatus,
	BreakdownEdit,
	ChangeReceipt,
	CompletionDelivery,
	DelegateParallelArgs,
	DelegationRunStatus,
	DetectedAccount,
	DiffStats,
	EditorInfo,
	ExistingWorktreeCandidate,
	ExtensionBrowseResult,
	ExtensionCatalogEntry,
	ExtensionQueryParams,
	FileNode,
	GitCommit,
	GitDiffScope,
	GithubAuthStatus,
	GitStatus,
	HistoryScope,
	HistorySearchResult,
	HostEnvironment,
	HostEnvironmentStatus,
	HostEnvironmentUpdateResult,
	InstalledFontsResult,
	JbcentralActionResult,
	JbcentralConnectResult,
	JbcentralLoginResult,
	JbcentralQuotaSnapshot,
	LocalLocalesSnapshot,
	LoginReply,
	McpExposure,
	McpListResult,
	McpReadOutputResult,
	McpServerEntryInput,
	McpServerLog,
	McpServerScope,
	McpStatusSnapshot,
	MergeMethod,
	MergePrResult,
	OpenBranchReview,
	OpenPrResult,
	PackageInstallResult,
	ParallelBreakdown,
	PeerLink,
	PeerNotify,
	PeerOutcome,
	PiPackageResourceType,
	PiPackageScope,
	PiPackagesCatalog,
	PlanDecision,
	PlanDecisionDetails,
	PrBodySource,
	Project,
	ProjectPathStatus,
	ProjectTrustSummary,
	ProviderStatusReport,
	ProviderWarning,
	PrPreview,
	PullRequestAuthorPage,
	PullRequestFilter,
	PullRequestPage,
	PullRequestSizeEntry,
	PullRequestSummary,
	RepeatHintAction,
	RepeatMatch,
	ResourceHistoryCursor,
	ResourceHistoryPage,
	ResourceKind,
	ResourceMeta,
	RevertTarget,
	ReviewAnchor,
	ReviewComment,
	ReviewCommentKind,
	ReviewCommentStatus,
	ReviewFixDetails,
	ReviewOverrideAction,
	ReviewSnapshot,
	SearchContext,
	SearchKind,
	SearchPreviewResult,
	SearchPreviewTarget,
	SearchQueryResult,
	SessionResources,
	SessionStateRecord,
	SettledRemovalResult,
	SpecGraphSnapshot,
	SubagentBatch,
	SubagentBatchResultDetails,
	SubagentCatalogEntry,
	SubagentCeilingPatch,
	SubagentCompletionDetails,
	SubagentDefinitionFile,
	SubagentDefinitions,
	SubagentDraft,
	SubagentFileScope,
	SubagentInspection,
	SubagentIsolatedSummary,
	SubagentOverride,
	SubagentProblem,
	SubagentStarters,
	SubagentUserRunDetails,
	SurveyInvitationResponse,
	SurveySubmitParams,
	Template,
	TemplateInfo,
	TemplateScope,
	TodoItem,
	TodoPlan,
	TodoStatus,
	TurnChangeSet,
	UserFontsSnapshot,
	UserThemesSnapshot,
	Workspace,
	WorkspaceArtifactsSnapshot,
	WorkspacePathMatch,
	WorkspaceRemovalCheck,
} from "./domain";
import { isControlMessage, isDelegationRunDetails, isPlanDecision } from "./domain";
import type {
	ContextBreakdown,
	ExtUiResponse,
	ImageContent,
	QueueLane,
	RefreshedModels,
	RemovedQueuedMessage,
	SessionQueueContent,
	SessionStats,
	SessionSummary,
	SkillCatalogEntry,
	SlashCommandInfo,
	ThinkingLevel,
	ToolResponseDetails,
	ToolResponsePendingDetails,
	TranscriptMessage,
	WireCustomMessage,
	WireModel,
} from "./piProtocol";
import type { SpeechErrorCode, SpeechModel, SpeechStatus } from "./speech";

export interface TerminalDataPush {
	id: string;
	data: string;
	truncated?: boolean;
}

export interface TerminalExitPush {
	id: string;
	exitCode: number;
}

export interface TerminalDetachedPush {
	workspaceId: string;
	tabKey: string;
}

export const INITIAL_TERMINAL_TAB_KEY = "thinkrail-initial";

export interface TerminalTabInfo {
	tabKey: string;
	title: string;
}

export interface TerminalTabsPush {
	workspaceId: string;
	tabs: TerminalTabInfo[];
}

export type AuthoringLocation =
	| { workspaceId: string; projectId?: never }
	| { projectId: string; workspaceId?: never }
	| { workspaceId?: never; projectId?: never };

export const MAX_TERMINAL_PATH_CANDIDATES = 64;
export const MAX_TERMINAL_PATH_LENGTH = 4096;

export type TerminalPathTarget =
	| { kind: "file" | "dir"; relPath: string }
	| { kind: null; relPath: null };

export type TemplateReadLocation =
	| { workspaceId: string; projectId?: never; baseRef?: never }
	| { projectId: string; workspaceId?: never; baseRef?: string }
	| { workspaceId?: never; projectId?: never; baseRef?: never };

export const PROTOCOL_VERSION = 160;
export const SUBAGENT_PARALLEL_PROTOCOL_VERSION = 160;
export const SUBAGENT_BATCH_PROTOCOL_VERSION = 159;
export const SUBAGENT_ISOLATED_PROTOCOL_VERSION = 158;
export const SUBAGENT_EDITOR_PROTOCOL_VERSION = 157;
export const PEER_CHATS_PROTOCOL_VERSION = 156;
export const SUBAGENT_QUESTIONS_PROTOCOL_VERSION = 155;
export const REVIEW_LOOP_PROTOCOL_VERSION = 154;
export const PLAN_DECISION_PROTOCOL_VERSION = 153;
export const SUBAGENT_USER_RUN_PROTOCOL_VERSION = 152;
export const SUBAGENT_PRESETS_PROTOCOL_VERSION = 151;
export const SUBAGENT_NESTING_PROTOCOL_VERSION = 150;
export const SUBAGENT_CAPABILITIES_PROTOCOL_VERSION = 149;
export const WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION = 148;
export const RESOURCES_TOOL_PROTOCOL_VERSION = 147;
export const CONTEXT_BREAKDOWN_PROTOCOL_VERSION = 146;
export const WORKTREE_DIRECTORY_PROTOCOL_VERSION = 145;
export const SETTLED_REMOVAL_PROTOCOL_VERSION = 144;
export const TERMINAL_FONT_SIZE_PROTOCOL_VERSION = 143;
export const TERMINAL_LINKS_PROTOCOL_VERSION = 142;
export const REPEAT_HINT_PROTOCOL_VERSION = 141;
export const FS_OPEN_EXTERNALLY_PROTOCOL_VERSION = 140;
export const PR_COMPARE_BODY_PROTOCOL_VERSION = 139;
export const CUSTOM_ENDPOINT_API_PROTOCOL_VERSION = 138;
export const REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION = 137;
export const PROJECTS_FOLDER_PROTOCOL_VERSION = 136;
export const REF_RESOURCE_PREVIEW_PROTOCOL_VERSION = 135;
export const FS_REVEAL_PROTOCOL_VERSION = 134;
export const PULL_REQUEST_REVIEW_PROTOCOL_VERSION = 133;
export const EXTENSION_BROWSE_PROTOCOL_VERSION = 132;
export const INSTALLED_EXTENSIONS_PROTOCOL_VERSION = 131;
export const EXTENSION_QUERY_PROTOCOL_VERSION = 130;
export const CHAT_ATTACHMENTS_PROTOCOL_VERSION = 129;
export const ARTIFACT_OUTPUTS_PROTOCOL_VERSION = 128;
export const SUBAGENT_CATALOG_PROTOCOL_VERSION = 127;
export const SERVER_FALLBACK_PROTOCOL_VERSION = 126;
export const MCP_USER_SERVERS_PROTOCOL_VERSION = 125;
export const ARTIFACT_ROLES_PROTOCOL_VERSION = 124;
export const KEYBINDINGS_PROTOCOL_VERSION = 123;
export const BROWSER_VIEW_PROTOCOL_VERSION = 122;
export const ARTIFACTS_PROTOCOL_VERSION = 121;
export const IMAGE_REFS_PROTOCOL_VERSION = 120;
export const IMAGES_ROUTE = "/images/";
export const WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION = 119;
export const FS_MUTATIONS_PROTOCOL_VERSION = 118;
export const EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION = 115;
export const CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION = 116;
export const PROJECT_ORDER_PROTOCOL_VERSION = 117;
export const QUESTION_PANEL_PROTOCOL_VERSION = 114;
export const SPEC_SECTIONS_PROTOCOL_VERSION = 113;
export const TEXT_SEARCH_PROTOCOL_VERSION = 112;
export const CACHE_WARMING_SETTINGS_PROTOCOL_VERSION = 111;
export const CONTINUATION_PROTOCOL_VERSION = 110;
export const CHATS_PROTOCOL_VERSION = 109;
export const OTHER_AGENT_SKILLS_PROTOCOL_VERSION = 108;
export const SPEECH_PROTOCOL_VERSION = 107;
export const SEARCH_PROTOCOL_VERSION = 106;
export const WORKSPACE_CREATION_PROTOCOL_VERSION = 104;
export const EXTENSION_SETTINGS_PROTOCOL_VERSION = 105;
export const ASK_DISCUSS_PROTOCOL_VERSION = 105;
export const GITHUB_STAR_PROTOCOL_VERSION = 103;
export const FONTS_PROTOCOL_VERSION = 102;
export const CUSTOM_ENDPOINTS_PROTOCOL_VERSION = 101;
export const PI_PACKAGES_PROTOCOL_VERSION = 100;
export const PROVIDER_WARNINGS_PROTOCOL_VERSION = 99;
export const SURVEY_TRANSLATIONS_PROTOCOL_VERSION = 98;
export const RESOURCE_HISTORY_PROTOCOL_VERSION = 96;
export const PROJECT_CLONE_PROTOCOL_VERSION = 95;
export const ONBOARDING_PROTOCOL_VERSION = 94;
export const LAYOUT_PLAN_PRESET_PROTOCOL_VERSION = 94;
export const TOOL_RESPONSE_PROTOCOL_VERSION = 93;
export const USER_THEMES_PROTOCOL_VERSION = 92;
export const HOST_ENVIRONMENT_PROTOCOL_VERSION = 91;
export const CLIENT_ERROR_REPORT_PROTOCOL_VERSION = 90;
export const LOCALES_PROTOCOL_VERSION = 89;
export const REVIEW_ACTIONS_PROTOCOL_VERSION = 88;
export const BRANCH_STATUS_PROTOCOL_VERSION = 87;
export const WORKSPACE_READ_STATE_PROTOCOL_VERSION = 86;
export const PROJECT_RENAME_PROTOCOL_VERSION = 85;
export const MCP_TOOL_GRANTS_PROTOCOL_VERSION = 84;
export const MCP_PROTOCOL_VERSION = 83;
export const EXTENSION_CATALOG_PROTOCOL_VERSION = 82;
export const PROJECT_TRUST_PROTOCOL_VERSION = 81;
export const TURN_CHANGES_PROTOCOL_VERSION = 80;
export const SUBAGENT_CONCURRENCY_PROTOCOL_VERSION = 79;
export const WORKSPACE_SETTLE_PROTOCOL_VERSION = 78;
export const MODEL_PICKER_PROTOCOL_VERSION = 77;
export const CONTEXT_WINDOW_SETTINGS_PROTOCOL_VERSION = 76;
export const CHANGE_MUTATIONS_PROTOCOL_VERSION = 75;
export const RESOURCE_META_PROTOCOL_VERSION = 75;
export const REVIEW_RICH_ANCHORS_PROTOCOL_VERSION = 74;
export const DEFAULT_MODEL_PROTOCOL_VERSION = 72;
export const CHAT_RESOURCES_PROTOCOL_VERSION = 71;
export const HOST_UPDATE_RUN_PROTOCOL_VERSION = 70;
export const PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION = 67;
export const AGENT_REVIEW_SETTING_PROTOCOL_VERSION = 68;
export const PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION = 69;
export const SESSION_STATE_PROTOCOL_VERSION = 73;
export const ANALYTICS_CONSENT_PROTOCOL_VERSION = 65;
export const SESSION_RENAME_PROTOCOL_VERSION = 66;
export const SESSION_TITLE_MAX_LENGTH = 80;

export function normalizeSessionTitle(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const title = value.replace(/[\r\n]+/g, " ").trim();
	return title.length > 0 && title.length <= SESSION_TITLE_MAX_LENGTH ? title : null;
}

export const WINDOWS_SHELL_SETTINGS_PROTOCOL_VERSION = 62;
export const PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION = 63;
export const THEME_SYSTEM_PROTOCOL_VERSION = 58;
export const SUBAGENT_SETTINGS_PROTOCOL_VERSION = 57;
export const JBCENTRAL_QUOTA_PROTOCOL_VERSION = 59;
export const WORKSPACE_RENAME_PROTOCOL_VERSION = 55;
export const FEEDBACK_SURVEY_PROTOCOL_VERSION = 97;

export type HostPlatform = "darwin" | "linux" | "win32";

export type HostUpdateStatus = "available" | "running" | "succeeded" | "failed";

export interface HostUpdateNotice {
	currentVersion: string;
	availableVersion: string;
	channel: string;
	status?: HostUpdateStatus;
}

export interface ServerWelcome {
	protocolVersion: number;
	appVersion?: string;
	hostPlatform?: HostPlatform;
	hostUpdate?: HostUpdateNotice;
	projects: Project[];
	recentProjects: Project[];
	config: AppConfig;
	/** Voice input state, from `SPEECH_PROTOCOL_VERSION`; later changes arrive on `speech.changed`. */
	speech?: SpeechStatus;
}

/** A projectless chat: its `kind: "chat"` workspace in the Chats container plus the one session it owns. */
export interface ChatCreateResult {
	workspace: Workspace;
	sessionId: string;
	model: WireModel | null;
	thinkingLevel: ThinkingLevel;
}

/** What deleting a chat would trash besides its transcripts: the files its folder holds (bounded count). */
export interface ChatInspection {
	files: number;
	/** The walk stopped at its entry or time budget; the folder may hold more. */
	truncated: boolean;
}

export type ChatContinuationPhase =
	| "requested"
	| "summarizing"
	| "creating"
	| "started"
	| "failed"
	| "lost";

/**
 * Continue in workspace: one in-memory operation per user gesture. The source chat's agent writes the
 * summary and calls `continue_in_workspace`; the host creates the workspace, its chat and the handoff.
 */
export interface ChatContinuation {
	operationId: string;
	sourceWorkspaceId: string;
	sourceSessionId: string;
	projectId: string;
	phase: ChatContinuationPhase;
	workspaceId?: string;
	sessionId?: string;
	/** Reported apart from the phase: the handoff reached the new chat, or it did not. */
	firstMessage?: "sent" | "failed";
	reason?: string;
}

export const CONTINUE_IN_WORKSPACE_REQUEST_CUSTOM_TYPE = "continue-in-workspace-request";

export interface ContinueInWorkspaceRequestDetails {
	operationId: string;
	projectId: string;
	projectName: string;
}

/** The host's request to the source chat's agent: write the summary and hand over — a card, never a user turn. */
export interface ContinueInWorkspaceRequestMessage
	extends WireCustomMessage<ContinueInWorkspaceRequestDetails> {
	customType: typeof CONTINUE_IN_WORKSPACE_REQUEST_CUSTOM_TYPE;
	display: true;
	details: ContinueInWorkspaceRequestDetails;
}

export function isContinueInWorkspaceRequestMessage(
	message: unknown,
): message is ContinueInWorkspaceRequestMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== CONTINUE_IN_WORKSPACE_REQUEST_CUSTOM_TYPE)
		return false;
	const d = m.details as Partial<ContinueInWorkspaceRequestDetails> | undefined;
	return (
		typeof d?.operationId === "string" &&
		typeof d.projectId === "string" &&
		typeof d.projectName === "string"
	);
}

export const CHAT_HANDOFF_CUSTOM_TYPE = "chat-handoff";

export interface ChatHandoffDetails {
	operationId: string;
	sourceWorkspaceId: string;
	sourceSessionId: string;
	sourceTitle?: string;
	summary: string;
}

/** The new workspace chat's first message: the summary plus a link back to the chat it continues. */
export interface ChatHandoffMessage extends WireCustomMessage<ChatHandoffDetails> {
	customType: typeof CHAT_HANDOFF_CUSTOM_TYPE;
	display: true;
	details: ChatHandoffDetails;
}

export function isChatHandoffMessage(message: unknown): message is ChatHandoffMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== CHAT_HANDOFF_CUSTOM_TYPE) return false;
	const d = m.details as Partial<ChatHandoffDetails> | undefined;
	return (
		typeof d?.operationId === "string" &&
		typeof d.sourceWorkspaceId === "string" &&
		typeof d.sourceSessionId === "string" &&
		typeof d.summary === "string"
	);
}

export const CHAT_HANDOFF_SUMMARY_MAX_LENGTH = 4000;

export interface WorkspaceSettleObservations {
	observedUnread: Record<string, string>;
	observedQuestions: NonNullable<Workspace["settledQuestions"]>;
}

export interface WorkspaceRemoved {
	projectId: string;
	id: string;
}

export type WorkspaceCreationState = "running" | "interrupted" | "failed";
export type WorkspaceCreationPhase = "preparing" | "checking-out";

export interface WorkspaceKickoff {
	text: string;
	images?: ImageContent[];
	model?: WireModel;
	thinkingLevel?: ThinkingLevel;
}

export interface WorkspaceCreation {
	id: string;
	projectId: string;
	name: string;
	branch: string;
	baseBranch: string;
	state: WorkspaceCreationState;
	phase: WorkspaceCreationPhase;
	progress?: { done: number; total: number };
	failure?: { message: string; code?: string; cleanedUp?: true };
	kickoff?: { text: string; imageCount: number };
	startedAt: number;
}

export interface WorkspaceCreationRemoved {
	id: string;
	projectId: string;
	workspace?: Workspace;
	sessionId?: string;
	kickoffError?: string;
}

export type SessionCreatedPayload = SessionSummary;

export interface SessionDeletedPayload {
	workspaceId: string;
	sessionId: string;
}

export const WS_METHODS = {
	projectOpen: "project.open",
	projectList: "project.list",
	projectClose: "project.close",
	projectRename: "project.rename",
	projectMove: "project.move",
	projectInspect: "project.inspect",
	projectInit: "project.init",
	projectCreate: "project.create",
	projectCloneDestination: "project.cloneDestination",
	projectClone: "project.clone",
	projectCancelClone: "project.cancelClone",
	projectHasSpecs: "project.hasSpecs",
	projectSetTrust: "project.setTrust",
	projectAcknowledgeSkills: "project.acknowledgeSkills",
	projectSetSkillEnabled: "project.setSkillEnabled",
	projectAliasSkills: "project.aliasSkills",
	projectTrustSummary: "project.trustSummary",
	projectSetGroupEnabled: "project.setGroupEnabled",
	projectSkills: "project.skills",
	projectSetCheckCommands: "project.setCheckCommands",
	projectSetIsolatedCopyPaths: "project.setIsolatedCopyPaths",
	projectSetSetupCommand: "project.setSetupCommand",
	workspaceCreate: "workspace.create",
	workspaceStartCreate: "workspace.startCreate",
	workspaceListCreations: "workspace.listCreations",
	workspaceRetryCreation: "workspace.retryCreation",
	workspaceDismissCreation: "workspace.dismissCreation",
	workspaceRename: "workspace.rename",
	workspaceListExisting: "workspace.listExisting",
	workspaceOpenExisting: "workspace.openExisting",
	workspaceResolvePath: "workspace.resolvePath",
	workspaceList: "workspace.list",
	workspaceOpenReview: "workspace.openReview",
	workspaceBranchStatus: "workspace.branchStatus",
	workspacePush: "workspace.push",
	workspaceDeleteRemoteBranch: "workspace.deleteRemoteBranch",
	workspaceRemove: "workspace.remove",
	workspaceDiffStats: "workspace.diffStats",
	workspaceSetSkillOverride: "workspace.setSkillOverride",
	workspaceSetSubagentsOverride: "workspace.setSubagentsOverride",
	workspaceSetSubagentMaxConcurrent: "workspace.setSubagentMaxConcurrent",
	workspaceSetSubagentCeiling: "workspace.setSubagentCeiling",
	workspaceSetDiffBase: "workspace.setDiffBase",
	chatCreate: "chat.create",
	chatDelete: "chat.delete",
	chatInspect: "chat.inspect",
	chatContinue: "chat.continue",
	chatContinuationStatus: "chat.continuationStatus",
	workspaceSettle: "workspace.settle",
	workspaceUnsettle: "workspace.unsettle",
	workspaceRemovalCheck: "workspace.removalCheck",
	workspaceRemoveSettled: "workspace.removeSettled",
	workspaceMarkUnread: "workspace.markUnread",
	workspaceMarkRead: "workspace.markRead",
	workspaceWatchReady: "workspace.watchReady",
	workspaceOpenIn: "workspace.openIn",
	workspaceReveal: "workspace.reveal",
	editorList: "editor.list",
	gitListBranches: "git.listBranches",
	gitPrefetch: "git.prefetch",
	githubAuthStatus: "github.authStatus",
	githubRefresh: "github.refresh",
	prPreview: "pr.preview",
	prOpen: "pr.open",
	prGenerate: "pr.generate",
	prReady: "pr.ready",
	prMerge: "pr.merge",
	prReopen: "pr.reopen",
	prList: "pr.list",
	prGet: "pr.get",
	prSizes: "pr.sizes",
	prAuthors: "pr.authors",
	fsReadDir: "fs.readDir",
	fsReadFile: "fs.readFile",
	fsCopy: "fs.copy",
	fsDelete: "fs.delete",
	fsRename: "fs.rename",
	fsMove: "fs.move",
	fsReveal: "fs.reveal",
	fsOpenExternally: "fs.openExternally",
	artifactsList: "artifacts.list",
	artifactsRestore: "artifacts.restore",
	artifactsDiscard: "artifacts.discard",
	specGraph: "spec.graph",
	todoList: "todo.list",
	todoAdd: "todo.add",
	todoUpdate: "todo.update",
	todoRemove: "todo.remove",
	todoReview: "todo.review",
	todoRequestFix: "todo.requestFix",
	todoStartReview: "todo.startReview",
	todoReviewAll: "todo.reviewAll",
	todoGenerateSummary: "todo.generateSummary",
	gitStatus: "git.status",
	gitDiffFile: "git.diffFile",
	gitListCommits: "git.listCommits",
	workspaceTurns: "workspace.turns",
	changeRevert: "change.revert",
	changeUndo: "change.undo",
	terminalReserve: "terminal.reserve",
	terminalAttach: "terminal.attach",
	terminalList: "terminal.list",
	terminalWrite: "terminal.write",
	terminalResize: "terminal.resize",
	terminalClose: "terminal.close",
	terminalResolvePaths: "terminal.resolvePaths",
	dialogSelectDirectory: "dialog.selectDirectory",
	skillList: "skill.list",
	skillsState: "skills.state",
	extensionList: "extension.list",
	extensionQuery: "extension.query",
	packagesList: "packages.list",
	packagesInstall: "packages.install",
	packagesRemove: "packages.remove",
	packagesUpdate: "packages.update",
	packagesCheckUpdates: "packages.checkUpdates",
	packagesSetResourceEnabled: "packages.setResourceEnabled",
	packagesReveal: "packages.reveal",
	extensionsRemove: "extensions.remove",
	extensionsUpdate: "extensions.update",
	extensionsCheckUpdates: "extensions.checkUpdates",
	extensionsBrowse: "extensions.browse",
	localesList: "locales.list",
	localesReveal: "locales.reveal",
	themesList: "themes.list",
	themesReveal: "themes.reveal",
	fontsList: "fonts.list",
	attachmentsCopyLocal: "attachments.copyLocal",
	fontsInstalled: "fonts.installed",
	fontsReveal: "fonts.reveal",
	speechInstall: "speech.install",
	speechCancelInstall: "speech.cancelInstall",
	speechRemove: "speech.remove",
	sessionCreate: "session.create",
	sessionPrompt: "session.prompt",
	sessionSteer: "session.steer",
	sessionFollowUp: "session.followUp",
	sessionClearQueue: "session.clearQueue",
	sessionRemoveQueued: "session.removeQueued",
	sessionAbort: "session.abort",
	sessionDispose: "session.dispose",
	sessionDelete: "session.delete",
	sessionRename: "session.rename",
	sessionSetModel: "session.setModel",
	sessionDisableServerFallback: "session.disableServerFallback",
	sessionSetThinkingLevel: "session.setThinkingLevel",
	sessionCompact: "session.compact",
	sessionGetStats: "session.getStats",
	sessionGetContextBreakdown: "session.getContextBreakdown",
	sessionGetCommands: "session.getCommands",
	sessionReloadResources: "session.reloadResources",
	sessionExtUiReply: "session.extUiReply",
	sessionRespondToTool: "session.respondToTool",
	sessionAnswerQuestion: "session.answerQuestion",
	sessionList: "session.list",
	sessionStateList: "session.stateList",
	sessionAcknowledgeCompletion: "session.acknowledgeCompletion",
	sessionNudge: "session.nudge",
	sessionActivityList: "session.activityList",
	sessionGetMessages: "session.getMessages",
	subagentList: "subagent.list",
	subagentDefinitions: "subagent.definitions",
	subagentGet: "subagent.get",
	subagentInspect: "subagent.inspect",
	subagentSave: "subagent.save",
	subagentDelete: "subagent.delete",
	subagentGenerate: "subagent.generate",
	subagentStarters: "subagent.starters",
	subagentReveal: "subagent.reveal",
	subagentSetEnabled: "subagent.setEnabled",
	subagentGetTranscript: "subagent.getTranscript",
	sessionResources: "session.resources",
	sessionResourceHistory: "session.resourceHistory",
	backgroundCommandOutput: "backgroundCommand.output",
	backgroundCommandStop: "backgroundCommand.stop",
	subagentStop: "subagent.stop",
	subagentStopAll: "subagent.stopAll",
	subagentStart: "subagent.start",
	subagentDecidePlan: "subagent.decidePlan",
	subagentApplyChanges: "subagent.applyChanges",
	subagentDiscardChanges: "subagent.discardChanges",
	subagentRespond: "subagent.respond",
	subagentBatchStartBestOf: "subagentBatch.startBestOf",
	subagentBatchGet: "subagentBatch.get",
	subagentBatchList: "subagentBatch.list",
	subagentBatchRunChecks: "subagentBatch.runChecks",
	subagentBatchReviewNotes: "subagentBatch.reviewNotes",
	subagentBatchReveal: "subagentBatch.reveal",
	subagentBatchApply: "subagentBatch.apply",
	subagentBatchDiscard: "subagentBatch.discard",
	subagentBatchStop: "subagentBatch.stop",
	subagentBatchCheckBreakdown: "subagentBatch.checkBreakdown",
	sessionSetPeerNotify: "session.setPeerNotify",
	modelList: "model.list",
	modelRefresh: "model.refresh",
	modelDefault: "model.default",
	modelContextSettings: "model.contextSettings",
	modelSetContextWindow: "model.setContextWindow",
	cacheWarmingGet: "cacheWarming.get",
	cacheWarmingSet: "cacheWarming.set",
	customEndpointsList: "customEndpoints.list",
	customEndpointsProbe: "customEndpoints.probe",
	customEndpointsSave: "customEndpoints.save",
	customEndpointsRemove: "customEndpoints.remove",
	modelClampThinking: "model.clampThinking",
	providerStatus: "provider.status",
	providerDetect: "provider.detect",
	providerLoginStart: "provider.loginStart",
	providerLoginReply: "provider.loginReply",
	providerLoginCancel: "provider.loginCancel",
	providerLogout: "provider.logout",
	providerDisableWarning: "provider.disableWarning",
	providerJbcentralConnect: "provider.jbcentralConnect",
	providerJbcentralDisconnect: "provider.jbcentralDisconnect",
	providerJbcentralStartProxy: "provider.jbcentralStartProxy",
	providerJbcentralLogin: "provider.jbcentralLogin",
	providerJbcentralUpdate: "provider.jbcentralUpdate",
	providerJbcentralQuota: "provider.jbcentralQuota",
	hostUpdate: "host.update",
	settingsUpdate: "settings.update",
	environmentGet: "environment.get",
	environmentUpdate: "environment.update",
	feedbackRespond: "feedback.respond",
	feedbackSurvey: "feedback.survey",
	feedbackSurveySubmit: "feedback.survey.submit",
	clientReportError: "client.reportError",
	historySearch: "history.search",
	historyRepeat: "history.repeat",
	repeatHintReport: "repeatHint.report",
	authoringTargets: "authoring.targets",
	skillCreate: "skill.create",
	ruleAppend: "rule.append",
	searchQuery: "search.query",
	searchPreview: "search.preview",
	searchText: "search.text",
	reviewGet: "review.get",
	reviewCommentAdd: "review.commentAdd",
	reviewCommentUpdate: "review.commentUpdate",
	reviewCommentDelete: "review.commentDelete",
	reviewCommentOverride: "review.commentOverride",
	reviewFileDone: "review.fileDone",
	reviewSendComment: "review.sendComment",
	reviewSendBatch: "review.sendBatch",
	reviewClose: "review.close",
	templateList: "template.list",
	templateGet: "template.get",
	templateSave: "template.save",
	templateDelete: "template.delete",
	mcpList: "mcp.list",
	mcpAdd: "mcp.add",
	mcpUpdate: "mcp.update",
	mcpRemove: "mcp.remove",
	mcpSetProjectOverride: "mcp.setProjectOverride",
	mcpSetSessionOverride: "mcp.setSessionOverride",
	mcpApprove: "mcp.approve",
	mcpRevokeToolGrant: "mcp.revokeToolGrant",
	mcpShareWithRepo: "mcp.shareWithRepo",
	mcpSetUserServer: "mcp.setUserServer",
	mcpLogin: "mcp.login",
	mcpLogout: "mcp.logout",
	mcpTestConnection: "mcp.testConnection",
	mcpReconnect: "mcp.reconnect",
	mcpReadOutput: "mcp.readOutput",
	mcpReadLog: "mcp.readLog",
} as const;

export const WS_CHANNELS = {
	serverWelcome: "server.welcome",
	projectUpdated: "project.updated",
	piEvent: "pi.event",
	piExtensionUi: "pi.extensionUi",
	sessionCreated: "session.created",
	sessionDeleted: "session.deleted",
	sessionResourcesChanged: "session.resourcesChanged",
	subagentBatchChanged: "subagentBatch.changed",
	sessionState: "session.state",
	providerLogin: "provider.login",
	providerChanged: "provider.changed",
	terminalData: "terminal.data",
	terminalExit: "terminal.exit",
	terminalDetached: "terminal.detached",
	terminalTabs: "terminal.tabs",
	workspaceCreated: "workspace.created",
	workspaceUpdated: "workspace.updated",
	workspaceRemoved: "workspace.removed",
	workspaceFsChanged: "workspace.fsChanged",
	workspaceArtifactsChanged: "workspace.artifactsChanged",
	workspaceCreationChanged: "workspace.creationChanged",
	workspaceCreationRemoved: "workspace.creationRemoved",
	chatContinuation: "chat.continuation",
	searchTextResults: "search.textResults",
	settingsChanged: "settings.changed",
	hostUpdateAvailable: "host.updateAvailable",
	feedbackInterview: "feedback.interview",
	feedbackGithubStar: "feedback.githubStar",
	reviewChanged: "review.changed",
	reviewFailed: "review.failed",
	turnChanged: "turn.changed",
	mcpStatus: "mcp.status",
	localesChanged: "locales.changed",
	themesChanged: "themes.changed",
	packagesChanged: "packages.changed",
	extensionsChanged: "extensions.changed",
	fontsChanged: "fonts.changed",
	speechChanged: "speech.changed",
} as const;

type SameUnion<A extends B, B extends C, C = A> = A;
export type WsChannel = (typeof WS_CHANNELS)[keyof typeof WS_CHANNELS];

export const TOOL_RESPONSE_CUSTOM_TYPE = "tool-response";
const LEGACY_ASK_ANSWERS_CUSTOM_TYPE = "ask-user-answers";

export interface ToolResponseMessage extends WireCustomMessage<ToolResponseDetails> {
	customType: typeof TOOL_RESPONSE_CUSTOM_TYPE;
	details: ToolResponseDetails;
}

export function isToolResponsePending(details: unknown): details is ToolResponsePendingDetails {
	return (
		!!details &&
		typeof details === "object" &&
		(details as ToolResponsePendingDetails).kind === "ack"
	);
}

export function readToolResponseMessage(message: unknown): ToolResponseDetails | null {
	if (!message || typeof message !== "object") return null;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || !m.details || typeof m.details !== "object") return null;
	const details = m.details as { toolCallId?: unknown; response?: unknown; result?: unknown };
	if (typeof details.toolCallId !== "string") return null;
	if (m.customType === TOOL_RESPONSE_CUSTOM_TYPE && "response" in details)
		return { toolCallId: details.toolCallId, response: details.response };
	if (m.customType === LEGACY_ASK_ANSWERS_CUSTOM_TYPE && details.result !== undefined)
		return { toolCallId: details.toolCallId, response: details.result };
	return null;
}

export const SUBAGENT_COMPLETION_CUSTOM_TYPE = "subagent-completion";

export interface SubagentCompletionMessage extends WireCustomMessage<SubagentCompletionDetails> {
	customType: typeof SUBAGENT_COMPLETION_CUSTOM_TYPE;
	details: SubagentCompletionDetails;
}

export function completionDelivery(details: {
	delivery?: unknown;
}): CompletionDelivery | undefined {
	const { delivery } = details;
	return delivery === "wake" || delivery === "run" || delivery === "appended"
		? delivery
		: undefined;
}

export function isSubagentCompletionMessage(
	message: unknown,
): message is SubagentCompletionMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== SUBAGENT_COMPLETION_CUSTOM_TYPE) return false;
	return isDelegationRunDetails(m.details);
}

export const SUBAGENT_QUESTION_CUSTOM_TYPE = "subagent-question";

export const PEER_TASK_CUSTOM_TYPE = "peer-task";

/** v156: a task the spawner sent its peer chat; it opens the peer's run like a user prompt. */
export interface PeerTaskDetails {
	spawnerSessionId: string;
	spawnerTitle?: string;
	roleName: string;
	task: string;
}

export interface PeerTaskMessage extends WireCustomMessage<PeerTaskDetails> {
	customType: typeof PEER_TASK_CUSTOM_TYPE;
	details: PeerTaskDetails;
}

export function isPeerTaskMessage(message: unknown): message is PeerTaskMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== PEER_TASK_CUSTOM_TYPE) return false;
	const details = m.details as Partial<PeerTaskDetails> | undefined;
	return (
		typeof details?.spawnerSessionId === "string" &&
		typeof details.roleName === "string" &&
		typeof details.task === "string"
	);
}

export const PEER_REPORT_CUSTOM_TYPE = "peer-report";

/** v156: what a peer chat reported to its spawner under its Notify policy. */
export interface PeerReportDetails {
	peerSessionId: string;
	roleName: string;
	title: string;
	outcome: PeerOutcome;
	delivery?: CompletionDelivery;
}

export interface PeerReportMessage extends WireCustomMessage<PeerReportDetails> {
	customType: typeof PEER_REPORT_CUSTOM_TYPE;
	details: PeerReportDetails;
}

const PEER_OUTCOMES: readonly PeerOutcome[] = [
	"completed",
	"failed",
	"length",
	"interrupted",
	"stopped",
	"needs-user",
];

export function isPeerReportMessage(message: unknown): message is PeerReportMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== PEER_REPORT_CUSTOM_TYPE) return false;
	const details = m.details as Partial<PeerReportDetails> | undefined;
	return (
		typeof details?.peerSessionId === "string" &&
		typeof details.roleName === "string" &&
		typeof details.title === "string" &&
		PEER_OUTCOMES.some((outcome) => outcome === details.outcome)
	);
}

export const SUBAGENT_USER_RUN_CUSTOM_TYPE = "subagent-user-run";

export interface SubagentUserRunMessage extends WireCustomMessage<SubagentUserRunDetails> {
	customType: typeof SUBAGENT_USER_RUN_CUSTOM_TYPE;
	details: SubagentUserRunDetails;
}

export function isSubagentUserRunMessage(message: unknown): message is SubagentUserRunMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== SUBAGENT_USER_RUN_CUSTOM_TYPE) return false;
	const details = m.details as Partial<SubagentUserRunDetails> | undefined;
	return (
		typeof details?.childSessionId === "string" &&
		typeof details.roleName === "string" &&
		typeof details.task === "string"
	);
}

export const SUBAGENT_BATCH_CUSTOM_TYPE = "subagent-batch";

export interface SubagentBatchMessage extends WireCustomMessage<SubagentBatchResultDetails> {
	customType: typeof SUBAGENT_BATCH_CUSTOM_TYPE;
	details: SubagentBatchResultDetails;
}

export function isSubagentBatchMessage(message: unknown): message is SubagentBatchMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== SUBAGENT_BATCH_CUSTOM_TYPE) return false;
	const details = m.details as Partial<SubagentBatchResultDetails> | undefined;
	return (
		typeof details?.batchId === "string" &&
		((details.kind === "best-of" && typeof details.winner === "string") ||
			(details.kind === "parallel" && Array.isArray(details.applied))) &&
		typeof details.task === "string" &&
		Array.isArray(details.members) &&
		details.members.every(
			(member) =>
				typeof member?.label === "string" &&
				typeof member.roleName === "string" &&
				typeof member.checksPassed === "number" &&
				typeof member.checksRun === "number",
		)
	);
}

export const PLAN_DECISION_CUSTOM_TYPE = "plan-decision";

export interface PlanDecisionMessage extends WireCustomMessage<PlanDecisionDetails> {
	customType: typeof PLAN_DECISION_CUSTOM_TYPE;
	details: PlanDecisionDetails;
}

export function isPlanDecisionMessage(message: unknown): message is PlanDecisionMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== PLAN_DECISION_CUSTOM_TYPE) return false;
	const details = m.details as Partial<PlanDecisionDetails> | undefined;
	return (
		typeof details?.childSessionId === "string" &&
		typeof details.planPath === "string" &&
		typeof details.writtenAt === "number" &&
		isPlanDecision(details.decision) &&
		(details.workerSessionId === undefined || typeof details.workerSessionId === "string") &&
		(details.model === undefined || typeof details.model === "string") &&
		(details.batchId === undefined || typeof details.batchId === "string")
	);
}

/** One plan as written: the same file rewritten later is another plan with its own decision. */
export function planDecisionKey(path: string, writtenAt: number): string {
	return `${writtenAt}:${path}`;
}

export const TODO_REVIEW_FIX_CUSTOM_TYPE = "todo-review-fix";

export interface TodoReviewFixMessage extends WireCustomMessage<ReviewFixDetails> {
	customType: typeof TODO_REVIEW_FIX_CUSTOM_TYPE;
	details: ReviewFixDetails;
}

export function isTodoReviewFixMessage(message: unknown): message is TodoReviewFixMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { role?: unknown; customType?: unknown; details?: unknown };
	if (m.role !== "custom" || m.customType !== TODO_REVIEW_FIX_CUSTOM_TYPE) return false;
	const details = m.details as Partial<ReviewFixDetails> | undefined;
	return (
		typeof details?.itemId === "string" &&
		typeof details.itemTitle === "string" &&
		Array.isArray(details.comments)
	);
}

export const BACKGROUND_COMMAND_COMPLETION_CUSTOM_TYPE = "background-command-completion";

export interface BackgroundCommandCompletionMessage
	extends WireCustomMessage<BackgroundCommandCompletionDetails> {
	customType: typeof BACKGROUND_COMMAND_COMPLETION_CUSTOM_TYPE;
	display: true;
	details: BackgroundCommandCompletionDetails;
}

export function isBackgroundCommandCompletionMessage(
	message: unknown,
): message is BackgroundCommandCompletionMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as {
		role?: unknown;
		customType?: unknown;
		display?: unknown;
		details?: unknown;
	};
	if (
		m.role !== "custom" ||
		m.customType !== BACKGROUND_COMMAND_COMPLETION_CUSTOM_TYPE ||
		m.display !== true
	)
		return false;
	if (!m.details || typeof m.details !== "object") return false;
	const d = m.details as Partial<BackgroundCommandCompletionDetails>;
	if ([d.id, d.sessionId, d.name].some((field) => typeof field !== "string")) return false;
	if (d.status !== "completed" && d.status !== "error" && d.status !== "stopped") return false;
	if (
		typeof d.startedAt !== "number" ||
		!Number.isFinite(d.startedAt) ||
		typeof d.finishedAt !== "number" ||
		!Number.isFinite(d.finishedAt)
	)
		return false;
	if (
		d.exitCode !== undefined &&
		d.exitCode !== null &&
		(typeof d.exitCode !== "number" || !Number.isFinite(d.exitCode))
	)
		return false;
	if (d.errorMessage !== undefined && typeof d.errorMessage !== "string") return false;
	return !!d.output && typeof d.output.text === "string" && typeof d.output.truncated === "boolean";
}

function plainText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block: unknown) =>
			block &&
			typeof block === "object" &&
			"type" in block &&
			block.type === "text" &&
			"text" in block &&
			typeof block.text === "string"
				? block.text
				: "",
		)
		.join("");
}

export function opensChatRound(message: unknown): boolean {
	if (!message || typeof message !== "object") return false;
	const { role, content } = message as { role?: unknown; content?: unknown };
	if (role === "user") return !isControlMessage(plainText(content));
	if (isBackgroundCommandCompletionMessage(message) || isSubagentCompletionMessage(message))
		return completionDelivery(message.details) !== "run";
	if (isPlanDecisionMessage(message)) return message.details.decision === "here";
	if (isSubagentBatchMessage(message)) return message.details.kind === "parallel";
	return (
		isTodoReviewFixMessage(message) ||
		isContinueInWorkspaceRequestMessage(message) ||
		isChatHandoffMessage(message)
	);
}

const TYPED_CUSTOM_MESSAGES: ReadonlySet<string> = new Set([
	TOOL_RESPONSE_CUSTOM_TYPE,
	LEGACY_ASK_ANSWERS_CUSTOM_TYPE,
	SUBAGENT_COMPLETION_CUSTOM_TYPE,
	BACKGROUND_COMMAND_COMPLETION_CUSTOM_TYPE,
	TODO_REVIEW_FIX_CUSTOM_TYPE,
	CONTINUE_IN_WORKSPACE_REQUEST_CUSTOM_TYPE,
	CHAT_HANDOFF_CUSTOM_TYPE,
	SUBAGENT_QUESTION_CUSTOM_TYPE,
	SUBAGENT_USER_RUN_CUSTOM_TYPE,
	SUBAGENT_BATCH_CUSTOM_TYPE,
	PEER_TASK_CUSTOM_TYPE,
	PEER_REPORT_CUSTOM_TYPE,
	PLAN_DECISION_CUSTOM_TYPE,
]);

export function isExtensionNoticeMessage(message: unknown): message is WireCustomMessage {
	if (!message || typeof message !== "object") return false;
	const m = message as { [K in keyof WireCustomMessage]?: unknown };
	return (
		m.role === "custom" &&
		m.display === true &&
		typeof m.customType === "string" &&
		!TYPED_CUSTOM_MESSAGES.has(m.customType) &&
		(typeof m.content === "string" || Array.isArray(m.content))
	);
}

export function customMessageText(content: WireCustomMessage["content"]): string {
	if (typeof content === "string") return content;
	return content
		.filter((c): c is Extract<typeof c, { type: "text" }> => c.type === "text")
		.map((c) => c.text)
		.join("");
}

export type ClientErrorKind = "render" | "window" | "rejection";

export interface ClientErrorReport {
	kind: ClientErrorKind;
	type: string;
	stack?: string;
	boundary?: string;
	chunkIds?: Record<string, string>;
}

export interface Ack {
	ok: true;
}

export interface ReviewSendResult {
	sessionId: string;
	model: WireModel | null;
	thinkingLevel: ThinkingLevel;
	reused: boolean;
}

export interface WorkspaceWatchReadyResult {
	startupNudge: boolean;
}

export interface ModelDefault {
	model: WireModel | null;
	thinkingLevel: ThinkingLevel;
}

export interface ModelContextWindowLimits {
	readonly min: number;
	readonly max: number;
}

export const MODEL_CONTEXT_WINDOW_LIMITS = { min: 272_000, max: 1_000_000 } as const;
export const CUSTOM_MODEL_CONTEXT_WINDOW_LIMITS = { min: 1_024, max: 10_000_000 } as const;

export function isModelContextWindow(
	value: unknown,
	limits: ModelContextWindowLimits = MODEL_CONTEXT_WINDOW_LIMITS,
): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= limits.min &&
		value <= limits.max
	);
}

export type ModelContextTarget = "available" | Pick<WireModel, "provider" | "id">;

export interface ModelContextSetting
	extends Pick<WireModel, "provider" | "id" | "name" | "contextWindow"> {
	override: number | null;
}

/** Pi's `cacheWarming` setting: `off`, `streaming` (only while a run is active) or `idle` (also between runs). */
export const CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const;
export type CacheWarmingMode = (typeof CACHE_WARMING_MODES)[number];

/** ThinkRail's mode while pi's `settings.json` names none. */
export const DEFAULT_CACHE_WARMING_MODE: CacheWarmingMode = "streaming";

export function isCacheWarmingMode(value: unknown): value is CacheWarmingMode {
	return typeof value === "string" && (CACHE_WARMING_MODES as readonly string[]).includes(value);
}

/** The effective mode and whether pi's `settings.json` names it (`user`) or ThinkRail's default applies. */
export interface CacheWarmingSetting {
	mode: CacheWarmingMode;
	source: "user" | "default";
}

/** Provider ids the custom-endpoint form owns in pi's `models.json`; every other provider is left alone. */
export const CUSTOM_ENDPOINT_ID_PREFIX = "custom-";

export function isCustomEndpointId(id: string): boolean {
	return id.startsWith(CUSTOM_ENDPOINT_ID_PREFIX);
}

export type CustomEndpointApi = "openai-completions" | "openai-responses";

/** What the server reported about a model; `null` means it did not say, so pi's default applies. */
export interface CustomEndpointModel {
	id: string;
	contextWindow: number | null;
	maxTokens: number | null;
	reasoning: boolean | null;
	vision: boolean | null;
	/** Whether the server says the model takes tool calls; never saved, so a listed endpoint reports null. */
	tools: boolean | null;
	/** The chat template turns thinking on and off through `enable_thinking` (llama.cpp reports it). */
	chatTemplateThinking: boolean | null;
}

/** An OpenAI-compatible `custom-*` provider in pi's `models.json`. The key itself never crosses the wire. */
export interface CustomEndpoint {
	id: string;
	name: string;
	baseUrl: string;
	/** Absent on hosts before v133, which only manage Chat Completions. */
	api?: CustomEndpointApi;
	hasApiKey: boolean;
	models: CustomEndpointModel[];
}

export interface CustomEndpointProbeRequest {
	baseUrl: string;
	/** Omitted together with `endpointId` to reuse that endpoint's saved key for its unchanged address. */
	apiKey?: string;
	endpointId?: string;
}

export type CustomEndpointProbeFailure =
	| "invalid-url"
	| "unauthorized"
	| "timeout"
	| "unreachable"
	| "not-openai"
	| "no-models";

export type CustomEndpointProbe =
	| { ok: true; baseUrl: string; models: CustomEndpointModel[] }
	| { ok: false; reason: CustomEndpointProbeFailure; status?: number };

export interface CustomEndpointDraft {
	/** Present to replace an existing endpoint; absent to add a new one. */
	id?: string;
	name: string;
	baseUrl: string;
	/** Omitted to keep the saved API, or use Chat Completions for a new server. */
	api?: CustomEndpointApi;
	/** Omitted to keep the saved key; an empty string removes it. */
	apiKey?: string;
	models: CustomEndpointModel[];
}

export function modelContextWindowLimits(provider: string): ModelContextWindowLimits {
	return isCustomEndpointId(provider)
		? CUSTOM_MODEL_CONTEXT_WINDOW_LIMITS
		: MODEL_CONTEXT_WINDOW_LIMITS;
}

export function isSharedModelContextTarget(
	setting: Pick<ModelContextSetting, "provider" | "override">,
): boolean {
	return (
		!isCustomEndpointId(setting.provider) &&
		(setting.override === null || isModelContextWindow(setting.override))
	);
}

/**
 * The entry a rewrite or removal was rendered from: its scope and the `McpServerSummary.fingerprint` the
 * client rendered it with. The host refuses the write when the entry on disk no longer has it.
 */
export interface McpRenderedTarget {
	scope: McpServerScope;
	expectedFingerprint: string;
}

/**
 * Whose configuration a request edits: a workspace's (its `.pi/mcp.json` at project scope, the global
 * `mcp.json` at user scope), or with no workspace the global file alone.
 */
export type McpScopeTarget =
	| { workspaceId: string; scope: McpServerScope }
	| { workspaceId?: never; scope: "user" };

export interface WsMethodMap {
	"project.open": { params: { path: string }; result: Project };
	"project.list": { params: Record<string, never>; result: Project[] };
	"project.close": { params: { id: string }; result: Ack };
	"project.rename": { params: { id: string; name: string }; result: Project };
	"project.move": {
		params: { id: string; targetId: string; placement: "before" | "after" };
		result: Project;
	};
	"project.inspect": { params: { path: string }; result: ProjectPathStatus };
	"project.init": { params: { path: string }; result: Project };
	"project.create": {
		params: { parentPath: string; name: string; displayName?: string };
		result: Project;
	};
	"project.cloneDestination": {
		params: { parentPath: string; name: string };
		result: { path: string };
	};
	"project.clone": {
		params: { operationId: string; url: string; parentPath: string; name: string; depth?: number };
		result: Project | null;
	};
	"project.cancelClone": { params: { operationId: string }; result: Ack };
	"project.hasSpecs": { params: { projectId: string }; result: { hasSpecs: boolean } };
	"project.setTrust": {
		params: { id: string; trusted: boolean; resources?: boolean };
		result: Project;
	};
	"project.acknowledgeSkills": { params: { id: string; names: string[] }; result: Project };
	"project.setSkillEnabled": {
		params: { id: string; name: string; enabled: boolean };
		result: Project;
	};
	"project.aliasSkills": { params: { projectId: string }; result: string[] };
	"project.trustSummary": { params: { projectId: string }; result: ProjectTrustSummary };
	"project.setGroupEnabled": {
		params: { id: string; group: string; enabled: boolean };
		result: Project;
	};
	"project.skills": { params: { projectId: string }; result: SkillCatalogEntry[] };
	/** v151: `null` re-seeds the list from the project's `package.json` scripts (empty while untrusted). */
	"project.setCheckCommands": {
		params: { id: string; commands: string[] | null };
		result: Project;
	};
	/** v158: `null` re-seeds the list at the next isolated subagent's start. */
	"project.setIsolatedCopyPaths": {
		params: { id: string; paths: string[] | null };
		result: Project;
	};
	/** v158: `null` re-seeds the command from the lockfile (once trusted); `""` = none. */
	"project.setSetupCommand": {
		params: { id: string; command: string | null };
		result: Project;
	};
	"workspace.create": {
		params: { projectId: string; name?: string; baseRef?: string };
		result: Workspace;
	};
	"workspace.startCreate": {
		params: { projectId: string; name?: string; baseRef?: string; kickoff?: WorkspaceKickoff };
		result: WorkspaceCreation;
	};
	"workspace.listCreations": { params: Record<string, never>; result: WorkspaceCreation[] };
	"workspace.retryCreation": { params: { id: string }; result: WorkspaceCreation };
	"workspace.dismissCreation": {
		params: { id: string };
		result: { kickoff?: WorkspaceKickoff };
	};
	"workspace.rename": { params: { id: string; name: string }; result: Workspace };
	"workspace.listExisting": {
		params: { projectId: string };
		result: ExistingWorktreeCandidate[];
	};
	"workspace.openExisting": {
		params: { projectId: string; path: string };
		result: Workspace;
	};
	"workspace.resolvePath": { params: { path: string }; result: WorkspacePathMatch | null };
	"workspace.list": {
		params: { projectId: string; includeDiffStats?: boolean };
		result: Workspace[];
	};
	"workspace.openReview": {
		params: { workspaceId: string; allowCached?: boolean };
		result: OpenBranchReview | null;
	};
	"workspace.branchStatus": {
		params: { workspaceId: string; allowCached?: boolean; skipFetch?: boolean };
		result: BranchStatus;
	};
	"workspace.push": {
		params: { workspaceId: string; branch: string; confirmBase?: boolean };
		result: { dirtyFiles: number };
	};
	"workspace.deleteRemoteBranch": {
		params: { workspaceId: string; branch: string };
		result: Ack;
	};
	"workspace.remove": { params: { id: string }; result: Ack };
	"chat.create": {
		params: { model?: WireModel; thinkingLevel?: ThinkingLevel };
		result: ChatCreateResult;
	};
	"chat.delete": { params: { workspaceId: string }; result: Ack };
	"chat.inspect": { params: { workspaceId: string }; result: ChatInspection };
	"chat.continue": {
		params: { workspaceId: string; projectId: string };
		result: { operationId: string };
	};
	"chat.continuationStatus": { params: { operationId: string }; result: ChatContinuation };
	"workspace.diffStats": { params: { id: string }; result: DiffStats };
	"workspace.setSkillOverride": {
		params: { id: string; name: string; override: "on" | "off" | null };
		result: Workspace;
	};
	"workspace.setSubagentsOverride": {
		params: { id: string; override: SubagentOverride | null };
		result: Workspace;
	};
	"workspace.setSubagentMaxConcurrent": {
		params: { id: string; value: number | null };
		result: Workspace;
	};
	"workspace.setSubagentCeiling": {
		params: { id: string; patch: SubagentCeilingPatch };
		result: Workspace;
	};
	"workspace.setDiffBase": { params: { id: string; ref: string | null }; result: Workspace };
	"workspace.settle": {
		params: { id: string } & Partial<WorkspaceSettleObservations>;
		result: Workspace;
	};
	"workspace.unsettle": { params: { id: string }; result: Workspace };
	"workspace.removalCheck": { params: { ids: string[] }; result: WorkspaceRemovalCheck[] };
	"workspace.removeSettled": {
		params: { id: string; lastActiveAt?: number };
		result: SettledRemovalResult;
	};
	"workspace.markUnread": { params: { id: string }; result: { record: SessionStateRecord | null } };
	"workspace.markRead": { params: { id: string }; result: { records: SessionStateRecord[] } };
	"workspace.watchReady": {
		params: { workspaceId: string; prewarm?: boolean };
		result: WorkspaceWatchReadyResult;
	};
	"workspace.openIn": { params: { id: string; editor: string }; result: Ack };
	"workspace.reveal": { params: { id: string }; result: Ack };
	"editor.list": { params: Record<string, never>; result: EditorInfo[] };
	"git.listBranches": { params: { projectId: string }; result: BranchList };
	"git.prefetch": { params: { projectId: string; ref: string }; result: { ok: boolean } };
	"github.authStatus": { params: Record<string, never>; result: GithubAuthStatus };
	"github.refresh": { params: Record<string, never>; result: GithubAuthStatus };
	"pr.preview": {
		params: {
			workspaceId: string;
			sessionId?: string;
			title?: string;
			source?: PrBodySource;
			template?: string;
		};
		result: PrPreview;
	};
	"pr.generate": {
		params: { workspaceId: string; sessionId?: string; template?: string };
		result: { body: string | null };
	};
	"pr.ready": {
		params: { workspaceId: string; branch: string; number: number };
		result: Ack;
	};
	"pr.merge": {
		params: {
			workspaceId: string;
			branch: string;
			number: number;
			method: MergeMethod;
			deleteBranch: boolean;
		};
		result: MergePrResult;
	};
	"pr.reopen": {
		params: { workspaceId: string; branch: string; number: number };
		result: Ack;
	};
	"pr.list": {
		params: { projectId: string; filter: PullRequestFilter; query?: string; cursor?: string };
		result: PullRequestPage;
	};
	"pr.get": { params: { projectId: string; number: number }; result: PullRequestSummary | null };
	"pr.authors": {
		params: { projectId: string; cursor?: string };
		result: PullRequestAuthorPage;
	};
	"pr.sizes": {
		params: { projectId: string; numbers: number[] };
		result: PullRequestSizeEntry[];
	};
	"pr.open": {
		params: {
			workspaceId: string;
			sessionId?: string;
			branch?: string;
			title?: string;
			titleEdited?: boolean;
			body?: string;
			draft?: boolean;
			source?: "plan_page";
		};
		result: OpenPrResult;
	};
	"fs.readDir": { params: { workspaceId: string; path: string }; result: FileNode[] };
	"fs.readFile": {
		params: { workspaceId: string; path: string; maxBytes?: number };
		result: { content: string; meta: ResourceMeta };
	};
	"fs.copy": {
		params: {
			sourceWorkspaceId: string;
			sourcePath: string;
			destinationWorkspaceId: string;
			destinationDirectory: string;
		};
		result: { path: string };
	};
	"fs.delete": { params: { workspaceId: string; path: string }; result: Ack };
	"fs.rename": {
		params: { workspaceId: string; path: string; name: string };
		result: { path: string };
	};
	"fs.move": {
		params: {
			sourceWorkspaceId: string;
			sourcePath: string;
			destinationWorkspaceId: string;
			destinationDirectory: string;
		};
		result: { path: string };
	};
	"fs.reveal": { params: { workspaceId: string; path: string }; result: Ack };
	"fs.openExternally": { params: { workspaceId: string; path: string }; result: Ack };
	"artifacts.list": { params: { workspaceId: string }; result: WorkspaceArtifactsSnapshot };
	"artifacts.restore": { params: { workspaceId: string; path: string }; result: Ack };
	"artifacts.discard": { params: { workspaceId: string; path: string }; result: Ack };
	"spec.graph": { params: { workspaceId: string }; result: SpecGraphSnapshot };
	"todo.list": {
		params: { workspaceId: string; sessionId: string; opened?: "page" | "rail" };
		result: TodoPlan;
	};
	"todo.add": {
		params: {
			workspaceId: string;
			sessionId: string;
			title: string;
			note?: string;
			surface?: "chat" | "page" | "rail";
		};
		result: TodoItem;
	};
	"todo.update": {
		params: {
			workspaceId: string;
			sessionId: string;
			id: string;
			status?: TodoStatus;
			title?: string;
			note?: string;
		};
		result: TodoItem;
	};
	"todo.remove": { params: { workspaceId: string; sessionId: string; id: string }; result: Ack };
	"todo.review": { params: { workspaceId: string; sessionId: string; id: string }; result: Ack };
	"todo.requestFix": {
		params: { workspaceId: string; sessionId: string; id: string; feedback: string };
		result: Ack;
	};
	"todo.startReview": {
		params: { workspaceId: string; sessionId: string; id: string };
		result: { ok: true };
	};
	"todo.reviewAll": {
		params: { workspaceId: string; sessionId: string };
		result: { ok: true; total: number; alreadyRunning?: true };
	};
	"todo.generateSummary": {
		params: { workspaceId: string; sessionId: string };
		result: { summary: string | null };
	};
	"git.status": { params: { workspaceId: string; scope?: GitDiffScope }; result: GitStatus };
	"git.diffFile": {
		params: { workspaceId: string; path: string; scope?: GitDiffScope };
		result: {
			original: string;
			modified: string;
			originalOid: string | null;
			meta: { original: ResourceMeta; modified: ResourceMeta };
		};
	};
	"git.listCommits": { params: { workspaceId: string }; result: { commits: GitCommit[] } };
	"workspace.turns": { params: { workspaceId: string }; result: { turns: TurnChangeSet[] } };
	"change.revert": {
		params: {
			workspaceId: string;
			path: string;
			scope: GitDiffScope;
			target: RevertTarget;
			expect: { originalHash: string | null; modifiedHash: string | null };
		};
		result: { receipt: ChangeReceipt };
	};
	"change.undo": {
		params: { workspaceId: string; receiptId: string; expect: { modifiedHash: string | null } };
		result: { receipt: ChangeReceipt };
	};
	"terminal.reserve": {
		params: { workspaceId: string; tabKey: string; title: string };
		result: { tab: TerminalTabInfo };
	};
	"terminal.attach": {
		params: { workspaceId: string; tabKey: string; title?: string; cols?: number; rows?: number };
		result: { id: string; created: boolean; replay?: string };
	};
	"terminal.list": {
		params: { workspaceId: string };
		result: { tabs: TerminalTabInfo[] };
	};
	"terminal.write": { params: { id: string; data: string }; result: Ack };
	"terminal.resize": { params: { id: string; cols: number; rows: number }; result: Ack };
	"terminal.close": {
		params: { workspaceId: string; tabKey: string; force?: boolean };
		result: { closed: boolean; busy: boolean };
	};
	"terminal.resolvePaths": {
		params: { id: string; candidates: string[] };
		result: { targets: TerminalPathTarget[] };
	};
	"dialog.selectDirectory": { params: Record<string, never>; result: { path: string | null } };
	"skill.list": { params: { projectId: string; baseRef?: string }; result: SlashCommandInfo[] };
	"skills.state": { params: { workspaceId: string }; result: SkillCatalogEntry[] };
	"extension.list": { params: Record<string, never>; result: ExtensionCatalogEntry[] };
	"extension.query": { params: ExtensionQueryParams; result: unknown };
	"packages.list": { params: { workspaceId?: string; force?: boolean }; result: PiPackagesCatalog };
	"packages.install": {
		params: { source: string; scope: PiPackageScope; workspaceId?: string };
		result: PackageInstallResult;
	};
	"packages.remove": {
		params: { source: string; scope: PiPackageScope; workspaceId?: string };
		result: Ack;
	};
	"packages.update": {
		params: { packages: { source: string; scope: PiPackageScope }[]; workspaceId?: string };
		result: Ack;
	};
	"packages.checkUpdates": {
		params: { workspaceId?: string; force?: boolean };
		result: { source: string; scope: PiPackageScope }[];
	};
	"packages.setResourceEnabled": {
		params: {
			path: string;
			type: PiPackageResourceType;
			scope: PiPackageScope;
			enabled: boolean;
			workspaceId?: string;
		};
		result: Ack;
	};
	"packages.reveal": { params: { path: string; workspaceId?: string }; result: Ack };
	"extensions.remove": { params: { source: string }; result: Ack };
	"extensions.update": { params: { source: string }; result: Ack };
	"extensions.checkUpdates": { params: { force?: boolean }; result: { source: string }[] };
	"extensions.browse": { params: { force?: boolean }; result: ExtensionBrowseResult };
	"locales.list": { params: Record<string, never>; result: LocalLocalesSnapshot };
	"locales.reveal": { params: Record<string, never>; result: Ack };
	"themes.list": { params: Record<string, never>; result: UserThemesSnapshot };
	"themes.reveal": { params: Record<string, never>; result: Ack };
	"fonts.list": { params: Record<string, never>; result: UserFontsSnapshot };
	"attachments.copyLocal": {
		params: { workspaceId?: string; path: string };
		result: ChatAttachmentResult;
	};
	"fonts.installed": { params: Record<string, never>; result: InstalledFontsResult };
	"fonts.reveal": { params: Record<string, never>; result: Ack };
	"speech.install": { params: { model: SpeechModel }; result: Ack };
	"speech.cancelInstall": { params: Record<string, never>; result: Ack };
	"speech.remove": { params: Record<string, never>; result: Ack };
	"session.create": {
		params: { workspaceId: string; model?: WireModel; thinkingLevel?: ThinkingLevel };
		result: { sessionId: string; model: WireModel | null; thinkingLevel: ThinkingLevel };
	};
	"session.prompt": {
		params: { sessionId: string; text: string; images?: ImageContent[] };
		result: Ack;
	};
	"session.steer": {
		params: { sessionId: string; text: string; images?: ImageContent[] };
		result: Ack;
	};
	"session.followUp": {
		params: { sessionId: string; text: string; images?: ImageContent[] };
		result: Ack;
	};
	"session.clearQueue": {
		params: { sessionId: string; requireTextOnly?: boolean };
		result: SessionQueueContent;
	};
	"session.removeQueued": {
		params: { sessionId: string; kind: QueueLane; index: number };
		result: RemovedQueuedMessage;
	};
	"session.abort": {
		params: { sessionId: string; restoreQueue?: boolean };
		result: Ack & { restoredQueue?: SessionQueueContent };
	};
	"session.dispose": { params: { sessionId: string }; result: Ack };
	"session.delete": { params: { workspaceId: string; sessionId: string }; result: Ack };
	"session.rename": {
		params: { workspaceId: string; sessionId: string; title: string };
		result: Ack;
	};
	"session.setModel": { params: { sessionId: string; model: WireModel }; result: Ack };
	"session.disableServerFallback": { params: { sessionId: string }; result: WireModel };
	"session.setThinkingLevel": { params: { sessionId: string; level: ThinkingLevel }; result: Ack };
	"session.compact": { params: { sessionId: string; instructions?: string }; result: Ack };
	"session.getStats": { params: { sessionId: string }; result: SessionStats };
	"session.getContextBreakdown": { params: { sessionId: string }; result: ContextBreakdown };
	"session.getCommands": { params: { sessionId: string }; result: SlashCommandInfo[] };
	"session.reloadResources": { params: { sessionId: string }; result: Ack };
	"session.extUiReply": { params: { response: ExtUiResponse }; result: Ack };
	"session.respondToTool": {
		params: { sessionId: string; toolCallId: string; response: unknown };
		result: Ack;
	};
	"session.answerQuestion": {
		params: { sessionId: string; toolCallId: string; result: unknown };
		result: Ack;
	};
	"session.list": { params: { workspaceId: string }; result: SessionSummary[] };
	"session.stateList": { params: Record<string, never>; result: SessionStateRecord[] };
	"session.acknowledgeCompletion": {
		params: { sessionId: string; completionId: string };
		result: { acknowledged: boolean; record: SessionStateRecord };
	};
	"session.nudge": {
		params: { workspaceId: string; sessionId: string; text: string; images?: ImageContent[] };
		result: { disposition: "needs_input" | "queued" | "prompted" };
	};
	"session.activityList": { params: Record<string, never>; result: [] };
	"session.getMessages": {
		params: { sessionId: string; workspaceId: string };
		result: { summary: SessionSummary; messages: TranscriptMessage[] };
	};
	"session.resources": {
		params: { workspaceId: string; sessionId: string };
		result: SessionResources;
	};
	"session.resourceHistory": {
		params: {
			workspaceId: string;
			sessionId: string;
			kind: ResourceKind;
			before?: ResourceHistoryCursor;
			limit?: number;
		};
		result: ResourceHistoryPage;
	};
	"backgroundCommand.output": {
		params: { workspaceId: string; sessionId: string; commandId: string };
		result: BackgroundCommandOutputResult;
	};
	"backgroundCommand.stop": {
		params: { workspaceId: string; sessionId: string; commandId: string };
		result: Ack;
	};
	"subagent.stop": {
		params: { workspaceId: string; parentSessionId: string; childSessionId: string };
		result: Ack;
	};
	"subagent.stopAll": {
		params: { workspaceId: string; parentSessionId: string };
		result: Ack & { targeted: number };
	};
	"subagent.start": {
		params: { workspaceId: string; sessionId: string; agent: string; task: string };
		result: { childSessionId: string };
	};
	"subagent.respond": {
		params: {
			workspaceId: string;
			sessionId: string;
			questionId: string;
			/** A plain answer, `null` to decline, or the result the dock's card produced. */
			response: unknown;
			/** Replace an answer the subagent's parent already gave. */
			override?: true;
		};
		result: Ack;
	};
	"session.setPeerNotify": {
		params: { workspaceId: string; sessionId: string; notify: PeerNotify };
		result: { peerOf: PeerLink };
	};
	"subagent.decidePlan": {
		params: {
			workspaceId: string;
			sessionId: string;
			childSessionId: string;
			planPath: string;
			decision: PlanDecision;
			/** `worker` only: a `provider/id` for the worker; absent = its default. */
			model?: string;
		};
		result: PlanDecisionDetails;
	};
	/**
	 * v158: bring an isolated subagent's changes into the chat's workspace. `apply` (default) writes only
	 * a clean merge and otherwise answers `conflict` with the files; `markers` writes the merge with
	 * conflict markers; `undo` reverses an earlier apply.
	 */
	"subagent.applyChanges": {
		params: {
			workspaceId: string;
			parentSessionId: string;
			childSessionId: string;
			mode?: "apply" | "markers" | "undo";
		};
		result: SubagentIsolatedSummary;
	};
	/** v158: drop an isolated subagent's worktree and its changes. */
	"subagent.discardChanges": {
		params: { workspaceId: string; parentSessionId: string; childSessionId: string };
		result: Ack;
	};
	/**
	 * v159: run one task as 2–4 blind isolated candidates of one agent from one base. `task` or `plan` (a
	 * plan of this chat, read fresh and recorded as its `best-of` decision); one `candidates` entry per
	 * candidate, its `model` a `provider/id` (absent = the agent's default); `checks` are project check
	 * commands run in each candidate's worktree when it settles.
	 */
	"subagentBatch.startBestOf": {
		params: {
			workspaceId: string;
			sessionId: string;
			agent: string;
			task?: string;
			plan?: { childSessionId: string; planPath: string };
			candidates: { model?: string }[];
			checks: string[];
		};
		result: SubagentBatch;
	};
	"subagentBatch.get": {
		params: { workspaceId: string; sessionId: string; batchId: string };
		result: SubagentBatch;
	};
	"subagentBatch.list": {
		params: { workspaceId: string; sessionId: string };
		result: SubagentBatch[];
	};
	/** v159: run the batch's checks again, in one member's worktree or every settled one's. */
	"subagentBatch.runChecks": {
		params: { workspaceId: string; sessionId: string; batchId: string; label?: string };
		result: SubagentBatch;
	};
	/** v159: one reviewer per settled member writes notes on its change alone. */
	"subagentBatch.reviewNotes": {
		params: { workspaceId: string; sessionId: string; batchId: string };
		result: SubagentBatch;
	};
	"subagentBatch.reveal": {
		params: { workspaceId: string; sessionId: string; batchId: string };
		result: SubagentBatch;
	};
	/**
	 * v159: apply one member's changes (revealing the batch), then discard the rest; a conflict writes
	 * nothing and discards nothing (the member's `isolated.state` is `conflict`), `markers` writes it anyway.
	 * v160 parallel: `labels` (or `"all"`) applies those parts in order onto the workspace, stopping at the
	 * first conflict; a part with out-of-bounds files needs `confirmOutOfBounds`. Once nothing is left to
	 * apply, the integration checks run and the chat is woken to integrate the parts.
	 */
	"subagentBatch.apply": {
		params: {
			workspaceId: string;
			sessionId: string;
			batchId: string;
			label?: string;
			labels?: string[] | "all";
			mode?: "apply" | "markers";
			confirmOutOfBounds?: boolean;
		};
		result: SubagentBatch;
	};
	/**
	 * v160: evaluate a `delegate_parallel` breakdown as the tool would before approval — each part's agent,
	 * model, turns and owned files, the overlaps and the budget — with the user's `edits` applied.
	 */
	"subagentBatch.checkBreakdown": {
		params: {
			workspaceId: string;
			sessionId: string;
			args: DelegateParallelArgs;
			edits?: BreakdownEdit[];
		};
		result: ParallelBreakdown;
	};
	"subagentBatch.discard": {
		params: { workspaceId: string; sessionId: string; batchId: string };
		result: SubagentBatch;
	};
	"subagentBatch.stop": {
		params: { workspaceId: string; sessionId: string; batchId: string };
		result: SubagentBatch;
	};
	"subagent.setEnabled": {
		params: { name: string; enabled: boolean };
		result: Ack;
	};
	"subagent.list": {
		params: { workspaceId?: string };
		result: SubagentCatalogEntry[];
	};
	"subagent.definitions": {
		params: { workspaceId?: string };
		result: SubagentDefinitions;
	};
	"subagent.get": {
		/** A built-in by `name`, a file by `path`. */
		params: { workspaceId?: string; name?: string; path?: string };
		result: SubagentDefinitionFile;
	};
	"subagent.inspect": {
		/** `path`: the file the draft will replace, whose other keys a save keeps. */
		params: { workspaceId?: string; draft: SubagentDraft; path?: string };
		result: SubagentInspection;
	};
	"subagent.save": {
		params: {
			workspaceId?: string;
			scope: SubagentFileScope;
			draft: SubagentDraft;
			/** The file being edited; absent creates `<name>.md` and refuses an existing one. */
			path?: string;
			/** The version the editor read; a different file on disk fails with `AGENT_CHANGED_ON_DISK`. */
			expectedVersion?: string;
		};
		result: { path: string; version: string; problems: SubagentProblem[] };
	};
	"subagent.delete": {
		params: { workspaceId?: string; path: string; expectedVersion?: string };
		result: Ack;
	};
	"subagent.generate": {
		params: { workspaceId?: string; description: string };
		result: { draft?: SubagentDraft; problems: SubagentProblem[] };
	};
	"subagent.starters": {
		params: { workspaceId?: string };
		result: SubagentStarters;
	};
	"subagent.reveal": {
		/** A personal agent's file; absent = the personal agents folder. */
		params: { path?: string };
		result: Ack;
	};
	"subagent.getTranscript": {
		params: { workspaceId: string; parentSessionId: string; childSessionId: string };
		result: { messages: TranscriptMessage[]; status?: DelegationRunStatus };
	};
	"model.list": { params: Record<string, never>; result: WireModel[] };
	"model.clampThinking": {
		params: { provider: string; id: string; level: ThinkingLevel };
		result: { level: ThinkingLevel };
	};
	"model.refresh": { params: { force?: boolean }; result: RefreshedModels };
	"model.default": { params: Record<string, never>; result: ModelDefault };
	"model.contextSettings": { params: Record<string, never>; result: ModelContextSetting[] };
	"model.setContextWindow": {
		params: { target: ModelContextTarget; contextWindow: number | null };
		result: ModelContextSetting[];
	};
	"cacheWarming.get": { params: Record<string, never>; result: CacheWarmingSetting };
	"cacheWarming.set": { params: { mode: CacheWarmingMode }; result: CacheWarmingSetting };
	"customEndpoints.list": { params: Record<string, never>; result: CustomEndpoint[] };
	"customEndpoints.probe": { params: CustomEndpointProbeRequest; result: CustomEndpointProbe };
	"customEndpoints.save": { params: CustomEndpointDraft; result: CustomEndpoint[] };
	"customEndpoints.remove": { params: { id: string }; result: CustomEndpoint[] };
	"provider.status": { params: Record<string, never>; result: ProviderStatusReport };
	"provider.detect": { params: Record<string, never>; result: { accounts: DetectedAccount[] } };
	"provider.loginStart": {
		params: { providerId: string; type?: "oauth" | "api_key" };
		result: { loginId: string };
	};
	"provider.loginReply": { params: LoginReply; result: Ack };
	"provider.loginCancel": { params: { loginId: string }; result: Ack };
	"provider.logout": { params: { providerId: string }; result: Ack };
	"provider.disableWarning": { params: { warning: ProviderWarning }; result: Ack };
	"provider.jbcentralConnect": { params: Record<string, never>; result: JbcentralConnectResult };
	"provider.jbcentralDisconnect": { params: Record<string, never>; result: JbcentralActionResult };
	"provider.jbcentralStartProxy": { params: Record<string, never>; result: JbcentralActionResult };
	"provider.jbcentralLogin": { params: Record<string, never>; result: JbcentralLoginResult };
	"provider.jbcentralUpdate": { params: Record<string, never>; result: JbcentralActionResult };
	"provider.jbcentralQuota": { params: { force?: boolean }; result: JbcentralQuotaSnapshot };
	"host.update": { params: Record<string, never>; result: Ack };
	"settings.update": { params: { config: AppConfigUpdate }; result: AppConfig };
	"environment.get": { params: Record<string, never>; result: HostEnvironmentStatus };
	"environment.update": {
		params: { environment: HostEnvironment };
		result: HostEnvironmentUpdateResult;
	};
	"feedback.respond": { params: { action: SurveyInvitationResponse }; result: Ack };
	"feedback.survey": {
		params: { language?: string };
		result: { survey: AppSurvey | null };
	};
	"feedback.survey.submit": { params: SurveySubmitParams; result: Ack };
	"client.reportError": { params: ClientErrorReport; result: Ack };
	"history.search": {
		params: { query: string; scope: HistoryScope; limit?: number };
		result: HistorySearchResult;
	};
	"history.repeat": {
		params: AuthoringLocation & { text: string; sessionId?: string };
		/** `indexing`: the history index was still building, so `null` is not yet an answer. */
		result: { match: RepeatMatch | null; indexing?: boolean };
	};
	"repeatHint.report": { params: { action: RepeatHintAction; fingerprint?: string }; result: Ack };
	"authoring.targets": { params: { workspaceId?: string }; result: AuthoringTargets };
	"skill.create": {
		params: {
			workspaceId?: string;
			sessionId?: string;
			scope: AuthoringScope;
			name: string;
			content: string;
		};
		result: AuthoredFile;
	};
	"rule.append": {
		params: { workspaceId?: string; sessionId?: string; scope: AuthoringScope; text: string };
		result: AuthoredFile;
	};
	"search.query": {
		params: {
			query: string;
			kinds?: SearchKind[];
			context: SearchContext;
			limit?: number;
		};
		result: SearchQueryResult;
	};
	"search.preview": { params: SearchPreviewTarget; result: SearchPreviewResult };
	"search.text": {
		params: {
			seq: number;
			query: string;
			context: SearchContext;
			caseSensitive: boolean;
			wholeWord: boolean;
		};
		result: { seq: number; superseded?: true };
	};
	"review.get": { params: { workspaceId: string }; result: ReviewSnapshot };
	"review.commentAdd": {
		params: {
			workspaceId: string;
			kind: ReviewCommentKind;
			anchor: ReviewAnchor | null;
			body: string;
			scope?: GitDiffScope;
		};
		result: ReviewComment;
	};
	"review.commentUpdate": {
		params: { workspaceId: string; id: string; body?: string; status?: ReviewCommentStatus };
		result: ReviewComment;
	};
	"review.sendComment": {
		params: {
			workspaceId: string;
			id: string;
			sessionId?: string;
			model?: WireModel;
			thinkingLevel?: ThinkingLevel;
		};
		result: ReviewSendResult;
	};
	"review.sendBatch": {
		params: {
			workspaceId: string;
			commentIds?: string[];
			sessionId?: string;
			model?: WireModel;
			thinkingLevel?: ThinkingLevel;
		};
		result: { sessions: ReviewSendResult[] };
	};
	"review.commentDelete": { params: { workspaceId: string; id: string }; result: Ack };
	"review.commentOverride": {
		params: {
			workspaceId: string;
			commentId: string;
			action: ReviewOverrideAction;
			note?: string;
		};
		result: ReviewComment;
	};
	"review.fileDone": { params: { workspaceId: string; path: string }; result: Ack };
	"review.close": { params: { workspaceId: string }; result: Ack };
	"template.list": {
		params: TemplateReadLocation;
		result: { templates: TemplateInfo[] };
	};
	"template.get": {
		params: TemplateReadLocation & { name: string; scope?: TemplateScope };
		result: Template;
	};
	"template.save": {
		params: {
			workspaceId?: string;
			sessionId?: string;
			scope: TemplateScope;
			name: string;
			content: string;
			/** Refuse (`TEMPLATE_EXISTS`) instead of overwriting a template of that scope and name. */
			create?: boolean;
		};
		result: Template & { reload?: AuthoringReload };
	};
	"template.delete": {
		params: { workspaceId?: string; scope: TemplateScope; name: string };
		result: Ack;
	};
	"mcp.list": { params: { workspaceId?: string }; result: McpListResult };
	"mcp.add": {
		params: McpScopeTarget & { name: string; entry: McpServerEntryInput };
		result: McpListResult;
	};
	"mcp.update": {
		params: McpScopeTarget & McpRenderedTarget & { name: string; entry: McpServerEntryInput };
		result: McpListResult;
	};
	"mcp.remove": {
		params: McpScopeTarget & McpRenderedTarget & { name: string };
		result: McpListResult;
	};
	"mcp.setUserServer": {
		params: {
			name: string;
			expectedFingerprint: string;
			enabled?: boolean;
			exposure?: Exclude<McpExposure, "codemode">;
		};
		result: McpListResult;
	};
	"mcp.setProjectOverride": {
		params: {
			workspaceId: string;
			name: string;
			enabled?: boolean;
			exposure?: Exclude<McpExposure, "codemode">;
		};
		result: McpListResult;
	};
	"mcp.setSessionOverride": {
		params: { workspaceId: string; sessionId: string; name: string; enabled: boolean };
		result: Ack;
	};
	"mcp.approve": {
		params: { workspaceId: string; name: string; fingerprint: string };
		result: McpListResult;
	};
	"mcp.revokeToolGrant": {
		params: { workspaceId: string; name: string; tool: string };
		result: McpListResult;
	};
	"mcp.shareWithRepo": { params: { workspaceId: string; name: string }; result: McpListResult };
	"mcp.login": { params: { workspaceId?: string; name: string }; result: { loginId: string } };
	"mcp.logout": { params: { workspaceId?: string; name: string }; result: Ack };
	"mcp.testConnection": {
		params: { workspaceId?: string; name: string };
		result: { loginId: string };
	};
	"mcp.reconnect": {
		params: { workspaceId: string; sessionId: string; name: string };
		result: Ack;
	};
	"mcp.readOutput": {
		params: { workspaceId: string; sessionId: string; toolCallId: string };
		result: McpReadOutputResult;
	};
	"mcp.readLog": { params: { workspaceId?: string; name: string }; result: McpServerLog };
}

/** Payload of the `mcp.status` channel: one per-session snapshot per publish. */
export type McpStatusPayload = McpStatusSnapshot;

export type WsMethodName = SameUnion<
	keyof WsMethodMap,
	(typeof WS_METHODS)[keyof typeof WS_METHODS]
>;
export type WsParams<M extends WsMethodName> = WsMethodMap[M]["params"];
export type WsResult<M extends WsMethodName> = WsMethodMap[M]["result"];

export interface WsRequest<M extends WsMethodName = WsMethodName> {
	id: string;
	method: M;
	params: WsParams<M>;
	sessionId?: string;
}

export interface WsAck {
	ack: string[];
}

export interface WsResume {
	resume: string[];
}

export type WsClientMessage = WsRequest | WsAck | WsResume;

export const WS_MAX_FRAME_BYTES = 16 * 1024 * 1024;

export type WsErrorCode =
	| "UNKNOWN_COMMIT"
	| "PUSH_AUTH_FAILED"
	| "NOT_GIT"
	| "ALREADY_OPEN"
	| "PROJECT_BOOTSTRAPPING"
	| "PROJECT_CLONE_INVALID"
	| "PROJECT_CLONE_FAILED"
	| "PROJECT_CLONE_CLEANUP_FAILED"
	| "SUBAGENT_TRANSCRIPT_NOT_FOUND"
	| "SUBAGENT_REFUSED"
	| "SUBAGENT_NOT_READY"
	| "QUESTION_CLOSED"
	| "PEER_ORPHANED"
	| "AGENT_EXISTS"
	| "AGENT_CHANGED_ON_DISK"
	| "AGENT_INVALID"
	| "AGENT_PATH_UNSAFE"
	| "PLAN_DECIDED"
	| "PLAN_NOT_FOUND"
	| "ISOLATED_UNAVAILABLE"
	| "ISOLATED_TARGET_CHANGED"
	| "ISOLATED_GIT_TOO_OLD"
	| "ISOLATED_SETTLE_FAILED"
	| "BATCH_LIMIT"
	| "BATCH_NOT_FOUND"
	| "BATCH_OWNERSHIP_UNCHECKED"
	| "RESOURCE_UNAVAILABLE"
	| "STALE_VIEW"
	| "SCOPE_IMMUTABLE"
	| "RANGE_INVALID"
	| "RECEIPT_UNKNOWN"
	| "UNSUPPORTED_CHANGE"
	| "LOGIN_NOT_OWNER"
	| "MCP_CONFIG_INVALID"
	| "MCP_PATH_UNSAFE"
	| "MCP_HANDLED_ELSEWHERE"
	| "SURVEY_UNAVAILABLE"
	| "SURVEY_CHANGED"
	| "SURVEY_INVALID"
	| "SURVEY_NOT_SENT"
	| "PACKAGE_SOURCE_INVALID"
	| "PACKAGE_OFFLINE"
	| "PACKAGE_UNTRUSTED"
	| "PACKAGE_UNKNOWN"
	| "PACKAGE_INSTALL_FAILED"
	| "PACKAGE_NOT_FOUND"
	| "PACKAGE_REGISTRY_UNREACHABLE"
	| "PACKAGE_INSTALLED_UNLISTED"
	| "PACKAGE_REMOVE_FAILED"
	| "PACKAGE_UPDATE_FAILED"
	| "PACKAGE_SETTINGS_WRITE_FAILED"
	| "EXTENSION_SCOPE_UNSUPPORTED"
	| "EXTENSION_UI_UNSUPPORTED"
	| "EXTENSION_UNKNOWN"
	| "EXTENSIONS_FILE_INVALID"
	| "EXTENSION_CATALOG_OFFLINE"
	| "EXTENSION_CATALOG_UNREACHABLE"
	| "EXTENSION_CATALOG_INVALID"
	| "CACHE_WARMING_WRITE_FAILED"
	| "REQUEST_REPLAY_OVERFLOW"
	| "INSTALLED_FONTS_UNAVAILABLE"
	| "GIT_TIMEOUT"
	| "WORKTREE_ADD_FAILED"
	| "WORKTREE_CHECKOUT_FAILED"
	| "WORKTREE_CHECKOUT_STALLED"
	| "WORKSPACE_PATH_TAKEN"
	| "WORKSPACE_REMOVING"
	| "FILE_TOO_LARGE"
	| "COPY_TOO_LARGE"
	| "ENTRY_CHANGED"
	| "ENTRY_EXISTS"
	| "MOVE_ACROSS_DEVICES"
	| "ARTIFACT_UNKNOWN"
	| "CHATS_CONTAINER"
	| "CHAT_WORKSPACE"
	| "CHATS_STORE_UNAVAILABLE"
	| "NOT_A_CHAT"
	| "CHAT_HAS_SESSION"
	| "CHAT_DELETING"
	| "CHAT_DELETION_PENDING"
	| "CONTINUATION_UNKNOWN"
	| "CONTINUATION_IN_FLIGHT"
	| "TEXT_SEARCH_TIMEOUT"
	| "TEXT_SEARCH_FAILED"
	| "FRAME_TOO_LARGE"
	| "KEYBINDINGS_INVALID"
	| "PROJECTS_FOLDER_INVALID"
	| "WORKTREE_DIRECTORY_INVALID"
	| "PROJECT_NOT_REPOSITORY"
	| "TEMPLATE_EXISTS"
	| "SKILL_EXISTS"
	| "SERVER_FALLBACK_NOT_USED"
	| "SERVER_FALLBACK_STILL_ON"
	| "EXTENSION_DISABLED"
	| "UNKNOWN_EXTENSION_QUERY"
	| "SPEECH_MODEL_ALIAS_FAILED"
	| SpeechErrorCode;

export type WsErrorDetail = { reason: string; params?: Record<string, string | number> };

export interface WsErrorReasons {
	PROJECT_CLONE_INVALID:
		| "url-required"
		| "url-invalid"
		| "url-local-path"
		| "url-protocol"
		| "url-credentials"
		| "url-path-missing"
		| "url-file-remote"
		| "parent-required"
		| "parent-not-folder"
		| "name-required"
		| "name-invalid"
		| "destination-exists"
		| "depth-invalid"
		| "operation-invalid"
		| "operation-running";
	PROJECT_CLONE_FAILED: "parent-create-failed" | "destination-changed";
	NOT_GIT: "not-repository";
}

export type WsErrorDetailFor<C extends WsErrorCode> = C extends keyof WsErrorReasons
	? WsErrorDetail & { reason: WsErrorReasons[C] }
	: never;

export interface WsResponse {
	id: string;
	ok: boolean;
	result?: unknown;
	error?: string;
	errorCode?: WsErrorCode;
	errorDetail?: WsErrorDetail;
}

export interface WsPush {
	channel: WsChannel;
	data: unknown;
}

export type WsServerMessage = WsResponse | WsPush;
