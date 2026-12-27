import { describe, expect, test } from "bun:test";
import type { ExtensionCatalogEntry, PiPackageSummary } from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import {
	addsLine,
	detailSettingIds,
	type ExtensionItem,
	type ExtensionsModelInput,
	extensionItems,
	installedExtensionKey,
	itemSettings,
	jumpClearsFilter,
	jumpView,
	matchesExtensionQuery,
	piPackageKey,
	settingCopy,
	splitExtensions,
} from "./extensionsModel";

const t = currentTranslator();

const VISUALIZE: ExtensionCatalogEntry = {
	name: "visualize",
	title: "Visualize",
	description: "Server copy.",
	enabled: true,
	tools: ["visualize"],
	hasChildExtensions: false,
	kind: "builtin",
};

const ASK: ExtensionCatalogEntry = {
	name: "ask-user-question",
	title: "Ask user question",
	description: "Asks you.",
	enabled: true,
	tools: ["ask_user_question"],
	hasChildExtensions: false,
	kind: "builtin",
	settings: [
		{ key: "richPreviews", default: true },
		{ key: "undocumented", default: false },
	],
};

const PALETTE: ExtensionCatalogEntry = {
	name: "@acme/palette",
	title: "Palette",
	description: "Colour palettes.",
	enabled: true,
	tools: ["color_palette"],
	hasChildExtensions: false,
	kind: "installed",
	source: "npm:@acme/palette",
	version: "1.3.0",
	state: "loaded",
	web: { url: "/ext/palette.js" },
	settings: [{ key: "contrast", default: true, title: "Rate contrast" }],
};

const JIRA: PiPackageSummary = {
	identity: "npm:@acme/pi-jira",
	source: "npm:@acme/pi-jira",
	kind: "npm",
	scope: "user",
	name: "pi-jira",
	description: "Jira for the agent",
	installedPath: "/pkg",
	switchKeys: ["npm:@acme/pi-jira"],
	enabled: true,
	resources: [
		{
			type: "extensions",
			path: "/pkg/jira.ts",
			displayName: "jira.ts",
			enabled: true,
			tools: ["jira_search", "jira_issue"],
			commands: ["jira"],
		},
		{
			type: "extensions",
			path: "/pkg/off.ts",
			displayName: "off.ts",
			enabled: false,
			tools: ["x"],
		},
		{ type: "skills", path: "/pkg/skills/triage", displayName: "triage", enabled: true },
		{ type: "prompts", path: "/pkg/prompts/standup.md", displayName: "standup.md", enabled: true },
	],
};

const { installedPath: _installedPath, ...MISSING } = JIRA;

const REPO_PKG: PiPackageSummary = {
	...JIRA,
	identity: "npm:aaa",
	source: "npm:aaa",
	scope: "project",
	name: "aaa",
	resources: [],
};

function input(overrides: Partial<ExtensionsModelInput> = {}): ExtensionsModelInput {
	return {
		builtins: [VISUALIZE, ASK],
		webOnly: [
			{
				name: "hint-mode",
				title: "hintMode.title",
				description: "hintMode.description",
			},
		],
		web: new Map([
			["visualize", { description: "settings.extensions.visualize.description", cards: true }],
			["ask-user-question", { title: undefined, cards: true }],
		]),
		installed: [PALETTE],
		packages: [REPO_PKG, JIRA],
		disabledExtensions: [],
		extensionUpdates: new Set(),
		packageUpdates: new Set(),
		webFailures: new Map(),
		...overrides,
	};
}

const byKey = (items: readonly ExtensionItem[], key: string) => {
	const found = items.find((item) => item.key === key);
	if (!found) throw new Error(`no ${key}`);
	return found;
};

describe("extensionItems", () => {
	test("merges built-ins, web-only entries, community extensions and pi packages into one ordered list with a badge each", () => {
		const items = extensionItems(t, input());
		expect(items.map((item) => [item.key, item.badge])).toEqual([
			["builtin:visualize", "builtin"],
			["builtin:ask-user-question", "builtin"],
			["builtin:hint-mode", "builtin"],
			["extension:npm:@acme/palette", "community"],
			["package:user:npm:@acme/pi-jira", "package"],
			["package:project:npm:aaa", "package"],
		]);
	});

	test("a web-only entry the host already lists is not repeated", () => {
		const items = extensionItems(
			t,
			input({ builtins: [VISUALIZE, { ...ASK, name: "hint-mode", title: "Hint" }] }),
		);
		expect(items.filter((item) => item.name === "hint-mode")).toHaveLength(1);
	});

	test("a built-in takes its translated description, else the host's copy; a web-only entry its locale copy", () => {
		const items = extensionItems(t, input());
		expect(byKey(items, "builtin:visualize").description).toContain("Mermaid diagrams");
		expect(byKey(items, "builtin:ask-user-question").description).toBe("Asks you.");
		const hint = byKey(items, "builtin:hint-mode");
		expect(hint.title).toBe("Hint mode");
		expect(hint.description).toContain("press F");
	});

	test("Adds counts what the host reports: tools and chat cards; skills, prompts and commands of a package; for-you for web-only", () => {
		const items = extensionItems(t, input());
		expect(byKey(items, "builtin:visualize").adds).toEqual([
			{ kind: "tools", ids: ["visualize"] },
			{ kind: "cards" },
		]);
		expect(byKey(items, "builtin:hint-mode").adds).toEqual([{ kind: "forYou" }]);
		expect(byKey(items, "extension:npm:@acme/palette").adds).toEqual([
			{ kind: "tools", ids: ["color_palette"] },
			{ kind: "cards" },
		]);
		expect(byKey(items, "package:user:npm:@acme/pi-jira").adds).toEqual([
			{ kind: "tools", ids: ["jira_search", "jira_issue"] },
			{ kind: "commands", names: ["jira"] },
			{ kind: "skills", names: ["triage"] },
			{ kind: "prompts", names: ["standup.md"] },
		]);
		const off = extensionItems(t, input({ packages: [{ ...JIRA, enabled: false }] }));
		expect(byKey(off, "package:user:npm:@acme/pi-jira").adds).toEqual([]);
	});

	test("a package a ThinkRail extension replaces adds no tools or commands, since chats leave its extensions out", () => {
		const items = extensionItems(
			t,
			input({ packages: [{ ...JIRA, supersededBy: { name: "jira", title: "Jira" } }] }),
		);
		expect(byKey(items, "package:user:npm:@acme/pi-jira").adds).toEqual([
			{ kind: "skills", names: ["triage"] },
			{ kind: "prompts", names: ["standup.md"] },
		]);
	});

	test("addsLine says it in plain words", () => {
		const items = extensionItems(t, input());
		expect(addsLine(t, byKey(items, "builtin:visualize").adds)).toBe(
			"Adds 1 agent tool · chat cards",
		);
		expect(addsLine(t, byKey(items, "package:user:npm:@acme/pi-jira").adds)).toBe(
			"Adds 2 agent tools · 1 command · 1 skill · 1 prompt",
		);
		expect(addsLine(t, [{ kind: "forYou" }])).toBe("For you, not the agent");
		expect(addsLine(t, [])).toBeNull();
	});

	test("the switch state follows the synced disabled list for extensions and the host's state for packages", () => {
		const items = extensionItems(
			t,
			input({
				disabledExtensions: ["visualize", "@acme/palette", "hint-mode"],
				packages: [{ ...JIRA, enabled: false }],
			}),
		);
		expect(byKey(items, "builtin:visualize").enabled).toBe(false);
		expect(byKey(items, "builtin:hint-mode").enabled).toBe(false);
		expect(byKey(items, "extension:npm:@acme/palette").enabled).toBe(false);
		expect(byKey(items, "package:user:npm:@acme/pi-jira").enabled).toBe(false);
		expect(byKey(items, "builtin:ask-user-question").enabled).toBe(true);
	});

	test("actions follow the kind: built-ins none, extensions Update and Remove, packages Open folder, Remove and a flagged Update", () => {
		const items = extensionItems(t, input({ packageUpdates: new Set([piPackageKey(JIRA)]) }));
		expect(byKey(items, "builtin:visualize").actions).toEqual({
			update: false,
			reveal: undefined,
			remove: false,
		});
		expect(byKey(items, "extension:npm:@acme/palette").actions).toEqual({
			update: true,
			reveal: undefined,
			remove: true,
		});
		expect(byKey(items, "package:user:npm:@acme/pi-jira").actions).toEqual({
			update: true,
			reveal: "/pkg",
			remove: true,
		});
		expect(byKey(items, "package:project:npm:aaa").actions.update).toBe(false);
	});
});

describe("attention", () => {
	test("a failed or incompatible extension has no switch and asks for an Update", () => {
		const items = extensionItems(
			t,
			input({
				installed: [
					{ ...PALETTE, state: "failed", error: "boom" },
					{ ...PALETTE, name: "old", source: "npm:old", state: "incompatible", error: "api 0" },
				],
			}),
		);
		const failed = byKey(items, "extension:npm:@acme/palette");
		expect(failed.attention).toEqual({ kind: "failed", error: "boom", fix: "update" });
		expect(failed.switchable).toBe(false);
		expect(failed.adds).toEqual([]);
		expect(byKey(items, "extension:npm:old").attention).toEqual({
			kind: "incompatible",
			error: "api 0",
			fix: "update",
		});
	});

	test("a web half that failed in this window outranks an update; an update alone is attention too", () => {
		const items = extensionItems(
			t,
			input({
				webFailures: new Map([["@acme/palette", "404"]]),
				extensionUpdates: new Set([installedExtensionKey(PALETTE)]),
			}),
		);
		expect(byKey(items, "extension:npm:@acme/palette").attention).toEqual({
			kind: "webFailed",
			message: "404",
			fix: "update",
		});
		const update = extensionItems(
			t,
			input({ extensionUpdates: new Set([installedExtensionKey(PALETTE)]) }),
		);
		expect(byKey(update, "extension:npm:@acme/palette").attention).toEqual({
			kind: "update",
			fix: "update",
		});
	});

	test("a package not on disk asks for Remove and has no switch; one whose extension failed to load asks to open its folder", () => {
		const items = extensionItems(
			t,
			input({
				packages: [
					MISSING,
					{
						...REPO_PKG,
						resources: [
							{
								type: "extensions",
								path: "/a.ts",
								displayName: "a.ts",
								enabled: true,
								error: "bad",
							},
						],
					},
				],
			}),
		);
		const missing = byKey(items, "package:user:npm:@acme/pi-jira");
		expect(missing.attention).toEqual({ kind: "notInstalled", fix: "remove" });
		expect(missing.switchable).toBe(false);
		expect(missing.actions.reveal).toBeUndefined();
		expect(byKey(items, "package:project:npm:aaa").attention).toEqual({
			kind: "failed",
			error: "bad",
			fix: "reveal",
		});
	});

	test("Needs attention takes every item with a problem or an update; the rest is the list, both narrowed by search", () => {
		const items = extensionItems(
			t,
			input({ extensionUpdates: new Set([installedExtensionKey(PALETTE)]) }),
		);
		const split = splitExtensions(items);
		expect(split.attention.map((item) => item.key)).toEqual(["extension:npm:@acme/palette"]);
		expect(split.all).toHaveLength(items.length - 1);
		const narrowed = splitExtensions(items, "  JIRA_issue ");
		expect(narrowed.attention).toEqual([]);
		expect(narrowed.all.map((item) => item.key)).toEqual(["package:user:npm:@acme/pi-jira"]);
		expect(matchesExtensionQuery(byKey(items, "builtin:visualize"), "mermaid")).toBe(true);
		expect(splitExtensions(items, "nothing like it").all).toEqual([]);
	});

	test("search matches every tool id the catalog records, also of a package that is off or replaced", () => {
		for (const summary of [
			{ ...JIRA, enabled: false },
			{ ...JIRA, supersededBy: { name: "jira", title: "Jira" } },
		]) {
			const items = extensionItems(t, input({ packages: [summary] }));
			const jira = byKey(items, "package:user:npm:@acme/pi-jira");
			expect(matchesExtensionQuery(jira, "jira_issue")).toBe(true);
			expect(matchesExtensionQuery(jira, "x")).toBe(true);
		}
		const off = extensionItems(t, input({ disabledExtensions: ["visualize"] }));
		expect(matchesExtensionQuery(byKey(off, "builtin:visualize"), "visualize")).toBe(true);
	});
});

describe("settings and search jumps", () => {
	test("a built-in shows only the settings it has copy for; an extension that does not run shows none", () => {
		const items = extensionItems(t, input());
		expect(itemSettings(byKey(items, "builtin:ask-user-question")).map((s) => s.key)).toEqual([
			"richPreviews",
		]);
		const claudeMemItems = extensionItems(
			t,
			input({
				builtins: [
					{
						name: "claude-mem",
						title: "Claude-Mem",
						description: "Persistent memory",
						enabled: true,
						tools: ["claude_mem_search"],
						hasChildExtensions: false,
						kind: "builtin",
						settings: [
							{ key: "enabled", default: false },
							{ key: "allowSave", default: false },
						],
					},
				],
			}),
		);
		expect(itemSettings(byKey(claudeMemItems, "builtin:claude-mem")).map((s) => s.key)).toEqual([
			"enabled",
			"allowSave",
		]);
		expect(detailSettingIds(byKey(claudeMemItems, "builtin:claude-mem"))).toEqual([
			"claude-mem-enabled",
			"claude-mem-allow-save",
		]);
		expect(jumpView("claude-mem-enabled", claudeMemItems)).toEqual({
			detail: "builtin:claude-mem",
		});
		expect(jumpView("claude-mem-allow-save", claudeMemItems)).toEqual({
			detail: "builtin:claude-mem",
		});
		expect(itemSettings(byKey(items, "extension:npm:@acme/palette")).map((s) => s.key)).toEqual([
			"contrast",
		]);
		const failed = extensionItems(t, input({ installed: [{ ...PALETTE, state: "failed" }] }));
		expect(itemSettings(byKey(failed, "extension:npm:@acme/palette"))).toEqual([]);
		expect(itemSettings(byKey(items, "package:user:npm:@acme/pi-jira"))).toEqual([]);
	});

	test("an installed extension's row and settings, and a built-in's catalog setting, land in its details view", () => {
		const items = extensionItems(t, input());
		expect(detailSettingIds(byKey(items, "extension:npm:@acme/palette"))).toEqual([
			"installed-extension-@acme/palette",
			"extension-setting-@acme/palette-contrast",
		]);
		expect(detailSettingIds(byKey(items, "builtin:ask-user-question"))).toEqual(["rich-previews"]);
		expect(jumpView("installed-extension-@acme/palette", items)).toEqual({
			detail: "extension:npm:@acme/palette",
		});
		expect(jumpView("extension-setting-@acme/palette-contrast", items)).toEqual({
			detail: "extension:npm:@acme/palette",
		});
		expect(jumpView("rich-previews", items)).toEqual({ detail: "builtin:ask-user-question" });
	});

	test("Browse selects Discover, hand-added files open Advanced, the list's own entries the Installed tab", () => {
		const items = extensionItems(t, input());
		expect(jumpView("extension-browse", items)).toEqual({ tab: "discover" });
		expect(jumpView("extension-files", items)).toEqual({ advanced: true });
		expect(jumpView("installed-packages", items)).toEqual({ tab: "installed" });
		expect(jumpView("bundled-extensions", items)).toEqual({ tab: "installed" });
		expect(jumpView("install-package", items)).toEqual({ tab: "discover" });
		expect(jumpView("installed-extension-not-loaded-yet", items)).toBeNull();
		expect(jumpView("font-size", items)).toBeNull();
	});

	test("only a jump to the Installed list itself clears its filter", () => {
		expect(jumpClearsFilter("installed-packages")).toBe(true);
		expect(jumpClearsFilter("bundled-extensions")).toBe(true);
		expect(jumpClearsFilter("install-package")).toBe(false);
		expect(jumpClearsFilter("installed-extension-@acme/palette")).toBe(false);
	});
});

test("installed 1.1 titles, setting copy and search targets follow the same keys without inventing chat cards", () => {
	const ask = { ...ASK, kind: "installed" as const, web: { api: "1.1", url: "ask.js" } };
	const hint = { ...ask, name: "hint-mode", tools: [], web: { api: "1.1", url: "hint.js" } };
	const items = extensionItems(
		t,
		input({
			builtins: [],
			webOnly: [],
			installed: [ask, hint],
			web: new Map([
				[ask.name, { title: "tools.ask.extensionTitle", cards: true }],
				[
					hint.name,
					{
						title: "hintMode.title",
						description: "hintMode.description",
						cards: false,
						webOnly: true,
					},
				],
			]),
		}),
	);
	const item = byKey(items, "extension:ask-user-question");
	expect(item.title).toBe(t("tools.ask.extensionTitle"));
	expect(settingCopy(item, "richPreviews")?.title).toBe(
		"settings.extensions.ask-user-question.richPreviews.title",
	);
	expect(detailSettingIds(item)).toContain("rich-previews");
	expect(detailSettingIds(item)).toContain("extension-setting-ask-user-question-undocumented");
	expect(byKey(items, "extension:hint-mode")).toMatchObject({
		title: t("hintMode.title"),
		description: t("hintMode.description"),
		adds: [{ kind: "forYou" }],
	});
});
