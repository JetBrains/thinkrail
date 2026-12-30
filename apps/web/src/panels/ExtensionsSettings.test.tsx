import { describe, expect, test } from "bun:test";
import type { ExtensionCatalogEntry, PiPackageSummary } from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseMarkup } from "@/settingsKit/settingsFakeDom.test";
import { partsOfUnit, rowsOf } from "@/settingsKit/settingsWalk";
import { ExtensionDetails, type ExtensionDetailsProps } from "./ExtensionDetails";
import { ExtensionListRow } from "./ExtensionListRow";
import {
	type ExtensionItem,
	type ExtensionsModelInput,
	extensionItems,
	installedExtensionKey,
} from "./extensionsModel";
import { nextDisabledPackages } from "./usePiPackages";

const t = currentTranslator();

const ASK: ExtensionCatalogEntry = {
	name: "ask-user-question",
	title: "Ask user question",
	description: "Asks you.",
	enabled: true,
	tools: ["ask_user_question"],
	hasChildExtensions: false,
	kind: "builtin",
	settings: [{ key: "richPreviews", default: true }],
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
	api: "1.0",
	settings: [{ key: "contrast", default: true, title: "Rate contrast", description: "WCAG." }],
};

const JIRA: PiPackageSummary = {
	identity: "npm:pi-jira",
	source: "npm:pi-jira",
	kind: "npm",
	scope: "user",
	name: "pi-jira",
	version: "1.4.2",
	description: "Jira for the agent",
	installedPath: "/pkg",
	switchKeys: ["npm:pi-jira"],
	enabled: true,
	resources: [
		{
			type: "extensions",
			path: "/pkg/jira.ts",
			displayName: "jira.ts",
			enabled: true,
			tools: ["jira_search"],
			commands: ["jira"],
		},
		{ type: "extensions", path: "/pkg/legacy.ts", displayName: "legacy.ts", enabled: false },
		{ type: "skills", path: "/pkg/skills/triage", displayName: "triage", enabled: true },
	],
};

const { installedPath: _installedPath, ...MISSING } = JIRA;

function itemsOf(overrides: Partial<ExtensionsModelInput> = {}): ExtensionItem[] {
	return extensionItems(t, {
		builtins: [ASK],
		webOnly: [],
		web: new Map([["ask-user-question", { cards: true }]]),
		installed: [PALETTE],
		packages: [JIRA],
		disabledExtensions: [],
		extensionUpdates: new Set(),
		packageUpdates: new Set(),
		webFailures: new Map(),
		...overrides,
	});
}

function item(key: string, overrides: Partial<ExtensionsModelInput> = {}): ExtensionItem {
	const found = itemsOf(overrides).find((each) => each.key === key);
	if (!found) throw new Error(`no ${key}`);
	return found;
}

const noop = () => {};

const row = (target: ExtensionItem, busy = false) =>
	renderToStaticMarkup(
		<ul>
			<ExtensionListRow
				item={target}
				busy={busy}
				error={undefined}
				onOpen={noop}
				onToggle={noop}
				onFix={noop}
			/>
		</ul>,
	);

const details = (target: ExtensionItem, props: Partial<ExtensionDetailsProps> = {}) =>
	renderToStaticMarkup(
		<ExtensionDetails
			item={target}
			back={{ label: "Extensions", onBack: noop }}
			settings={{}}
			settingsSupported
			busy={false}
			error={undefined}
			onToggle={noop}
			onSetting={noop}
			onAction={noop}
			{...props}
		/>,
	);

describe("a list row", () => {
	test("shows a neutral icon, title, kind badge, one-line description, the Adds line and a switch", () => {
		const markup = row(item("builtin:ask-user-question"));
		expect(markup).toContain('data-testid="extension-list-row"');
		expect(markup).toContain('data-kind="builtin"');
		expect(markup).toContain("Ask user question");
		expect(markup).toContain("Built in");
		expect(markup).toContain("Asks you.");
		expect(markup).toContain("Adds 1 agent tool · chat cards");
		expect(markup).toContain('data-testid="extension-toggle-ask-user-question" data-active="true"');
		expect(markup).toContain("bg-control-bg text-text-muted");
		expect(markup).not.toContain("feedback-");
		expect(markup).not.toContain("ask_user_question</code>");
	});

	test("opening the details is the row's primary, then its fix button and its switch", () => {
		const root = parseMarkup(
			row(
				item("extension:npm:@acme/palette", {
					extensionUpdates: new Set([installedExtensionKey(PALETTE)]),
				}),
			),
		);
		const [unit] = rowsOf(root);
		if (!unit) throw new Error("no row");
		const parts = partsOfUnit(unit);
		expect(parts.primary?.getAttribute("data-testid")).toBe("extension-list-open");
		expect(parts.primary?.getAttribute("aria-label")).toBe("Show details for Palette");
		expect(parts.toggle?.getAttribute("data-testid")).toBe("extension-toggle-@acme/palette");
		expect(parts.buttons.map((b) => b.getAttribute("data-testid"))).toEqual(["extension-fix"]);
	});

	test("a problem colours its tag and says what is wrong, with its fix", () => {
		const failed = row(
			item("extension:npm:@acme/palette", {
				installed: [{ ...PALETTE, state: "failed", error: "Cannot find module" }],
			}),
		);
		expect(failed).toContain("Failed to load");
		expect(failed).toContain("border-feedback-error");
		expect(failed).toContain("Failed to load: Cannot find module");
		expect(failed).toContain('data-fix="update"');
		expect(failed).not.toContain('role="switch"');
		const missing = row(item("package:user:npm:pi-jira", { packages: [MISSING] }));
		expect(missing).toContain("Not installed");
		expect(missing).toContain('data-fix="remove"');
		expect(missing).not.toContain('role="switch"');
		const web = row(
			item("extension:npm:@acme/palette", { webFailures: new Map([["@acme/palette", "x"]]) }),
		);
		expect(web).toContain("Cards didn&#x27;t load");
		expect(web).toContain('role="switch"');
	});

	test("a package an extension replaces says so on its row and adds only what chats still load", () => {
		const markup = row(
			item("package:user:npm:pi-jira", {
				packages: [{ ...JIRA, supersededBy: { name: "other", title: "Other" } }],
			}),
		);
		expect(markup).toContain('data-testid="extension-superseded"');
		expect(markup).toContain("Replaced by Other while it is on.");
		expect(markup).toContain("Adds 1 skill");
		expect(markup).not.toContain("agent tool");
		expect(row(item("package:user:npm:pi-jira"))).not.toContain("extension-superseded");
	});

	test("a user package the repository's declaration shadows says so on its row", () => {
		const markup = row(
			item("package:user:npm:pi-jira", { packages: [{ ...JIRA, shadowed: true }] }),
		);
		expect(markup).toContain('data-testid="extension-shadowed"');
		expect(markup).toContain(
			"The repository&#x27;s own declaration of this package takes precedence.",
		);
		expect(row(item("package:user:npm:pi-jira"))).not.toContain("extension-shadowed");
	});

	test("a package's switch waits while its request runs; an extension's never does", () => {
		expect(row(item("package:user:npm:pi-jira"), true)).toMatch(
			/data-testid="package-toggle"[^>]*disabled=""/,
		);
		expect(row(item("extension:npm:@acme/palette"), true)).not.toMatch(
			/data-testid="extension-toggle-@acme\/palette"[^>]*disabled=""/,
		);
	});
});

describe("the details view", () => {
	test("a built-in: what it does and adds with tool ids, its setting with copy, ThinkRail as maker, and no Remove", () => {
		const markup = details(item("builtin:ask-user-question"));
		expect(markup).toContain('data-testid="settings-back"');
		expect(markup).toContain("Ask user question");
		expect(markup).toContain("What it does");
		expect(markup).toContain("Asks you.");
		expect(markup).toContain("Things the agent can do on its own.");
		expect(markup).toContain('data-testid="extension-add-ask_user_question"');
		expect(markup).toContain("Its results show as interactive cards in the chat.");
		expect(markup).toContain('data-setting-id="rich-previews"');
		expect(markup).toContain("Rich previews in questions");
		expect(markup).toContain(
			'data-testid="extension-setting-toggle-ask-user-question-richPreviews"',
		);
		expect(markup).toContain("Ships with the app");
		expect(markup).toContain("can be switched off but not removed");
		expect(markup).not.toContain("extension-action-remove");
	});

	test("a switched-off built-in is Changed with a Reset, and its settings are disabled", () => {
		const markup = details(
			item("builtin:ask-user-question", { disabledExtensions: ["ask-user-question"] }),
		);
		expect(markup).toContain("data-setting-reset");
		expect(markup).toMatch(
			/data-testid="extension-setting-toggle-ask-user-question-richPreviews"[^>]*disabled=""/,
		);
	});

	test("an older host without extension settings shows none", () => {
		expect(details(item("builtin:ask-user-question"), { settingsSupported: false })).not.toContain(
			"extension-setting-",
		);
	});

	test("a community extension: its jump target, its own setting copy, source and version, Update and Remove", () => {
		const markup = details(item("extension:npm:@acme/palette"), {
			settings: { "@acme/palette": { contrast: false } },
		});
		expect(markup).toContain('data-setting-id="installed-extension-@acme/palette"');
		expect(markup).toContain('data-setting-id="extension-setting-@acme/palette-contrast"');
		expect(markup).toContain("Rate contrast");
		expect(markup).toContain("WCAG.");
		expect(markup).toMatch(
			/data-testid="extension-setting-toggle-@acme\/palette-contrast" data-active="false"/,
		);
		expect(markup).toContain("npm · npm:@acme/palette");
		expect(markup).toContain("1.3.0");
		expect(markup).toContain('data-testid="extension-action-update"');
		expect(markup).toContain('data-testid="extension-action-remove"');
		expect(markup).not.toContain('data-testid="extension-action-reveal"');
	});

	test("a failed extension shows the host's error verbatim with its hint, and no switch or settings", () => {
		const markup = details(
			item("extension:npm:@acme/palette", {
				installed: [{ ...PALETTE, state: "failed", error: "boom 42" }],
			}),
		);
		expect(markup).toContain('data-testid="installed-extension-error"');
		expect(markup).toContain("boom 42");
		expect(markup).toContain("Fix the extension and choose Update, or remove it.");
		expect(markup).not.toContain('role="switch"');
		expect(markup).not.toContain("extension-setting-");
	});

	test("an incompatible extension says which side is out of date, with the reason and a hint", () => {
		const newer = details(
			item("extension:npm:@acme/palette", {
				installed: [{ ...PALETTE, state: "incompatible", api: "2.0", error: "built for 2.0" }],
			}),
		);
		expect(newer).toContain("Needs a newer ThinkRail");
		expect(newer).toContain("built for 2.0");
		expect(newer).toContain("Update ThinkRail to use it.");
		const older = details(
			item("extension:npm:@acme/palette", {
				installed: [{ ...PALETTE, state: "incompatible", api: "0.3" }],
			}),
		);
		expect(older).toContain("Built for an older ThinkRail");
	});

	test("a web half that failed in this window says its calls show as plain rows, and keeps the switch", () => {
		const markup = details(
			item("extension:npm:@acme/palette", { webFailures: new Map([["@acme/palette", "boom"]]) }),
		);
		expect(markup).toContain('data-testid="installed-extension-web-failed"');
		expect(markup).toContain("their calls show as plain rows");
		expect(markup).toContain('role="switch"');
	});

	test("a pi package lists its extensions, skills and prompts read-only, with Open folder and Remove", () => {
		const markup = details(item("package:user:npm:pi-jira"));
		expect(markup).toContain('data-testid="package-resources"');
		expect(markup).toContain('data-testid="package-resource-jira.ts"');
		expect(markup).toContain('data-testid="package-resource-triage"');
		expect(markup).toContain("off in pi settings");
		expect(markup).toContain("jira_search · /jira");
		expect(markup).toContain("the pi CLI still loads it");
		expect(markup).toContain('data-testid="package-toggle"');
		expect(markup).toContain('data-testid="extension-action-reveal"');
		expect(markup).toContain('data-testid="extension-action-remove"');
		expect(markup).not.toContain('data-testid="extension-action-update"');
		expect(markup).toContain("All projects");
	});

	test("a package says when the repository shadows it or an extension replaces it", () => {
		const markup = details(
			item("package:user:npm:pi-jira", {
				packages: [{ ...JIRA, shadowed: true, supersededBy: { name: "other", title: "Other" } }],
			}),
		);
		expect(markup).toContain('data-testid="package-shadowed"');
		expect(markup).toContain("Replaced by Other while it is on.");
	});

	test("a replaced package lists only what chats still load from it, and never says no chat has loaded it", () => {
		const replaced = { ...JIRA, supersededBy: { name: "other", title: "Other" } };
		const markup = details(item("package:user:npm:pi-jira", { packages: [replaced] }));
		expect(markup).not.toContain('data-testid="extension-adds-tools"');
		expect(markup).not.toContain('data-testid="extension-adds-commands"');
		expect(markup).toContain('data-testid="extension-adds-skills"');
		const extensionsOnly = details(
			item("package:user:npm:pi-jira", {
				packages: [{ ...replaced, resources: replaced.resources.slice(0, 2) }],
			}),
		);
		expect(extensionsOnly).not.toContain('data-testid="extension-details-adds"');
		expect(extensionsOnly).toContain("Replaced by Other while it is on.");
	});

	test("a package no chat has loaded yet says where its list comes from", () => {
		const markup = details(
			item("package:user:npm:pi-jira", {
				packages: [
					{
						...JIRA,
						resources: [{ type: "extensions", path: "/a", displayName: "a", enabled: true }],
					},
				],
			}),
		);
		expect(markup).toContain("a chat lists what it adds the first time it loads it");
	});

	test("a shadowed package does not claim no chat has loaded it: chats load the repository's declaration", () => {
		const markup = details(
			item("package:user:npm:pi-jira", {
				packages: [
					{
						...JIRA,
						shadowed: true,
						resources: [{ type: "extensions", path: "/a", displayName: "a", enabled: true }],
					},
				],
			}),
		);
		expect(markup).not.toContain("a chat lists what it adds the first time it loads it");
		expect(markup).toContain('data-testid="package-shadowed"');
	});

	test("a switched-off package does not claim no chat has loaded it", () => {
		const markup = details(
			item("package:user:npm:pi-jira", { packages: [{ ...JIRA, enabled: false }] }),
		);
		expect(markup).not.toContain("a chat lists what it adds the first time it loads it");
		expect(markup).toContain('data-testid="package-resource-jira.ts"');
	});

	test("every tab stop in the view is a walk row's part", () => {
		const root = parseMarkup(
			details(item("package:user:npm:pi-jira", { packageUpdates: new Set(["user\0npm:pi-jira"]) })),
		);
		const rows = rowsOf(root).map((unit) => unit.getAttribute("data-setting-row"));
		expect(rows).toEqual([
			"settings-back",
			"extension-details-attention",
			"extension-details-switch",
			"extension-details-actions",
		]);
	});
});

test("switching a package on clears every key that covers it; off adds only its own", () => {
	const tools = {
		identity: "local:/repo/tools",
		switchKeys: ["local:/repo/tools", "local:project:tools"],
	};
	expect(nextDisabledPackages(["local:project:tools", "npm:other"], tools, true)).toEqual([
		"npm:other",
	]);
	expect(nextDisabledPackages(["npm:other"], tools, false)).toEqual([
		"npm:other",
		"local:/repo/tools",
	]);
	expect(nextDisabledPackages(["local:project:tools"], tools, false)).toEqual([
		"local:/repo/tools",
	]);
});
