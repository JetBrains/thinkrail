import { expect, test } from "bun:test";
import type { PiBuiltinExtension } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { PiBuiltinsGroup } from "./PiBuiltinsGroup";

const USER_SETTINGS = "/home/me/.pi/agent/settings.json";
const BUILTINS: PiBuiltinExtension[] = [
	{ name: "mcp", enabled: false, scope: "user" },
	{ name: "tool-search", enabled: true, scope: "user" },
];
const noop = () => {};
const none = new Set<string>();
const noErrors = new Map<string, string>();

test("built-ins render as engine features with plain copy, a switch each and a row error inline", () => {
	const markup = renderToStaticMarkup(
		<PiBuiltinsGroup
			builtins={BUILTINS}
			settingsPath={USER_SETTINGS}
			busy={none}
			errors={new Map([["builtin:mcp", "Couldn't change the package"]])}
			onToggle={noop}
		/>,
	);
	expect(markup).toContain("Engine features");
	expect(markup).toContain("MCP client");
	expect(markup).toContain("Tool search");
	expect(markup).toContain('data-testid="builtin-toggle-mcp" data-active="false"');
	expect(markup).toContain('data-testid="builtin-toggle-tool-search" data-active="true"');
	expect(markup).toContain('data-testid="package-action-error"');
	expect(markup).toContain(USER_SETTINGS);
	expect(markup).not.toContain("builtin:mcp</code>");
	expect(markup).not.toContain("±builtin");
});

test("a built-in switched off reads as Changed and offers Reset; one left on does not", () => {
	const markup = renderToStaticMarkup(
		<PiBuiltinsGroup
			builtins={BUILTINS}
			settingsPath={USER_SETTINGS}
			busy={none}
			errors={noErrors}
			onToggle={noop}
		/>,
	);
	expect(markup).toContain('data-setting-row="builtin:mcp" data-changed="true"');
	expect(markup).toContain('aria-label="Reset MCP client to default"');
	expect(markup).not.toContain('data-setting-row="builtin:tool-search" data-changed');
	expect(markup).not.toContain('aria-label="Reset Tool search to default"');
});

test("a repository entry that decides a built-in names the repository's settings file", () => {
	const markup = renderToStaticMarkup(
		<PiBuiltinsGroup
			builtins={[{ name: "mcp", enabled: false, scope: "project" }]}
			settingsPath={USER_SETTINGS}
			projectSettingsPath="/repo/.pi/settings.json"
			busy={none}
			errors={noErrors}
			onToggle={noop}
		/>,
	);
	expect(markup).toContain("/repo/.pi/settings.json");
	expect(markup).not.toContain(USER_SETTINGS);
});

test("no built-ins, no group", () => {
	const markup = renderToStaticMarkup(
		<PiBuiltinsGroup
			builtins={[]}
			settingsPath={USER_SETTINGS}
			busy={none}
			errors={noErrors}
			onToggle={noop}
		/>,
	);
	expect(markup).toBe("");
});
