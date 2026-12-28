import { describe, expect, test } from "bun:test";
import {
	type BackgroundCommandSummary,
	BEST_OF_CANDIDATES,
	type BreakdownResponse,
	DEFAULT_CONFIG,
	DEFAULT_PROJECTS_FOLDER,
	DELEGATE_PARALLEL_TOOL,
	type GitDiffScope,
	isPeerNotify,
	isProjectsFolder,
	isReviewOverrideAction,
	isSettledRemovalDays,
	isSettleIdleDays,
	isSubagentIsolatedMax,
	isSubagentMaxConcurrent,
	isSubagentName,
	isUnappliedIsolated,
	isWorktreeDirectory,
	normalizeIsolatedCopyPaths,
	PARALLEL_PARTS,
	type ParallelBreakdown,
	type PeerResourceSummary,
	PLAN_DECISIONS,
	type PlanDecisionDetails,
	RECENT_MODELS_LIMIT,
	type ReviewComment,
	type ReviewFixDetails,
	readSubagentPlan,
	readSubagentReviewLoop,
	SEARCH_KINDS,
	SETTLE_IDLE_DAYS,
	SUBAGENT_BATCH_LABELS,
	SUBAGENT_ISOLATED_MAX,
	SUBAGENT_MAX_CONCURRENT,
	type SubagentBatch,
	type SubagentCatalogEntry,
	type SubagentDefinitionEntry,
	type SubagentIsolatedSummary,
	type SubagentPreview,
	type SubagentQuestionSummary,
	type SubagentResourceSummary,
	WORKSPACE_VIEW_ROUTE,
} from "./domain";
import { type SessionState, SUBAGENT_QUESTION_INTERACTION_PREFIX } from "./piProtocol";
import {
	AGENT_REVIEW_SETTING_PROTOCOL_VERSION,
	ANALYTICS_CONSENT_PROTOCOL_VERSION,
	ARTIFACT_OUTPUTS_PROTOCOL_VERSION,
	ARTIFACT_ROLES_PROTOCOL_VERSION,
	ARTIFACTS_PROTOCOL_VERSION,
	ASK_DISCUSS_PROTOCOL_VERSION,
	BRANCH_STATUS_PROTOCOL_VERSION,
	BROWSER_VIEW_PROTOCOL_VERSION,
	CACHE_WARMING_MODES,
	CACHE_WARMING_SETTINGS_PROTOCOL_VERSION,
	CHANGE_MUTATIONS_PROTOCOL_VERSION,
	CHAT_ATTACHMENTS_PROTOCOL_VERSION,
	CHAT_RESOURCES_PROTOCOL_VERSION,
	CHATS_PROTOCOL_VERSION,
	CLIENT_ERROR_REPORT_PROTOCOL_VERSION,
	CONTEXT_BREAKDOWN_PROTOCOL_VERSION,
	CONTEXT_WINDOW_SETTINGS_PROTOCOL_VERSION,
	CONTINUATION_PROTOCOL_VERSION,
	CUSTOM_ENDPOINT_API_PROTOCOL_VERSION,
	CUSTOM_ENDPOINT_ID_PREFIX,
	CUSTOM_ENDPOINTS_PROTOCOL_VERSION,
	CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION,
	CUSTOM_MODEL_CONTEXT_WINDOW_LIMITS,
	completionDelivery,
	customMessageText,
	DEFAULT_CACHE_WARMING_MODE,
	DEFAULT_MODEL_PROTOCOL_VERSION,
	EXTENSION_BROWSE_PROTOCOL_VERSION,
	EXTENSION_CATALOG_PROTOCOL_VERSION,
	EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION,
	EXTENSION_QUERY_PROTOCOL_VERSION,
	EXTENSION_SETTINGS_PROTOCOL_VERSION,
	FEEDBACK_SURVEY_PROTOCOL_VERSION,
	FONTS_PROTOCOL_VERSION,
	FS_MUTATIONS_PROTOCOL_VERSION,
	FS_OPEN_EXTERNALLY_PROTOCOL_VERSION,
	FS_REVEAL_PROTOCOL_VERSION,
	GITHUB_STAR_PROTOCOL_VERSION,
	HOST_ENVIRONMENT_PROTOCOL_VERSION,
	HOST_UPDATE_RUN_PROTOCOL_VERSION,
	INSTALLED_EXTENSIONS_PROTOCOL_VERSION,
	isBackgroundCommandCompletionMessage,
	isCacheWarmingMode,
	isCustomEndpointId,
	isExtensionNoticeMessage,
	isModelContextWindow,
	isPeerReportMessage,
	isPeerTaskMessage,
	isPlanDecisionMessage,
	isSharedModelContextTarget,
	isSubagentBatchMessage,
	isSubagentUserRunMessage,
	isTodoReviewFixMessage,
	isToolResponsePending,
	JBCENTRAL_QUOTA_PROTOCOL_VERSION,
	KEYBINDINGS_PROTOCOL_VERSION,
	LOCALES_PROTOCOL_VERSION,
	MAX_TERMINAL_PATH_CANDIDATES,
	MAX_TERMINAL_PATH_LENGTH,
	MCP_PROTOCOL_VERSION,
	MCP_TOOL_GRANTS_PROTOCOL_VERSION,
	MCP_USER_SERVERS_PROTOCOL_VERSION,
	MODEL_CONTEXT_WINDOW_LIMITS,
	MODEL_PICKER_PROTOCOL_VERSION,
	modelContextWindowLimits,
	normalizeSessionTitle,
	ONBOARDING_PROTOCOL_VERSION,
	OTHER_AGENT_SKILLS_PROTOCOL_VERSION,
	opensChatRound,
	PEER_CHATS_PROTOCOL_VERSION,
	PEER_REPORT_CUSTOM_TYPE,
	PEER_TASK_CUSTOM_TYPE,
	PI_PACKAGES_PROTOCOL_VERSION,
	PLAN_DECISION_CUSTOM_TYPE,
	PLAN_DECISION_PROTOCOL_VERSION,
	PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION,
	PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION,
	PR_COMPARE_BODY_PROTOCOL_VERSION,
	PROJECT_ORDER_PROTOCOL_VERSION,
	PROJECT_RENAME_PROTOCOL_VERSION,
	PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION,
	PROJECT_TRUST_PROTOCOL_VERSION,
	PROJECTS_FOLDER_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	PROVIDER_WARNINGS_PROTOCOL_VERSION,
	PULL_REQUEST_REVIEW_PROTOCOL_VERSION,
	planDecisionKey,
	QUESTION_PANEL_PROTOCOL_VERSION,
	REF_RESOURCE_PREVIEW_PROTOCOL_VERSION,
	REPEAT_HINT_PROTOCOL_VERSION,
	RESOURCE_HISTORY_PROTOCOL_VERSION,
	RESOURCE_META_PROTOCOL_VERSION,
	RESOURCES_TOOL_PROTOCOL_VERSION,
	REVIEW_ACTIONS_PROTOCOL_VERSION,
	REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION,
	REVIEW_LOOP_PROTOCOL_VERSION,
	REVIEW_RICH_ANCHORS_PROTOCOL_VERSION,
	readToolResponseMessage,
	SEARCH_PROTOCOL_VERSION,
	SERVER_FALLBACK_PROTOCOL_VERSION,
	SESSION_RENAME_PROTOCOL_VERSION,
	SESSION_STATE_PROTOCOL_VERSION,
	SESSION_TITLE_MAX_LENGTH,
	SETTLED_REMOVAL_PROTOCOL_VERSION,
	SPEC_SECTIONS_PROTOCOL_VERSION,
	SPEECH_PROTOCOL_VERSION,
	SUBAGENT_BATCH_CUSTOM_TYPE,
	SUBAGENT_BATCH_PROTOCOL_VERSION,
	SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
	SUBAGENT_CATALOG_PROTOCOL_VERSION,
	SUBAGENT_CONCURRENCY_PROTOCOL_VERSION,
	SUBAGENT_EDITOR_PROTOCOL_VERSION,
	SUBAGENT_ISOLATED_PROTOCOL_VERSION,
	SUBAGENT_NESTING_PROTOCOL_VERSION,
	SUBAGENT_PARALLEL_PROTOCOL_VERSION,
	SUBAGENT_PRESETS_PROTOCOL_VERSION,
	SUBAGENT_QUESTION_CUSTOM_TYPE,
	SUBAGENT_QUESTIONS_PROTOCOL_VERSION,
	SUBAGENT_SETTINGS_PROTOCOL_VERSION,
	SUBAGENT_USER_RUN_CUSTOM_TYPE,
	SUBAGENT_USER_RUN_PROTOCOL_VERSION,
	SURVEY_TRANSLATIONS_PROTOCOL_VERSION,
	TERMINAL_FONT_SIZE_PROTOCOL_VERSION,
	TERMINAL_LINKS_PROTOCOL_VERSION,
	TEXT_SEARCH_PROTOCOL_VERSION,
	THEME_SYSTEM_PROTOCOL_VERSION,
	TODO_REVIEW_FIX_CUSTOM_TYPE,
	TOOL_RESPONSE_CUSTOM_TYPE,
	TOOL_RESPONSE_PROTOCOL_VERSION,
	TURN_CHANGES_PROTOCOL_VERSION,
	USER_THEMES_PROTOCOL_VERSION,
	WINDOWS_SHELL_SETTINGS_PROTOCOL_VERSION,
	WORKSPACE_CREATION_PROTOCOL_VERSION,
	WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION,
	WORKSPACE_READ_STATE_PROTOCOL_VERSION,
	WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION,
	WORKSPACE_SETTLE_PROTOCOL_VERSION,
	WORKTREE_DIRECTORY_PROTOCOL_VERSION,
	WS_CHANNELS,
	WS_METHODS,
	type WsErrorCode,
	type WsErrorDetailFor,
	type WsErrorReasons,
	type WsMethodMap,
	type WsResponse,
} from "./wsProtocol";

test("retired workspace activity keeps only its empty snapshot compatibility method", () => {
	expect(WS_METHODS.sessionActivityList).toBe("session.activityList");
	expect(Object.hasOwn(WS_CHANNELS, "sessionActivity")).toBe(false);
});

test("system theme settings advance the protocol", () => {
	expect(THEME_SYSTEM_PROTOCOL_VERSION).toBe(58);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(THEME_SYSTEM_PROTOCOL_VERSION);
});

test("subagent settings advance the protocol and name the workspace override mutation", () => {
	expect(SUBAGENT_SETTINGS_PROTOCOL_VERSION).toBe(57);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SUBAGENT_SETTINGS_PROTOCOL_VERSION);
	expect(WS_METHODS.workspaceSetSubagentsOverride).toBe("workspace.setSubagentsOverride");
});

test("JetBrains quota advances the protocol and names its read", () => {
	expect(JBCENTRAL_QUOTA_PROTOCOL_VERSION).toBe(59);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(JBCENTRAL_QUOTA_PROTOCOL_VERSION);
	expect(WS_METHODS.providerJbcentralQuota).toBe("provider.jbcentralQuota");
});

test("Windows shell settings advance the protocol", () => {
	expect(WINDOWS_SHELL_SETTINGS_PROTOCOL_VERSION).toBe(62);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(WINDOWS_SHELL_SETTINGS_PROTOCOL_VERSION);
});

test("project template previews advance the additive wire shape to v63", () => {
	expect(PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION).toBe(63);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION);
});

test("host update execution advances the additive lifecycle protocol", () => {
	expect(HOST_UPDATE_RUN_PROTOCOL_VERSION).toBe(70);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(HOST_UPDATE_RUN_PROTOCOL_VERSION);
	expect(WS_CHANNELS.hostUpdateAvailable).toBe("host.updateAvailable");
	expect(WS_METHODS.hostUpdate).toBe("host.update");
});

test("explicit analytics consent is available from protocol v65", () => {
	expect(ANALYTICS_CONSENT_PROTOCOL_VERSION).toBe(65);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ANALYTICS_CONSENT_PROTOCOL_VERSION);
});

test("session rename is versioned and bounded", () => {
	expect(SESSION_RENAME_PROTOCOL_VERSION).toBe(66);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SESSION_RENAME_PROTOCOL_VERSION);
	expect(SESSION_TITLE_MAX_LENGTH).toBe(80);
	expect(WS_METHODS.sessionRename).toBe("session.rename");
});

test("normalized session state advances the protocol and names one snapshot/push channel", () => {
	expect(SESSION_STATE_PROTOCOL_VERSION).toBe(73);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SESSION_STATE_PROTOCOL_VERSION);
	expect(WS_METHODS.sessionStateList).toBe("session.stateList");
	expect(WS_METHODS.sessionAcknowledgeCompletion).toBe("session.acknowledgeCompletion");
	expect(WS_METHODS.sessionNudge).toBe("session.nudge");
	expect(WS_CHANNELS.sessionState).toBe("session.state");
});

test("session titles normalize to one bounded non-blank line", () => {
	expect(normalizeSessionTitle("  Fix auth\r\nredirect  ")).toBe("Fix auth redirect");
	expect(normalizeSessionTitle(" \n ")).toBeNull();
	expect(normalizeSessionTitle(null)).toBeNull();
	expect(normalizeSessionTitle(42)).toBeNull();
	expect(normalizeSessionTitle("x".repeat(80))).toBe("x".repeat(80));
	expect(normalizeSessionTitle("x".repeat(81))).toBeNull();
});

test("the plan-review subagent reshapes the review wire and advances the protocol", () => {
	expect(PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION).toBe(67);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION);
	expect(WS_CHANNELS.reviewChanged).toBe("review.changed");
	expect(WS_CHANNELS.reviewFailed).toBe("review.failed");
});

test("the agent-review setting advances the protocol to v68", () => {
	expect(AGENT_REVIEW_SETTING_PROTOCOL_VERSION).toBe(68);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(AGENT_REVIEW_SETTING_PROTOCOL_VERSION);
});

test("auto plan-summary generation advances the protocol to v69", () => {
	expect(PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION).toBe(69);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION);
	expect(WS_METHODS.todoGenerateSummary).toBe("todo.generateSummary");
});

test("host-owned new-chat defaults are pinned to v72", () => {
	expect(DEFAULT_MODEL_PROTOCOL_VERSION).toBe(72);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(DEFAULT_MODEL_PROTOCOL_VERSION);
	expect(WS_METHODS.modelDefault).toBe("model.default");
	expect(WS_METHODS).not.toHaveProperty("modelSetDefault");
});

test("per-turn change sets, the turn diff scope and the turn.changed push are pinned to v80", () => {
	expect(TURN_CHANGES_PROTOCOL_VERSION).toBe(80);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(TURN_CHANGES_PROTOCOL_VERSION);
	expect(WS_METHODS.workspaceTurns).toBe("workspace.turns");
	expect(WS_CHANNELS.turnChanged).toBe("turn.changed");
});

test("the subagent concurrency limit is pinned to v79", () => {
	expect(SUBAGENT_CONCURRENCY_PROTOCOL_VERSION).toBe(79);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SUBAGENT_CONCURRENCY_PROTOCOL_VERSION);
	expect(WS_METHODS.workspaceSetSubagentMaxConcurrent).toBe("workspace.setSubagentMaxConcurrent");
	expect(DEFAULT_CONFIG.subagentMaxConcurrent).toBe(SUBAGENT_MAX_CONCURRENT.default);
	expect(SUBAGENT_MAX_CONCURRENT).toEqual({ min: 1, max: 16, default: 4 });
	expect(isSubagentMaxConcurrent(1)).toBe(true);
	expect(isSubagentMaxConcurrent(16)).toBe(true);
	expect(isSubagentMaxConcurrent(0)).toBe(false);
	expect(isSubagentMaxConcurrent(17)).toBe(false);
	expect(isSubagentMaxConcurrent(2.5)).toBe(false);
	expect(isSubagentMaxConcurrent("4")).toBe(false);
});

test("the settled workspace shelf is pinned to v78", () => {
	expect(WORKSPACE_SETTLE_PROTOCOL_VERSION).toBe(78);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(WORKSPACE_SETTLE_PROTOCOL_VERSION);
	expect(WS_METHODS.workspaceSettle).toBe("workspace.settle");
	expect(WS_METHODS.workspaceUnsettle).toBe("workspace.unsettle");
	expect(DEFAULT_CONFIG.settleIdleDays).toBe(SETTLE_IDLE_DAYS.default);
	expect(isSettleIdleDays(null)).toBe(true);
	expect(isSettleIdleDays(3)).toBe(true);
	expect(isSettleIdleDays(0)).toBe(false);
	expect(isSettleIdleDays(2.5)).toBe(false);
	expect(isSettleIdleDays("3")).toBe(false);
});

test("picker metadata and host-kept favorites/recents are pinned to v77", () => {
	expect(MODEL_PICKER_PROTOCOL_VERSION).toBe(77);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(MODEL_PICKER_PROTOCOL_VERSION);
	expect(DEFAULT_CONFIG.favoriteModels).toEqual([]);
	expect(DEFAULT_CONFIG.recentModels).toEqual([]);
	expect(RECENT_MODELS_LIMIT).toBe(5);
});

test("the extension catalog and its on/off setting are pinned to v82", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_CATALOG_PROTOCOL_VERSION);
	expect(EXTENSION_CATALOG_PROTOCOL_VERSION).toBe(82);
	expect(WS_METHODS.extensionList).toBe("extension.list");
	expect(DEFAULT_CONFIG.disabledExtensions).toEqual([]);
});

test("the project trust summary and pi-level resource consent are pinned to v81", () => {
	expect(PROJECT_TRUST_PROTOCOL_VERSION).toBe(81);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROJECT_TRUST_PROTOCOL_VERSION);
	expect(WS_METHODS.projectTrustSummary).toBe("project.trustSummary");
});

test("workspace read state is pinned to v86", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(WORKSPACE_READ_STATE_PROTOCOL_VERSION);
	expect(WORKSPACE_READ_STATE_PROTOCOL_VERSION).toBe(86);
	expect(WS_METHODS.workspaceMarkUnread).toBe("workspace.markUnread");
	expect(WS_METHODS.workspaceMarkRead).toBe("workspace.markRead");
});

test("local language files and the locale setting are pinned to v89", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(LOCALES_PROTOCOL_VERSION);
	expect(LOCALES_PROTOCOL_VERSION).toBe(89);
	expect(WS_METHODS.localesList).toBe("locales.list");
	expect(WS_METHODS.localesReveal).toBe("locales.reveal");
	expect(WS_CHANNELS.localesChanged).toBe("locales.changed");
});

test("tool responses replace the ask-only answer method at v93", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(TOOL_RESPONSE_PROTOCOL_VERSION);
	expect(TOOL_RESPONSE_PROTOCOL_VERSION).toBe(93);
	expect(WS_METHODS.sessionRespondToTool).toBe("session.respondToTool");
	expect(WS_METHODS.sessionAnswerQuestion).toBe("session.answerQuestion");
});

test("the cache-warming setting names its two methods at v111", () => {
	expect(CACHE_WARMING_SETTINGS_PROTOCOL_VERSION).toBe(111);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CACHE_WARMING_SETTINGS_PROTOCOL_VERSION);
	expect(WS_METHODS.cacheWarmingGet).toBe("cacheWarming.get");
	expect(WS_METHODS.cacheWarmingSet).toBe("cacheWarming.set");
	expect(CACHE_WARMING_MODES).toEqual(["off", "streaming", "idle"]);
	expect(isCacheWarmingMode("idle")).toBe(true);
	expect(isCacheWarmingMode("always")).toBe(false);
	expect(DEFAULT_CACHE_WARMING_MODE).toBe("streaming");
});

test("voice input is pinned to v107", () => {
	expect(SPEECH_PROTOCOL_VERSION).toBe(107);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SPEECH_PROTOCOL_VERSION);
	expect(WS_METHODS.speechInstall).toBe("speech.install");
	expect(WS_METHODS.speechCancelInstall).toBe("speech.cancelInstall");
	expect(WS_METHODS.speechRemove).toBe("speech.remove");
	expect(WS_CHANNELS.speechChanged).toBe("speech.changed");
});

test("user-selectable fonts are pinned to v102", () => {
	expect(FONTS_PROTOCOL_VERSION).toBe(102);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(FONTS_PROTOCOL_VERSION);
	expect(WS_METHODS.fontsList).toBe("fonts.list");
	expect(WS_METHODS.fontsInstalled).toBe("fonts.installed");
	expect(WS_METHODS.fontsReveal).toBe("fonts.reveal");
	expect(WS_CHANNELS.fontsChanged).toBe("fonts.changed");
});

test("Files tree copy and delete are pinned to v118", () => {
	expect(FS_MUTATIONS_PROTOCOL_VERSION).toBe(118);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(FS_MUTATIONS_PROTOCOL_VERSION);
	expect(WS_METHODS.fsCopy).toBe("fs.copy");
	expect(WS_METHODS.fsDelete).toBe("fs.delete");
});

test("terminal path links are pinned to v142", () => {
	expect(TERMINAL_LINKS_PROTOCOL_VERSION).toBe(142);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(142);
	expect(WS_METHODS.terminalResolvePaths).toBe("terminal.resolvePaths");
	expect(MAX_TERMINAL_PATH_CANDIDATES).toBe(64);
	expect(MAX_TERMINAL_PATH_LENGTH).toBe(4096);
});

test("chat file attachments are pinned to v129", () => {
	expect(CHAT_ATTACHMENTS_PROTOCOL_VERSION).toBe(129);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CHAT_ATTACHMENTS_PROTOCOL_VERSION);
	expect(WS_METHODS.attachmentsCopyLocal).toBe("attachments.copyLocal");
});

test("published artifact outputs are pinned to v128", () => {
	expect(ARTIFACT_OUTPUTS_PROTOCOL_VERSION).toBe(128);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ARTIFACT_OUTPUTS_PROTOCOL_VERSION);
});

test("artifact roles and round markers are pinned to v124", () => {
	expect(ARTIFACT_ROLES_PROTOCOL_VERSION).toBe(124);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ARTIFACT_ROLES_PROTOCOL_VERSION);
});

test("workspace artifacts, rename and move are pinned to v121", () => {
	expect(ARTIFACTS_PROTOCOL_VERSION).toBe(121);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ARTIFACTS_PROTOCOL_VERSION);
	expect(WS_METHODS.artifactsList).toBe("artifacts.list");
	expect(WS_METHODS.artifactsRestore).toBe("artifacts.restore");
	expect(WS_METHODS.artifactsDiscard).toBe("artifacts.discard");
	expect(WS_METHODS.fsRename).toBe("fs.rename");
	expect(WS_METHODS.fsMove).toBe("fs.move");
	expect(WS_CHANNELS.workspaceArtifactsChanged).toBe("workspace.artifactsChanged");
});

test("the browser view route is pinned to v122", () => {
	expect(BROWSER_VIEW_PROTOCOL_VERSION).toBe(122);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(BROWSER_VIEW_PROTOCOL_VERSION);
	expect(WORKSPACE_VIEW_ROUTE).toBe("/view/");
});

test("the compare hand-off carries an omitted body from v139", () => {
	expect(PR_COMPARE_BODY_PROTOCOL_VERSION).toBe(139);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PR_COMPARE_BODY_PROTOCOL_VERSION);
});

test("the terminal's own font size is pinned to v143", () => {
	expect(TERMINAL_FONT_SIZE_PROTOCOL_VERSION).toBe(143);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(143);
	expect(DEFAULT_CONFIG.terminalFontSize).toBeNull();
});

test("background workspace creation is pinned to v104", () => {
	expect(WORKSPACE_CREATION_PROTOCOL_VERSION).toBe(104);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(WORKSPACE_CREATION_PROTOCOL_VERSION);
	expect(WS_METHODS.workspaceStartCreate).toBe("workspace.startCreate");
	expect(WS_METHODS.workspaceListCreations).toBe("workspace.listCreations");
	expect(WS_METHODS.workspaceRetryCreation).toBe("workspace.retryCreation");
	expect(WS_METHODS.workspaceDismissCreation).toBe("workspace.dismissCreation");
	expect(WS_CHANNELS.workspaceCreationChanged).toBe("workspace.creationChanged");
	expect(WS_CHANNELS.workspaceCreationRemoved).toBe("workspace.creationRemoved");
});

test("user theme files are pinned to v92", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(USER_THEMES_PROTOCOL_VERSION);
	expect(USER_THEMES_PROTOCOL_VERSION).toBe(92);
	expect(WS_METHODS.themesList).toBe("themes.list");
	expect(WS_METHODS.themesReveal).toBe("themes.reveal");
	expect(WS_CHANNELS.themesChanged).toBe("themes.changed");
});

test("the stored host environment is pinned to v91", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(HOST_ENVIRONMENT_PROTOCOL_VERSION);
	expect(HOST_ENVIRONMENT_PROTOCOL_VERSION).toBe(91);
	expect(WS_METHODS.environmentGet).toBe("environment.get");
	expect(WS_METHODS.environmentUpdate).toBe("environment.update");
});

test("client error reports are pinned to v90", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CLIENT_ERROR_REPORT_PROTOCOL_VERSION);
	expect(CLIENT_ERROR_REPORT_PROTOCOL_VERSION).toBe(90);
	expect(WS_METHODS.clientReportError).toBe("client.reportError");
});

test("host search and its previews are pinned to v106", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SEARCH_PROTOCOL_VERSION);
	expect(SEARCH_PROTOCOL_VERSION).toBe(106);
	expect(WS_METHODS.searchQuery).toBe("search.query");
	expect(WS_METHODS.searchPreview).toBe("search.preview");
});

test("revealing a worktree entry in the OS file manager is pinned to v134", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(FS_REVEAL_PROTOCOL_VERSION);
	expect(FS_REVEAL_PROTOCOL_VERSION).toBe(134);
	expect(FS_REVEAL_PROTOCOL_VERSION).toBeGreaterThan(PULL_REQUEST_REVIEW_PROTOCOL_VERSION);
	expect(WS_METHODS.fsReveal).toBe("fs.reveal");
});

test("base-branch skill and template previews are pinned to v135", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(REF_RESOURCE_PREVIEW_PROTOCOL_VERSION);
	expect(REF_RESOURCE_PREVIEW_PROTOCOL_VERSION).toBe(135);
});

test("the projects folder and open_project are pinned to v136", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROJECTS_FOLDER_PROTOCOL_VERSION);
	expect(PROJECTS_FOLDER_PROTOCOL_VERSION).toBe(136);
	expect(DEFAULT_CONFIG.projectsFolder).toBe(DEFAULT_PROJECTS_FOLDER);
	expect(DEFAULT_CONFIG.projectsFolderNoticeShown).toBe(false);
	for (const rooted of [
		"~/thinkrail",
		"~",
		" ~/code ",
		"/srv/code",
		"C:\\code",
		"D:/code",
		"\\\\host\\share",
	]) {
		expect(isProjectsFolder(rooted)).toBe(true);
	}
	for (const relative of ["code", "./code", "../code", "~code", "C:code"]) {
		expect(isProjectsFolder(relative)).toBe(false);
	}
	expect(isProjectsFolder("  ")).toBe(false);
	expect(isProjectsFolder("~/a\0b")).toBe(false);
	expect(isProjectsFolder("x".repeat(4097))).toBe(false);
	expect(isProjectsFolder(42)).toBe(false);
});

test("the automatic review fix-rounds setting is pinned to v137", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(137);
	expect(REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION).toBe(137);
});

test("opening a worktree file in its default application is pinned to v140", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(FS_OPEN_EXTERNALLY_PROTOCOL_VERSION);
	expect(FS_OPEN_EXTERNALLY_PROTOCOL_VERSION).toBe(140);
	expect(WS_METHODS.fsOpenExternally).toBe("fs.openExternally");
});

test("settled workspace removal is pinned to v144", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(144);
	expect(SETTLED_REMOVAL_PROTOCOL_VERSION).toBe(144);
	expect(WS_METHODS.workspaceRemovalCheck).toBe("workspace.removalCheck");
	expect(WS_METHODS.workspaceRemoveSettled).toBe("workspace.removeSettled");
	expect(DEFAULT_CONFIG.settledRemovalDays).toBeNull();
	expect(isSettledRemovalDays(null)).toBe(true);
	for (const preset of [14, 30, 90, 365]) expect(isSettledRemovalDays(preset)).toBe(true);
	expect(isSettledRemovalDays(0)).toBe(false);
	expect(isSettledRemovalDays(366)).toBe(false);
	expect(isSettledRemovalDays(1.5)).toBe(false);
});

test("the repeat hint is pinned to v141", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(141);
	expect(REPEAT_HINT_PROTOCOL_VERSION).toBe(141);
	expect(WS_METHODS.historyRepeat).toBe("history.repeat");
	expect(WS_METHODS.skillCreate).toBe("skill.create");
	expect(WS_METHODS.ruleAppend).toBe("rule.append");
	expect(WS_METHODS.authoringTargets).toBe("authoring.targets");
	expect(WS_METHODS.repeatHintReport).toBe("repeatHint.report");
});

test("the worktree directory setting is pinned to v145", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(145);
	expect(WORKTREE_DIRECTORY_PROTOCOL_VERSION).toBe(145);
	expect(DEFAULT_CONFIG.worktreeDirectory).toBeUndefined();
	for (const absolute of [
		"/srv/worktrees",
		" /srv/worktrees ",
		"C:\\wt",
		"D:/wt",
		"\\\\host\\share",
	]) {
		expect(isWorktreeDirectory(absolute)).toBe(true);
	}
	for (const other of ["", "  ", "wt", "./wt", "../wt", "~/wt", "~", "C:wt", "/a\0b", 42]) {
		expect(isWorktreeDirectory(other)).toBe(false);
	}
	expect(isWorktreeDirectory(`/${"x".repeat(4096)}`)).toBe(false);
});

test("the community catalog is pinned to v132", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(132);
	expect(EXTENSION_BROWSE_PROTOCOL_VERSION).toBe(132);
	expect(WS_METHODS.extensionsBrowse).toBe("extensions.browse");
});

test("installed extensions are pinned to v131", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(INSTALLED_EXTENSIONS_PROTOCOL_VERSION);
	expect(INSTALLED_EXTENSIONS_PROTOCOL_VERSION).toBe(131);
	expect(WS_METHODS.extensionsRemove).toBe("extensions.remove");
	expect(WS_METHODS.extensionsUpdate).toBe("extensions.update");
	expect(WS_METHODS.extensionsCheckUpdates).toBe("extensions.checkUpdates");
	expect(WS_CHANNELS.extensionsChanged).toBe("extensions.changed");
});

test("spec sections in search are pinned to v113", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SPEC_SECTIONS_PROTOCOL_VERSION);
	expect(SPEC_SECTIONS_PROTOCOL_VERSION).toBe(113);
	expect(SEARCH_KINDS).toContain("section");
});

test("find in files is pinned to v112", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(TEXT_SEARCH_PROTOCOL_VERSION);
	expect(TEXT_SEARCH_PROTOCOL_VERSION).toBe(112);
	expect(WS_METHODS.searchText).toBe("search.text");
	expect(WS_CHANNELS.searchTextResults).toBe("search.textResults");
});

test("project order is pinned to v117", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROJECT_ORDER_PROTOCOL_VERSION);
	expect(PROJECT_ORDER_PROTOCOL_VERSION).toBe(117);
	expect(WS_METHODS.projectMove).toBe("project.move");
});

test("workspace path resolution is pinned to v119", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION);
	expect(WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION).toBe(119);
	expect(WS_METHODS.workspaceResolvePath).toBe("workspace.resolvePath");
});

test("the question panel height setting is pinned to v114", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(QUESTION_PANEL_PROTOCOL_VERSION);
	expect(QUESTION_PANEL_PROTOCOL_VERSION).toBe(114);
	expect(DEFAULT_CONFIG.questionPanelHeight).toBe(70);
});

test("extension editor text is pinned to v115", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION);
	expect(EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION).toBe(115);
});

test("pull request review methods are pinned to v133", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PULL_REQUEST_REVIEW_PROTOCOL_VERSION);
	expect(PULL_REQUEST_REVIEW_PROTOCOL_VERSION).toBe(133);
	expect(PULL_REQUEST_REVIEW_PROTOCOL_VERSION).toBeGreaterThan(EXTENSION_BROWSE_PROTOCOL_VERSION);
	expect(WS_METHODS.prList).toBe("pr.list");
	expect(WS_METHODS.prGet).toBe("pr.get");
	expect(WS_METHODS.prSizes).toBe("pr.sizes");
	expect(WS_METHODS.prAuthors).toBe("pr.authors");
});

test("turning off server-side fallback is pinned to v126", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SERVER_FALLBACK_PROTOCOL_VERSION);
	expect(SERVER_FALLBACK_PROTOCOL_VERSION).toBe(126);
	expect(WS_METHODS.sessionDisableServerFallback).toBe("session.disableServerFallback");
});

test("continue in workspace is pinned to v110", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CONTINUATION_PROTOCOL_VERSION);
	expect(CONTINUATION_PROTOCOL_VERSION).toBe(110);
	expect(WS_METHODS.chatContinue).toBe("chat.continue");
	expect(WS_METHODS.chatContinuationStatus).toBe("chat.continuationStatus");
	expect(WS_CHANNELS.chatContinuation).toBe("chat.continuation");
});

test("chats without a project are pinned to v109", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CHATS_PROTOCOL_VERSION);
	expect(CHATS_PROTOCOL_VERSION).toBe(109);
	expect(WS_METHODS.chatCreate).toBe("chat.create");
	expect(WS_METHODS.chatDelete).toBe("chat.delete");
	expect(WS_METHODS.chatInspect).toBe("chat.inspect");
});

test("project rename is pinned to v85", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROJECT_RENAME_PROTOCOL_VERSION);
	expect(PROJECT_RENAME_PROTOCOL_VERSION).toBe(85);
	expect(WS_METHODS.projectRename).toBe("project.rename");
});

test("branch status, review-free push, and PR description sources are pinned to v87", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(BRANCH_STATUS_PROTOCOL_VERSION);
	expect(BRANCH_STATUS_PROTOCOL_VERSION).toBe(87);
	expect(WS_METHODS.workspaceBranchStatus).toBe("workspace.branchStatus");
	expect(WS_METHODS.workspacePush).toBe("workspace.push");
	expect(WS_METHODS.prGenerate).toBe("pr.generate");
	expect(WS_METHODS.workspaceOpenReview).toBe("workspace.openReview");
});

test("review details and the GitHub review actions are pinned to v88", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(REVIEW_ACTIONS_PROTOCOL_VERSION);
	expect(REVIEW_ACTIONS_PROTOCOL_VERSION).toBe(88);
	expect(WS_METHODS.prReady).toBe("pr.ready");
	expect(WS_METHODS.prMerge).toBe("pr.merge");
	expect(WS_METHODS.prReopen).toBe("pr.reopen");
	expect(WS_METHODS.workspaceDeleteRemoteBranch).toBe("workspace.deleteRemoteBranch");
});

test("pi package management and the package switch are pinned to v100", () => {
	expect(PI_PACKAGES_PROTOCOL_VERSION).toBe(100);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PI_PACKAGES_PROTOCOL_VERSION);
	expect(WS_METHODS.packagesList).toBe("packages.list");
	expect(WS_METHODS.packagesInstall).toBe("packages.install");
	expect(WS_METHODS.packagesRemove).toBe("packages.remove");
	expect(WS_METHODS.packagesUpdate).toBe("packages.update");
	expect(WS_METHODS.packagesCheckUpdates).toBe("packages.checkUpdates");
	expect(WS_METHODS.packagesSetResourceEnabled).toBe("packages.setResourceEnabled");
	expect(WS_METHODS.packagesReveal).toBe("packages.reveal");
	expect(WS_CHANNELS.packagesChanged).toBe("packages.changed");
	expect(DEFAULT_CONFIG.disabledPackages).toEqual([]);
});

test("project create and the onboarding dismissal are pinned to v94", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ONBOARDING_PROTOCOL_VERSION);
	expect(ONBOARDING_PROTOCOL_VERSION).toBe(94);
	expect(WS_METHODS.projectCreate).toBe("project.create");
	expect(WS_METHODS.providerDetect).toBe("provider.detect");
	expect(DEFAULT_CONFIG.onboardingDismissed).toBe(false);
});

test("the GitHub star ask is pinned to v103", () => {
	expect(GITHUB_STAR_PROTOCOL_VERSION).toBe(103);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(GITHUB_STAR_PROTOCOL_VERSION);
	expect(WS_CHANNELS.feedbackGithubStar).toBe("feedback.githubStar");
});

test("the other agents' skills opt-in is pinned to v108", () => {
	expect(OTHER_AGENT_SKILLS_PROTOCOL_VERSION).toBe(108);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(OTHER_AGENT_SKILLS_PROTOCOL_VERSION);
	expect(DEFAULT_CONFIG.otherAgentSkills).toBe(false);
});

test("in-app surveys are pinned to v97", () => {
	expect(FEEDBACK_SURVEY_PROTOCOL_VERSION).toBe(97);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(FEEDBACK_SURVEY_PROTOCOL_VERSION);
	expect(WS_METHODS.feedbackSurvey).toBe("feedback.survey");
	expect(WS_METHODS.feedbackSurveySubmit).toBe("feedback.survey.submit");
});

test("repository cloning and cancellation are registered", () => {
	expect(WS_METHODS.projectClone).toBe("project.clone");
	expect(WS_METHODS.projectCancelClone).toBe("project.cancelClone");
	expect(WS_METHODS.projectCloneDestination).toBe("project.cloneDestination");
});

test("MCP server management, status and chat resources are pinned to v83", () => {
	expect(MCP_PROTOCOL_VERSION).toBe(83);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(MCP_PROTOCOL_VERSION);
	expect(WS_METHODS.mcpList).toBe("mcp.list");
	expect(WS_METHODS.mcpSetSessionOverride).toBe("mcp.setSessionOverride");
	expect(WS_METHODS.mcpLogin).toBe("mcp.login");
	expect(WS_METHODS.mcpReadOutput).toBe("mcp.readOutput");
	expect(WS_METHODS.mcpReadLog).toBe("mcp.readLog");
	expect(WS_CHANNELS.mcpStatus).toBe("mcp.status");
	expect(WS_METHODS).not.toHaveProperty("mcpStop");
});

test("always-allowed MCP tools and their revoke are pinned to v84", () => {
	expect(MCP_TOOL_GRANTS_PROTOCOL_VERSION).toBe(84);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(MCP_TOOL_GRANTS_PROTOCOL_VERSION);
	expect(WS_METHODS.mcpRevokeToolGrant).toBe("mcp.revokeToolGrant");
});

test("user-level MCP servers managed without a workspace are pinned to v125", () => {
	expect(MCP_USER_SERVERS_PROTOCOL_VERSION).toBe(125);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(MCP_USER_SERVERS_PROTOCOL_VERSION);
	expect(WS_METHODS.mcpSetUserServer).toBe("mcp.setUserServer");
});

test("rich review anchors advance the additive selector union to v74", () => {
	expect(REVIEW_RICH_ANCHORS_PROTOCOL_VERSION).toBe(74);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(REVIEW_RICH_ANCHORS_PROTOCOL_VERSION);
	expect(WS_METHODS.reviewCommentAdd).toBe("review.commentAdd");
});

test("change mutations name their two methods at v75", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(75);
	expect(CHANGE_MUTATIONS_PROTOCOL_VERSION).toBe(75);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CHANGE_MUTATIONS_PROTOCOL_VERSION);
	expect(WS_METHODS.changeRevert).toBe("change.revert");
	expect(WS_METHODS.changeUndo).toBe("change.undo");
});

test("model context settings name their two methods at v76", () => {
	expect(WS_METHODS.modelContextSettings).toBe("model.contextSettings");
	expect(WS_METHODS.modelSetContextWindow).toBe("model.setContextWindow");
	expect(CONTEXT_WINDOW_SETTINGS_PROTOCOL_VERSION).toBe(76);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CONTEXT_WINDOW_SETTINGS_PROTOCOL_VERSION);
});

test("custom server models take a targeted context window from v116, outside the GPT preset", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION);
	expect(CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION).toBe(116);
	const custom = `${CUSTOM_ENDPOINT_ID_PREFIX}gateway`;
	expect(modelContextWindowLimits(custom)).toBe(CUSTOM_MODEL_CONTEXT_WINDOW_LIMITS);
	expect(modelContextWindowLimits("openai")).toBe(MODEL_CONTEXT_WINDOW_LIMITS);
	expect(isModelContextWindow(8_192, modelContextWindowLimits(custom))).toBe(true);
	expect(isModelContextWindow(8_192)).toBe(false);
	for (const value of [1_023, 10_000_001, 4_096.5])
		expect(isModelContextWindow(value, CUSTOM_MODEL_CONTEXT_WINDOW_LIMITS)).toBe(false);
	expect(isSharedModelContextTarget({ provider: "openai", override: null })).toBe(true);
	expect(isSharedModelContextTarget({ provider: "openai", override: 1_050_000 })).toBe(false);
	expect(isSharedModelContextTarget({ provider: custom, override: null })).toBe(false);
	expect(isSharedModelContextTarget({ provider: custom, override: 300_000 })).toBe(false);
});

test("custom server API selection is gated independently from the original endpoint editor", () => {
	expect(CUSTOM_ENDPOINT_API_PROTOCOL_VERSION).toBe(138);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(138);
	expect(CUSTOM_ENDPOINT_API_PROTOCOL_VERSION).toBeGreaterThan(
		REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION,
	);
	expect(CUSTOM_ENDPOINT_API_PROTOCOL_VERSION).toBeGreaterThan(CUSTOM_ENDPOINTS_PROTOCOL_VERSION);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CUSTOM_ENDPOINT_API_PROTOCOL_VERSION);
});

test("resource metadata rides the two content reads from v75", () => {
	expect(RESOURCE_META_PROTOCOL_VERSION).toBe(75);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(RESOURCE_META_PROTOCOL_VERSION);
	expect(WS_METHODS.fsReadFile).toBe("fs.readFile");
	expect(WS_METHODS.gitDiffFile).toBe("git.diffFile");
});

describe("isTodoReviewFixMessage", () => {
	const details: ReviewFixDetails = {
		itemId: "t_1",
		itemTitle: "Fix login redirect",
		reviewId: "r_1",
		note: "See the two findings below.",
		comments: [{ id: "c_1", kind: "inline", body: "off-by-one", path: "src/a.ts", startLine: 4 }],
	};
	const message = {
		role: "custom",
		customType: TODO_REVIEW_FIX_CUSTOM_TYPE,
		content: "Address each review comment above.",
		display: true,
		details,
		timestamp: 0,
	};

	test("accepts a well-formed todo-review-fix message", () => {
		expect(isTodoReviewFixMessage(message)).toBe(true);
	});

	test("rejects other custom types, roles, and malformed details", () => {
		expect(isTodoReviewFixMessage({ ...message, customType: "subagent-completion" })).toBe(false);
		expect(isTodoReviewFixMessage({ ...message, role: "user" })).toBe(false);
		expect(isTodoReviewFixMessage({ ...message, details: { itemId: "t_1" } })).toBe(false);
		expect(isTodoReviewFixMessage({ ...message, details: undefined })).toBe(false);
		expect(isTodoReviewFixMessage(null)).toBe(false);
		expect(isTodoReviewFixMessage("nope")).toBe(false);
	});

	test("comments may be empty (a note-only fix request)", () => {
		expect(isTodoReviewFixMessage({ ...message, details: { ...details, comments: [] } })).toBe(
			true,
		);
	});
});

describe("customMessageText", () => {
	test("returns a string content verbatim", () => {
		expect(customMessageText("hello")).toBe("hello");
	});

	test("joins text blocks and drops non-text content", () => {
		expect(
			customMessageText([
				{ type: "text", text: "a" },
				{ type: "image", data: "x", mimeType: "image/png" },
				{ type: "text", text: "b" },
			]),
		).toBe("ab");
	});

	test("skips malformed blocks an extension can post", () => {
		const message: unknown = {
			role: "custom",
			customType: "someone-elses-extension",
			content: [{ type: "text", text: "ok" }, null, { type: "text" }, "loose"],
			display: true,
			timestamp: 1,
		};
		if (!isExtensionNoticeMessage(message)) throw new Error("not a notice");
		expect(customMessageText(message.content)).toBe("ok");
	});
});

test("command completion guards accept displayed terminal notices, not malformed or hidden details", () => {
	const details = {
		id: "command",
		sessionId: "parent",
		name: "build",
		status: "completed",
		startedAt: 1,
		finishedAt: 2,
		exitCode: 0,
		output: { text: "<script>plain output</script>", truncated: false },
	};
	const message = {
		role: "custom",
		customType: "background-command-completion",
		display: true,
		content: "Finished",
		details,
	};
	expect(isBackgroundCommandCompletionMessage(message)).toBe(true);
	for (const status of ["stopped", "error"]) {
		expect(
			isBackgroundCommandCompletionMessage({
				...message,
				details: { ...details, status, exitCode: null, errorMessage: "diagnostic" },
			}),
		).toBe(true);
	}
	for (const invalid of [
		{ ...message, display: false },
		{ ...message, customType: "unrelated" },
		{ ...message, details: { ...details, status: "running" } },
		{ ...message, details: { ...details, finishedAt: undefined } },
		{ ...message, details: { ...details, startedAt: Number.NaN } },
		{ ...message, details: { ...details, name: {} } },
		{ ...message, details: { ...details, exitCode: "0" } },
		{ ...message, details: { ...details, errorMessage: [] } },
		{ ...message, details: { ...details, output: { text: "log", truncated: "false" } } },
		{ ...message, details: { ...details, output: { text: [] } } },
		null,
	])
		expect(isBackgroundCommandCompletionMessage(invalid)).toBe(false);
});

test("chat resources introduce scoped reads and cancellation, never browser command execution", () => {
	expect(CHAT_RESOURCES_PROTOCOL_VERSION).toBe(71);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CHAT_RESOURCES_PROTOCOL_VERSION);
	expect(WS_CHANNELS.sessionResourcesChanged).toBe("session.resourcesChanged");
	expect(WS_METHODS.sessionResources).toBe("session.resources");
	expect(WS_METHODS.backgroundCommandOutput).toBe("backgroundCommand.output");
	expect(WS_METHODS.backgroundCommandStop).toBe("backgroundCommand.stop");
	expect(WS_METHODS.subagentStop).toBe("subagent.stop");
	expect(WS_METHODS.subagentStopAll).toBe("subagent.stopAll");
	expect(Object.values(WS_METHODS)).not.toContain("backgroundCommand.start");
});

test("resource history pages a chat's finished records from v96", () => {
	expect(RESOURCE_HISTORY_PROTOCOL_VERSION).toBe(96);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(RESOURCE_HISTORY_PROTOCOL_VERSION);
	expect(WS_METHODS.sessionResourceHistory).toBe("session.resourceHistory");
});

describe("completionDelivery", () => {
	test("reads the delivery marker and treats a missing or unknown value as absent", () => {
		expect(completionDelivery({ delivery: "wake" })).toBe("wake");
		expect(completionDelivery({ delivery: "run" })).toBe("run");
		expect(completionDelivery({ delivery: "appended" })).toBe("appended");
		expect(completionDelivery({})).toBeUndefined();
		expect(completionDelivery({ delivery: "later" })).toBeUndefined();
	});
});

describe("tool response guards", () => {
	test("isToolResponsePending recognises the pending marker only", () => {
		expect(isToolResponsePending({ kind: "ack" })).toBe(true);
		expect(isToolResponsePending({ kind: "other" })).toBe(false);
		expect(isToolResponsePending({ answers: [], cancelled: true })).toBe(false);
		expect(isToolResponsePending(undefined)).toBe(false);
		expect(isToolResponsePending("ack")).toBe(false);
	});

	test("readToolResponseMessage reads the tool-response custom message", () => {
		const message = {
			role: "custom",
			customType: TOOL_RESPONSE_CUSTOM_TYPE,
			details: { toolCallId: "tc", response: { picked: "A" } },
		};
		expect(readToolResponseMessage(message)).toEqual({
			toolCallId: "tc",
			response: { picked: "A" },
		});
		expect(readToolResponseMessage({ ...message, customType: "other" })).toBeNull();
		expect(readToolResponseMessage({ ...message, details: { toolCallId: "tc" } })).toBeNull();
		expect(readToolResponseMessage({ ...message, details: { response: {} } })).toBeNull();
		expect(readToolResponseMessage({ ...message, role: "user" })).toBeNull();
		expect(readToolResponseMessage(null)).toBeNull();
	});

	test("readToolResponseMessage still reads the legacy ask-user-answers shape", () => {
		const result = { answers: [], cancelled: true };
		expect(
			readToolResponseMessage({
				role: "custom",
				customType: "ask-user-answers",
				details: { toolCallId: "tc", result },
			}),
		).toEqual({ toolCallId: "tc", response: result });
		expect(
			readToolResponseMessage({
				role: "custom",
				customType: "ask-user-answers",
				details: { toolCallId: "tc" },
			}),
		).toBeNull();
	});
});

test("survey translations and separate Other text are pinned to v98", () => {
	expect(SURVEY_TRANSLATIONS_PROTOCOL_VERSION).toBe(98);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SURVEY_TRANSLATIONS_PROTOCOL_VERSION);
});

test("provider warnings are pinned to v99", () => {
	expect(PROVIDER_WARNINGS_PROTOCOL_VERSION).toBe(99);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROVIDER_WARNINGS_PROTOCOL_VERSION);
	expect(WS_METHODS.providerDisableWarning).toBe("provider.disableWarning");
});

test("custom endpoints are pinned to v101 and own only custom-* providers", () => {
	expect(CUSTOM_ENDPOINTS_PROTOCOL_VERSION).toBe(101);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CUSTOM_ENDPOINTS_PROTOCOL_VERSION);
	expect(WS_METHODS.customEndpointsProbe).toBe("customEndpoints.probe");
	expect(isCustomEndpointId(`${CUSTOM_ENDPOINT_ID_PREFIX}gateway`)).toBe(true);
	expect(isCustomEndpointId("ollama")).toBe(false);
});

test("keybinding overrides are pinned to v123 and default to none", () => {
	expect(KEYBINDINGS_PROTOCOL_VERSION).toBe(123);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(KEYBINDINGS_PROTOCOL_VERSION);
	expect(DEFAULT_CONFIG.keybindings).toEqual({});
});

test("extension settings are pinned to v105", () => {
	expect(EXTENSION_SETTINGS_PROTOCOL_VERSION).toBe(105);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_SETTINGS_PROTOCOL_VERSION);
	expect(DEFAULT_CONFIG.extensionSettings).toEqual({});
});

test("extension queries are pinned to v130 with their two refusal codes", () => {
	expect(EXTENSION_QUERY_PROTOCOL_VERSION).toBe(130);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_QUERY_PROTOCOL_VERSION);
	expect(WS_METHODS.extensionQuery).toBe("extension.query");
	const refusals: WsErrorCode[] = ["EXTENSION_DISABLED", "UNKNOWN_EXTENSION_QUERY"];
	expect(refusals).toHaveLength(2);
});

test("ask_user_question discuss answers are pinned to v105, after background workspace creation", () => {
	expect(ASK_DISCUSS_PROTOCOL_VERSION).toBe(105);
	expect(ASK_DISCUSS_PROTOCOL_VERSION).toBeGreaterThan(WORKSPACE_CREATION_PROTOCOL_VERSION);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ASK_DISCUSS_PROTOCOL_VERSION);
});

test("subagent catalog and per-name preference start at protocol 127", () => {
	expect(WS_METHODS.subagentList).toBe("subagent.list");
	expect(WS_METHODS.subagentSetEnabled).toBe("subagent.setEnabled");
	expect(SUBAGENT_CATALOG_PROTOCOL_VERSION).toBe(127);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SUBAGENT_CATALOG_PROTOCOL_VERSION);
	expect(DEFAULT_CONFIG.disabledSubagents).toEqual([]);
});

test("a host error detail is an optional reason keyed by an existing code, not a new code", () => {
	const reasonsNameWireCodes: keyof WsErrorReasons extends WsErrorCode ? true : false = true;
	const detail: WsErrorDetailFor<"NOT_GIT"> = {
		reason: "not-repository",
		params: { path: "/repo" },
	};
	const reply: WsResponse = {
		id: "r1",
		ok: false,
		error: "Not a git repository: /repo",
		errorCode: "NOT_GIT",
		errorDetail: detail,
	};
	expect(reasonsNameWireCodes).toBe(true);
	expect(reply.errorDetail).toEqual({ reason: "not-repository", params: { path: "/repo" } });
});

test("the context breakdown is pinned to v146", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(146);
	expect(CONTEXT_BREAKDOWN_PROTOCOL_VERSION).toBe(146);
	expect(WS_METHODS.sessionGetContextBreakdown).toBe("session.getContextBreakdown");
});

test("the Resources layout tool is pinned to v147", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(147);
	expect(RESOURCES_TOOL_PROTOCOL_VERSION).toBe(147);
});

test("settling past attention and coordinated read/unread overrides are pinned to v148", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(148);
	expect(WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION).toBe(148);
});

test("subagent capabilities and the workspace ceiling are pinned to v149", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(149);
	expect(SUBAGENT_CAPABILITIES_PROTOCOL_VERSION).toBe(149);
	expect(WS_METHODS.workspaceSetSubagentCeiling).toBe("workspace.setSubagentCeiling");
});

test("subagent nesting fields on Chat Resources summaries are pinned to v150", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(150);
	expect(SUBAGENT_NESTING_PROTOCOL_VERSION).toBe(150);
	const nested: SubagentResourceSummary = {
		childSessionId: "grandchild",
		parentSessionId: "chat",
		task: "Dig.",
		status: "running",
		createdAt: "2026-12-18T00:00:00.000Z",
		spawnedBy: "child",
		depth: 2,
	};
	const command: BackgroundCommandSummary = {
		id: "cmd",
		sessionId: "chat",
		ownerSessionId: "child",
		name: "dev",
		command: "bun dev",
		status: "running",
		startedAt: 1,
	};
	expect(nested.parentSessionId).toBe("chat");
	expect(command.sessionId).toBe("chat");
});

test("subagent presets are pinned to v151: verify, model tiers, check commands and catalog policy", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(151);
	expect(SUBAGENT_PRESETS_PROTOCOL_VERSION).toBe(151);
	expect(WS_METHODS.projectSetCheckCommands).toBe("project.setCheckCommands");
	const advisor: SubagentCatalogEntry = {
		name: "advisor",
		description: "Second opinion.",
		source: "builtin",
		relation: "fork",
		access: "read-only",
		modelTier: "strongest",
		modelVendor: "other",
		maxPerRequest: 3,
	};
	const reviewer: SubagentCatalogEntry = {
		...advisor,
		name: "reviewer",
		relation: "worker",
		relations: ["worker"],
		access: "verify",
	};
	const planner: SubagentCatalogEntry = { ...advisor, name: "planner", relation: "auto" };
	expect([advisor, reviewer, planner].map((entry) => entry.relation)).toEqual([
		"fork",
		"worker",
		"auto",
	]);
	const params: WsMethodMap["project.setCheckCommands"]["params"] = { id: "p", commands: null };
	expect(params.commands).toBeNull();
});

test("a user-started subagent is pinned to v152: start method, launch message and the by-you fields", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(152);
	expect(SUBAGENT_USER_RUN_PROTOCOL_VERSION).toBe(152);
	expect(WS_METHODS.subagentStart).toBe("subagent.start");
	const params: WsMethodMap["subagent.start"]["params"] = {
		workspaceId: "w",
		sessionId: "s",
		agent: "reviewer",
		task: "Review the diff",
	};
	const result: WsMethodMap["subagent.start"]["result"] = { childSessionId: "c" };
	expect([params.agent, result.childSessionId]).toEqual(["reviewer", "c"]);
	const codes: WsErrorCode[] = ["SUBAGENT_REFUSED", "SUBAGENT_NOT_READY"];
	expect(codes).toHaveLength(2);
	const launch = {
		role: "custom",
		customType: SUBAGENT_USER_RUN_CUSTOM_TYPE,
		content: "The user started reviewer.",
		display: true,
		details: { childSessionId: "c", roleName: "reviewer", task: "Review the diff" },
		timestamp: 1,
	};
	expect(isSubagentUserRunMessage(launch)).toBe(true);
	expect(isSubagentUserRunMessage({ ...launch, details: { childSessionId: "c" } })).toBe(false);
	expect(opensChatRound(launch)).toBe(false);
	const summary: SubagentResourceSummary = {
		childSessionId: "c",
		parentSessionId: "s",
		task: "Review the diff",
		status: "running",
		createdAt: "2026-12-18T00:00:00.000Z",
		startedBy: "user",
	};
	const userOnly: SubagentCatalogEntry = {
		name: "auditor",
		description: "Only the user starts it.",
		source: "personal",
		modelInvocable: false,
	};
	expect([summary.startedBy, userOnly.modelInvocable]).toEqual(["user", false]);
});

test("plan decisions are pinned to v153: the decide method, the decision message and the plan in a completion", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(153);
	expect(PLAN_DECISION_PROTOCOL_VERSION).toBe(153);
	expect(WS_METHODS.subagentDecidePlan).toBe("subagent.decidePlan");
	const params: WsMethodMap["subagent.decidePlan"]["params"] = {
		workspaceId: "w",
		sessionId: "s",
		childSessionId: "planner",
		planPath: "/repo/.thinkrail/context/plans/planner.md",
		decision: "worker",
		model: "anthropic/claude-sonnet-4-5",
	};
	const details: PlanDecisionDetails = {
		childSessionId: "planner",
		planPath: params.planPath,
		writtenAt: 1,
		decision: "worker",
		workerSessionId: "worker",
	};
	const codes: WsErrorCode[] = ["PLAN_DECIDED", "PLAN_NOT_FOUND"];
	expect(codes).toHaveLength(2);
	const message = {
		role: "custom",
		customType: PLAN_DECISION_CUSTOM_TYPE,
		content: "Handed to a worker.",
		display: true,
		details,
		timestamp: 2,
	};
	expect(isPlanDecisionMessage(message)).toBe(true);
	expect(isPlanDecisionMessage({ ...message, details: { ...details, decision: "later" } })).toBe(
		false,
	);
	expect(opensChatRound(message)).toBe(false);
	expect(opensChatRound({ ...message, details: { ...details, decision: "here" } })).toBe(true);
	expect(readSubagentPlan({ plan: { path: params.planPath, writtenAt: 1 } })).toEqual({
		path: params.planPath,
		writtenAt: 1,
	});
	expect(readSubagentPlan({ plan: { path: params.planPath } })).toBeUndefined();
	expect(readSubagentPlan({})).toBeUndefined();
	expect(planDecisionKey("/p.md", 1)).not.toBe(planDecisionKey("/p.md", 2));
	const worker: SubagentCatalogEntry = {
		name: "worker",
		description: "Implements.",
		source: "builtin",
		maxTurns: 80,
		maxMinutes: 30,
	};
	expect([worker.maxTurns, worker.maxMinutes]).toEqual([80, 30]);
});

test("review loops are pinned to v154: the override method, loop findings and the loop in a completion", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(154);
	expect(REVIEW_LOOP_PROTOCOL_VERSION).toBe(154);
	expect(WS_METHODS.reviewCommentOverride).toBe("review.commentOverride");
	const params: WsMethodMap["review.commentOverride"]["params"] = {
		workspaceId: "w",
		commentId: "rc_1",
		action: "dismiss",
		note: "Intended behaviour.",
	};
	expect(isReviewOverrideAction(params.action)).toBe(true);
	expect(isReviewOverrideAction("escalate")).toBe(false);
	const finding: ReviewComment = {
		id: "rc_1",
		reviewId: "rev_1",
		kind: "review",
		anchor: null,
		body: "Blocking: the guard is inverted.",
		status: "sent",
		anchorState: "anchored",
		author: "agent",
		loop: { id: "loop", round: 2, childSessionId: "reviewer" },
		triage: { action: "escalate", reason: "Which behaviour is intended?", by: "agent", at: 1 },
		createdAt: 1,
	};
	expect(finding.loop?.round).toBe(2);
	const override: ReviewFixDetails = { itemId: "", itemTitle: "", comments: [], override: "fix" };
	expect(override.override).toBe("fix");
	expect(
		readSubagentReviewLoop({
			reviewLoop: { id: "loop", round: 2, rounds: 3, costs: [0.2, "x", 0.1] },
		}),
	).toEqual({ id: "loop", round: 2, rounds: 3, costs: [0.2, 0.1] });
	expect(
		readSubagentReviewLoop({ reviewLoop: { id: "loop", round: 0, rounds: 3 } }),
	).toBeUndefined();
	expect(readSubagentReviewLoop({})).toBeUndefined();
});

test("subagent questions are pinned to v155: the needs-input arm, the respond method and the run's questions", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(155);
	expect(SUBAGENT_QUESTIONS_PROTOCOL_VERSION).toBe(155);
	expect(WS_METHODS.subagentRespond).toBe("subagent.respond");
	expect(SUBAGENT_QUESTION_CUSTOM_TYPE).toBe("subagent-question");
	const params: WsMethodMap["subagent.respond"]["params"] = {
		workspaceId: "w",
		sessionId: "s",
		questionId: "q_1",
		response: "Postgres",
		override: true,
	};
	const ack: WsMethodMap["subagent.respond"]["result"] = { ok: true };
	expect([params.override, ack.ok]).toEqual([true, true]);
	const code: WsErrorCode = "QUESTION_CLOSED";
	expect(code).toBe("QUESTION_CLOSED");
	const state: SessionState = {
		execution: "idle",
		runId: null,
		needsInput: {
			interactionId: `${SUBAGENT_QUESTION_INTERACTION_PREFIX}q_1`,
			kind: "subagent-question",
			childSessionId: "c",
			questionId: "q_1",
			path: ["worker", "scout"],
			question: "Which database?",
			options: ["Postgres", "SQLite"],
			toolName: "ask_user_question",
			args: { questions: [] },
		},
		completion: null,
		completionUnread: false,
		queuedCount: 0,
		backgroundWork: true,
	};
	expect(state.needsInput?.interactionId.startsWith("subq:")).toBe(true);
	const question: SubagentQuestionSummary = {
		questionId: "q_1",
		question: "Which database?",
		options: ["Postgres", "SQLite"],
		path: ["worker", "scout"],
		route: "user",
		state: "answered",
		answeredBy: "user",
		answer: "Postgres",
		overridden: true,
		askedAt: 1,
		answeredAt: 2,
	};
	const summary: SubagentResourceSummary = {
		childSessionId: "c",
		parentSessionId: "s",
		task: "Pick a database",
		status: "running",
		createdAt: "2026-12-18T00:00:00.000Z",
		questions: [question],
	};
	expect(summary.questions?.[0]?.path.join(" › ")).toBe("worker › scout");
});

test("peer chats are pinned to v156: the link, the notify method, the task and report messages and the Peers rows", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(156);
	expect(PEER_CHATS_PROTOCOL_VERSION).toBe(156);
	expect(WS_METHODS.sessionSetPeerNotify).toBe("session.setPeerNotify");
	const params: WsMethodMap["session.setPeerNotify"]["params"] = {
		workspaceId: "w",
		sessionId: "peer",
		notify: "stuck",
	};
	const result: WsMethodMap["session.setPeerNotify"]["result"] = {
		peerOf: { spawnerSessionId: "s", roleName: "worker", notify: "stuck", access: "edit" },
	};
	expect([params.notify, result.peerOf.notify]).toEqual(["stuck", "stuck"]);
	expect(["auto", "stuck", "off"].every(isPeerNotify)).toBe(true);
	expect(isPeerNotify("wake")).toBe(false);
	const code: WsErrorCode = "PEER_ORPHANED";
	expect(code).toBe("PEER_ORPHANED");
	expect(
		isPeerTaskMessage({
			role: "custom",
			customType: PEER_TASK_CUSTOM_TYPE,
			details: { spawnerSessionId: "s", roleName: "worker", task: "Fix it" },
		}),
	).toBe(true);
	expect(
		isPeerReportMessage({
			role: "custom",
			customType: PEER_REPORT_CUSTOM_TYPE,
			details: { peerSessionId: "p", roleName: "worker", title: "Fix", outcome: "needs-user" },
		}),
	).toBe(true);
	expect(
		isPeerReportMessage({
			role: "custom",
			customType: PEER_REPORT_CUSTOM_TYPE,
			details: { peerSessionId: "p", roleName: "worker", title: "Fix", outcome: "done" },
		}),
	).toBe(false);
	const row: PeerResourceSummary = {
		sessionId: "p",
		roleName: "worker",
		title: "Fix",
		state: "needs-you",
		notify: "auto",
		lastReport: { outcome: "completed", text: "Done", at: 1 },
	};
	expect(row.lastReport?.outcome).toBe("completed");
});

test("the agent editor is pinned to v157: its methods, errors, entries and preview", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(157);
	expect(SUBAGENT_EDITOR_PROTOCOL_VERSION).toBe(157);
	expect([
		WS_METHODS.subagentList,
		WS_METHODS.subagentDefinitions,
		WS_METHODS.subagentGet,
		WS_METHODS.subagentInspect,
		WS_METHODS.subagentSave,
		WS_METHODS.subagentDelete,
		WS_METHODS.subagentGenerate,
		WS_METHODS.subagentStarters,
		WS_METHODS.subagentReveal,
	]).toEqual([
		"subagent.list",
		"subagent.definitions",
		"subagent.get",
		"subagent.inspect",
		"subagent.save",
		"subagent.delete",
		"subagent.generate",
		"subagent.starters",
		"subagent.reveal",
	]);
	const codes: WsErrorCode[] = [
		"AGENT_EXISTS",
		"AGENT_CHANGED_ON_DISK",
		"AGENT_INVALID",
		"AGENT_PATH_UNSAFE",
	];
	expect(codes).toHaveLength(4);
	const save: WsMethodMap["subagent.save"]["params"] = {
		workspaceId: "w",
		scope: "project",
		draft: { name: "debugger", description: "d", systemPrompt: "p", access: "edit" },
		path: "/w/.pi/agents/debugger.md",
		expectedVersion: "abc",
	};
	expect(save.draft.access).toBe("edit");
	const entry: SubagentDefinitionEntry = {
		name: "scout",
		description: "d",
		source: "project",
		path: "/w/.pi/agents/scout.md",
		status: "shadowed",
		shadowedBy: "builtin",
		problems: [],
	};
	const legacy: SubagentCatalogEntry = entry;
	expect(legacy.name).toBe("scout");
	const preview: SubagentPreview = {
		relation: "worker",
		access: "read-only",
		ask: "none",
		spawnDepth: 0,
		spawnAgents: "all",
		backgroundCommands: false,
		lowered: [{ field: "access", from: "edit", to: "read-only" }],
		model: { kind: "tier", tier: "fast", model: { provider: "anthropic", id: "claude-haiku-4-5" } },
		peers: true,
	};
	expect(preview.lowered[0]?.field).toBe("access");
	expect(["debugger", "a", "test-runner-2"].every(isSubagentName)).toBe(true);
	expect(["", "-x", "Upper", "a.md", "x".repeat(65)].some(isSubagentName)).toBe(false);
});

test("isolated access is pinned to v158: its methods, errors, scope, summary and settings", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(158);
	expect(SUBAGENT_ISOLATED_PROTOCOL_VERSION).toBe(158);
	expect([
		WS_METHODS.subagentApplyChanges,
		WS_METHODS.subagentDiscardChanges,
		WS_METHODS.projectSetIsolatedCopyPaths,
		WS_METHODS.projectSetSetupCommand,
	]).toEqual([
		"subagent.applyChanges",
		"subagent.discardChanges",
		"project.setIsolatedCopyPaths",
		"project.setSetupCommand",
	]);
	const codes: WsErrorCode[] = [
		"ISOLATED_UNAVAILABLE",
		"ISOLATED_TARGET_CHANGED",
		"ISOLATED_GIT_TOO_OLD",
		"ISOLATED_SETTLE_FAILED",
	];
	expect(codes).toHaveLength(4);
	const apply: WsMethodMap["subagent.applyChanges"]["params"] = {
		workspaceId: "w",
		parentSessionId: "s",
		childSessionId: "c",
		mode: "markers",
	};
	expect(apply.mode).toBe("markers");
	const scope: GitDiffScope = {
		kind: "isolated",
		childSessionId: "c",
		baseTree: "a",
		headTree: "b",
	};
	expect(scope.kind).toBe("isolated");
	const summary: SubagentIsolatedSummary = {
		state: "conflict",
		baseTree: "a",
		headTree: "b",
		files: 5,
		added: 120,
		removed: 30,
		conflicts: ["src/a.ts", "logo.png"],
		unmarkable: ["logo.png"],
	};
	expect(isUnappliedIsolated(summary)).toBe(true);
	expect(isUnappliedIsolated({ state: "applied", appliedBy: "agent" })).toBe(false);
	expect(isUnappliedIsolated(undefined)).toBe(false);
	expect(PLAN_DECISIONS).toContain("isolated");
	expect(DEFAULT_CONFIG.subagentIsolatedMax).toBe(SUBAGENT_ISOLATED_MAX.default);
	expect(DEFAULT_CONFIG.subagentIsolatedAgentApply).toBe(false);
	expect([0, 33].some(isSubagentIsolatedMax)).toBe(false);
	expect(normalizeIsolatedCopyPaths([" node_modules/ ", ".env", ".env", ""])).toEqual([
		"node_modules",
		".env",
	]);
	for (const bad of [["../x"], ["/abs"], ["a\nb"], "x"])
		expect(normalizeIsolatedCopyPaths(bad)).toBeNull();
});

test("best-of batches are pinned to v159: methods, channel, errors, plan decision and the result message", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(159);
	expect(SUBAGENT_BATCH_PROTOCOL_VERSION).toBe(159);
	expect([
		WS_METHODS.subagentBatchStartBestOf,
		WS_METHODS.subagentBatchGet,
		WS_METHODS.subagentBatchList,
		WS_METHODS.subagentBatchRunChecks,
		WS_METHODS.subagentBatchReviewNotes,
		WS_METHODS.subagentBatchReveal,
		WS_METHODS.subagentBatchApply,
		WS_METHODS.subagentBatchDiscard,
		WS_METHODS.subagentBatchStop,
	]).toEqual([
		"subagentBatch.startBestOf",
		"subagentBatch.get",
		"subagentBatch.list",
		"subagentBatch.runChecks",
		"subagentBatch.reviewNotes",
		"subagentBatch.reveal",
		"subagentBatch.apply",
		"subagentBatch.discard",
		"subagentBatch.stop",
	]);
	expect(WS_CHANNELS.subagentBatchChanged).toBe("subagentBatch.changed");
	const codes: WsErrorCode[] = ["BATCH_LIMIT", "BATCH_NOT_FOUND"];
	expect(codes).toHaveLength(2);
	expect(PLAN_DECISIONS).toContain("best-of");
	expect(SUBAGENT_BATCH_LABELS).toEqual(["A", "B", "C", "D"]);
	expect(BEST_OF_CANDIDATES).toEqual({ min: 2, max: 4 });
	const batch: SubagentBatch = {
		id: "b1",
		kind: "best-of",
		workspaceId: "w",
		sessionId: "s",
		task: "t",
		agent: "worker",
		state: "settled",
		blind: true,
		checks: ["bun test"],
		members: [
			{
				label: "A",
				roleName: "worker",
				status: "completed",
				checks: [{ command: "bun test", state: "passed", durationMs: 10 }],
			},
		],
		createdAt: 1,
	};
	expect(batch.members[0]?.model).toBeUndefined();
	const summary: SubagentResourceSummary = {
		childSessionId: "c",
		parentSessionId: "s",
		task: "t",
		status: "running",
		createdAt: "2026-01-01T00:00:00.000Z",
		batch: { id: "b1", kind: "best-of", label: "A" },
	};
	expect(summary.batch?.label).toBe("A");
	const scope: GitDiffScope = {
		kind: "isolated",
		childSessionId: "c",
		baseTree: "a",
		headTree: "b",
		candidate: { label: "B", against: "A" },
	};
	expect(scope.kind).toBe("isolated");
	const result = {
		role: "custom",
		customType: SUBAGENT_BATCH_CUSTOM_TYPE,
		content: "Applied B.",
		display: true,
		details: {
			batchId: "b1",
			kind: "best-of",
			task: "t",
			winner: "B",
			members: [
				{ label: "B", roleName: "worker", status: "completed", checksPassed: 1, checksRun: 1 },
			],
		},
		timestamp: 3,
	};
	expect(isSubagentBatchMessage(result)).toBe(true);
	expect(isSubagentBatchMessage({ ...result, details: { ...result.details, members: [{}] } })).toBe(
		false,
	);
	expect(opensChatRound(result)).toBe(false);
});

test("parallel batches are pinned to v160: the tool, the breakdown, ordered apply and the waking result", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(160);
	expect(SUBAGENT_PARALLEL_PROTOCOL_VERSION).toBe(160);
	expect(DELEGATE_PARALLEL_TOOL).toBe("delegate_parallel");
	expect(PARALLEL_PARTS).toEqual({ min: 2, max: 4 });
	expect(WS_METHODS.subagentBatchCheckBreakdown).toBe("subagentBatch.checkBreakdown");
	const breakdown: ParallelBreakdown = {
		goal: "g",
		contract: "c",
		parts: [{ label: "A", title: "API", agent: "worker", task: "t", owns: ["src/**"], files: 3 }],
		overlaps: [{ labels: ["A", "B"], files: ["src/a.ts"], count: 1 }],
		budget: { turns: 160, used: 0, limit: 100, max: 400 },
	};
	const response: BreakdownResponse = {
		decision: "approve",
		parts: [{ label: "A", owns: ["src/api/**"] }],
		raiseTo: 160,
	};
	expect(response.parts?.[0]?.label).toBe(breakdown.parts[0]?.label);
	const apply: WsMethodMap["subagentBatch.apply"]["params"] = {
		workspaceId: "w",
		sessionId: "s",
		batchId: "p1",
		labels: "all",
		confirmOutOfBounds: true,
	};
	expect(apply.labels).toBe("all");
	const unchecked: WsErrorCode = "BATCH_OWNERSHIP_UNCHECKED";
	expect(unchecked).toBe("BATCH_OWNERSHIP_UNCHECKED");
	const batch: SubagentBatch = {
		id: "p1",
		kind: "parallel",
		workspaceId: "w",
		sessionId: "s",
		task: "g",
		agent: "worker",
		state: "settled",
		blind: false,
		checks: [],
		order: ["A", "B"],
		contract: "c",
		toolCallId: "call-1",
		members: [
			{
				label: "A",
				roleName: "worker",
				status: "completed",
				checks: [],
				title: "API",
				owns: ["src/api/**"],
				outOfBounds: ["src/shared.ts"],
			},
		],
		createdAt: 1,
	};
	expect(batch.members[0]?.outOfBounds).toEqual(["src/shared.ts"]);
	const result = {
		role: "custom",
		customType: SUBAGENT_BATCH_CUSTOM_TYPE,
		content: "Applied A, B.",
		display: true,
		details: {
			batchId: "p1",
			kind: "parallel",
			task: "g",
			applied: ["A"],
			appliedBy: "user",
			integration: [{ command: "bun test", state: "passed" }],
			members: [
				{ label: "A", roleName: "worker", status: "completed", checksPassed: 0, checksRun: 0 },
			],
		},
		timestamp: 3,
	};
	expect(isSubagentBatchMessage(result)).toBe(true);
	expect(
		isSubagentBatchMessage({ ...result, details: { ...result.details, applied: undefined } }),
	).toBe(false);
	expect(opensChatRound(result)).toBe(true);
});
