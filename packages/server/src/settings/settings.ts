import { isAbsolute } from "node:path";
import {
	type AppConfig,
	type AppConfigUpdate,
	CODE_FONT_SIZE,
	COMPOSER_GROWTH_LIMITS,
	type ExtensionSettingValues,
	FONT_WEIGHT_OFFSET,
	isCodeFontSize,
	isComposerGrowthLimit,
	isFontChoice,
	isFontWeightOffset,
	isJbcentralQuotaRefreshSeconds,
	isKeybindingOverrides,
	isLineWidth,
	isLocalePreference,
	isProjectsFolder,
	isPullRequestFilter,
	isQuestionPanelHeight,
	isReviewAutoFixRounds,
	isSettledRemovalDays,
	isSettleIdleDays,
	isSubagentAccess,
	isSubagentAdvisorModel,
	isSubagentDepth,
	isSubagentHostMaxConcurrent,
	isSubagentIsolatedMax,
	isSubagentMaxConcurrent,
	isSubagentTierModel,
	isSubagentTreeCostUsd,
	isSubagentTreeTurns,
	isSubagentTreeTurnsMax,
	isSystemThemePair,
	isTerminalFontSize,
	isTerminalWindowsShell,
	isThemeMode,
	isWireModelRef,
	isWorktreeDirectory,
	type KeybindingOverrides,
	LINE_WIDTH_COLUMNS,
	type PullRequestFilter,
	QUESTION_PANEL_HEIGHT_PERCENT,
	RECENT_MODELS_LIMIT,
	REVIEW_AUTO_FIX_ROUNDS,
	sameModel,
	TERMINAL_FONT_SIZE,
	type WireModel,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { loadConfig, saveConfig } from "../persistence";
import { normalizeStoredCustomLayoutPresets, validateCustomLayoutPresets } from "./layoutPresets";

export type SettingsPublisher = (config: AppConfig, appliedUpdate: AppConfigUpdate) => void;
type RuntimeAppConfigUpdate = AppConfigUpdate & {
	chatMessageOrder?: unknown;
	layout?: unknown;
	recentModels?: unknown;
};

const ACCEPTED_UPDATE_KEYS = {
	theme: true,
	themeMode: true,
	systemThemePair: true,
	analyticsEnabled: true,
	analyticsConsentConfirmed: true,
	notificationsEnabled: true,
	terminalReplayKb: true,
	terminalWindowsShell: true,
	composerGrowthLimit: true,
	questionPanelHeight: true,
	chatLineWidth: true,
	fileLineWidth: true,
	chatLineWidthBounded: true,
	fileLineWidthBounded: true,
	voiceInputEnabled: true,
	customLayoutPresets: true,
	favoriteModels: true,
	defaultModel: true,
	defaultEffort: true,
	reviewModel: true,
	reviewEffort: true,
	reviewAutoFix: true,
	reviewAutoFixRounds: true,
	agentReviewEnabled: true,
	subagentsEnabled: true,
	subagentMaxConcurrent: true,
	subagentAccess: true,
	subagentMaxDepth: true,
	subagentBackgroundCommands: true,
	subagentPeers: true,
	subagentTreeTurns: true,
	subagentTreeTurnsMax: true,
	subagentTreeCostUsd: true,
	subagentHostMaxConcurrent: true,
	subagentIsolatedMax: true,
	subagentIsolatedAgentApply: true,
	subagentStrongestModel: true,
	subagentFastModel: true,
	subagentAdvisorModel: true,
	jbcentralQuotaEnabled: true,
	jbcentralQuotaRefreshSeconds: true,
	settleIdleDays: true,
	worktreeDirectory: true,
	settledRemovalDays: true,
	projectsFolder: true,
	disabledSubagents: true,
	disabledExtensions: true,
	extensionSettings: true,
	otherAgentSkills: true,
	repeatHints: true,
	disabledPackages: true,
	locale: true,
	onboardingDismissed: true,
	interfaceFont: true,
	codeFont: true,
	codeFontSize: true,
	terminalFontSize: true,
	codeLigatures: true,
	fontWeightOffset: true,
	keybindings: true,
	pullRequestFilters: true,
	chatMessageOrder: true,
	layout: true,
	recentModels: true,
} satisfies Record<keyof RuntimeAppConfigUpdate, true>;

const SUBAGENT_CEILING_RULES: {
	[K in keyof AppConfigUpdate]?: [check: (value: unknown) => boolean, message: string];
} = {
	subagentAccess: [isSubagentAccess, "subagentAccess must be read-only, verify, isolated or edit"],
	subagentMaxDepth: [isSubagentDepth, "subagentMaxDepth must be a whole number from 1 to 4"],
	subagentBackgroundCommands: [
		(value) => typeof value === "boolean",
		"subagentBackgroundCommands must be a boolean",
	],
	subagentPeers: [(value) => typeof value === "boolean", "subagentPeers must be a boolean"],
	subagentTreeTurns: [
		isSubagentTreeTurns,
		"subagentTreeTurns must be a whole number from 1 to 10000, or null",
	],
	subagentTreeTurnsMax: [
		isSubagentTreeTurnsMax,
		"subagentTreeTurnsMax must be a whole number from 1 to 10000",
	],
	subagentTreeCostUsd: [
		isSubagentTreeCostUsd,
		"subagentTreeCostUsd must be a dollar amount from 0.01 to 10000, or null",
	],
	subagentHostMaxConcurrent: [
		isSubagentHostMaxConcurrent,
		"subagentHostMaxConcurrent must be a whole number from 1 to 64",
	],
	subagentIsolatedMax: [
		isSubagentIsolatedMax,
		"subagentIsolatedMax must be a whole number from 1 to 32",
	],
	subagentIsolatedAgentApply: [
		(value) => typeof value === "boolean",
		"subagentIsolatedAgentApply must be a boolean",
	],
	subagentStrongestModel: [isSubagentTierModel, 'subagentStrongestModel must be "auto" or a model'],
	subagentFastModel: [isSubagentTierModel, 'subagentFastModel must be "auto" or a model'],
	subagentAdvisorModel: [
		isSubagentAdvisorModel,
		'subagentAdvisorModel must be "strongest-other-provider", "strongest-same-provider" or a model',
	],
};

function validateSubagentCeiling(update: AppConfigUpdate): void {
	for (const [key, rule] of Object.entries(SUBAGENT_CEILING_RULES)) {
		const value: unknown = Reflect.get(update, key);
		if (rule && value !== undefined && !rule[0](value)) throw new Error(rule[1]);
	}
}

function isHostProjectsFolder(value: unknown): value is string {
	if (!isProjectsFolder(value)) return false;
	const path = value.trim();
	if (path === "~" || path.startsWith("~/")) return true;
	if (path.startsWith("~\\")) return process.platform === "win32";
	return isAbsolute(path);
}

function isHostWorktreeDirectory(value: unknown): value is string {
	return isWorktreeDirectory(value) && isAbsolute(value.trim());
}

function assertUpdateShape(update: unknown): void {
	if (typeof update !== "object" || update === null || Array.isArray(update)) {
		throw new Error("settings update must be an object");
	}
	const unknownKey = Object.keys(update).find((key) => !Object.hasOwn(ACCEPTED_UPDATE_KEYS, key));
	if (unknownKey !== undefined) throw new Error(`Unknown setting: ${unknownKey}`);
}

function validateFavoriteModels(value: unknown): WireModel[] {
	if (!Array.isArray(value) || !value.every(isWireModelRef)) {
		throw new Error("favoriteModels must be a list of models");
	}
	return value.filter((model, index) => value.findIndex((m) => sameModel(m, model)) === index);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateExtensionSettings(value: unknown): ExtensionSettingValues {
	const invalid = () => new Error("extensionSettings must map extension names to boolean settings");
	if (!isPlainObject(value)) throw invalid();
	const result: ExtensionSettingValues = {};
	for (const [name, settings] of Object.entries(value)) {
		if (name.trim().length === 0 || !isPlainObject(settings)) throw invalid();
		const entries = Object.entries(settings);
		const flags = entries.filter(
			(entry): entry is [string, boolean] =>
				entry[0].trim().length > 0 && typeof entry[1] === "boolean",
		);
		if (flags.length !== entries.length) throw invalid();
		result[name] = Object.fromEntries(flags);
	}
	return result;
}

function mergeExtensionSettings(
	current: ExtensionSettingValues,
	update: ExtensionSettingValues,
): ExtensionSettingValues {
	const next: ExtensionSettingValues = { ...current };
	for (const [name, settings] of Object.entries(update)) {
		next[name] = { ...(current[name] ?? {}), ...settings };
	}
	return next;
}

function validatePullRequestFilters(value: unknown): Record<string, PullRequestFilter | null> {
	const invalid = () =>
		new Error("pullRequestFilters must map project ids to pull-request filters or null");
	if (!isPlainObject(value)) throw invalid();
	for (const [projectId, filter] of Object.entries(value)) {
		if (projectId.trim().length === 0 || (filter !== null && !isPullRequestFilter(filter))) {
			throw invalid();
		}
	}
	return value as Record<string, PullRequestFilter | null>;
}

function mergePullRequestFilters(
	current: Record<string, PullRequestFilter>,
	update: Record<string, PullRequestFilter | null>,
): Record<string, PullRequestFilter> {
	const next = { ...current };
	for (const [projectId, filter] of Object.entries(update)) {
		if (filter === null) delete next[projectId];
		else next[projectId] = filter;
	}
	return next;
}

function validateNameList(value: unknown, setting: string, noun: string): string[] {
	if (
		!Array.isArray(value) ||
		!value.every((name) => typeof name === "string" && name.trim().length > 0)
	) {
		throw new Error(`${setting} must be a list of ${noun}`);
	}
	return [...new Set(value as string[])];
}

function validateKeybindings(value: unknown): KeybindingOverrides {
	if (!isKeybindingOverrides(value)) {
		throw new CodedError(
			"KEYBINDINGS_INVALID",
			"keybindings must map command ids to lists of chords such as Mod+Alt+KeyS",
		);
	}
	return Object.fromEntries(
		Object.entries(value).map(([id, chords]) => [id, [...new Set(chords)]]),
	);
}

let publishSettings: SettingsPublisher | null = null;

export function setSettingsPublisher(fn: SettingsPublisher | null): void {
	publishSettings = fn;
}

let cached: AppConfig | null = null;

export function getConfig(): AppConfig {
	if (cached) return cached;
	const loaded = loadConfig();
	const customLayoutPresets = normalizeStoredCustomLayoutPresets(loaded.customLayoutPresets);
	cached = { ...loaded, customLayoutPresets };
	if (JSON.stringify(customLayoutPresets) !== JSON.stringify(loaded.customLayoutPresets)) {
		saveConfig(cached);
	}
	return cached;
}

export function updateConfig(partial: AppConfigUpdate): AppConfig {
	assertUpdateShape(partial);
	const runtimeUpdate: RuntimeAppConfigUpdate = { ...partial };
	delete runtimeUpdate.chatMessageOrder;
	delete runtimeUpdate.layout;
	for (const [name, value] of [
		["chatLineWidth", runtimeUpdate.chatLineWidth],
		["fileLineWidth", runtimeUpdate.fileLineWidth],
	] as const) {
		if (value !== undefined && !isLineWidth(value)) {
			throw new Error(
				`${name} must be a whole number from ${LINE_WIDTH_COLUMNS.min} to ${LINE_WIDTH_COLUMNS.max}`,
			);
		}
	}
	if (
		runtimeUpdate.questionPanelHeight !== undefined &&
		!isQuestionPanelHeight(runtimeUpdate.questionPanelHeight)
	) {
		throw new Error(
			`questionPanelHeight must be a whole number from ${QUESTION_PANEL_HEIGHT_PERCENT.min} to ${QUESTION_PANEL_HEIGHT_PERCENT.max}`,
		);
	}
	for (const [name, value] of [
		["chatLineWidthBounded", runtimeUpdate.chatLineWidthBounded],
		["fileLineWidthBounded", runtimeUpdate.fileLineWidthBounded],
		["voiceInputEnabled", runtimeUpdate.voiceInputEnabled],
		["analyticsEnabled", runtimeUpdate.analyticsEnabled],
		["analyticsConsentConfirmed", runtimeUpdate.analyticsConsentConfirmed],
		["notificationsEnabled", runtimeUpdate.notificationsEnabled],
		["reviewAutoFix", runtimeUpdate.reviewAutoFix],
		["agentReviewEnabled", runtimeUpdate.agentReviewEnabled],
		["onboardingDismissed", runtimeUpdate.onboardingDismissed],
		["codeLigatures", runtimeUpdate.codeLigatures],
		["otherAgentSkills", runtimeUpdate.otherAgentSkills],
		["repeatHints", runtimeUpdate.repeatHints],
	] as const) {
		if (value !== undefined && typeof value !== "boolean") {
			throw new Error(`${name} must be a boolean`);
		}
	}
	for (const [name, value] of [
		["interfaceFont", runtimeUpdate.interfaceFont],
		["codeFont", runtimeUpdate.codeFont],
	] as const) {
		if (value !== undefined && !isFontChoice(value)) {
			throw new Error(`${name} must be a font family or null plus up to 8 distinct fallbacks`);
		}
	}
	if (runtimeUpdate.codeFontSize !== undefined && !isCodeFontSize(runtimeUpdate.codeFontSize)) {
		throw new Error(
			`codeFontSize must be a whole number from ${CODE_FONT_SIZE.min} to ${CODE_FONT_SIZE.max}`,
		);
	}
	if (
		runtimeUpdate.terminalFontSize !== undefined &&
		runtimeUpdate.terminalFontSize !== null &&
		!isTerminalFontSize(runtimeUpdate.terminalFontSize)
	) {
		throw new Error(
			`terminalFontSize must be a whole number from ${TERMINAL_FONT_SIZE.min} to ${TERMINAL_FONT_SIZE.max}, or null`,
		);
	}
	if (
		runtimeUpdate.fontWeightOffset !== undefined &&
		!isFontWeightOffset(runtimeUpdate.fontWeightOffset)
	) {
		throw new Error(
			`fontWeightOffset must be a multiple of ${FONT_WEIGHT_OFFSET.step} from ${FONT_WEIGHT_OFFSET.min} to ${FONT_WEIGHT_OFFSET.max}`,
		);
	}
	if (
		runtimeUpdate.analyticsConsentConfirmed !== undefined &&
		runtimeUpdate.analyticsEnabled === undefined
	) {
		throw new Error("analytics consent must include the sharing preference");
	}
	const {
		worktreeDirectory,
		defaultModel,
		defaultEffort,
		reviewModel,
		reviewEffort,
		favoriteModels,
		recentModels: _hostOwnedRecentModels,
		customLayoutPresets,
		subagentsEnabled,
		theme,
		themeMode,
		systemThemePair,
		jbcentralQuotaEnabled,
		jbcentralQuotaRefreshSeconds,
		disabledSubagents,
		disabledExtensions,
		extensionSettings,
		disabledPackages,
		keybindings,
		pullRequestFilters,
		...rest
	} = runtimeUpdate;
	const pullRequestFiltersUpdate =
		pullRequestFilters === undefined ? undefined : validatePullRequestFilters(pullRequestFilters);
	const nextKeybindings = keybindings === undefined ? undefined : validateKeybindings(keybindings);
	const extensionSettingsUpdate =
		extensionSettings === undefined ? undefined : validateExtensionSettings(extensionSettings);
	const nextDisabledSubagents =
		disabledSubagents === undefined
			? undefined
			: validateNameList(disabledSubagents, "disabledSubagents", "agent names");
	const nextDisabledExtensions =
		disabledExtensions === undefined
			? undefined
			: validateNameList(disabledExtensions, "disabledExtensions", "extension names");
	const nextDisabledPackages =
		disabledPackages === undefined
			? undefined
			: validateNameList(disabledPackages, "disabledPackages", "package identities");
	for (const [name, value] of [
		["defaultModel", defaultModel],
		["reviewModel", reviewModel],
	] as const) {
		if (value !== undefined && value !== null && !isWireModelRef(value)) {
			throw new Error(`${name} must be a model or null`);
		}
	}
	if (subagentsEnabled !== undefined && typeof subagentsEnabled !== "boolean") {
		throw new Error("subagentsEnabled must be a boolean");
	}
	if (
		runtimeUpdate.reviewAutoFixRounds !== undefined &&
		!isReviewAutoFixRounds(runtimeUpdate.reviewAutoFixRounds)
	) {
		throw new Error(
			`reviewAutoFixRounds must be a whole number from ${REVIEW_AUTO_FIX_ROUNDS.min} to ${REVIEW_AUTO_FIX_ROUNDS.max}`,
		);
	}
	if (
		runtimeUpdate.subagentMaxConcurrent !== undefined &&
		!isSubagentMaxConcurrent(runtimeUpdate.subagentMaxConcurrent)
	) {
		throw new Error("subagentMaxConcurrent must be a whole number from 1 to 16");
	}
	validateSubagentCeiling(runtimeUpdate);
	if (jbcentralQuotaEnabled !== undefined && typeof jbcentralQuotaEnabled !== "boolean") {
		throw new Error("jbcentralQuotaEnabled must be a boolean");
	}
	if (
		runtimeUpdate.terminalWindowsShell !== undefined &&
		!isTerminalWindowsShell(runtimeUpdate.terminalWindowsShell)
	) {
		throw new Error("terminalWindowsShell must be auto, pwsh, powershell, or cmd");
	}
	if (
		runtimeUpdate.terminalReplayKb !== undefined &&
		!Number.isFinite(runtimeUpdate.terminalReplayKb)
	) {
		throw new Error("terminalReplayKb must be a finite number");
	}
	if (
		runtimeUpdate.composerGrowthLimit !== undefined &&
		!isComposerGrowthLimit(runtimeUpdate.composerGrowthLimit)
	) {
		throw new Error(`composerGrowthLimit must be one of ${COMPOSER_GROWTH_LIMITS.join(", ")}`);
	}
	if (
		jbcentralQuotaRefreshSeconds !== undefined &&
		!isJbcentralQuotaRefreshSeconds(jbcentralQuotaRefreshSeconds)
	) {
		throw new Error("jbcentralQuotaRefreshSeconds must be a whole number from 1 to 3600");
	}
	if (
		runtimeUpdate.settleIdleDays !== undefined &&
		!isSettleIdleDays(runtimeUpdate.settleIdleDays)
	) {
		throw new Error("settleIdleDays must be a whole number of days from 1 to 365, or null");
	}
	if (
		runtimeUpdate.worktreeDirectory !== undefined &&
		runtimeUpdate.worktreeDirectory !== null &&
		!isHostWorktreeDirectory(runtimeUpdate.worktreeDirectory)
	) {
		throw new CodedError(
			"WORKTREE_DIRECTORY_INVALID",
			"worktreeDirectory must be an absolute host folder or null",
		);
	}
	if (
		runtimeUpdate.settledRemovalDays !== undefined &&
		!isSettledRemovalDays(runtimeUpdate.settledRemovalDays)
	) {
		throw new Error("settledRemovalDays must be a whole number of days from 1 to 365, or null");
	}
	if (
		runtimeUpdate.projectsFolder !== undefined &&
		!isHostProjectsFolder(runtimeUpdate.projectsFolder)
	) {
		throw new CodedError(
			"PROJECTS_FOLDER_INVALID",
			"projectsFolder must be an absolute host folder or start with ~/",
		);
	}
	if (runtimeUpdate.locale !== undefined && !isLocalePreference(runtimeUpdate.locale)) {
		throw new Error('locale must be "system" or a canonical BCP-47 language tag');
	}
	if (themeMode !== undefined && !isThemeMode(themeMode)) {
		throw new Error("themeMode must be fixed or system");
	}
	if (systemThemePair !== undefined && !isSystemThemePair(systemThemePair)) {
		throw new Error("systemThemePair must contain light and dark theme ids");
	}
	const current = getConfig();
	if (
		runtimeUpdate.analyticsEnabled === true &&
		!current.analyticsEnabled &&
		current.analyticsConsentConfirmed &&
		runtimeUpdate.analyticsConsentConfirmed === undefined
	) {
		throw new Error("enabling additional analytics requires an explicit confirmation");
	}
	const nextThemeMode = themeMode ?? (theme !== undefined ? "fixed" : current.themeMode);
	const nextSystemThemePair =
		systemThemePair === undefined
			? current.systemThemePair
			: { light: systemThemePair.light, dark: systemThemePair.dark };
	if (nextThemeMode === "system" && !nextSystemThemePair) {
		throw new Error("system theme mode requires a complete pair");
	}
	const next: AppConfig = {
		...current,
		...rest,
		...(theme === undefined ? {} : { theme }),
		themeMode: nextThemeMode,
		...(nextSystemThemePair ? { systemThemePair: nextSystemThemePair } : {}),
		...(subagentsEnabled === undefined ? {} : { subagentsEnabled }),
		...(jbcentralQuotaEnabled === undefined ? {} : { jbcentralQuotaEnabled }),
		...(jbcentralQuotaRefreshSeconds === undefined ? {} : { jbcentralQuotaRefreshSeconds }),
		...(customLayoutPresets === undefined
			? {}
			: { customLayoutPresets: validateCustomLayoutPresets(customLayoutPresets) }),
		...(favoriteModels === undefined
			? {}
			: { favoriteModels: validateFavoriteModels(favoriteModels) }),
		...(nextDisabledSubagents === undefined ? {} : { disabledSubagents: nextDisabledSubagents }),
		...(nextDisabledExtensions === undefined ? {} : { disabledExtensions: nextDisabledExtensions }),
		...(extensionSettingsUpdate === undefined
			? {}
			: {
					extensionSettings: mergeExtensionSettings(
						current.extensionSettings ?? {},
						extensionSettingsUpdate,
					),
				}),
		...(nextDisabledPackages === undefined ? {} : { disabledPackages: nextDisabledPackages }),
		...(worktreeDirectory !== undefined && worktreeDirectory !== null
			? { worktreeDirectory: worktreeDirectory.trim() }
			: {}),
		...(nextKeybindings === undefined ? {} : { keybindings: nextKeybindings }),
		...(pullRequestFiltersUpdate === undefined
			? {}
			: {
					pullRequestFilters: mergePullRequestFilters(
						current.pullRequestFilters ?? {},
						pullRequestFiltersUpdate,
					),
				}),
		...(runtimeUpdate.projectsFolder === undefined
			? {}
			: { projectsFolder: runtimeUpdate.projectsFolder.trim() }),
	};
	if (worktreeDirectory === null) delete next.worktreeDirectory;
	if (defaultModel !== undefined) {
		if (defaultModel === null) delete next.defaultModel;
		else next.defaultModel = defaultModel;
	}
	if (defaultEffort !== undefined) {
		if (defaultEffort === null) delete next.defaultEffort;
		else next.defaultEffort = defaultEffort;
	}
	if (reviewModel !== undefined) {
		if (reviewModel === null) delete next.reviewModel;
		else next.reviewModel = reviewModel;
	}
	if (reviewEffort !== undefined) {
		if (reviewEffort === null) delete next.reviewEffort;
		else next.reviewEffort = reviewEffort;
	}
	saveConfig(next);
	cached = next;
	publishSettings?.(next, runtimeUpdate);
	return next;
}

export function setSubagentEnabled(name: string, enabled: boolean): AppConfig {
	if (typeof name !== "string" || !name.trim()) {
		throw new Error("subagent name must be a non-blank string");
	}
	if (typeof enabled !== "boolean") {
		throw new Error("subagent enabled must be a boolean");
	}
	const without = getConfig().disabledSubagents.filter((candidate) => candidate !== name);
	return updateConfig({ disabledSubagents: enabled ? without : [...without, name] });
}

/** Records an explicit model choice at the head of `recentModels` (deduped, capped), then publishes. */
export function noteRecentModel(model: WireModel): AppConfig {
	const current = getConfig();
	const recentModels = [
		model,
		...current.recentModels.filter((candidate) => !sameModel(candidate, model)),
	].slice(0, RECENT_MODELS_LIMIT);
	const next: AppConfig = { ...current, recentModels };
	saveConfig(next);
	cached = next;
	publishSettings?.(next, {});
	return next;
}

export function markProjectsFolderNoticeShown(): AppConfig {
	const current = getConfig();
	if (current.projectsFolderNoticeShown) return current;
	const next: AppConfig = { ...current, projectsFolderNoticeShown: true };
	saveConfig(next);
	cached = next;
	publishSettings?.(next, {});
	return next;
}

export function resetConfigCache(): void {
	cached = null;
}
