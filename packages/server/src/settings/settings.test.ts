import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AppConfig,
	type AppConfigUpdate,
	DEFAULT_CONFIG,
	type LayoutPreset,
	subagentRoleDefaults,
} from "@thinkrail/contracts";
import { validateCustomLayoutPresets } from "./layoutPresets";
import {
	getConfig,
	markProjectsFolderNoticeShown,
	noteRecentModel,
	resetConfigCache,
	type SettingsPublisher,
	setSettingsPublisher,
	setSubagentEnabled,
	updateConfig,
} from "./settings";

let dataDir: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;

function preset(id = "custom"): LayoutPreset {
	return {
		id,
		name: id,
		center: { kind: "group", id: `${id}-center` },
		left: {
			visible: true,
			width: 0.2,
			groups: [{ id: `${id}-left`, weight: 1, folded: false, tools: [] }],
		},
		right: { visible: false, width: 0.2, groups: [] },
		bottom: {
			visible: true,
			height: 0.3,
			alignment: "center",
			groups: [{ id: `${id}-bottom`, weight: 1, folded: false, tools: [] }],
		},
	};
}

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-settings-test-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	resetConfigCache();
});

afterEach(() => {
	setSettingsPublisher(null);
	resetConfigCache();
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
});

test("getConfig falls back to DEFAULT_CONFIG when no config.json exists", () => {
	expect(getConfig()).toEqual(DEFAULT_CONFIG);
});

test.each([true, false])(
	"legacy analytics preference %s seeds selection without consent",
	(enabled) => {
		writeFileSync(join(dataDir, "config.json"), JSON.stringify({ analyticsEnabled: enabled }));
		expect(getConfig()).toMatchObject({
			analyticsEnabled: enabled,
			analyticsConsentConfirmed: false,
		});
		updateConfig({ theme: "light" });
		resetConfigCache();
		expect(getConfig()).toMatchObject({
			analyticsEnabled: enabled,
			analyticsConsentConfirmed: false,
		});
	},
);

test("new and malformed analytics config defaults off and unconfirmed", () => {
	expect(getConfig()).toMatchObject({ analyticsEnabled: false, analyticsConsentConfirmed: false });
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ analyticsEnabled: "yes", analyticsConsentConfirmed: "true" }),
	);
	resetConfigCache();
	expect(getConfig()).toMatchObject({ analyticsEnabled: false, analyticsConsentConfirmed: false });
});

test.each([true, false])(
	"explicit analytics choice %s persists and broadcasts atomically",
	(enabled) => {
		const published: AppConfig[] = [];
		setSettingsPublisher((config) => published.push(config));
		updateConfig({ analyticsEnabled: enabled, analyticsConsentConfirmed: true });
		expect(published).toHaveLength(1);
		expect(published[0]).toMatchObject({
			analyticsEnabled: enabled,
			analyticsConsentConfirmed: true,
		});
		resetConfigCache();
		expect(getConfig()).toMatchObject({
			analyticsEnabled: enabled,
			analyticsConsentConfirmed: true,
		});
	},
);

test("preference-only updates cannot infer expanded consent", () => {
	updateConfig({ analyticsEnabled: true });
	expect(getConfig()).toMatchObject({ analyticsEnabled: true, analyticsConsentConfirmed: false });
});

test("a legacy preference-only write cannot re-enable additional data after a declined decision", () => {
	updateConfig({ analyticsEnabled: false, analyticsConsentConfirmed: true });
	expect(() => updateConfig({ analyticsEnabled: true })).toThrow("explicit confirmation");
	expect(getConfig()).toMatchObject({ analyticsEnabled: false, analyticsConsentConfirmed: true });
	updateConfig({ analyticsEnabled: true, analyticsConsentConfirmed: true });
	updateConfig({ analyticsEnabled: false });
	expect(() => updateConfig({ analyticsEnabled: true })).toThrow("explicit confirmation");
});

test("invalid or incomplete consent updates leave disk, cache and broadcasts unchanged", () => {
	updateConfig({ analyticsEnabled: false, analyticsConsentConfirmed: false });
	const before = readFileSync(join(dataDir, "config.json"), "utf8");
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const invalidPreference: AppConfigUpdate = { theme: "light" };
	Reflect.set(invalidPreference, "analyticsEnabled", "yes");
	const invalidConfirmation: AppConfigUpdate = { analyticsEnabled: true };
	Reflect.set(invalidConfirmation, "analyticsConsentConfirmed", "yes");
	for (const update of [
		invalidPreference,
		invalidConfirmation,
		{ analyticsConsentConfirmed: true },
	]) {
		expect(() => updateConfig(update)).toThrow();
	}
	expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe(before);
	expect(getConfig()).toMatchObject({ analyticsEnabled: false, analyticsConsentConfirmed: false });
	expect(published).toEqual([]);
});

test("failed consent persistence never updates the cached choice or publishes it", () => {
	const current = getConfig();
	mkdirSync(join(dataDir, "config.json"));
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	expect(() => updateConfig({ analyticsEnabled: true, analyticsConsentConfirmed: true })).toThrow();
	expect(getConfig()).toBe(current);
	expect(published).toEqual([]);
});

test("updateConfig merges, persists an opaque theme id, and returns the merged config", () => {
	const opaqueTheme = "acme.solarized";
	const next = updateConfig({ theme: opaqueTheme });
	expect(next.theme).toBe(opaqueTheme);
	const onDisk = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
	expect(onDisk.theme).toBe(opaqueTheme);
	expect(getConfig().theme).toBe(opaqueTheme);
});

test("legacy theme config defaults to fixed mode without a system pair", () => {
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ theme: "light" }));
	resetConfigCache();
	const config = getConfig();
	expect(config.theme).toBe("light");
	expect(config.themeMode).toBe("fixed");
	expect(config.systemThemePair).toBeUndefined();
});

test("stored theme mode and pair normalize without interpreting opaque ids", () => {
	const pair = { light: "acme.light", dark: "acme.dark" };
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, themeMode: "system", systemThemePair: pair }),
	);
	resetConfigCache();
	expect(getConfig()).toMatchObject({ themeMode: "system", systemThemePair: pair });

	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, themeMode: "system", systemThemePair: { light: 1 } }),
	);
	resetConfigCache();
	const malformed = getConfig();
	expect(malformed.themeMode).toBe("fixed");
	expect(malformed.systemThemePair).toBeUndefined();

	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, themeMode: "future", systemThemePair: pair }),
	);
	resetConfigCache();
	const dormant = getConfig();
	expect(dormant.themeMode).toBe("fixed");
	expect(dormant.systemThemePair).toEqual(pair);
});

test("system mode requires a complete pair and replaces it atomically", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	expect(() => updateConfig({ themeMode: "system" })).toThrow(
		"system theme mode requires a complete pair",
	);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);

	const first = { light: "first.light", dark: "first.dark" };
	const second = { light: "second.light", dark: "second.dark" };
	expect(updateConfig({ themeMode: "system", systemThemePair: first })).toMatchObject({
		themeMode: "system",
		systemThemePair: first,
	});
	expect(updateConfig({ systemThemePair: second }).systemThemePair).toEqual(second);
});

test("invalid theme updates are rejected and a legacy theme choice exits system mode", () => {
	const pair = { light: "light", dark: "dark" };
	updateConfig({ themeMode: "system", systemThemePair: pair });
	const before = getConfig();
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));

	expect(() => updateConfig({ themeMode: "automatic" } as unknown as AppConfigUpdate)).toThrow(
		"themeMode must be fixed or system",
	);
	expect(() =>
		updateConfig({ systemThemePair: { light: "light" } } as unknown as AppConfigUpdate),
	).toThrow("systemThemePair must contain light and dark theme ids");
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);

	const fixed = updateConfig({ theme: "acme.fixed" });
	expect(fixed.theme).toBe("acme.fixed");
	expect(fixed.themeMode).toBe("fixed");
	expect(fixed.systemThemePair).toEqual(pair);
});

test("updateConfig publishes both the merged config and the successful applied update", () => {
	const seen: Array<{ config: AppConfig; update: AppConfigUpdate }> = [];
	const publisher: SettingsPublisher = (config, update) => seen.push({ config, update });
	setSettingsPublisher(publisher);
	const config = updateConfig({ theme: "acme.broadcast" });
	expect(seen).toEqual([{ config, update: { theme: "acme.broadcast" } }]);
});

test("a null publisher makes updates silent no-ops (still persisted)", () => {
	setSettingsPublisher(null);
	expect(() => updateConfig({ theme: "acme.silent" })).not.toThrow();
	expect(existsSync(join(dataDir, "config.json"))).toBe(true);
});

test("loadConfig degrades a partial/corrupt file over DEFAULT_CONFIG", () => {
	writeFileSync(join(dataDir, "config.json"), "{ not json");
	resetConfigCache();
	expect(getConfig()).toEqual(DEFAULT_CONFIG);
});

test("an older host preserves unknown top-level config extensions when updating a known field", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, futureSetting: { mode: "new" } }),
	);
	resetConfigCache();
	updateConfig({ theme: "acme.changed" });
	const onDisk = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
	expect(onDisk.futureSetting).toEqual({ mode: "new" });
});

test("an unknown update key rejects the whole update before persistence or broadcast", () => {
	writeFileSync(join(dataDir, "config.json"), JSON.stringify(DEFAULT_CONFIG));
	resetConfigCache();
	const before = getConfig();
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));

	expect(() => updateConfig({ futureSetting: true } as unknown as AppConfigUpdate)).toThrow(
		"Unknown setting: futureSetting",
	);
	expect(() =>
		updateConfig({ theme: "acme.dark", futureSetting: 1 } as unknown as AppConfigUpdate),
	).toThrow("Unknown setting: futureSetting");
	expect(() => updateConfig(JSON.parse('{"__proto__":{"theme":"x"}}') as AppConfigUpdate)).toThrow(
		"Unknown setting: __proto__",
	);
	expect(() => updateConfig({ toString: "x" } as unknown as AppConfigUpdate)).toThrow(
		"Unknown setting: toString",
	);

	expect(getConfig()).toEqual(before);
	expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"))).toEqual(before);
	expect(published).toEqual([]);
});

test.each([
	["a string", "theme"],
	["an array", ["theme"]],
	["null", null],
	["undefined", undefined],
])("a non-object update (%s) is rejected", (_label, update) => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	expect(() => updateConfig(update as unknown as AppConfigUpdate)).toThrow(
		"settings update must be an object",
	);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);
	expect(published).toEqual([]);
});

test("empty and multi-key valid updates persist and publish", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	expect(updateConfig({})).toEqual(DEFAULT_CONFIG);
	const next = updateConfig({
		theme: "acme.dark",
		chatLineWidth: 100,
		reviewAutoFix: false,
		defaultEffort: "high",
		subagentsEnabled: false,
	});
	expect(next).toMatchObject({
		theme: "acme.dark",
		chatLineWidth: 100,
		reviewAutoFix: false,
		defaultEffort: "high",
		subagentsEnabled: false,
	});
	expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"))).toEqual({
		...next,
		configVersion: 1,
	});
	expect(published).toEqual([DEFAULT_CONFIG, next]);
});

test("loadConfig replaces an invalid composer growth preset with the default", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, composerGrowthLimit: "enormous" }),
	);
	resetConfigCache();
	expect(getConfig()).toHaveProperty("composerGrowthLimit", "half-chat");
});

test("retired chat message order is stripped from disk and stale updates", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, chatMessageOrder: "newest-first" }),
	);
	resetConfigCache();
	expect(getConfig()).not.toHaveProperty("chatMessageOrder");

	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const staleUpdate = { chatMessageOrder: "newest-first" } as AppConfigUpdate;
	const next = updateConfig(staleUpdate);
	expect(next).not.toHaveProperty("chatMessageOrder");
	expect(published).toHaveLength(1);
	expect(published[0]).not.toHaveProperty("chatMessageOrder");
	const onDisk = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
	expect(onDisk).not.toHaveProperty("chatMessageOrder");
});

test("reviewAutoFix defaults off; an old config without it loads the default; toggling on round-trips", () => {
	expect(DEFAULT_CONFIG.reviewAutoFix).toBe(false);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ theme: "dark" }));
	resetConfigCache();
	expect(getConfig().reviewAutoFix).toBe(false);
	const next = updateConfig({ reviewAutoFix: true });
	expect(next.reviewAutoFix).toBe(true);
	resetConfigCache();
	expect(getConfig().reviewAutoFix).toBe(true);
});

test("reviewAutoFixRounds defaults to 3; an old or malformed value loads the default; out-of-range updates reject", () => {
	expect(DEFAULT_CONFIG.reviewAutoFixRounds).toBe(3);
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ theme: "dark", reviewAutoFixRounds: 99 }),
	);
	resetConfigCache();
	expect(getConfig().reviewAutoFixRounds).toBe(3);
	expect(updateConfig({ reviewAutoFixRounds: 5 }).reviewAutoFixRounds).toBe(5);
	resetConfigCache();
	expect(getConfig().reviewAutoFixRounds).toBe(5);
	for (const bad of [0, 11, 2.5, "3"]) {
		expect(() => updateConfig({ reviewAutoFixRounds: bad as number })).toThrow(
			"reviewAutoFixRounds",
		);
	}
	expect(getConfig().reviewAutoFixRounds).toBe(5);
});

test("agentReviewEnabled defaults off; an old config loads the default; toggling on round-trips; non-boolean rejected", () => {
	expect(DEFAULT_CONFIG.agentReviewEnabled).toBe(false);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ theme: "dark" }));
	resetConfigCache();
	expect(getConfig().agentReviewEnabled).toBe(false);
	const next = updateConfig({ agentReviewEnabled: true });
	expect(next.agentReviewEnabled).toBe(true);
	resetConfigCache();
	expect(getConfig().agentReviewEnabled).toBe(true);
	const invalid = { agentReviewEnabled: "nope" } as unknown as AppConfigUpdate;
	expect(() => updateConfig(invalid)).toThrow("agentReviewEnabled must be a boolean");
});

test("otherAgentSkills is off for a new install, and every config it writes keeps it off", () => {
	expect(DEFAULT_CONFIG.otherAgentSkills).toBe(false);
	resetConfigCache();
	expect(getConfig().otherAgentSkills).toBe(false);
	updateConfig({ agentReviewEnabled: true });
	resetConfigCache();
	expect(getConfig().otherAgentSkills).toBe(false);
});

test("otherAgentSkills stays on for a config that predates it; opting out round-trips; non-boolean rejected", () => {
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ theme: "dark" }));
	resetConfigCache();
	expect(getConfig().otherAgentSkills).toBe(true);
	expect(updateConfig({ otherAgentSkills: false }).otherAgentSkills).toBe(false);
	resetConfigCache();
	expect(getConfig().otherAgentSkills).toBe(false);
	const invalid = { otherAgentSkills: 1 } as unknown as AppConfigUpdate;
	expect(() => updateConfig(invalid)).toThrow("otherAgentSkills must be a boolean");
});

test("onboardingDismissed defaults off; an old config loads the default; dismissing round-trips; non-boolean rejected", () => {
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ theme: "dark" }));
	resetConfigCache();
	expect(getConfig().onboardingDismissed).toBe(false);
	expect(updateConfig({ onboardingDismissed: true }).onboardingDismissed).toBe(true);
	resetConfigCache();
	expect(getConfig().onboardingDismissed).toBe(true);
	const invalid = { onboardingDismissed: "yes" } as unknown as AppConfigUpdate;
	expect(() => updateConfig(invalid)).toThrow("onboardingDismissed must be a boolean");
});

test("subagents default on; an old config inherits that default; toggling off round-trips", () => {
	expect(DEFAULT_CONFIG.subagentsEnabled).toBe(true);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ theme: "dark" }));
	resetConfigCache();
	expect(getConfig().subagentsEnabled).toBe(true);
	const next = updateConfig({ subagentsEnabled: false });
	expect(next.subagentsEnabled).toBe(false);
	resetConfigCache();
	expect(getConfig().subagentsEnabled).toBe(false);
});

test("the subagent limit defaults to 4, round-trips, and a malformed stored value falls back", () => {
	expect(DEFAULT_CONFIG.subagentMaxConcurrent).toBe(4);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ subagentMaxConcurrent: 40 }));
	resetConfigCache();
	expect(getConfig().subagentMaxConcurrent).toBe(4);
	expect(updateConfig({ subagentMaxConcurrent: 8 }).subagentMaxConcurrent).toBe(8);
	resetConfigCache();
	expect(getConfig().subagentMaxConcurrent).toBe(8);
});

test("disabled extensions default empty, round-trip deduped, and keep unknown names", () => {
	expect(DEFAULT_CONFIG.disabledExtensions).toEqual([]);
	const published: AppConfigUpdate[] = [];
	setSettingsPublisher((_config, applied) => published.push(applied));
	expect(getConfig().disabledExtensions).toEqual([]);
	const next = updateConfig({ disabledExtensions: ["visualize", "retired", "visualize"] });
	expect(next.disabledExtensions).toEqual(["visualize", "retired"]);
	expect(published.at(-1)?.disabledExtensions).toEqual(["visualize", "retired", "visualize"]);
	resetConfigCache();
	expect(getConfig().disabledExtensions).toEqual(["visualize", "retired"]);
	expect(updateConfig({ disabledExtensions: [] }).disabledExtensions).toEqual([]);
});

test("a malformed disabled-extensions update is rejected; a malformed stored list keeps valid names", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	for (const value of ["visualize", [""], ["  "], [1], null]) {
		const invalid = { disabledExtensions: value } as unknown as AppConfigUpdate;
		expect(() => updateConfig(invalid)).toThrow(
			"disabledExtensions must be a list of extension names",
		);
	}
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);

	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ disabledExtensions: ["visualize", 3, "", "visualize"] }),
	);
	resetConfigCache();
	expect(getConfig().disabledExtensions).toEqual(["visualize"]);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ disabledExtensions: "visualize" }));
	resetConfigCache();
	expect(getConfig().disabledExtensions).toEqual([]);
});

test("disabled subagents default empty, round-trip deduped, and keep unknown names", () => {
	expect(DEFAULT_CONFIG.disabledSubagents).toEqual([]);
	const published: AppConfigUpdate[] = [];
	setSettingsPublisher((_config, applied) => published.push(applied));
	expect(getConfig().disabledSubagents).toEqual([]);
	const next = updateConfig({ disabledSubagents: ["scout", "retired", "scout"] });
	expect(next.disabledSubagents).toEqual(["scout", "retired"]);
	expect(published.at(-1)?.disabledSubagents).toEqual(["scout", "retired", "scout"]);
	resetConfigCache();
	expect(getConfig().disabledSubagents).toEqual(["scout", "retired"]);
	expect(updateConfig({ disabledSubagents: [] }).disabledSubagents).toEqual([]);
});

test("a malformed disabled-subagents update is rejected; a malformed stored list keeps valid names", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	for (const value of ["scout", [""], ["  "], [1], null]) {
		const invalid = { disabledSubagents: value } as unknown as AppConfigUpdate;
		expect(() => updateConfig(invalid)).toThrow("disabledSubagents must be a list of agent names");
	}
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);

	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ disabledSubagents: ["scout", 3, "", "scout"] }),
	);
	resetConfigCache();
	expect(getConfig().disabledSubagents).toEqual(["scout"]);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ disabledSubagents: "scout" }));
	resetConfigCache();
	expect(getConfig().disabledSubagents).toEqual([]);
});

test("keybindings replace the whole map, keep unknown command ids and empty unbinds, and dedupe chords", () => {
	expect(DEFAULT_CONFIG.keybindings).toEqual({});
	const published: AppConfigUpdate[] = [];
	setSettingsPublisher((_config, applied) => published.push(applied));
	updateConfig({ keybindings: { "search.open": ["Mod+Alt+KeyS"] } });
	const next = updateConfig({
		keybindings: {
			"group.splitRight": ["Ctrl+Alt+ArrowLeft", "Ctrl+Alt+ArrowLeft"],
			"retired-extension.command": ["F6"],
			"tab.close": [],
		},
	});
	expect(next.keybindings).toEqual({
		"group.splitRight": ["Ctrl+Alt+ArrowLeft"],
		"retired-extension.command": ["F6"],
		"tab.close": [],
	});
	expect(published.at(-1)?.keybindings?.["group.splitRight"]).toEqual([
		"Ctrl+Alt+ArrowLeft",
		"Ctrl+Alt+ArrowLeft",
	]);
	resetConfigCache();
	expect(getConfig().keybindings).toEqual(next.keybindings);
	expect(updateConfig({ keybindings: {} }).keybindings).toEqual({});
});

test("a malformed keybindings update is rejected whole with a code; nothing persists or publishes", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	for (const value of [
		null,
		[],
		{ "search.open": "Mod+KeyK" },
		{ "search.open": ["Mod+k"] },
		{ "search.open": ["Alt+Mod+KeyK"] },
		{ "search.open": ["Mod+ShiftLeft"] },
		{ "search.open": ["Mod+KeyK", 3] },
		{ "": ["Mod+KeyK"] },
	]) {
		const invalid = { keybindings: value } as unknown as AppConfigUpdate;
		let thrown: unknown;
		try {
			updateConfig(invalid);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toMatchObject({
			code: "KEYBINDINGS_INVALID",
			message: "keybindings must map command ids to lists of chords such as Mod+Alt+KeyS",
		});
	}
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);
});

test("stored keybindings drop malformed chords and entries but keep unknown ids and explicit unbinds", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			keybindings: {
				"search.open": ["Mod+KeyK", "mod+k", "Mod+KeyK", 7],
				"retired.command": ["Mod+Shift+KeyR"],
				"tab.close": [],
				"view.files": ["Shift+Mod+KeyE"],
				"view.changes": "Mod+Shift+KeyG",
				" ": ["F6"],
			},
		}),
	);
	resetConfigCache();
	expect(getConfig().keybindings).toEqual({
		"search.open": ["Mod+KeyK"],
		"retired.command": ["Mod+Shift+KeyR"],
		"tab.close": [],
	});
	for (const stored of [null, ["Mod+KeyK"], "Mod+KeyK"]) {
		writeFileSync(join(dataDir, "config.json"), JSON.stringify({ keybindings: stored }));
		resetConfigCache();
		expect(getConfig().keybindings).toEqual({});
	}
});

test("extension settings merge per extension and key, persist, and drop non-boolean stored values", () => {
	expect(DEFAULT_CONFIG.extensionSettings).toEqual({});
	const published: AppConfigUpdate[] = [];
	setSettingsPublisher((_config, applied) => published.push(applied));
	expect(getConfig().extensionSettings).toEqual({});
	updateConfig({ extensionSettings: { "ask-user-question": { richPreviews: false } } });
	const next = updateConfig({
		extensionSettings: { "ask-user-question": { other: true }, retired: { flag: true } },
	});
	expect(next.extensionSettings).toEqual({
		"ask-user-question": { richPreviews: false, other: true },
		retired: { flag: true },
	});
	expect(published.at(-1)?.extensionSettings).toEqual({
		"ask-user-question": { other: true },
		retired: { flag: true },
	});
	resetConfigCache();
	expect(getConfig().extensionSettings["ask-user-question"]).toEqual({
		richPreviews: false,
		other: true,
	});

	for (const value of [null, [], { x: true }, { x: { flag: "yes" } }, { "": { flag: true } }]) {
		const invalid = { extensionSettings: value } as unknown as AppConfigUpdate;
		expect(() => updateConfig(invalid)).toThrow(
			"extensionSettings must map extension names to boolean settings",
		);
	}

	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ extensionSettings: { a: { on: true, bad: "x" }, b: "nope", c: { bad: 1 } } }),
	);
	resetConfigCache();
	expect(getConfig().extensionSettings).toEqual({ a: { on: true } });
});

test("disabled packages default empty, round-trip deduped, and reject a malformed list", () => {
	expect(DEFAULT_CONFIG.disabledPackages).toEqual([]);
	expect(getConfig().disabledPackages).toEqual([]);
	const next = updateConfig({
		disabledPackages: ["npm:@acme/pi-jira", "local:/x", "npm:@acme/pi-jira"],
	});
	expect(next.disabledPackages).toEqual(["npm:@acme/pi-jira", "local:/x"]);
	resetConfigCache();
	expect(getConfig().disabledPackages).toEqual(["npm:@acme/pi-jira", "local:/x"]);
	for (const value of ["npm:x", [""], [1]]) {
		const invalid = { disabledPackages: value } as unknown as AppConfigUpdate;
		expect(() => updateConfig(invalid)).toThrow(
			"disabledPackages must be a list of package identities",
		);
	}
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ disabledPackages: ["npm:x", 3, ""] }),
	);
	resetConfigCache();
	expect(getConfig().disabledPackages).toEqual(["npm:x"]);
});

test("pull-request filters merge per project, forget with null, persist, and drop malformed values", () => {
	expect(DEFAULT_CONFIG.pullRequestFilters).toEqual({});
	expect(getConfig().pullRequestFilters).toEqual({});
	updateConfig({ pullRequestFilters: { p1: { scope: "mine", drafts: false } } });
	const next = updateConfig({
		pullRequestFilters: { p2: { scope: "all", drafts: true, author: "ada" } },
	});
	expect(next.pullRequestFilters).toEqual({
		p1: { scope: "mine", drafts: false },
		p2: { scope: "all", drafts: true, author: "ada" },
	});
	expect(updateConfig({ pullRequestFilters: { p1: null } }).pullRequestFilters).toEqual({
		p2: { scope: "all", drafts: true, author: "ada" },
	});
	resetConfigCache();
	expect(getConfig().pullRequestFilters).toEqual({
		p2: { scope: "all", drafts: true, author: "ada" },
	});
	for (const value of [
		[],
		"x",
		{ p: { scope: "closed", drafts: true } },
		{ p: { scope: "all" } },
	]) {
		const invalid = { pullRequestFilters: value } as unknown as AppConfigUpdate;
		expect(() => updateConfig(invalid)).toThrow(
			"pullRequestFilters must map project ids to pull-request filters or null",
		);
	}
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			pullRequestFilters: { a: { scope: "all", drafts: true }, b: { scope: "x" }, c: 1 },
		}),
	);
	resetConfigCache();
	expect(getConfig().pullRequestFilters).toEqual({ a: { scope: "all", drafts: true } });
});

test("an out-of-range subagent limit is rejected before persistence or broadcast", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	for (const value of [0, 17, 2.5, "4"]) {
		const invalid = { subagentMaxConcurrent: value } as unknown as AppConfigUpdate;
		expect(() => updateConfig(invalid)).toThrow(
			"subagentMaxConcurrent must be a whole number from 1 to 16",
		);
	}
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);
});

test("Windows shell updates reject unknown values before persistence or broadcast", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();

	expect(() =>
		updateConfig({ terminalWindowsShell: "future-shell" } as unknown as AppConfigUpdate),
	).toThrow("terminalWindowsShell must be auto, pwsh, powershell, or cmd");
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);

	expect(updateConfig({ terminalWindowsShell: "cmd" }).terminalWindowsShell).toBe("cmd");
	expect(published).toHaveLength(1);
	expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"))).toHaveProperty(
		"terminalWindowsShell",
		"cmd",
	);
});

test("replay budget and composer growth updates reject malformed values before persistence or broadcast", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();

	for (const terminalReplayKb of ["64", Number.NaN, Number.POSITIVE_INFINITY, null, true]) {
		expect(() => updateConfig({ terminalReplayKb } as unknown as AppConfigUpdate)).toThrow(
			"terminalReplayKb must be a finite number",
		);
	}
	for (const composerGrowthLimit of ["enormous", 3, { kind: "roomy" }, null]) {
		expect(() => updateConfig({ composerGrowthLimit } as unknown as AppConfigUpdate)).toThrow(
			"composerGrowthLimit must be one of compact, roomy, half-chat",
		);
	}
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);

	const next = updateConfig({ terminalReplayKb: 0, composerGrowthLimit: "compact" });
	expect(next).toMatchObject({ terminalReplayKb: 0, composerGrowthLimit: "compact" });
	expect(published).toEqual([next]);
	expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"))).toMatchObject({
		terminalReplayKb: 0,
		composerGrowthLimit: "compact",
	});
});

test("JetBrains quota preferences default, persist, and survive an old partial config", () => {
	expect(DEFAULT_CONFIG.jbcentralQuotaEnabled).toBe(true);
	expect(DEFAULT_CONFIG.jbcentralQuotaRefreshSeconds).toBe(30);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ theme: "dark" }));
	resetConfigCache();
	expect(getConfig()).toMatchObject({
		jbcentralQuotaEnabled: true,
		jbcentralQuotaRefreshSeconds: 30,
	});

	const next = updateConfig({
		jbcentralQuotaEnabled: false,
		jbcentralQuotaRefreshSeconds: 1,
	});
	expect(next).toMatchObject({
		jbcentralQuotaEnabled: false,
		jbcentralQuotaRefreshSeconds: 1,
	});
	resetConfigCache();
	expect(getConfig()).toMatchObject({
		jbcentralQuotaEnabled: false,
		jbcentralQuotaRefreshSeconds: 1,
	});
});

test("stored invalid JetBrains quota preferences fall back fieldwise", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			...DEFAULT_CONFIG,
			jbcentralQuotaEnabled: "yes",
			jbcentralQuotaRefreshSeconds: 0,
		}),
	);
	resetConfigCache();
	expect(getConfig()).toMatchObject({
		jbcentralQuotaEnabled: true,
		jbcentralQuotaRefreshSeconds: 30,
	});
});

test("invalid JetBrains quota updates are rejected before persistence or broadcast", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	for (const update of [
		{ jbcentralQuotaEnabled: "true" },
		{ jbcentralQuotaRefreshSeconds: 0 },
		{ jbcentralQuotaRefreshSeconds: 3601 },
		{ jbcentralQuotaRefreshSeconds: 1.5 },
		{ jbcentralQuotaRefreshSeconds: "30" },
	]) {
		expect(() => updateConfig(update as unknown as AppConfigUpdate)).toThrow();
		expect(getConfig()).toEqual(before);
	}
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);
});

test("line-width fields default independently when an older or malformed config is loaded", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			...DEFAULT_CONFIG,
			chatLineWidth: 39,
			fileLineWidth: 180,
			chatLineWidthBounded: "yes",
			fileLineWidthBounded: false,
			voiceInputEnabled: "no",
		}),
	);
	resetConfigCache();

	expect(getConfig()).toMatchObject({
		chatLineWidth: 80,
		fileLineWidth: 180,
		chatLineWidthBounded: true,
		fileLineWidthBounded: false,
		voiceInputEnabled: true,
	});
});

test("invalid line-width updates are rejected before persistence or broadcast", () => {
	const invalidUpdates = [
		{ chatLineWidth: 39 },
		{ fileLineWidth: 241 },
		{ chatLineWidth: 80.5 },
		{ fileLineWidth: Number.POSITIVE_INFINITY },
		{ chatLineWidthBounded: "true" },
		{ fileLineWidthBounded: 1 },
		{ voiceInputEnabled: "off" },
	];

	for (const update of invalidUpdates) {
		rmSync(join(dataDir, "config.json"), { force: true });
		resetConfigCache();
		const published: AppConfig[] = [];
		setSettingsPublisher((config) => published.push(config));
		const before = getConfig();

		expect(() => updateConfig(update as unknown as AppConfigUpdate)).toThrow();
		expect(getConfig()).toEqual(before);
		expect(published).toEqual([]);
		expect(existsSync(join(dataDir, "config.json"))).toBe(false);
	}
});

test("the question panel height persists a whole percent from 40 to 100 and rejects the rest", () => {
	expect(updateConfig({ questionPanelHeight: 85 }).questionPanelHeight).toBe(85);
	for (const questionPanelHeight of [39, 101, 72.5, "60"]) {
		const before = getConfig();
		expect(() => updateConfig({ questionPanelHeight } as unknown as AppConfigUpdate)).toThrow(
			"questionPanelHeight must be a whole number from 40 to 100",
		);
		expect(getConfig()).toEqual(before);
	}
});

test("an older or malformed config loads the default question panel height", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, questionPanelHeight: 150 }),
	);
	resetConfigCache();
	expect(getConfig().questionPanelHeight).toBe(70);

	const { questionPanelHeight: _omitted, ...older } = DEFAULT_CONFIG;
	writeFileSync(join(dataDir, "config.json"), JSON.stringify(older));
	resetConfigCache();
	expect(getConfig().questionPanelHeight).toBe(70);
	expect(getConfig()).toEqual(DEFAULT_CONFIG);
});

test("the old default question panel height 60 becomes 70 once; any other stored height is kept", () => {
	const stored = (config: Record<string, unknown>) => {
		writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
		resetConfigCache();
		return getConfig();
	};
	const onDisk = () => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));

	expect(stored({ ...DEFAULT_CONFIG, questionPanelHeight: 60 }).questionPanelHeight).toBe(70);
	expect(stored({ ...DEFAULT_CONFIG, questionPanelHeight: 55 }).questionPanelHeight).toBe(55);
	expect(stored({ ...DEFAULT_CONFIG, questionPanelHeight: 100 }).questionPanelHeight).toBe(100);
	expect(stored({ theme: "dark" }).questionPanelHeight).toBe(70);

	stored({ ...DEFAULT_CONFIG, questionPanelHeight: 60 });
	updateConfig({ theme: "acme.dark" });
	expect(onDisk()).toMatchObject({ questionPanelHeight: 70, configVersion: 1 });
	expect(getConfig()).not.toHaveProperty("configVersion");

	updateConfig({ questionPanelHeight: 60 });
	expect(onDisk()).toMatchObject({ questionPanelHeight: 60, configVersion: 1 });
	resetConfigCache();
	expect(getConfig().questionPanelHeight).toBe(60);
	expect(getConfig()).not.toHaveProperty("configVersion");
	updateConfig({ theme: "acme.light" });
	resetConfigCache();
	expect(getConfig().questionPanelHeight).toBe(60);
});

test("a non-boolean subagents update is rejected before persistence or broadcast", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	const invalid = { subagentsEnabled: "false" } as unknown as AppConfigUpdate;

	expect(() => updateConfig(invalid)).toThrow("subagentsEnabled must be a boolean");
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);
});

test("a failed config write leaves the live cache and publisher unchanged", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	expect(getConfig().subagentsEnabled).toBe(true);
	mkdirSync(join(dataDir, "config.json"));

	expect(() => updateConfig({ subagentsEnabled: false })).toThrow();
	expect(getConfig().subagentsEnabled).toBe(true);
	expect(published).toEqual([]);
});

test("defaultModel/defaultEffort persist through the top-level partial merge", () => {
	const model = {
		id: "m",
		name: "M",
		provider: "p",
		contextWindow: 1,
		reasoning: false,
		thinkingLevels: [],
	};
	updateConfig({ defaultModel: model, defaultEffort: "high" });
	resetConfigCache();
	expect(getConfig().defaultModel).toEqual(model);
	expect(getConfig().defaultEffort).toBe("high");
});

test("null defaultModel/defaultEffort clear the overrides and persist them as unset", () => {
	const model = {
		id: "m",
		name: "M",
		provider: "p",
		contextWindow: 1,
		reasoning: false,
		thinkingLevels: [],
	};
	updateConfig({ defaultModel: model, defaultEffort: "high" });
	const next = updateConfig({ defaultModel: null, defaultEffort: null });
	expect(next.defaultModel).toBeUndefined();
	expect(next.defaultEffort).toBeUndefined();
	resetConfigCache();
	expect(getConfig().defaultModel).toBeUndefined();
	expect(getConfig().defaultEffort).toBeUndefined();
	const onDisk = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
	expect(onDisk).not.toHaveProperty("defaultModel");
	expect(onDisk).not.toHaveProperty("defaultEffort");
});

test("reviewModel/reviewEffort persist through the top-level partial merge", () => {
	const model = {
		id: "m",
		name: "M",
		provider: "p",
		contextWindow: 1,
		reasoning: false,
		thinkingLevels: [],
	};
	updateConfig({ reviewModel: model, reviewEffort: "high" });
	resetConfigCache();
	expect(getConfig().reviewModel).toEqual(model);
	expect(getConfig().reviewEffort).toBe("high");
});

test("a null reviewModel/reviewEffort clears the override back to unset, and it stays cleared on disk", () => {
	const model = {
		id: "m",
		name: "M",
		provider: "p",
		contextWindow: 1,
		reasoning: false,
		thinkingLevels: [],
	};
	updateConfig({ reviewModel: model, reviewEffort: "high" });
	const next = updateConfig({ reviewModel: null, reviewEffort: null });
	expect("reviewModel" in next).toBe(false);
	expect("reviewEffort" in next).toBe(false);
	resetConfigCache();
	expect(getConfig().reviewModel).toBeUndefined();
	expect(getConfig().reviewEffort).toBeUndefined();
});

test("a malformed defaultModel or reviewModel rejects the whole update before persistence or broadcast", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	for (const model of ["p/m", { provider: "p" }, { provider: "p", id: "m" }, [], 1]) {
		expect(() => updateConfig({ defaultModel: model } as unknown as AppConfigUpdate)).toThrow(
			"defaultModel must be a model or null",
		);
		expect(() => updateConfig({ reviewModel: model } as unknown as AppConfigUpdate)).toThrow(
			"reviewModel must be a model or null",
		);
	}
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);
});

test("loadConfig ignores the old layout settings object", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			theme: "acme.persisted",
			layout: {
				defaultPresetId: "review",
				customPresets: [preset()],
				maxSideGroups: 12,
				maxBottomGroups: 9,
			},
		}),
	);
	resetConfigCache();
	expect(getConfig()).toEqual({
		...DEFAULT_CONFIG,
		theme: "acme.persisted",
		otherAgentSkills: true,
	});
});

test("updateConfig ignores the old layout settings object from an untrusted client", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const update = {
		theme: "acme.updated",
		layout: {
			defaultPresetId: "review",
			customPresets: [preset()],
			maxSideGroups: 12,
			maxBottomGroups: 9,
		},
	};

	const next = updateConfig(update);
	const onDisk = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));

	expect(next.theme).toBe("acme.updated");
	expect("layout" in next).toBe(false);
	expect(published).toEqual([next]);
	expect(onDisk).not.toHaveProperty("layout");
});

test("custom preset updates validate the complete catalog and permit empty structural slots", () => {
	expect(updateConfig({ customLayoutPresets: [preset()] }).customLayoutPresets).toEqual([preset()]);
	expect(() =>
		updateConfig({
			customLayoutPresets: [{ ...preset(), right: { visible: true, width: 0.2, groups: [] } }],
		}),
	).toThrow("cannot be visible while empty");
	expect(() => validateCustomLayoutPresets([preset("same"), preset("same")])).toThrow(
		"ids must be unique",
	);
});

test("a custom preset may place every layout tool, the TODO List included", () => {
	const withTools: LayoutPreset = {
		...preset(),
		right: {
			visible: true,
			width: 0.28,
			groups: [
				{
					id: "custom-right",
					weight: 1,
					folded: false,
					tools: ["specs", "plan", "context", "resources", "review"],
				},
			],
		},
	};
	expect(updateConfig({ customLayoutPresets: [withTools] }).customLayoutPresets).toEqual([
		withTools,
	]);
});

test("stored custom presets keep only complete current-schema entries", () => {
	const { bottom: _bottom, ...bottomless } = preset("bottomless");
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			...DEFAULT_CONFIG,
			customLayoutPresets: [preset("valid"), bottomless, { id: "broken" }],
		}),
	);
	resetConfigCache();
	expect(getConfig().customLayoutPresets).toEqual([preset("valid")]);
});

const wireModel = (id: string, provider = "p") => ({
	id,
	name: id.toUpperCase(),
	provider,
	contextWindow: 1,
	reasoning: false,
	thinkingLevels: [],
});

test("favoriteModels persist as a whole list, deduped by provider/id", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const next = updateConfig({
		favoriteModels: [wireModel("a"), wireModel("b"), { ...wireModel("a"), name: "stale" }],
	});
	expect(next.favoriteModels.map((m) => m.id)).toEqual(["a", "b"]);
	resetConfigCache();
	expect(getConfig().favoriteModels.map((m) => m.id)).toEqual(["a", "b"]);
	expect(published).toHaveLength(1);
});

test("a malformed favoriteModels list rejects the whole update before persisting", () => {
	expect(() => updateConfig({ favoriteModels: [{ id: "x" }] as never })).toThrow(
		"favoriteModels must be a list of models",
	);
	expect(() => updateConfig({ favoriteModels: "nope" as never })).toThrow();
	expect(getConfig().favoriteModels).toEqual([]);
});

test("recentModels is host-owned: client writes are ignored, noteRecentModel caps and dedupes", () => {
	updateConfig({ recentModels: [wireModel("client")] } as AppConfigUpdate);
	expect(getConfig().recentModels).toEqual([]);
	for (const id of ["a", "b", "c", "d", "e", "f"]) noteRecentModel(wireModel(id));
	expect(getConfig().recentModels.map((m) => m.id)).toEqual(["f", "e", "d", "c", "b"]);
	noteRecentModel(wireModel("d"));
	expect(getConfig().recentModels.map((m) => m.id)).toEqual(["d", "f", "e", "c", "b"]);
	noteRecentModel(wireModel("d", "other"));
	expect(getConfig().recentModels.map((m) => `${m.provider}/${m.id}`)[0]).toBe("other/d");
	resetConfigCache();
	expect(getConfig().recentModels).toHaveLength(5);
});

test("stored favorites and recents survive reload while malformed ones fall back to empty", () => {
	updateConfig({ favoriteModels: [wireModel("a")] });
	noteRecentModel(wireModel("b"));
	resetConfigCache();
	expect(getConfig().favoriteModels.map((m) => m.id)).toEqual(["a"]);
	expect(getConfig().recentModels.map((m) => m.id)).toEqual(["b"]);
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({ ...DEFAULT_CONFIG, favoriteModels: "x", recentModels: 3 }),
	);
	resetConfigCache();
	expect(getConfig().favoriteModels).toEqual([]);
	expect(getConfig().recentModels).toEqual([]);
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			...DEFAULT_CONFIG,
			favoriteModels: [wireModel("ok"), { id: 7 }, null, "junk", { provider: "p" }],
		}),
	);
	resetConfigCache();
	expect(getConfig().favoriteModels.map((m) => m.id)).toEqual(["ok"]);
});

test("the worktree directory is unset by default, takes a trimmed absolute folder, and clears with null", () => {
	for (const stored of ["", "  ", "relative/worktrees", "~/worktrees", 7]) {
		writeFileSync(join(dataDir, "config.json"), JSON.stringify({ worktreeDirectory: stored }));
		resetConfigCache();
		expect(getConfig().worktreeDirectory).toBeUndefined();
	}

	const before = getConfig();
	for (const invalid of ["", " ", "../worktrees", "~/worktrees", 7 as unknown as string]) {
		expect(() => updateConfig({ worktreeDirectory: invalid })).toThrow(
			"worktreeDirectory must be an absolute host folder or null",
		);
	}
	if (process.platform !== "win32") {
		expect(() => updateConfig({ worktreeDirectory: "C:\\worktrees" })).toThrow(
			"worktreeDirectory must be",
		);
	}
	expect(getConfig()).toEqual(before);

	const directory = join(dataDir, "nearby-worktrees");
	expect(updateConfig({ worktreeDirectory: ` ${directory} ` }).worktreeDirectory).toBe(directory);
	resetConfigCache();
	expect(getConfig().worktreeDirectory).toBe(directory);
	expect(updateConfig({ worktreeDirectory: null }).worktreeDirectory).toBeUndefined();
	resetConfigCache();
	expect(getConfig().worktreeDirectory).toBeUndefined();
});

test("the settle idle window defaults to 7 days, accepts null for never, and rejects fractions", () => {
	expect(DEFAULT_CONFIG.settleIdleDays).toBe(7);
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ settleIdleDays: "soon" }));
	resetConfigCache();
	expect(getConfig().settleIdleDays).toBe(7);

	const before = getConfig();
	expect(() => updateConfig({ settleIdleDays: 0 })).toThrow(
		"settleIdleDays must be a whole number of days from 1 to 365, or null",
	);
	expect(() => updateConfig({ settleIdleDays: 2.5 })).toThrow("settleIdleDays must be");
	expect(getConfig()).toEqual(before);

	expect(updateConfig({ settleIdleDays: 14 }).settleIdleDays).toBe(14);
	expect(updateConfig({ settleIdleDays: null }).settleIdleDays).toBeNull();
	resetConfigCache();
	expect(getConfig().settleIdleDays).toBeNull();
});

test("settled-removal suggestions are off by default and accept 1 to 365 days", () => {
	expect(DEFAULT_CONFIG.settledRemovalDays).toBeNull();
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ settledRemovalDays: "later" }));
	resetConfigCache();
	expect(getConfig().settledRemovalDays).toBeNull();

	expect(() => updateConfig({ settledRemovalDays: 0 })).toThrow(
		"settledRemovalDays must be a whole number of days from 1 to 365, or null",
	);
	expect(() => updateConfig({ settledRemovalDays: 366 })).toThrow("settledRemovalDays must be");
	expect(updateConfig({ settledRemovalDays: 30 }).settledRemovalDays).toBe(30);
	expect(updateConfig({ settledRemovalDays: 365 }).settledRemovalDays).toBe(365);
	resetConfigCache();
	expect(getConfig().settledRemovalDays).toBe(365);
});

test("the projects folder defaults to ~/thinkrail, is trimmed, and rejects blank or relative paths", () => {
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ projectsFolder: "  " }));
	resetConfigCache();
	expect(getConfig().projectsFolder).toBe("~/thinkrail");

	const before = getConfig();
	expect(() => updateConfig({ projectsFolder: " " })).toThrow("projectsFolder must be");
	expect(() => updateConfig({ projectsFolder: "code" })).toThrow(
		"projectsFolder must be an absolute host folder or start with ~/",
	);
	if (process.platform !== "win32") {
		for (const foreign of ["C:\\code", "~\\code", "\\\\host\\share"]) {
			expect(() => updateConfig({ projectsFolder: foreign })).toThrow("projectsFolder must be");
		}
	}
	expect(() => updateConfig({ projectsFolder: 7 as unknown as string })).toThrow(
		"projectsFolder must be",
	);
	expect(getConfig()).toEqual(before);

	expect(updateConfig({ projectsFolder: " ~/code " }).projectsFolder).toBe("~/code");
	expect(() =>
		updateConfig({ projectsFolderNoticeShown: true } as unknown as AppConfigUpdate),
	).toThrow("Unknown setting: projectsFolderNoticeShown");
	expect(getConfig().projectsFolderNoticeShown).toBe(false);
	expect(markProjectsFolderNoticeShown().projectsFolderNoticeShown).toBe(true);
	resetConfigCache();
	expect(getConfig().projectsFolder).toBe("~/code");
});

test("locale defaults to system, keeps an unavailable tag, and rejects non-canonical values", () => {
	expect(DEFAULT_CONFIG.locale).toBe("system");
	writeFileSync(join(dataDir, "config.json"), JSON.stringify({ locale: 42 }));
	resetConfigCache();
	expect(getConfig().locale).toBe("system");

	const before = getConfig();
	expect(() => updateConfig({ locale: "pt-br" })).toThrow("locale must be");
	expect(() => updateConfig({ locale: "not a tag" })).toThrow("locale must be");
	expect(getConfig()).toEqual(before);

	expect(updateConfig({ locale: "pt-BR" }).locale).toBe("pt-BR");
	resetConfigCache();
	expect(getConfig().locale).toBe("pt-BR");
	expect(updateConfig({ locale: "system" }).locale).toBe("system");
});

test("font settings default to the bundled faces, round-trip, and normalize a malformed stored value", () => {
	expect(getConfig()).toMatchObject({
		interfaceFont: { family: null, fallbacks: [] },
		codeFont: { family: null, fallbacks: [] },
		codeFontSize: 13,
		codeLigatures: false,
		fontWeightOffset: 0,
	});
	const codeFont = { family: { name: "Fira Code" }, fallbacks: [{ name: "MesloLGS NF" }] };
	const next = updateConfig({
		interfaceFont: { family: { builtin: "code" }, fallbacks: [] },
		codeFont,
		codeFontSize: 15,
		codeLigatures: true,
		fontWeightOffset: 40,
	});
	expect(next.codeFont).toEqual(codeFont);
	resetConfigCache();
	expect(getConfig()).toMatchObject({
		interfaceFont: { family: { builtin: "code" }, fallbacks: [] },
		codeFont,
		codeFontSize: 15,
		codeLigatures: true,
		fontWeightOffset: 40,
	});

	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			interfaceFont: { family: "Inter" },
			codeFont: { family: { name: "Fira Code" }, fallbacks: "Meslo" },
			codeFontSize: 40,
			codeLigatures: "yes",
			fontWeightOffset: 15,
		}),
	);
	resetConfigCache();
	expect(getConfig()).toMatchObject({
		interfaceFont: DEFAULT_CONFIG.interfaceFont,
		codeFont: DEFAULT_CONFIG.codeFont,
		codeFontSize: DEFAULT_CONFIG.codeFontSize,
		codeLigatures: DEFAULT_CONFIG.codeLigatures,
		fontWeightOffset: DEFAULT_CONFIG.fontWeightOffset,
	});
});

test("invalid font updates are rejected before persistence or broadcast", () => {
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const before = getConfig();
	for (const [update, message] of [
		[
			{ codeFont: { family: { name: 'Fira"; x' }, fallbacks: [] } },
			"codeFont must be a font family",
		],
		[{ interfaceFont: { family: null } }, "interfaceFont must be a font family"],
		[{ codeFontSize: 9 }, "codeFontSize must be a whole number from 10 to 24"],
		[{ terminalFontSize: 9 }, "terminalFontSize must be a whole number from 10 to 24, or null"],
		[{ terminalFontSize: 25 }, "terminalFontSize must be a whole number from 10 to 24, or null"],
		[{ terminalFontSize: 13.5 }, "terminalFontSize must be a whole number from 10 to 24, or null"],
		[{ terminalFontSize: "18" }, "terminalFontSize must be a whole number from 10 to 24, or null"],
		[{ fontWeightOffset: 25 }, "fontWeightOffset must be a multiple of 10 from -70 to 130"],
		[{ codeLigatures: "on" }, "codeLigatures must be a boolean"],
	] as const) {
		expect(() => updateConfig(update as unknown as AppConfigUpdate)).toThrow(message);
	}
	expect(getConfig()).toEqual(before);
	expect(published).toEqual([]);
	expect(existsSync(join(dataDir, "config.json"))).toBe(false);
});

test("the terminal size follows the code size by default, round-trips, and clears back with null", () => {
	expect(getConfig().terminalFontSize).toBeNull();
	expect(updateConfig({ terminalFontSize: 18 }).terminalFontSize).toBe(18);
	resetConfigCache();
	expect(getConfig()).toMatchObject({ codeFontSize: 13, terminalFontSize: 18 });

	expect(updateConfig({ terminalFontSize: null }).terminalFontSize).toBeNull();
	resetConfigCache();
	expect(getConfig().terminalFontSize).toBeNull();
	expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"))).toMatchObject({
		terminalFontSize: null,
	});

	for (const stored of [25, "18", { size: 18 }]) {
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({ codeFontSize: 15, terminalFontSize: stored }),
		);
		resetConfigCache();
		expect(getConfig()).toMatchObject({ codeFontSize: 15, terminalFontSize: null });
	}
});

test("an older client's saves, which never name the terminal size, leave a stored one alone", () => {
	updateConfig({ terminalFontSize: 20 });
	updateConfig({ codeFontSize: 16 });
	updateConfig({ codeLigatures: true, fontWeightOffset: 30 });
	updateConfig({ codeFontSize: DEFAULT_CONFIG.codeFontSize });
	expect(getConfig()).toMatchObject({ codeFontSize: 13, terminalFontSize: 20 });
	resetConfigCache();
	expect(getConfig()).toMatchObject({ codeFontSize: 13, terminalFontSize: 20 });
});

test("per-name subagent intents merge against live state, retain unknown names and persist", async () => {
	updateConfig({ disabledSubagents: ["temporarily-missing"] });
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	await Promise.all([
		Promise.resolve().then(() => setSubagentEnabled("scout", false)),
		Promise.resolve().then(() => setSubagentEnabled("worker", false)),
	]);
	expect(published.map((config) => config.disabledSubagents)).toEqual([
		["temporarily-missing", "scout"],
		["temporarily-missing", "scout", "worker"],
	]);
	resetConfigCache();
	expect(getConfig().disabledSubagents).toEqual(["temporarily-missing", "scout", "worker"]);
	setSubagentEnabled("scout", false);
	expect(getConfig().disabledSubagents).toEqual(["temporarily-missing", "worker", "scout"]);
	setSubagentEnabled("worker", true);
	setSubagentEnabled("unknown-role", false);
	expect(getConfig().disabledSubagents).toEqual(["temporarily-missing", "scout", "unknown-role"]);
});

test("failed per-name persistence leaves the live cache and publisher unchanged", () => {
	const before = getConfig();
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	mkdirSync(join(dataDir, "config.json"));
	expect(() => setSubagentEnabled("scout", false)).toThrow();
	expect(getConfig()).toBe(before);
	expect(published).toEqual([]);
});

test("subagent defaults merge and clear per field across clients and restarts", () => {
	writeFileSync(join(dataDir, "config.json"), "{}");
	expect(getConfig().subagentDefaults).toEqual(DEFAULT_CONFIG.subagentDefaults);
	const model = { provider: "example", id: "custom/one" };
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	const first = updateConfig({
		subagentDefaults: {
			global: { model: "chat" },
			roles: { worker: { model: "global" }, missing: { model } },
			unavailable: "stop",
		},
	});
	const second = updateConfig({
		subagentDefaults: {
			global: { effort: "off" },
			roles: { worker: { effort: "max" }, scout: { model: "parent", effort: "global" } },
		},
	});
	expect(first.subagentDefaults.roles.worker).toEqual({ model: "global" });
	expect(second.subagentDefaults.roles.worker).toEqual({ model: "global", effort: "max" });
	expect(second.subagentDefaults.global).toEqual({ model: "chat", effort: "off" });
	const next = updateConfig({
		subagentDefaults: {
			global: { model: null },
			roles: { worker: { model: null }, scout: { model: null, effort: null } },
		},
	});
	const expected: AppConfig["subagentDefaults"] = {
		global: { effort: "off" },
		roles: { worker: { effort: "max" }, missing: { model } },
		unavailable: "stop",
	};
	expect(next.subagentDefaults).toEqual(expected);
	expect(published).toEqual([first, second, next]);
	updateConfig({ subagentsEnabled: false });
	expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")).subagentDefaults).toEqual(
		expected,
	);
	resetConfigCache();
	expect(getConfig().subagentDefaults).toEqual(expected);
});

test.each(["prototype", "constructor", "toString", "hasOwnProperty", "__proto__"])(
	"subagent defaults treat %s as an own role across merges, reloads and resets",
	(name) => {
		const roles = () => getConfig().subagentDefaults.roles;
		expect(subagentRoleDefaults(roles(), name)).toBeUndefined();
		updateConfig({ subagentDefaults: { roles: { [name]: { model: "parent" } } } });
		expect(Object.getPrototypeOf(roles())).toBe(Object.prototype);
		expect(Object.hasOwn(roles(), name)).toBe(true);
		updateConfig({ subagentDefaults: { roles: { [name]: { effort: "high" } } } });
		resetConfigCache();
		expect(Object.getPrototypeOf(roles())).toBe(Object.prototype);
		expect(subagentRoleDefaults(roles(), name)).toEqual({ model: "parent", effort: "high" });
		updateConfig({ subagentDefaults: { roles: { [name]: { model: null } } } });
		expect(subagentRoleDefaults(roles(), name)).toEqual({ effort: "high" });
		updateConfig({ subagentDefaults: { roles: { [name]: { effort: null } } } });
		expect(Object.hasOwn(roles(), name)).toBe(false);
		expect(subagentRoleDefaults(roles(), name)).toBeUndefined();
	},
);

test("invalid subagent patches reject the entire write without publishing", () => {
	const current = updateConfig({ subagentDefaults: { global: { effort: "chat" } } });
	const file = join(dataDir, "config.json");
	const before = readFileSync(file, "utf8");
	const published: AppConfig[] = [];
	setSettingsPublisher((config) => published.push(config));
	for (const subagentDefaults of [
		null,
		[],
		{ unknown: true },
		{ unavailable: "ignore" },
		{ global: [] },
		{ global: { model: "global" } },
		{ global: { effort: "extreme" } },
		{ global: { model: { provider: "a", id: " " } } },
		{ global: { model: { provider: "a", id: "b", headers: {} } } },
		{ roles: [] },
		{ roles: { worker: null } },
		{ roles: { worker: { model: "chat" } } },
		{ roles: { worker: { effort: "chat" } } },
		{ roles: { worker: { extra: 1 } } },
		{ roles: { ["__proto__"]: { ["__proto__"]: { effort: "max" } } } },
		...["", " ", " padded", "a\nb"].map((name) => ({
			roles: { worker: { model: "parent" }, [name]: { effort: "high" } },
		})),
	]) {
		expect(() =>
			updateConfig({ subagentsEnabled: false, subagentDefaults } as unknown as AppConfigUpdate),
		).toThrow("Invalid subagentDefaults");
	}
	expect(getConfig()).toBe(current);
	expect(readFileSync(file, "utf8")).toBe(before);
	expect(published).toEqual([]);
});

test("stored subagent defaults salvage valid siblings while dropping invalid role names", () => {
	writeFileSync(
		join(dataDir, "config.json"),
		JSON.stringify({
			subagentDefaults: {
				global: { model: "chat", effort: "global" },
				roles: {
					retired: { model: "chat", effort: "low" },
					worker: { effort: 123 },
					" invalid": { effort: "max" },
				},
				unavailable: true,
			},
		}),
	);
	expect(getConfig().subagentDefaults).toEqual({
		global: { model: "chat" },
		roles: { retired: { effort: "low" } },
		unavailable: "fallback",
	});
});
