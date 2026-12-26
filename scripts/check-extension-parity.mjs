#!/usr/bin/env bun
// Run twice in fresh processes. The standalone run empties the two composition lists BEFORE
// registration, not just the tool map: a reserved name or a stale panel must not mask a failure.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Markdown } from "../apps/web/src/chat/Markdown";
import { ToolRendererBody } from "../apps/web/src/chat/ToolRendererBody";
import {
	currentToolRegistry,
	getToolSummary,
	isDockedTool,
	readComposerSuggestions,
	resolveProminence,
} from "../apps/web/src/chat/toolRegistry";
import { installExtensionHost } from "../apps/web/src/extensions/host";
import {
	browserLoaderEnvironment,
	setLoaderEnvironment,
	syncWebExtensions,
} from "../apps/web/src/extensions/loader";
import {
	currentWebExtensions,
	enabledWebExtensions,
	extensionPanels,
	findExtensionPanel,
	registerWebExtensions,
	webExtensionCommands,
	webExtensions,
} from "../apps/web/src/extensions/registry";
import { matchKeybinding, matchLocal, resolveKeybindings } from "../apps/web/src/keybindings";
import { ExtensionOverlays } from "../apps/web/src/shell/ExtensionOverlays";
import { deliverExtensionCommand, keyboardClaimed } from "../apps/web/src/shell/extensionCommands";
import { useAppStore } from "../apps/web/src/store";
import { applyLocale, currentTranslator } from "../packages/locales/src/react";
import { ResourceHostProvider } from "../packages/resource-renderers/src";
import { hostToolNames, listExtensionCatalog } from "../packages/server/src/extensions/catalog";
import {
	InstalledExtensions,
	resolveExtensionAsset,
	setInstalledExtensions,
} from "../packages/server/src/extensions/installed";
import {
	builtinServerExtensions,
	serverExtensions,
} from "../packages/server/src/extensions/registry";
import { skillPackageRoots } from "../packages/server/src/extensions/skills";
import { insightsBehavior, serverBehavior } from "./fixtures/extension-parity-server.mjs";
import { repoRoot } from "./pi-packages.ts";

const [fixture, mode] = process.argv.slice(2);
assert(fixture && ["installed", "bundled"].includes(mode));
const dataDir = join(fixture, mode);
mkdirSync(dataDir);
const webRequire = createRequire(join(repoRoot, "apps/web/package.json"));
const { act, createElement } = webRequire("react");
const { TooltipProvider } = webRequire("@thinkrail/ui/tooltip");
const { renderToStaticMarkup } = webRequire("react-dom/server");
function render(node) {
	return renderToStaticMarkup(createElement(TooltipProvider, null, node));
}
const names = [
	"ask-user-question",
	"claude-mem",
	"hint-mode",
	"next-steps",
	"outputs",
	"session-insights",
	"visualize",
	"web-access",
];
const tools = {
	ask_user_question: "ask-user-question",
	suggest_next_steps: "next-steps",
	present_files: "outputs",
	visualize: "visualize",
	web_search: "web-access",
	fetch_content: "web-access",
	get_search_content: "web-access",
};

async function standalone() {
	builtinServerExtensions.splice(0);
	webExtensions.splice(0);
	registerWebExtensions();
	assert.deepEqual(currentWebExtensions(), []);
	assert.deepEqual(serverExtensions(), []);
	assert.equal(currentToolRegistry().exact.size, 0);
	writeFileSync(
		join(dataDir, "extensions.json"),
		JSON.stringify({ extensions: names.map((name) => join(fixture, name)) }),
	);
	const runtime = new InstalledExtensions({
		dataDir,
		reservedNames: () => [],
		skillRoots: skillPackageRoots,
		protectedToolNames: hostToolNames,
	});
	setInstalledExtensions(runtime);
	await runtime.reconcile();
	for (const record of runtime.records())
		assert.equal(record.state, "loaded", `${record.name}: ${record.error}`);
	setLoaderEnvironment({
		...browserLoaderEnvironment,
		baseUrl: () => "https://host.invalid/",
		linkStylesheet(url) {
			const asset = resolveExtensionAsset(runtime.records(), new URL(url).pathname);
			assert(asset);
			const css = readFileSync(asset.path, "utf8");
			assert(css.includes("@layer utilities.extensions") && css.includes("var(--"), url);
			return { ready: Promise.resolve(), adopt() {}, remove() {} };
		},
		importModule: async (url) => {
			const asset = resolveExtensionAsset(runtime.records(), new URL(url).pathname);
			assert(asset);
			return import(pathToFileURL(asset.path).href);
		},
		report: (error) => console.error(error),
	});
	const catalog = await listExtensionCatalog(new Set());
	assert.deepEqual(
		catalog.map(({ name }) => name),
		names,
	);
	const descriptors = catalog.map(({ name, web, tools }) => {
		assert.equal(web.api, "1.1");
		assert(web.styles);
		return { name, ...web, serverTools: tools };
	});
	for (const result of await syncWebExtensions(descriptors))
		assert.equal(result.status, "loaded", `${result.name}: ${result.message}`);
	assert.deepEqual(await syncWebExtensions(descriptors), []);
	return runtime;
}

const overrides = {
	"nextSteps.summary_other": "Custom count: {{count}}",
	"nextSteps.list.empty": "Custom empty",
	"nextSteps.refused.summary": "Custom refusal",
	"nextSteps.refused.body": "Custom explanation",
	"hintMode.title": "Custom hints",
	"outputs.failed": "Custom failure",
	"visualize.summary.diagram": "Custom diagram",
	"tools.webSearch.running": "Custom search",
	"tools.ask.receiptSkippedAll": "Custom skip",
	"sessionInsights.panel.title": "Custom hub",
};

function presentations(server) {
	const t = currentTranslator();
	const views = [];
	const show = (toolName, args, result, status = "done") => {
		const props = {
			toolCallId: "call",
			toolName,
			args,
			result,
			status,
			streaming: false,
			imageLabel: "",
		};
		const view = {
			summary: getToolSummary(t, toolName, props),
			card: render(
				createElement(
					ResourceHostProvider,
					{ value: { markdown: Markdown } },
					createElement(ToolRendererBody, props),
				),
			),
		};
		views.push(view);
		return view;
	};
	const { next, suggestions, ask, asked, outputs, files, diagram, stored, missing } = server;
	const refused = { details: { suggestions: [], refused: true } };
	for (const [input, output, chips, body] of [
		[next, suggestions, ["Run tests", "Open PR"]],
		[{ suggestions: ["Legacy"] }, { details: {} }, ["Legacy"]],
		[next, { details: { suggestions: [] } }, [], t("nextSteps.list.empty")],
		[next, refused, [], t("nextSteps.refused.body")],
	]) {
		const toolName = "suggest_next_steps";
		const view = show(toolName, input, output);
		assert.deepEqual(readComposerSuggestions(toolName, input, output), chips);
		assert.equal(readComposerSuggestions(toolName, input, output, ["next-steps"]), null);
		assert.equal(
			view.summary,
			output === refused
				? t("nextSteps.refused.summary")
				: t("nextSteps.summary", { count: chips.length }),
		);
		assert(view.card.includes(body ?? chips.map((chip) => `<li>${chip}</li>`).join("")), view.card);
	}
	assert(isDockedTool("ask_user_question"));
	assert.match(show("ask_user_question", ask, asked).card, /data-tone="answered"[\s\S]*Light/);
	assert(
		show("ask_user_question", ask, { details: { cancelled: true, answers: [] } }).card.includes(
			t("tools.ask.receiptSkippedAll"),
		),
	);
	const output = show("present_files", outputs, files);
	assert.equal(output.summary, t("outputs.summary", { count: 1 }));
	assert.match(output.card, /data-path="\.thinkrail\/context\/report.md"/);
	assert(show("present_files", outputs, null, "error").card.includes(t("outputs.failed")));
	assert.deepEqual(resolveProminence("visualize"), {
		prominence: "primary",
		defaultExpanded: true,
	});
	const drawing = show("visualize", diagram, null);
	assert.equal(drawing.summary, t("visualize.summary.diagram"));
	assert.match(drawing.card, /tool-visualize-diagram/);
	const search = show(
		"web_search",
		{ queries: ["first", "second"] },
		{ content: [{ type: "text", text: "**Result**" }], details: { provider: "Example" } },
	);
	assert.equal(search.summary, "first");
	assert.match(search.card, /Example[\s\S]*<strong>Result<\/strong>/);
	assert(show("web_search", {}, null, "running").card.includes(t("tools.webSearch.running")));
	assert.match(
		show("fetch_content", { url: "https://example.org" }, null).card,
		/href="https:\/\/example.org\/"/,
	);
	assert.match(show("get_search_content", stored, missing).card, /No stored results/);
	return views;
}

// Exercise the actual overlay and command channel, not just a descriptor with a component.
// This is the last UI check in a disposable Bun process; linkedom has no layout engine.
async function hintMode() {
	const { parseHTML } = webRequire("linkedom");
	const { window } = parseHTML("<html><body><button>Open</button><main></main></body></html>");
	const { document } = window;
	Object.assign(globalThis, {
		window,
		document,
		IS_REACT_ACT_ENVIRONMENT: true,
		getComputedStyle: () => ({ overflowX: "visible", overflowY: "visible" }),
		cancelAnimationFrame: () => {},
	});
	window.innerWidth = 800;
	window.innerHeight = 600;
	document.querySelector("button").getBoundingClientRect = () => ({
		left: 20,
		top: 20,
		right: 80,
		bottom: 48,
	});
	const { createRoot } = webRequire("react-dom/client");
	const root = createRoot(document.querySelector("main"));
	const show = () => deliverExtensionCommand("hint-mode", "hint-mode.show");
	await act(async () => root.render(createElement(ExtensionOverlays)));
	await act(async () => show());
	assert(keyboardClaimed());
	const bar = document.querySelector('[data-testid="hint-mode-bar"]').textContent;
	assert(bar.includes(overrides["hintMode.title"]));
	const label = document.querySelector('[data-testid="hint-label"]').textContent;
	assert(label);
	await act(async () => useAppStore.setState({ disabledExtensions: ["hint-mode"] }));
	await act(async () => show());
	assert(!keyboardClaimed());
	assert(!document.querySelector('[data-testid="hint-mode"]'));
	await act(async () => root.unmount());
	return { label, bar };
}

async function shell() {
	const extensions = currentWebExtensions();
	assert.deepEqual(extensions.map(({ name }) => name).sort(), names);
	assert.deepEqual(enabledWebExtensions(names), []);
	assert.deepEqual(extensionPanels(enabledWebExtensions(names)), []);
	for (const [tool, owner] of Object.entries(tools))
		assert.equal(currentToolRegistry().exact.get(tool)?.extension, owner, tool);
	const commands = webExtensionCommands([]);
	const platform = "Linux x86_64";
	const keys = resolveKeybindings({ platform, extensions: commands });
	const off = resolveKeybindings({ platform, extensions: webExtensionCommands(names) });
	const press = {
		code: "KeyF",
		key: "f",
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
		metaKey: false,
	};
	assert.equal(matchKeybinding(keys, press, { textEntry: false }), "hint-mode.show");
	assert.equal(matchKeybinding(off, press, { textEntry: false }), null);
	assert.equal(matchKeybinding(keys, press), null);
	assert.equal(
		matchLocal(keys, ["ask-user-question.card"], {
			...press,
			key: "Enter",
			code: "Enter",
			ctrlKey: true,
		}),
		"ask-user-question.submit",
	);
	const remapped = resolveKeybindings({
		platform,
		extensions: commands,
		overrides: { "hint-mode.show": ["Mod+Alt+KeyY"] },
	});
	assert.equal(matchKeybinding(remapped, press, { textEntry: false }), null);
	assert.equal(
		matchKeybinding(remapped, { ...press, code: "KeyY", key: "y", altKey: true, ctrlKey: true }),
		"hint-mode.show",
	);
	const panel = findExtensionPanel("session-insights", "sessions").declaration;
	assert.equal(panel.rail.command, "session-insights.openSessions");
	assert.equal(
		matchKeybinding(keys, { ...press, code: "KeyI", key: "i", ctrlKey: true, altKey: true }),
		panel.rail.command,
	);
	assert.equal(panel.badge.query, "findings.count");
	assert.deepEqual(panel.chatAction.intent({ sessionId: "saved" }), {
		kind: "session",
		sessionId: "saved",
	});
	assert.deepEqual(
		extensionPanels()
			.map(({ panel }) => panel)
			.sort(),
		["compare", "session", "sessions"],
	);
	for (const { declaration } of extensionPanels())
		assert.equal(typeof (await declaration.load()).default, "function");
	const Hub = (await panel.load()).default;
	const host = { scope: { projectId: "p" }, hostApiVersion: 0 };
	const hub = render(createElement(Hub, { host, params: {} }));
	assert.match(hub, /session-insights-update-host/);
	return {
		hub,
		metadata: Object.fromEntries(
			extensions.map(({ name, title, description, commands, shortcuts }) => [
				name,
				{ title, description, commands, shortcuts },
			]),
		),
	};
}

installExtensionHost();
const runtime = mode === "installed" ? await standalone() : undefined;
if (!runtime) registerWebExtensions();
const catalog = await listExtensionCatalog(new Set());
const settings = Object.fromEntries(
	catalog
		.filter(({ name }) => name !== "hint-mode")
		.map(
			({
				name,
				title,
				description,
				tools,
				settings,
				apiVersion,
				hasParentExtensions,
				hasChildExtensions,
			}) => [
				name,
				{
					title,
					description,
					tools,
					settings,
					apiVersion,
					hasParentExtensions,
					hasChildExtensions,
				},
			],
		),
);
assert.equal(Object.keys(settings).length, 7);
assert.deepEqual(
	settings["ask-user-question"].settings.map(({ key, default: value }) => [key, value]),
	[["richPreviews", true]],
);
const server = await serverBehavior(dataDir);
const views = [];
for (const [locale, overlays] of [
	["en", {}],
	["es", {}],
	["es", { es: overrides }],
]) {
	await applyLocale(locale, overlays);
	const t = currentTranslator();
	if (overlays.es)
		for (const [key, text] of Object.entries(overrides))
			if (!key.endsWith("_other")) assert.equal(t(key), text);
	views.push(presentations(server));
}
const contributions = await shell();
const insights = await insightsBehavior(dataDir, runtime);
const snapshot = join(fixture, "bundled.json");
const hints = await hintMode();
const result = JSON.stringify({ server, settings, views, contributions, insights, hints });
if (!runtime) writeFileSync(snapshot, result);
else {
	await syncWebExtensions([]);
	assert.deepEqual(currentWebExtensions(), []);
	assert.deepEqual(extensionPanels(), []);
	assert.deepEqual(webExtensionCommands([]), []);
	assert.equal(currentToolRegistry().exact.size, 0);
	writeFileSync(runtime.declarationsPath, JSON.stringify({ extensions: [] }));
	await runtime.reconcile();
	assert.deepEqual(serverExtensions(), []);
	assert.deepEqual(JSON.parse(result), JSON.parse(readFileSync(snapshot, "utf8")));
	console.log(`check-extension-packages: standalone parity OK (${names.join(", ")})`);
}
