import { describe, expect, test } from "bun:test";
import {
	DEFAULT_CONFIG,
	DEFAULT_PROJECTS_FOLDER,
	isProjectsFolder,
	isSettleIdleDays,
	isSubagentMaxConcurrent,
	RECENT_MODELS_LIMIT,
	type ReviewFixDetails,
	SEARCH_KINDS,
	SETTLE_IDLE_DAYS,
	SUBAGENT_MAX_CONCURRENT,
	WORKSPACE_VIEW_ROUTE,
} from "./domain";
import {
	isIssueImplementationRecovery,
	isIssueImplementationRecoveryInput,
	isIssueRepositoryJoinInput,
} from "./issues";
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
	EXTENSION_CIDR_SETTINGS_PROTOCOL_VERSION,
	EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION,
	EXTENSION_QUERY_PROTOCOL_VERSION,
	EXTENSION_SETTINGS_PROTOCOL_VERSION,
	FEEDBACK_SURVEY_PROTOCOL_VERSION,
	FONTS_PROTOCOL_VERSION,
	FS_MUTATIONS_PROTOCOL_VERSION,
	FS_REVEAL_PROTOCOL_VERSION,
	GITHUB_STAR_PROTOCOL_VERSION,
	GROUP_WORKSPACE_PROTOCOL_VERSION,
	HOST_ENVIRONMENT_PROTOCOL_VERSION,
	HOST_UPDATE_RUN_PROTOCOL_VERSION,
	IMAGE_REFS_PROTOCOL_VERSION,
	IMAGES_ROUTE,
	INSTALLED_EXTENSIONS_PROTOCOL_VERSION,
	ISSUES_ACTIONS_PROTOCOL_VERSION,
	ISSUES_APPROVAL_PROTOCOL_VERSION,
	ISSUES_AUTH_PROTOCOL_VERSION,
	ISSUES_DESIGN_APPROVAL_PROTOCOL_VERSION,
	ISSUES_DETAIL_PROTOCOL_VERSION,
	ISSUES_GITHUB_PROTOCOL_VERSION,
	ISSUES_GROUP_WORKFLOW_PROTOCOL_VERSION,
	ISSUES_GROUPS_PROTOCOL_VERSION,
	ISSUES_IMPLEMENTATION_PROTOCOL_VERSION,
	ISSUES_PEOPLE_PROTOCOL_VERSION,
	ISSUES_PROTOCOL_VERSION,
	ISSUES_REPOSITORIES_PROTOCOL_VERSION,
	ISSUES_REPOSITORY_JOIN_PROTOCOL_VERSION,
	ISSUES_SESSION_STARTUP_PROTOCOL_VERSION,
	ISSUES_WORKSPACE_RECOVERY_PROTOCOL_VERSION,
	isBackgroundCommandCompletionMessage,
	isCacheWarmingMode,
	isCustomEndpointId,
	isModelContextWindow,
	isSharedModelContextTarget,
	isTodoReviewFixMessage,
	isToolResponsePending,
	JBCENTRAL_QUOTA_PROTOCOL_VERSION,
	KEYBINDINGS_PROTOCOL_VERSION,
	LOCALES_PROTOCOL_VERSION,
	MATRIX_PRIVATE_NETWORK_PROTOCOL_VERSION,
	MATRIX_PROTOCOL_VERSION,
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
	PI_PACKAGES_PROTOCOL_VERSION,
	PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION,
	PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION,
	PR_COMPARE_BODY_PROTOCOL_VERSION,
	PROJECT_GROUP_HOME_PROTOCOL_VERSION,
	PROJECT_GROUPS_PROTOCOL_VERSION,
	PROJECT_ORDER_PROTOCOL_VERSION,
	PROJECT_RENAME_PROTOCOL_VERSION,
	PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION,
	PROJECT_TRUST_PROTOCOL_VERSION,
	PROJECTS_FOLDER_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	PROVIDER_WARNINGS_PROTOCOL_VERSION,
	PULL_REQUEST_REVIEW_PROTOCOL_VERSION,
	QUESTION_PANEL_PROTOCOL_VERSION,
	REF_RESOURCE_PREVIEW_PROTOCOL_VERSION,
	REPEAT_HINT_PROTOCOL_VERSION,
	RESOURCE_HISTORY_PROTOCOL_VERSION,
	RESOURCE_META_PROTOCOL_VERSION,
	REVIEW_ACTIONS_PROTOCOL_VERSION,
	REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION,
	REVIEW_RICH_ANCHORS_PROTOCOL_VERSION,
	readToolResponseMessage,
	SEARCH_PROTOCOL_VERSION,
	SERVER_FALLBACK_PROTOCOL_VERSION,
	SESSION_RENAME_PROTOCOL_VERSION,
	SESSION_STATE_PROTOCOL_VERSION,
	SESSION_TITLE_MAX_LENGTH,
	SPEC_SECTIONS_PROTOCOL_VERSION,
	SPEECH_PROTOCOL_VERSION,
	SUBAGENT_CATALOG_PROTOCOL_VERSION,
	SUBAGENT_CONCURRENCY_PROTOCOL_VERSION,
	SUBAGENT_SETTINGS_PROTOCOL_VERSION,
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
	WORKSPACE_SETTLE_PROTOCOL_VERSION,
	WS_CHANNELS,
	WS_METHODS,
	type WsErrorCode,
	type WsErrorDetailFor,
	type WsErrorReasons,
	type WsMethodMap,
	type WsResponse,
} from "./wsProtocol";

test("GitLab group associations have an additive protocol floor after artifacts", () => {
	expect(ISSUES_GROUPS_PROTOCOL_VERSION).toBe(148);
	expect(GROUP_WORKSPACE_PROTOCOL_VERSION).toBe(148);
	expect(ISSUES_PEOPLE_PROTOCOL_VERSION).toBe(148);
	expect(ISSUES_GROUP_WORKFLOW_PROTOCOL_VERSION).toBe(149);
	expect(ISSUES_GROUPS_PROTOCOL_VERSION).toBeGreaterThan(EXTENSION_BROWSE_PROTOCOL_VERSION);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ISSUES_GROUPS_PROTOCOL_VERSION);
});

test("retired workspace activity keeps only its empty snapshot compatibility method", () => {
	expect(WS_METHODS.sessionActivityList).toBe("session.activityList");
	expect(Object.hasOwn(WS_CHANNELS, "sessionActivity")).toBe(false);
});

test("GitLab CLI auth status is read-only and carries no credentials", () => {
	expect(WS_METHODS.gitlabAuthStatus).toBe("gitlab.authStatus");
	expect(WS_METHODS.gitlabRefresh).toBe("gitlab.refresh");
	const status: WsMethodMap["gitlab.authStatus"]["result"] = { connected: true };
	expect(status).toEqual({ connected: true });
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

test("new upstream capabilities do not collide with existing fork feature floors", () => {
	expect(SEARCH_PROTOCOL_VERSION).toBeGreaterThan(ISSUES_REPOSITORIES_PROTOCOL_VERSION);
	expect(SPEECH_PROTOCOL_VERSION).toBeGreaterThan(SEARCH_PROTOCOL_VERSION);
	expect(PROJECT_GROUPS_PROTOCOL_VERSION).toBeGreaterThan(QUESTION_PANEL_PROTOCOL_VERSION);
	expect(ISSUES_REPOSITORY_JOIN_PROTOCOL_VERSION).toBeGreaterThan(PROJECT_GROUPS_PROTOCOL_VERSION);
	expect(PROJECT_GROUP_HOME_PROTOCOL_VERSION).toBeGreaterThan(
		ISSUES_REPOSITORY_JOIN_PROTOCOL_VERSION,
	);
	const additions = [
		EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION,
		CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION,
		PROJECT_ORDER_PROTOCOL_VERSION,
		FS_MUTATIONS_PROTOCOL_VERSION,
		WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION,
		IMAGE_REFS_PROTOCOL_VERSION,
		ISSUES_WORKSPACE_RECOVERY_PROTOCOL_VERSION,
		CHAT_ATTACHMENTS_PROTOCOL_VERSION,
		MATRIX_PROTOCOL_VERSION,
		MATRIX_PRIVATE_NETWORK_PROTOCOL_VERSION,
		PULL_REQUEST_REVIEW_PROTOCOL_VERSION,
		CUSTOM_ENDPOINT_API_PROTOCOL_VERSION,
		REPEAT_HINT_PROTOCOL_VERSION,
		TERMINAL_LINKS_PROTOCOL_VERSION,
		TERMINAL_FONT_SIZE_PROTOCOL_VERSION,
	];
	for (const version of additions)
		expect(version).toBeGreaterThan(PROJECT_GROUP_HOME_PROTOCOL_VERSION);
	expect(new Set(additions).size).toBe(additions.length);
	expect(REPEAT_HINT_PROTOCOL_VERSION).toBeGreaterThan(CUSTOM_ENDPOINT_API_PROTOCOL_VERSION);
	expect(TERMINAL_LINKS_PROTOCOL_VERSION).toBeGreaterThan(REPEAT_HINT_PROTOCOL_VERSION);
	expect(TERMINAL_FONT_SIZE_PROTOCOL_VERSION).toBeGreaterThan(TERMINAL_LINKS_PROTOCOL_VERSION);
	expect(PROTOCOL_VERSION).toBe(157);
});

test("the project group home is pinned to v127", () => {
	expect(PROJECT_GROUP_HOME_PROTOCOL_VERSION).toBe(127);
	expect(WS_METHODS.projectGroupStatus).toBe("project.groupStatus");
	expect(WS_METHODS.projectFetchGroup).toBe("project.fetchGroup");
	expect(WS_METHODS.projectRemoveGroup).toBe("project.removeGroup");
	const status: WsMethodMap["project.groupStatus"] = {
		params: { groupId: "g" },
		result: {
			id: "g",
			name: "suite",
			root: "/work/suite",
			repositories: [
				{
					projectId: "root",
					path: "",
					branch: "main",
					dirty: false,
					upstream: "origin/main",
					ahead: 0,
					behind: 2,
				},
				{ projectId: "core", path: "libs/core", branch: null, dirty: null },
			],
			issues: [
				{
					provider: "gitlab",
					instanceUrl: "https://gitlab.example",
					number: 7,
					title: "Split invoices",
					projectId: "root",
					repositories: [
						{ projectId: "root", role: "primary", workspaceId: "w1" },
						{
							projectId: "core",
							role: "associated",
							workspaceId: "w2",
							changed: true,
							path: "libs/core",
							branch: "issue-7-x",
							baseSource: "recorded",
							ahead: 2,
							behind: 0,
							defaultBranch: "origin/main",
							changedFiles: 1,
							upstream: "origin/issue-7-x",
							upstreamAhead: 0,
							upstreamBehind: 0,
						},
					],
				},
			],
		},
	};
	expect(status.result.repositories).toHaveLength(2);
	const fetched: WsMethodMap["project.fetchGroup"] = {
		params: { groupId: "g" },
		result: {
			results: [
				{ projectId: "root", path: "", outcome: "fetched" },
				{ projectId: "core", path: "libs/core", outcome: "failed", error: "timed out" },
			],
		},
	};
	expect(fetched.result.results.map((r) => r.outcome)).toEqual(["fetched", "failed"]);
	const removed: WsMethodMap["project.removeGroup"] = {
		params: { groupId: "g", close: false },
		result: { projects: [] },
	};
	expect(removed.params.close).toBe(false);
});

test("on-demand Issue repository joins are pinned to v126", () => {
	expect(ISSUES_REPOSITORY_JOIN_PROTOCOL_VERSION).toBe(126);
	expect(ISSUES_REPOSITORIES_PROTOCOL_VERSION).toBe(115);
	expect(WS_METHODS.issuesAddRepository).toBe("issues.addRepository");
	expect(WS_METHODS.issuesCleanupRepositories).toBe("issues.cleanupRepositories");
	const reference = {
		provider: "gitlab" as const,
		instanceUrl: "https://gitlab.example",
		projectId: "7",
		number: 42,
	};
	const join: WsMethodMap["issues.addRepository"] = {
		params: { projectId: "app", reference, repositoryProjectId: "core" },
		result: { projectIds: ["core"], locked: true },
	};
	expect(isIssueRepositoryJoinInput(join.params)).toBe(true);
	expect(isIssueRepositoryJoinInput({ ...join.params, repositoryProjectId: "app" })).toBe(false);
	expect(isIssueRepositoryJoinInput({ ...join.params, repositoryProjectId: "../core" })).toBe(
		false,
	);
	expect(isIssueRepositoryJoinInput({ ...join.params, extra: true })).toBe(false);
	const cleanup: WsMethodMap["issues.cleanupRepositories"] = {
		params: { projectId: "app", reference },
		result: { projectIds: [], locked: true, removed: ["core"] },
	};
	expect(cleanup.result.removed).toEqual(["core"]);
});

test("Issue workspace recovery is additive at v134 and validates frozen identity snapshots", () => {
	expect(ISSUES_WORKSPACE_RECOVERY_PROTOCOL_VERSION).toBe(134);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(WS_METHODS.issuesImplementationRecovery).toBe("issues.implementationRecovery");
	expect(WS_METHODS.issuesRecoverImplementation).toBe("issues.recoverImplementation");
	const reference = {
		provider: "gitlab" as const,
		instanceUrl: "https://gitlab.example",
		projectId: "7",
		number: 42,
	};
	const member = {
		projectId: "app",
		worktreePath: "/tmp/.worktrees/issue-42",
		branch: "issue-42-branch",
		baseCommit: "a".repeat(40),
	};
	const diagnosis: WsMethodMap["issues.implementationRecovery"] = {
		params: { projectId: "app", reference },
		result: {
			status: "available",
			reason: null,
			baseCommit: "b".repeat(40),
			members: [member],
			generation: 2,
			snapshot: "c".repeat(64),
			requiresRestart: false,
		},
	};
	expect(isIssueImplementationRecovery(diagnosis.result)).toBe(true);
	expect(isIssueImplementationRecovery({ ...diagnosis.result, reason: "secret" })).toBe(false);
	const recovery: WsMethodMap["issues.recoverImplementation"] = {
		params: { projectId: "app", reference, locale: "en", snapshot: "c".repeat(64), restart: false },
		result: { workspaceId: "new-workspace", sessionId: "new-session" },
	};
	expect(isIssueImplementationRecoveryInput(recovery.params)).toBe(true);
	expect(isIssueImplementationRecoveryInput({ ...recovery.params, extra: true })).toBe(false);
});

test("project groups are pinned to v125", () => {
	expect(PROJECT_GROUPS_PROTOCOL_VERSION).toBe(125);
	expect(WS_METHODS.projectScanGroup).toBe("project.scanGroup");
	expect(WS_METHODS.projectImportGroup).toBe("project.importGroup");
	const scan: WsMethodMap["project.scanGroup"] = {
		params: { path: "/work/suite" },
		result: {
			root: "/work/suite",
			name: "suite",
			repositories: [
				{ path: "", name: "suite" },
				{ path: "libs/core", name: "core" },
			],
			truncated: false,
		},
	};
	const imported: WsMethodMap["project.importGroup"] = {
		params: { root: scan.result.root, paths: ["", "libs/core"] },
		result: { projects: [], failed: [{ path: "libs/core", reason: "already open" }] },
	};
	expect(imported.result.failed).toHaveLength(1);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SPEECH_PROTOCOL_VERSION);
});

test("the cache-warming setting names its two methods at v121", () => {
	expect(CACHE_WARMING_SETTINGS_PROTOCOL_VERSION).toBe(121);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CACHE_WARMING_SETTINGS_PROTOCOL_VERSION);
	expect(WS_METHODS.cacheWarmingGet).toBe("cacheWarming.get");
	expect(WS_METHODS.cacheWarmingSet).toBe("cacheWarming.set");
	expect(CACHE_WARMING_MODES).toEqual(["off", "streaming", "idle"]);
	expect(isCacheWarmingMode("idle")).toBe(true);
	expect(isCacheWarmingMode("always")).toBe(false);
	expect(DEFAULT_CACHE_WARMING_MODE).toBe("streaming");
});

test("voice input is pinned to v117", () => {
	expect(SPEECH_PROTOCOL_VERSION).toBe(117);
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

test("Files tree copy and delete are pinned to v131", () => {
	expect(FS_MUTATIONS_PROTOCOL_VERSION).toBe(131);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(FS_MUTATIONS_PROTOCOL_VERSION);
	expect(WS_METHODS.fsCopy).toBe("fs.copy");
	expect(WS_METHODS.fsDelete).toBe("fs.delete");
});

test("terminal path links are pinned to v156", () => {
	expect(TERMINAL_LINKS_PROTOCOL_VERSION).toBe(156);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(TERMINAL_LINKS_PROTOCOL_VERSION);
	expect(WS_METHODS.terminalResolvePaths).toBe("terminal.resolvePaths");
	expect(MAX_TERMINAL_PATH_CANDIDATES).toBe(64);
	expect(MAX_TERMINAL_PATH_LENGTH).toBe(4096);
});

test("Matrix integration and its private-network exception are pinned to v143 and v144", () => {
	expect(MATRIX_PROTOCOL_VERSION).toBe(143);
	expect(MATRIX_PRIVATE_NETWORK_PROTOCOL_VERSION).toBe(144);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(MATRIX_PRIVATE_NETWORK_PROTOCOL_VERSION);
});

test("chat file attachments are pinned to v142", () => {
	expect(CHAT_ATTACHMENTS_PROTOCOL_VERSION).toBe(142);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CHAT_ATTACHMENTS_PROTOCOL_VERSION);
	expect(WS_METHODS.attachmentsCopyLocal).toBe("attachments.copyLocal");
});

test("published artifact outputs are pinned to v141", () => {
	expect(ARTIFACT_OUTPUTS_PROTOCOL_VERSION).toBe(141);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ARTIFACT_OUTPUTS_PROTOCOL_VERSION);
});

test("artifact roles and round markers are pinned to v137", () => {
	expect(ARTIFACT_ROLES_PROTOCOL_VERSION).toBe(137);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ARTIFACT_ROLES_PROTOCOL_VERSION);
});

test("workspace artifacts, rename and move are pinned to v135", () => {
	expect(ARTIFACTS_PROTOCOL_VERSION).toBe(135);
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

test("the terminal's own font size is pinned to v157", () => {
	expect(TERMINAL_FONT_SIZE_PROTOCOL_VERSION).toBe(157);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(DEFAULT_CONFIG.terminalFontSize).toBeNull();
});

test("background workspace creation is pinned to v111", () => {
	expect(WORKSPACE_CREATION_PROTOCOL_VERSION).toBe(111);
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

test("host search and its previews are pinned to v116", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SEARCH_PROTOCOL_VERSION);
	expect(SEARCH_PROTOCOL_VERSION).toBe(116);
	expect(WS_METHODS.searchQuery).toBe("search.query");
	expect(WS_METHODS.searchPreview).toBe("search.preview");
});

test("the community catalog is pinned to v147", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_BROWSE_PROTOCOL_VERSION);
	expect(EXTENSION_BROWSE_PROTOCOL_VERSION).toBe(147);
	expect(WS_METHODS.extensionsBrowse).toBe("extensions.browse");
});

test("revealing a worktree entry in the OS file manager is pinned to v152", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(FS_REVEAL_PROTOCOL_VERSION);
	expect(FS_REVEAL_PROTOCOL_VERSION).toBe(152);
	expect(FS_REVEAL_PROTOCOL_VERSION).toBeGreaterThan(PULL_REQUEST_REVIEW_PROTOCOL_VERSION);
	expect(WS_METHODS.fsReveal).toBe("fs.reveal");
});

test("base-branch skill and template previews are pinned to v152", () => {
	expect(PROTOCOL_VERSION).toBe(157);
	expect(REF_RESOURCE_PREVIEW_PROTOCOL_VERSION).toBe(152);
	expect(REF_RESOURCE_PREVIEW_PROTOCOL_VERSION).toBeGreaterThan(
		PULL_REQUEST_REVIEW_PROTOCOL_VERSION,
	);
	expect(WS_METHODS.templateList).toBe("template.list");
	expect(WS_METHODS.skillList).toBe("skill.list");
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

test("the automatic review fix-rounds setting is pinned to v153", () => {
	expect(PROTOCOL_VERSION).toBe(157);
	expect(REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION).toBe(153);
	expect(REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION).toBeGreaterThan(
		REF_RESOURCE_PREVIEW_PROTOCOL_VERSION,
	);
});

test("the repeat hint is pinned to v155", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(REPEAT_HINT_PROTOCOL_VERSION);
	expect(REPEAT_HINT_PROTOCOL_VERSION).toBe(155);
	expect(WS_METHODS.historyRepeat).toBe("history.repeat");
	expect(WS_METHODS.skillCreate).toBe("skill.create");
	expect(WS_METHODS.ruleAppend).toBe("rule.append");
	expect(WS_METHODS.authoringTargets).toBe("authoring.targets");
	expect(WS_METHODS.repeatHintReport).toBe("repeatHint.report");
});

test("installed extensions are pinned to v146", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(INSTALLED_EXTENSIONS_PROTOCOL_VERSION);
	expect(INSTALLED_EXTENSIONS_PROTOCOL_VERSION).toBe(146);
	expect(WS_METHODS.extensionsRemove).toBe("extensions.remove");
	expect(WS_METHODS.extensionsUpdate).toBe("extensions.update");
	expect(WS_METHODS.extensionsCheckUpdates).toBe("extensions.checkUpdates");
	expect(WS_CHANNELS.extensionsChanged).toBe("extensions.changed");
});

test("extension queries are pinned to v145", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_QUERY_PROTOCOL_VERSION);
	expect(EXTENSION_QUERY_PROTOCOL_VERSION).toBe(145);
});

test("spec sections in search are pinned to v123", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SPEC_SECTIONS_PROTOCOL_VERSION);
	expect(SPEC_SECTIONS_PROTOCOL_VERSION).toBe(123);
	expect(SEARCH_KINDS).toContain("section");
});

test("find in files is pinned to v122", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(TEXT_SEARCH_PROTOCOL_VERSION);
	expect(TEXT_SEARCH_PROTOCOL_VERSION).toBe(122);
	expect(WS_METHODS.searchText).toBe("search.text");
	expect(WS_CHANNELS.searchTextResults).toBe("search.textResults");
});

test("the question panel height setting is pinned to v124", () => {
	expect(PROTOCOL_VERSION).toBe(157);
	expect(QUESTION_PANEL_PROTOCOL_VERSION).toBe(124);
	expect(DEFAULT_CONFIG.questionPanelHeight).toBe(70);
});

test("project order is pinned to v130", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROJECT_ORDER_PROTOCOL_VERSION);
	expect(PROJECT_ORDER_PROTOCOL_VERSION).toBe(130);
	expect(WS_METHODS.projectMove).toBe("project.move");
});

test("workspace path resolution is pinned to v132", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION);
	expect(WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION).toBe(132);
	expect(WS_METHODS.workspaceResolvePath).toBe("workspace.resolvePath");
});

test("image references advance the merged fork protocol without reusing a floor", () => {
	expect(IMAGE_REFS_PROTOCOL_VERSION).toBe(133);
	expect(IMAGES_ROUTE).toBe("/images/");
	expect(PROTOCOL_VERSION).toBe(157);
});

test("extension editor text is pinned to v128", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION);
	expect(EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION).toBe(128);
});

test("pull request review methods are pinned to v151", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PULL_REQUEST_REVIEW_PROTOCOL_VERSION);
	expect(PULL_REQUEST_REVIEW_PROTOCOL_VERSION).toBe(151);
	expect(PULL_REQUEST_REVIEW_PROTOCOL_VERSION).toBeGreaterThan(EXTENSION_BROWSE_PROTOCOL_VERSION);
	expect(PULL_REQUEST_REVIEW_PROTOCOL_VERSION).toBeGreaterThan(
		EXTENSION_CIDR_SETTINGS_PROTOCOL_VERSION,
	);
	expect(WS_METHODS.prList).toBe("pr.list");
	expect(WS_METHODS.prGet).toBe("pr.get");
	expect(WS_METHODS.prSizes).toBe("pr.sizes");
	expect(WS_METHODS.prAuthors).toBe("pr.authors");
});

test("turning off server-side fallback is pinned to v139", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SERVER_FALLBACK_PROTOCOL_VERSION);
	expect(SERVER_FALLBACK_PROTOCOL_VERSION).toBe(139);
	expect(WS_METHODS.sessionDisableServerFallback).toBe("session.disableServerFallback");
});

test("subagent catalog and availability are pinned to v140", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SUBAGENT_CATALOG_PROTOCOL_VERSION);
	expect(SUBAGENT_CATALOG_PROTOCOL_VERSION).toBe(140);
	expect(WS_METHODS.subagentList).toBe("subagent.list");
	expect(WS_METHODS.subagentSetEnabled).toBe("subagent.setEnabled");
});

test("continue in workspace is pinned to v120", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CONTINUATION_PROTOCOL_VERSION);
	expect(CONTINUATION_PROTOCOL_VERSION).toBe(120);
	expect(WS_METHODS.chatContinue).toBe("chat.continue");
	expect(WS_METHODS.chatContinuationStatus).toBe("chat.continuationStatus");
	expect(WS_CHANNELS.chatContinuation).toBe("chat.continuation");
});

test("chats without a project are pinned to v119", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CHATS_PROTOCOL_VERSION);
	expect(CHATS_PROTOCOL_VERSION).toBe(119);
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

test("the other agents' skills opt-in is pinned to v118", () => {
	expect(OTHER_AGENT_SKILLS_PROTOCOL_VERSION).toBe(118);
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

test("user-level MCP servers managed without a workspace are pinned to v138", () => {
	expect(MCP_USER_SERVERS_PROTOCOL_VERSION).toBe(138);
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

test("custom server models take a targeted context window from v129, outside the GPT preset", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION);
	expect(CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION).toBe(129);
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
	expect(CUSTOM_ENDPOINT_API_PROTOCOL_VERSION).toBe(154);
	expect(PROTOCOL_VERSION).toBe(157);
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

test("issues read RPCs are registered at v103", () => {
	expect(ISSUES_PROTOCOL_VERSION).toBe(103);
	expect(WS_METHODS.issuesConnection).toBe("issues.connection");
	expect(WS_METHODS.issuesConnect).toBe("issues.connect");
	expect(WS_METHODS.issuesDisconnect).toBe("issues.disconnect");
	expect(WS_METHODS.issuesList).toBe("issues.list");
});

test("complete Issue detail is pinned to v114", () => {
	expect(ISSUES_DETAIL_PROTOCOL_VERSION).toBe(114);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(WS_METHODS.issuesDetail).toBe("issues.detail");
	const detail: WsMethodMap["issues.detail"]["result"] = {
		reference: {
			provider: "gitlab",
			instanceUrl: "https://gitlab.example",
			projectId: "42",
			number: 7,
		},
		title: "Task",
		url: "https://gitlab.example/group/repo/-/issues/7",
		description: "Full description",
		comments: [
			{
				id: 9,
				body: "Comment",
				createdAt: "2026-11-04T00:00:00Z",
				author: { name: "Alice", username: "alice" },
			},
			{ id: 10, body: "Deleted user", createdAt: "2026-11-04T00:01:00Z", author: null },
		],
		fetchedAt: "2026-11-04T00:02:00Z",
	};
	expect(detail).toEqual({
		reference: {
			provider: "gitlab",
			instanceUrl: "https://gitlab.example",
			projectId: "42",
			number: 7,
		},
		title: "Task",
		url: "https://gitlab.example/group/repo/-/issues/7",
		description: "Full description",
		comments: [
			{
				id: 9,
				body: "Comment",
				createdAt: "2026-11-04T00:00:00Z",
				author: { name: "Alice", username: "alice" },
			},
			{ id: 10, body: "Deleted user", createdAt: "2026-11-04T00:01:00Z", author: null },
		],
		fetchedAt: "2026-11-04T00:02:00Z",
	});
});

test("the repository-address hint is registered at the v105 Issues auth floor", () => {
	expect(ISSUES_AUTH_PROTOCOL_VERSION).toBe(105);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ISSUES_AUTH_PROTOCOL_VERSION);
	expect(WS_METHODS.issuesRepositoryAddress).toBe("issues.repositoryAddress");
});

test("six closed Issue actions are registered at v104", () => {
	expect(PROTOCOL_VERSION).toBe(157);
	expect(ISSUES_ACTIONS_PROTOCOL_VERSION).toBe(104);
	expect(ISSUES_PROTOCOL_VERSION).toBe(103);
	expect(WS_METHODS.issuesLaunchDesign).toBe("issues.launchDesign");
	expect(WS_METHODS.issuesLaunchImplementation).toBe("issues.launchImplementation");
	expect(WS_METHODS.issuesPublishDesign).toBe("issues.publishDesign");
	expect(WS_METHODS.issuesPublishImplementation).toBe("issues.publishImplementation");
	expect(WS_METHODS.issuesValidateDesign).toBe("issues.validateDesign");
	expect(WS_METHODS.issuesValidateImplementation).toBe("issues.validateImplementation");
});

test("app-originated Issue approvals are registered at v106", () => {
	expect(ISSUES_APPROVAL_PROTOCOL_VERSION).toBe(106);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(ISSUES_AUTH_PROTOCOL_VERSION).toBe(105);
	expect(ISSUES_ACTIONS_PROTOCOL_VERSION).toBe(104);
	expect(ISSUES_PROTOCOL_VERSION).toBe(103);
	expect(WS_METHODS.issuesApproveDesign).toBe("issues.approveDesign");
	expect(WS_METHODS.issuesApproveImplementation).toBe("issues.approveImplementation");
	const approval: WsMethodMap["issues.approveDesign"] = {
		params: {
			projectId: "local-project",
			reference: {
				provider: "gitlab",
				instanceUrl: "https://gitlab.example",
				projectId: "42",
				number: 7,
			},
		},
		result: { approved: false, reason: "unproven" },
	};
	expect(approval.result.approved).toBe(false);
	// Approval carries no caller-supplied actor, role or version.
	expect(Object.keys(approval.params).sort()).toEqual(["projectId", "reference"]);
});

test("the approved-design read is registered at v107", () => {
	expect(ISSUES_DESIGN_APPROVAL_PROTOCOL_VERSION).toBe(107);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(ISSUES_APPROVAL_PROTOCOL_VERSION).toBe(106);
	expect(ISSUES_AUTH_PROTOCOL_VERSION).toBe(105);
	expect(ISSUES_ACTIONS_PROTOCOL_VERSION).toBe(104);
	expect(ISSUES_PROTOCOL_VERSION).toBe(103);
	expect(WS_METHODS.issuesDesignApproval).toBe("issues.designApproval");
	const designApproval: WsMethodMap["issues.designApproval"] = {
		params: {
			projectId: "local-project",
			reference: {
				provider: "gitlab",
				instanceUrl: "https://gitlab.example",
				projectId: "42",
				number: 7,
			},
		},
		result: { approvedDesignVersion: `design:${"a".repeat(64)}` },
	};
	expect(designApproval.result.approvedDesignVersion).toBe(`design:${"a".repeat(64)}`);
	// The read takes the shared target only: no caller version, path or actor is accepted.
	expect(Object.keys(designApproval.params).sort()).toEqual(["projectId", "reference"]);
});

test("the implementation start is registered at v108", () => {
	expect(ISSUES_IMPLEMENTATION_PROTOCOL_VERSION).toBe(108);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(ISSUES_DESIGN_APPROVAL_PROTOCOL_VERSION).toBe(107);
	expect(ISSUES_APPROVAL_PROTOCOL_VERSION).toBe(106);
	expect(ISSUES_AUTH_PROTOCOL_VERSION).toBe(105);
	expect(ISSUES_ACTIONS_PROTOCOL_VERSION).toBe(104);
	expect(ISSUES_PROTOCOL_VERSION).toBe(103);
	expect(WS_METHODS.issuesStartImplementation).toBe("issues.startImplementation");
	const start: WsMethodMap["issues.startImplementation"] = {
		params: {
			projectId: "local-project",
			reference: {
				provider: "gitlab",
				instanceUrl: "https://gitlab.example",
				projectId: "42",
				number: 7,
			},
		},
		result: { workspaceId: "workspace", sessionId: "session" },
	};
	expect(start.result.sessionId).toBe("session");
	// The confirmation gate carries no caller version, path, actor or credential.
	expect(Object.keys(start.params).sort()).toEqual(["projectId", "reference"]);
	// The legacy launch action keeps its v104 gate and params for older clients.
	expect(WS_METHODS.issuesLaunchImplementation).toBe("issues.launchImplementation");
});

test("GitHub Issues changes the wire contract at v110", () => {
	expect(ISSUES_GITHUB_PROTOCOL_VERSION).toBe(110);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ISSUES_GITHUB_PROTOCOL_VERSION);
	expect(ISSUES_SESSION_STARTUP_PROTOCOL_VERSION).toBe(109);
	const github: WsMethodMap["issues.beginDesign"] = {
		params: {
			projectId: "p",
			reference: {
				provider: "github",
				instanceUrl: "https://github.com",
				projectId: "42",
				number: 7,
			},
			locale: "en",
		},
		result: { workspaceId: "workspace", sessionId: "session" },
	};
	expect(github.params.reference.provider).toBe("github");
});

test("localized startup adds v109 methods without moving legacy floors", () => {
	expect(ISSUES_SESSION_STARTUP_PROTOCOL_VERSION).toBe(109);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(ISSUES_ACTIONS_PROTOCOL_VERSION).toBe(104);
	expect(ISSUES_IMPLEMENTATION_PROTOCOL_VERSION).toBe(108);
	expect(WS_METHODS.issuesBeginDesign).toBe("issues.beginDesign");
	expect(WS_METHODS.issuesBeginImplementation).toBe("issues.beginImplementation");
	const design: WsMethodMap["issues.beginDesign"] = {
		params: {
			projectId: "p",
			reference: {
				provider: "gitlab",
				instanceUrl: "https://gitlab.com",
				projectId: "17",
				number: 1,
			},
			locale: "zh-CN",
		},
		result: { workspaceId: "w", sessionId: "s" },
	};
	const implementation: WsMethodMap["issues.beginImplementation"] = design;
	expect(implementation.params.locale).toBe("zh-CN");
});

test("associated repository selection is pinned to v115", () => {
	expect(ISSUES_REPOSITORIES_PROTOCOL_VERSION).toBe(115);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ISSUES_REPOSITORIES_PROTOCOL_VERSION);
	expect(ISSUES_REPOSITORIES_PROTOCOL_VERSION).toBeGreaterThan(EXTENSION_SETTINGS_PROTOCOL_VERSION);
	expect(WS_METHODS.issuesRepositories).toBe("issues.repositories");
	expect(WS_METHODS.issuesSetRepositories).toBe("issues.setRepositories");
	const read: WsMethodMap["issues.repositories"] = {
		params: {
			projectId: "p",
			reference: {
				provider: "github",
				instanceUrl: "https://github.com",
				projectId: "42",
				number: 23,
			},
		},
		result: { projectIds: [], locked: false },
	};
	const write: WsMethodMap["issues.setRepositories"] = {
		params: { ...read.params, projectIds: ["api"] },
		result: { projectIds: ["api"], locked: true },
	};
	expect(write.result.locked).toBe(true);
});

test("keybinding overrides are pinned to v136 and default to none", () => {
	expect(KEYBINDINGS_PROTOCOL_VERSION).toBe(136);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(KEYBINDINGS_PROTOCOL_VERSION);
	expect(DEFAULT_CONFIG.keybindings).toEqual({});
});

test("boolean extension settings and CIDR settings have independent protocol floors", () => {
	expect(EXTENSION_SETTINGS_PROTOCOL_VERSION).toBe(112);
	expect(EXTENSION_CIDR_SETTINGS_PROTOCOL_VERSION).toBe(150);
	expect(EXTENSION_CIDR_SETTINGS_PROTOCOL_VERSION).toBeGreaterThan(
		EXTENSION_SETTINGS_PROTOCOL_VERSION,
	);
	expect(PROTOCOL_VERSION).toBe(157);
	expect(DEFAULT_CONFIG.extensionSettings).toEqual({});
});

test("extension queries are pinned to v145 with their two refusal codes", () => {
	expect(EXTENSION_QUERY_PROTOCOL_VERSION).toBe(145);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_QUERY_PROTOCOL_VERSION);
	expect(WS_METHODS.extensionQuery).toBe("extension.query");
	const refusals: WsErrorCode[] = ["EXTENSION_DISABLED", "UNKNOWN_EXTENSION_QUERY"];
	expect(refusals).toHaveLength(2);
});

test("ask_user_question discuss answers are pinned to v112, after background workspace creation", () => {
	expect(ASK_DISCUSS_PROTOCOL_VERSION).toBe(112);
	expect(ASK_DISCUSS_PROTOCOL_VERSION).toBeGreaterThan(WORKSPACE_CREATION_PROTOCOL_VERSION);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ASK_DISCUSS_PROTOCOL_VERSION);
});

test("subagent catalog and per-name preference start at protocol 140", () => {
	expect(WS_METHODS.subagentList).toBe("subagent.list");
	expect(WS_METHODS.subagentSetEnabled).toBe("subagent.setEnabled");
	expect(SUBAGENT_CATALOG_PROTOCOL_VERSION).toBe(140);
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
