#!/usr/bin/env bun
// Run in a fresh process from check-extension-packages.ts, after its npm install.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolRendererBody } from "../apps/web/src/chat/ToolRendererBody";
import {
	currentToolRegistry,
	getToolSummary,
	readComposerSuggestions,
	registerToolRenderer,
} from "../apps/web/src/chat/toolRegistry";
import { installExtensionHost } from "../apps/web/src/extensions/host";
import {
	browserLoaderEnvironment,
	loadWebExtensions,
	setLoaderEnvironment,
	unloadWebExtension,
} from "../apps/web/src/extensions/loader";
import { applyLocale, currentTranslator } from "../packages/locales/src/react";
import {
	InstalledExtensions,
	resolveExtensionAsset,
	webHalfOf,
} from "../packages/server/src/extensions/installed";
import bundledServer from "../thinkrail-extensions/next-steps/server";
import bundledWeb from "../thinkrail-extensions/next-steps/web";
import { packPiPackage, publishablePiPackages, repoRoot } from "./pi-packages.ts";

const fixture = process.argv[2];
assert(fixture, "expected the installed check-extension-packages fixture directory");
const name = "next-steps";
const toolName = "suggest_next_steps";
const dataDir = mkdtempSync(join(dirname(fixture), "parity-"));
const folder = join(dataDir, name);
const webRequire = createRequire(join(repoRoot, "apps/web/package.json"));
const { createElement } = webRequire("react");
const { renderToStaticMarkup } = webRequire("react-dom/server");

// Only the public SDK, its peers and the packed portable pi package are available here.
function buildStandalone() {
	const build = join(fixture, name);
	const pi = publishablePiPackages().find((pkg) => pkg.name === "@thinkrail/pi-next-steps");
	assert(pi);
	const dependency = join(build, "node_modules", pi.name);
	mkdirSync(dependency, { recursive: true });
	execFileSync("tar", [
		"-xzf",
		packPiPackage(pi, dataDir),
		"--strip-components=1",
		"-C",
		dependency,
	]);
	for (const half of ["server", "web"]) {
		cpSync(join(repoRoot, "thinkrail-extensions", name, half), join(build, half), {
			recursive: true,
			filter: (path) => !path.includes(".test."),
		});
	}
	writeFileSync(
		join(build, "package.json"),
		JSON.stringify({
			name,
			version: "1.0.0",
			type: "module",
			keywords: ["thinkrail-extension"],
			dependencies: { [pi.name]: pi.version },
			thinkrail: { api: "1.1", server: "./server/index.ts", web: "./dist/web.js" },
		}),
	);
	writeFileSync(
		join(build, "tsconfig.json"),
		JSON.stringify({
			extends: "../tsconfig.server.json",
			compilerOptions: { allowImportingTsExtensions: true },
			include: ["server", "web"],
		}),
	);
	const node = (...args) => execFileSync("node", args, { cwd: build, stdio: "inherit" });
	for (const compiler of ["typescript", "typescript5"]) {
		node(join(fixture, "node_modules", compiler, "bin/tsc"), "-p", "tsconfig.json");
	}
	node(join(fixture, "node_modules/.bin/thinkrail-extension"), "build");
	// Runtime resolution must not see the build's SDK or dev copies of pi and typebox.
	renameSync(build, folder);
}

async function registerTool(descriptor) {
	assert.equal(descriptor.name, name);
	const tools = [];
	for (const factory of descriptor.extensions) {
		await factory({ registerTool: (tool) => tools.push(tool), on() {}, registerShortcut() {} });
	}
	assert.deepEqual(
		tools.map((tool) => tool.name),
		[toolName],
	);
	return tools[0];
}

buildStandalone();
writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [folder] }));
const runtime = new InstalledExtensions({ dataDir, reservedNames: () => [], skillRoots: () => [] });
await runtime.reconcile();
const [record] = runtime.records();
assert.equal(record.state, "loaded", record.error);
const installedTool = await registerTool(record.server.extension);
const bundledTool = await registerTool(bundledServer);
assert.deepEqual(installedTool.promptGuidelines, bundledTool.promptGuidelines);
const args = { suggestions: [" Run   tests ", "run tests", "Open PR"] };
const result = await installedTool.execute("call", args);
assert.deepEqual(result, await bundledTool.execute("call", args));

// Serve the real bundle from the asset resolver instead of starting an HTTP server.
installExtensionHost();
setLoaderEnvironment({
	...browserLoaderEnvironment,
	baseUrl: () => "https://host.invalid/",
	importModule: async (url) => {
		const asset = resolveExtensionAsset(runtime.records(), new URL(url).pathname);
		assert(asset);
		return import(pathToFileURL(asset.path).href);
	},
	report: (error) => console.error(error),
});
const web = webHalfOf(record);
assert(web);
assert(!currentToolRegistry().exact.has(toolName));
assert.deepEqual(await loadWebExtensions([{ name: record.name, ...web }]), [
	{ name, status: "loaded", tools: [toolName] },
]);
const overrides = {
	"nextSteps.summary_other": "Custom count: {{count}}",
	"nextSteps.list.empty": "Custom empty",
	"nextSteps.refused.summary": "Custom refusal",
	"nextSteps.refused.body": "Custom explanation",
};

async function presentations() {
	assert.equal(currentToolRegistry().exact.get(toolName)?.extension, name);
	const views = [];
	for (const [locale, overlays] of [
		["en", {}],
		["es", {}],
		["es", { es: overrides }],
	]) {
		await applyLocale(locale, overlays);
		const t = currentTranslator();
		if (overlays.es) assert.equal(t("nextSteps.refused.body"), overrides["nextSteps.refused.body"]);
		const refused = { details: { suggestions: [], refused: true } };
		for (const [input, output, chips, body] of [
			[args, result, ["Run tests", "Open PR"]],
			[{ suggestions: ["Legacy"] }, { details: {} }, ["Legacy"]],
			[args, { details: { suggestions: [] } }, [], t("nextSteps.list.empty")],
			[args, refused, [], t("nextSteps.refused.body")],
		]) {
			const props = {
				toolCallId: "call",
				toolName,
				args: input,
				result: output,
				status: "done",
				streaming: false,
				imageLabel: "",
			};
			const view = {
				summary: getToolSummary(t, toolName, props),
				card: renderToStaticMarkup(createElement(ToolRendererBody, props)),
				chips: readComposerSuggestions(toolName, input, output),
			};
			assert.deepEqual(view.chips, chips);
			assert.equal(
				view.summary,
				output === refused
					? t("nextSteps.refused.summary")
					: t("nextSteps.summary", { count: chips.length }),
			);
			assert(
				view.card.includes(body ?? chips.map((chip) => `<li>${chip}</li>`).join("")),
				view.card,
			);
			views.push(view);
		}
	}
	return views;
}

// The two registrations never coexist: a built-in would win and mask any regression.
const installed = await presentations();
unloadWebExtension(name);
assert(!currentToolRegistry().exact.has(toolName));
const { renderer, options } = bundledWeb.toolRenderers[toolName];
registerToolRenderer(toolName, renderer, options, bundledWeb.name);
assert.deepEqual(installed, await presentations());
console.log("check-extension-packages: Next Steps standalone parity OK");
