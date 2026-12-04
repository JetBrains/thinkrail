import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { designSourceFiles, designSourceLabel } from "../../scripts/designSources";
import { normalizeEol } from "../../scripts/generatedFiles";

const TOOLBAR_SOURCE = "packages/ui/toolbar.tsx";

const OWN_TOOLBARS: Record<string, string> = {
	"shell/layout/AuxiliaryRail.tsx":
		"the rail's Tab stop follows its activeKey; it borrows only handleToolbarKeyDown's movement",
	"chat/PullRequestCompletionMenu.tsx":
		"Tab and Escape leave the whole completion menu, so its chips take handleToolbarKeyDown without a Tab stop",
	"thinkrail-extensions/session-insights/web/context/RequestDiffView.tsx":
		"a virtualized vertical list whose rows mount as it scrolls, with its own ↑/↓/PageUp/PageDown keys",
};

const ROLE_TOOLBAR = /role(?:=|:\s*)\{?\s*["']toolbar["']/g;

describe("toolbar adoption", () => {
	it("renders every role=toolbar through the Toolbar primitive or a named exception", () => {
		const found: string[] = [];
		for (const file of designSourceFiles().filter((path) => /\.tsx?$/.test(path))) {
			const label = designSourceLabel(file);
			if (label === TOOLBAR_SOURCE) continue;
			const source = normalizeEol(readFileSync(file, "utf8"));
			if (source.match(ROLE_TOOLBAR)) found.push(label);
		}
		expect(found.sort()).toEqual(Object.keys(OWN_TOOLBARS).sort());
	});
});
