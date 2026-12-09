import { expect, test } from "bun:test";
import type { PiLooseExtension, PiPackageResource } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { parseMarkup } from "@/settingsKit/settingsFakeDom.test";
import { partsOfUnit, rowsOf } from "@/settingsKit/settingsWalk";
import { LooseRow, packageChips } from "./PiPackagesSettings";

const RESOURCES: PiPackageResource[] = [
	{
		type: "extensions",
		path: "/pkg/extensions/jira.ts",
		displayName: "jira.ts",
		enabled: true,
		tools: ["jira_search", "jira_issue"],
		commands: ["jira"],
	},
	{
		type: "extensions",
		path: "/pkg/extensions/legacy.ts",
		displayName: "legacy.ts",
		enabled: false,
	},
	{ type: "skills", path: "/pkg/skills/triage/SKILL.md", displayName: "triage", enabled: true },
];

const GUARD: PiLooseExtension = {
	path: "/home/me/.pi/agent/extensions/guard.ts",
	displayName: "guard.ts",
	scope: "user",
	explicit: false,
	enabled: true,
	error: "SyntaxError: Unexpected token '}'",
};

const { error: _error, ...CLEAN } = GUARD;

const noop = () => {};

test("packageChips lists tools and slash commands of enabled extensions only", () => {
	expect(packageChips(RESOURCES)).toEqual(["jira_search", "jira_issue", "/jira"]);
});

test("a loose file row carries its path, the local-file tag, its load error, Open folder and its switch", () => {
	const markup = renderToStaticMarkup(
		<LooseRow entry={GUARD} busy={false} error={undefined} onAction={noop} />,
	);
	expect(markup).toContain('data-testid="loose-extension-row"');
	expect(markup).toContain("guard.ts");
	expect(markup).toContain("local file");
	expect(markup).toContain('data-testid="package-load-error"');
	expect(markup).toContain("Failed to load: SyntaxError");
	expect(markup).toContain('data-testid="loose-extension-reveal"');
	expect(markup).toContain('data-testid="loose-extension-toggle" data-active="true"');
	expect(markup).not.toContain("aria-haspopup");
});

test("a loose file row has no primary: Open folder is its button and the switch its toggle", () => {
	const root = parseMarkup(
		renderToStaticMarkup(
			<ul>
				<LooseRow entry={CLEAN} busy={false} error={undefined} onAction={noop} />
			</ul>,
		),
	);
	const [row] = rowsOf(root);
	if (!row) throw new Error("no row");
	const parts = partsOfUnit(row);
	expect(parts.primary).toBeNull();
	expect(parts.toggle?.getAttribute("data-testid")).toBe("loose-extension-toggle");
	expect(parts.buttons.map((button) => button.getAttribute("data-testid"))).toEqual([
		"loose-extension-reveal",
	]);
});
