import { describe, expect, test } from "bun:test";
import {
	DEFAULT_CONFIG,
	DEFAULT_PROJECTS_FOLDER,
	isProjectsFolder,
	isSettledRemovalDays,
	isSettleIdleDays,
	isSubagentMaxConcurrent,
	isWorktreeDirectory,
	RECENT_MODELS_LIMIT,
	type ReviewFixDetails,
	SEARCH_KINDS,
	SETTLE_IDLE_DAYS,
	SUBAGENT_MAX_CONCURRENT,
	WORKSPACE_VIEW_ROUTE,
} from "./domain";
import * as wire from "./wsProtocol";
import {
	CACHE_WARMING_MODES,
	CUSTOM_ENDPOINT_ID_PREFIX,
	CUSTOM_MODEL_CONTEXT_WINDOW_LIMITS,
	completionDelivery,
	customMessageText,
	DEFAULT_CACHE_WARMING_MODE,
	EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION,
	isBackgroundCommandCompletionMessage,
	isCacheWarmingMode,
	isCustomEndpointId,
	isModelContextWindow,
	isSharedModelContextTarget,
	isTodoReviewFixMessage,
	isToolResponsePending,
	MAX_TERMINAL_PATH_CANDIDATES,
	MAX_TERMINAL_PATH_LENGTH,
	MCP_TOOL_GRANTS_PROTOCOL_VERSION,
	MODEL_CONTEXT_WINDOW_LIMITS,
	modelContextWindowLimits,
	normalizeSessionTitle,
	PROTOCOL_VERSION,
	PROVIDER_WARNINGS_PROTOCOL_VERSION,
	RESOURCE_META_PROTOCOL_VERSION,
	readToolResponseMessage,
	SESSION_TITLE_MAX_LENGTH,
	SPEC_SECTIONS_PROTOCOL_VERSION,
	TODO_REVIEW_FIX_CUSTOM_TYPE,
	TOOL_RESPONSE_CUSTOM_TYPE,
	WS_CHANNELS,
	WS_METHODS,
	type WsErrorCode,
	type WsErrorDetailFor,
	type WsErrorReasons,
	type WsResponse,
} from "./wsProtocol";

test("session rename is versioned and bounded", () => {
	expect(SESSION_TITLE_MAX_LENGTH).toBe(80);
	expect(WS_METHODS.sessionRename).toBe("session.rename");
});

test("session titles normalize to one bounded non-blank line", () => {
	expect(normalizeSessionTitle("  Fix auth\r\nredirect  ")).toBe("Fix auth redirect");
	expect(normalizeSessionTitle(" \n ")).toBeNull();
	expect(normalizeSessionTitle(null)).toBeNull();
	expect(normalizeSessionTitle(42)).toBeNull();
	expect(normalizeSessionTitle("x".repeat(80))).toBe("x".repeat(80));
	expect(normalizeSessionTitle("x".repeat(81))).toBeNull();
});

test("host-owned new-chat defaults are pinned to v72", () => {
	expect(WS_METHODS.modelDefault).toBe("model.default");
	expect(WS_METHODS).not.toHaveProperty("modelSetDefault");
});

test("the subagent concurrency limit is pinned to v79", () => {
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
	expect(DEFAULT_CONFIG.favoriteModels).toEqual([]);
	expect(DEFAULT_CONFIG.recentModels).toEqual([]);
	expect(RECENT_MODELS_LIMIT).toBe(5);
});

test("the extension catalog and its on/off setting are pinned to v82", () => {
	expect(WS_METHODS.extensionList).toBe("extension.list");
	expect(DEFAULT_CONFIG.disabledExtensions).toEqual([]);
});

test("the cache-warming setting names its two methods at v111", () => {
	expect(WS_METHODS.cacheWarmingGet).toBe("cacheWarming.get");
	expect(WS_METHODS.cacheWarmingSet).toBe("cacheWarming.set");
	expect(CACHE_WARMING_MODES).toEqual(["off", "streaming", "idle"]);
	expect(isCacheWarmingMode("idle")).toBe(true);
	expect(isCacheWarmingMode("always")).toBe(false);
	expect(DEFAULT_CACHE_WARMING_MODE).toBe("streaming");
});

test("terminal path links are pinned to v142", () => {
	expect(WS_METHODS.terminalResolvePaths).toBe("terminal.resolvePaths");
	expect(MAX_TERMINAL_PATH_CANDIDATES).toBe(64);
	expect(MAX_TERMINAL_PATH_LENGTH).toBe(4096);
});

test("the browser view route is pinned to v122", () => {
	expect(WORKSPACE_VIEW_ROUTE).toBe("/view/");
});

test("the terminal's own font size is pinned to v143", () => {
	expect(DEFAULT_CONFIG.terminalFontSize).toBeNull();
});

test("the projects folder and open_project are pinned to v136", () => {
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

test("settled workspace removal is pinned to v144", () => {
	expect(WS_METHODS.workspaceRemovalCheck).toBe("workspace.removalCheck");
	expect(WS_METHODS.workspaceRemoveSettled).toBe("workspace.removeSettled");
	expect(DEFAULT_CONFIG.settledRemovalDays).toBeNull();
	expect(isSettledRemovalDays(null)).toBe(true);
	for (const preset of [14, 30, 90, 365]) expect(isSettledRemovalDays(preset)).toBe(true);
	expect(isSettledRemovalDays(0)).toBe(false);
	expect(isSettledRemovalDays(366)).toBe(false);
	expect(isSettledRemovalDays(1.5)).toBe(false);
});

test("the worktree directory setting is pinned to v145", () => {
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

test("spec sections in search are pinned to v113", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(SPEC_SECTIONS_PROTOCOL_VERSION);
	expect(SPEC_SECTIONS_PROTOCOL_VERSION).toBe(113);
	expect(SEARCH_KINDS).toContain("section");
});

test("the question panel height setting is pinned to v114", () => {
	expect(DEFAULT_CONFIG.questionPanelHeight).toBe(70);
});

test("extension editor text is pinned to v115", () => {
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION);
	expect(EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION).toBe(115);
});

test("pi package management and the package switch are pinned to v100", () => {
	expect(WS_METHODS.packagesList).toBe("packages.list");
	expect(WS_METHODS.packagesInstall).toBe("packages.install");
	expect(WS_METHODS.packagesRemove).toBe("packages.remove");
	expect(WS_METHODS.packagesUpdate).toBe("packages.update");
	expect(WS_METHODS.packagesCheckUpdates).toBe("packages.checkUpdates");
	expect(WS_METHODS.packagesSetResourceEnabled).toBe("packages.setResourceEnabled");
	expect(WS_METHODS.packagesReveal).toBe("packages.reveal");
	expect(DEFAULT_CONFIG.disabledPackages).toEqual([]);
});

test("project create and the onboarding dismissal are pinned to v94", () => {
	expect(WS_METHODS.projectCreate).toBe("project.create");
	expect(WS_METHODS.providerDetect).toBe("provider.detect");
	expect(DEFAULT_CONFIG.onboardingDismissed).toBe(false);
});

test("the other agents' skills opt-in is pinned to v108", () => {
	expect(DEFAULT_CONFIG.otherAgentSkills).toBe(false);
});

test("repository cloning and cancellation are registered", () => {
	expect(WS_METHODS.projectClone).toBe("project.clone");
	expect(WS_METHODS.projectCancelClone).toBe("project.cancelClone");
	expect(WS_METHODS.projectCloneDestination).toBe("project.cloneDestination");
});

test("MCP server management, status and chat resources are pinned to v83", () => {
	expect(WS_METHODS.mcpList).toBe("mcp.list");
	expect(WS_METHODS.mcpSetSessionOverride).toBe("mcp.setSessionOverride");
	expect(WS_METHODS.mcpLogin).toBe("mcp.login");
	expect(WS_METHODS.mcpReadOutput).toBe("mcp.readOutput");
	expect(WS_METHODS.mcpReadLog).toBe("mcp.readLog");
	expect(WS_METHODS).not.toHaveProperty("mcpStop");
});

test("always-allowed MCP tools and their revoke are pinned to v84", () => {
	expect(MCP_TOOL_GRANTS_PROTOCOL_VERSION).toBe(84);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(MCP_TOOL_GRANTS_PROTOCOL_VERSION);
	expect(WS_METHODS.mcpRevokeToolGrant).toBe("mcp.revokeToolGrant");
});

test("custom server models take a targeted context window from v116, outside the GPT preset", () => {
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
	expect(WS_METHODS.sessionResources).toBe("session.resources");
	expect(WS_METHODS.backgroundCommandOutput).toBe("backgroundCommand.output");
	expect(WS_METHODS.backgroundCommandStop).toBe("backgroundCommand.stop");
	expect(WS_METHODS.subagentStop).toBe("subagent.stop");
	expect(WS_METHODS.subagentStopAll).toBe("subagent.stopAll");
	expect(Object.values(WS_METHODS)).not.toContain("backgroundCommand.start");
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

test("provider warnings are pinned to v99", () => {
	expect(PROVIDER_WARNINGS_PROTOCOL_VERSION).toBe(99);
	expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(PROVIDER_WARNINGS_PROTOCOL_VERSION);
	expect(WS_METHODS.providerDisableWarning).toBe("provider.disableWarning");
});

test("custom endpoints are pinned to v101 and own only custom-* providers", () => {
	expect(WS_METHODS.customEndpointsProbe).toBe("customEndpoints.probe");
	expect(isCustomEndpointId(`${CUSTOM_ENDPOINT_ID_PREFIX}gateway`)).toBe(true);
	expect(isCustomEndpointId("ollama")).toBe(false);
});

test("keybinding overrides default to none", () => {
	expect(DEFAULT_CONFIG.keybindings).toEqual({});
});

test("extension settings are pinned to v105", () => {
	expect(DEFAULT_CONFIG.extensionSettings).toEqual({});
});

test("extension queries are pinned to v130 with their two refusal codes", () => {
	expect(WS_METHODS.extensionQuery).toBe("extension.query");
});

test("subagent catalog and per-name preference start at protocol 127", () => {
	expect(WS_METHODS.subagentList).toBe("subagent.list");
	expect(WS_METHODS.subagentSetEnabled).toBe("subagent.setEnabled");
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

test("shipped capability versions never change or outrun the protocol", () => {
	expect({ ...wire }).toMatchObject({
		AGENT_REVIEW_SETTING_PROTOCOL_VERSION: 68,
		ANALYTICS_CONSENT_PROTOCOL_VERSION: 65,
		ARTIFACTS_PROTOCOL_VERSION: 121,
		ARTIFACT_OUTPUTS_PROTOCOL_VERSION: 128,
		ARTIFACT_ROLES_PROTOCOL_VERSION: 124,
		ASK_DISCUSS_PROTOCOL_VERSION: 105,
		BRANCH_STATUS_PROTOCOL_VERSION: 87,
		BROWSER_VIEW_PROTOCOL_VERSION: 122,
		CACHE_WARMING_SETTINGS_PROTOCOL_VERSION: 111,
		CHANGE_MUTATIONS_PROTOCOL_VERSION: 75,
		CHATS_PROTOCOL_VERSION: 109,
		CHAT_ATTACHMENTS_PROTOCOL_VERSION: 129,
		CHAT_RESOURCES_PROTOCOL_VERSION: 71,
		CLIENT_ERROR_REPORT_PROTOCOL_VERSION: 90,
		CONTEXT_BREAKDOWN_PROTOCOL_VERSION: 146,
		CONTEXT_WINDOW_SETTINGS_PROTOCOL_VERSION: 76,
		CONTINUATION_PROTOCOL_VERSION: 110,
		CUSTOM_ENDPOINTS_PROTOCOL_VERSION: 101,
		CUSTOM_ENDPOINT_API_PROTOCOL_VERSION: 138,
		CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION: 116,
		DEFAULT_MODEL_PROTOCOL_VERSION: 72,
		EXTENSION_BROWSE_PROTOCOL_VERSION: 132,
		EXTENSION_CATALOG_PROTOCOL_VERSION: 82,
		EXTENSION_QUERY_PROTOCOL_VERSION: 130,
		EXTENSION_SETTINGS_PROTOCOL_VERSION: 105,
		FEEDBACK_SURVEY_PROTOCOL_VERSION: 97,
		FONTS_PROTOCOL_VERSION: 102,
		FS_MUTATIONS_PROTOCOL_VERSION: 118,
		FS_OPEN_EXTERNALLY_PROTOCOL_VERSION: 140,
		FS_REVEAL_PROTOCOL_VERSION: 134,
		GITHUB_STAR_PROTOCOL_VERSION: 103,
		HOST_ENVIRONMENT_PROTOCOL_VERSION: 91,
		HOST_UPDATE_RUN_PROTOCOL_VERSION: 70,
		INSTALLED_EXTENSIONS_PROTOCOL_VERSION: 131,
		JBCENTRAL_QUOTA_PROTOCOL_VERSION: 59,
		KEYBINDINGS_PROTOCOL_VERSION: 123,
		LOCALES_PROTOCOL_VERSION: 89,
		MCP_PROTOCOL_VERSION: 83,
		MCP_USER_SERVERS_PROTOCOL_VERSION: 125,
		MODEL_PICKER_PROTOCOL_VERSION: 77,
		ONBOARDING_PROTOCOL_VERSION: 94,
		OTHER_AGENT_SKILLS_PROTOCOL_VERSION: 108,
		PI_PACKAGES_PROTOCOL_VERSION: 100,
		PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION: 67,
		PLAN_SUMMARY_GENERATION_PROTOCOL_VERSION: 69,
		PROJECTS_FOLDER_PROTOCOL_VERSION: 136,
		PROJECT_ORDER_PROTOCOL_VERSION: 117,
		PROJECT_RENAME_PROTOCOL_VERSION: 85,
		PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION: 63,
		PROJECT_TRUST_PROTOCOL_VERSION: 81,
		PR_COMPARE_BODY_PROTOCOL_VERSION: 139,
		PULL_REQUEST_REVIEW_PROTOCOL_VERSION: 133,
		QUESTION_PANEL_PROTOCOL_VERSION: 114,
		REF_RESOURCE_PREVIEW_PROTOCOL_VERSION: 135,
		REPEAT_HINT_PROTOCOL_VERSION: 141,
		RESOURCES_TOOL_PROTOCOL_VERSION: 147,
		RESOURCE_HISTORY_PROTOCOL_VERSION: 96,
		REVIEW_ACTIONS_PROTOCOL_VERSION: 88,
		REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION: 137,
		REVIEW_RICH_ANCHORS_PROTOCOL_VERSION: 74,
		SEARCH_PROTOCOL_VERSION: 106,
		SERVER_FALLBACK_PROTOCOL_VERSION: 126,
		SESSION_RENAME_PROTOCOL_VERSION: 66,
		SESSION_STATE_PROTOCOL_VERSION: 73,
		SETTLED_REMOVAL_PROTOCOL_VERSION: 144,
		SPEECH_PROTOCOL_VERSION: 107,
		SUBAGENT_CATALOG_PROTOCOL_VERSION: 127,
		SUBAGENT_CONCURRENCY_PROTOCOL_VERSION: 79,
		SUBAGENT_SETTINGS_PROTOCOL_VERSION: 57,
		SURVEY_TRANSLATIONS_PROTOCOL_VERSION: 98,
		TERMINAL_FONT_SIZE_PROTOCOL_VERSION: 143,
		TERMINAL_LINKS_PROTOCOL_VERSION: 142,
		TEXT_SEARCH_PROTOCOL_VERSION: 112,
		THEME_SYSTEM_PROTOCOL_VERSION: 58,
		TOOL_RESPONSE_PROTOCOL_VERSION: 93,
		TURN_CHANGES_PROTOCOL_VERSION: 80,
		USER_THEMES_PROTOCOL_VERSION: 92,
		WINDOWS_SHELL_SETTINGS_PROTOCOL_VERSION: 62,
		WORKSPACE_CREATION_PROTOCOL_VERSION: 104,
		WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION: 119,
		WORKSPACE_READ_STATE_PROTOCOL_VERSION: 86,
		WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION: 148,
		WORKSPACE_SETTLE_PROTOCOL_VERSION: 78,
		WORKTREE_DIRECTORY_PROTOCOL_VERSION: 145,
	});
	for (const [name, version] of Object.entries(wire)) {
		if (name.endsWith("_PROTOCOL_VERSION")) {
			expect(version as number, name).toBeLessThanOrEqual(wire.PROTOCOL_VERSION);
		}
	}
});

test("wire method names never change", () => {
	expect(WS_METHODS.sessionActivityList).toBe("session.activityList");
	expect(WS_METHODS.workspaceSetSubagentsOverride).toBe("workspace.setSubagentsOverride");
	expect(WS_METHODS.providerJbcentralQuota).toBe("provider.jbcentralQuota");
	expect(WS_METHODS.hostUpdate).toBe("host.update");
	expect(WS_METHODS.sessionStateList).toBe("session.stateList");
	expect(WS_METHODS.sessionAcknowledgeCompletion).toBe("session.acknowledgeCompletion");
	expect(WS_METHODS.sessionNudge).toBe("session.nudge");
	expect(WS_METHODS.todoGenerateSummary).toBe("todo.generateSummary");
	expect(WS_METHODS.workspaceTurns).toBe("workspace.turns");
	expect(WS_METHODS.projectTrustSummary).toBe("project.trustSummary");
	expect(WS_METHODS.workspaceMarkUnread).toBe("workspace.markUnread");
	expect(WS_METHODS.workspaceMarkRead).toBe("workspace.markRead");
	expect(WS_METHODS.localesList).toBe("locales.list");
	expect(WS_METHODS.localesReveal).toBe("locales.reveal");
	expect(WS_METHODS.sessionRespondToTool).toBe("session.respondToTool");
	expect(WS_METHODS.sessionAnswerQuestion).toBe("session.answerQuestion");
	expect(WS_METHODS.speechInstall).toBe("speech.install");
	expect(WS_METHODS.speechCancelInstall).toBe("speech.cancelInstall");
	expect(WS_METHODS.speechRemove).toBe("speech.remove");
	expect(WS_METHODS.fontsList).toBe("fonts.list");
	expect(WS_METHODS.fontsInstalled).toBe("fonts.installed");
	expect(WS_METHODS.fontsReveal).toBe("fonts.reveal");
	expect(WS_METHODS.fsCopy).toBe("fs.copy");
	expect(WS_METHODS.fsDelete).toBe("fs.delete");
	expect(WS_METHODS.attachmentsCopyLocal).toBe("attachments.copyLocal");
	expect(WS_METHODS.artifactsList).toBe("artifacts.list");
	expect(WS_METHODS.artifactsRestore).toBe("artifacts.restore");
	expect(WS_METHODS.artifactsDiscard).toBe("artifacts.discard");
	expect(WS_METHODS.fsRename).toBe("fs.rename");
	expect(WS_METHODS.fsMove).toBe("fs.move");
	expect(WS_METHODS.workspaceStartCreate).toBe("workspace.startCreate");
	expect(WS_METHODS.workspaceListCreations).toBe("workspace.listCreations");
	expect(WS_METHODS.workspaceRetryCreation).toBe("workspace.retryCreation");
	expect(WS_METHODS.workspaceDismissCreation).toBe("workspace.dismissCreation");
	expect(WS_METHODS.themesList).toBe("themes.list");
	expect(WS_METHODS.themesReveal).toBe("themes.reveal");
	expect(WS_METHODS.environmentGet).toBe("environment.get");
	expect(WS_METHODS.environmentUpdate).toBe("environment.update");
	expect(WS_METHODS.clientReportError).toBe("client.reportError");
	expect(WS_METHODS.searchQuery).toBe("search.query");
	expect(WS_METHODS.searchPreview).toBe("search.preview");
	expect(WS_METHODS.fsReveal).toBe("fs.reveal");
	expect(WS_METHODS.fsOpenExternally).toBe("fs.openExternally");
	expect(WS_METHODS.historyRepeat).toBe("history.repeat");
	expect(WS_METHODS.skillCreate).toBe("skill.create");
	expect(WS_METHODS.ruleAppend).toBe("rule.append");
	expect(WS_METHODS.authoringTargets).toBe("authoring.targets");
	expect(WS_METHODS.repeatHintReport).toBe("repeatHint.report");
	expect(WS_METHODS.extensionsBrowse).toBe("extensions.browse");
	expect(WS_METHODS.extensionsRemove).toBe("extensions.remove");
	expect(WS_METHODS.extensionsUpdate).toBe("extensions.update");
	expect(WS_METHODS.extensionsCheckUpdates).toBe("extensions.checkUpdates");
	expect(WS_METHODS.searchText).toBe("search.text");
	expect(WS_METHODS.projectMove).toBe("project.move");
	expect(WS_METHODS.workspaceResolvePath).toBe("workspace.resolvePath");
	expect(WS_METHODS.prList).toBe("pr.list");
	expect(WS_METHODS.prGet).toBe("pr.get");
	expect(WS_METHODS.prSizes).toBe("pr.sizes");
	expect(WS_METHODS.prAuthors).toBe("pr.authors");
	expect(WS_METHODS.sessionDisableServerFallback).toBe("session.disableServerFallback");
	expect(WS_METHODS.chatContinue).toBe("chat.continue");
	expect(WS_METHODS.chatContinuationStatus).toBe("chat.continuationStatus");
	expect(WS_METHODS.chatCreate).toBe("chat.create");
	expect(WS_METHODS.chatDelete).toBe("chat.delete");
	expect(WS_METHODS.chatInspect).toBe("chat.inspect");
	expect(WS_METHODS.projectRename).toBe("project.rename");
	expect(WS_METHODS.workspaceBranchStatus).toBe("workspace.branchStatus");
	expect(WS_METHODS.workspacePush).toBe("workspace.push");
	expect(WS_METHODS.prGenerate).toBe("pr.generate");
	expect(WS_METHODS.workspaceOpenReview).toBe("workspace.openReview");
	expect(WS_METHODS.prReady).toBe("pr.ready");
	expect(WS_METHODS.prMerge).toBe("pr.merge");
	expect(WS_METHODS.prReopen).toBe("pr.reopen");
	expect(WS_METHODS.workspaceDeleteRemoteBranch).toBe("workspace.deleteRemoteBranch");
	expect(WS_METHODS.feedbackSurvey).toBe("feedback.survey");
	expect(WS_METHODS.feedbackSurveySubmit).toBe("feedback.survey.submit");
	expect(WS_METHODS.mcpSetUserServer).toBe("mcp.setUserServer");
	expect(WS_METHODS.reviewCommentAdd).toBe("review.commentAdd");
	expect(WS_METHODS.changeRevert).toBe("change.revert");
	expect(WS_METHODS.changeUndo).toBe("change.undo");
	expect(WS_METHODS.modelContextSettings).toBe("model.contextSettings");
	expect(WS_METHODS.modelSetContextWindow).toBe("model.setContextWindow");
	expect(WS_METHODS.sessionResourceHistory).toBe("session.resourceHistory");
	expect(WS_METHODS.sessionGetContextBreakdown).toBe("session.getContextBreakdown");
});

test("push channel names never change and retired session activity stays gone", () => {
	expect(WS_CHANNELS).toMatchObject({
		hostUpdateAvailable: "host.updateAvailable",
		sessionState: "session.state",
		reviewChanged: "review.changed",
		reviewFailed: "review.failed",
		turnChanged: "turn.changed",
		localesChanged: "locales.changed",
		speechChanged: "speech.changed",
		fontsChanged: "fonts.changed",
		workspaceArtifactsChanged: "workspace.artifactsChanged",
		workspaceCreationChanged: "workspace.creationChanged",
		workspaceCreationRemoved: "workspace.creationRemoved",
		themesChanged: "themes.changed",
		extensionsChanged: "extensions.changed",
		searchTextResults: "search.textResults",
		chatContinuation: "chat.continuation",
		packagesChanged: "packages.changed",
		feedbackGithubStar: "feedback.githubStar",
		mcpStatus: "mcp.status",
		sessionResourcesChanged: "session.resourcesChanged",
	});
	expect(WS_CHANNELS).not.toHaveProperty("sessionActivity");
});
