import { expect, test } from "bun:test";
import type { ExtensionBrowseEntry } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { localKeys } from "@thinkrail/ui/local-keys";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { LOCAL_KEY_DEFAULTS } from "../keybindings";
import {
	dom,
	type FakeNode,
	parseMarkup,
	press,
	resetDom,
} from "../settingsKit/settingsFakeDom.test";
import { settingsKeyDown } from "../settingsKit/useSettingsKeyboard";
import {
	AUTHORING_GUIDE_URL,
	EXTENSIONS_SHOWCASE_URL,
	ExtensionBrowse,
	type ExtensionBrowseRead,
	listingAddsLine,
	listingByline,
	matchesBrowseQuery,
	PI_GALLERY_URL,
} from "./ExtensionBrowse";

const WEATHER: ExtensionBrowseEntry = {
	name: "thinkrail-ext-weather",
	version: "1.2.0",
	title: "Weather",
	description: "Forecasts in chat.",
	author: "Jane Doe",
	api: "1.0",
	halves: ["server", "web"],
	install: "npm:thinkrail-ext-weather",
	npm: "https://www.npmjs.com/package/thinkrail-ext-weather",
	repository: "https://github.com/jane/thinkrail-ext-weather",
	publishedAt: "2026-11-10T09:30:00.000Z",
	installed: false,
};
const CARDS: ExtensionBrowseEntry = {
	name: "@acme/thinkrail-review-cards",
	version: "0.3.1",
	description: "Review cards for diffs.",
	api: "1.0",
	halves: ["web"],
	install: "npm:@acme/thinkrail-review-cards",
	npm: "https://www.npmjs.com/package/@acme/thinkrail-review-cards",
	publishedAt: "2026-11-12T16:05:12.345Z",
	installed: true,
};
const JIRA: ExtensionBrowseEntry = {
	...WEATHER,
	name: "thinkrail-ext-jira",
	title: "Jira",
	api: "2.0",
	halves: ["server"],
	install: "npm:thinkrail-ext-jira",
};

function render(read: ExtensionBrowseRead, query = "") {
	return renderToStaticMarkup(
		<TooltipProvider>
			<ExtensionBrowse
				read={read}
				query={query}
				onQueryChange={() => {}}
				onRetry={() => {}}
				onInstall={() => {}}
				onInstallFromLink={() => {}}
			/>
		</TooltipProvider>,
	);
}

const loaded = (extensions: ExtensionBrowseEntry[]): ExtensionBrowseRead => ({
	status: "loaded",
	result: { generatedAt: "2026-11-17T12:00:00.000Z", extensions },
});

function card(root: FakeNode, name: string): FakeNode {
	const found = root.querySelector(`[data-testid="extension-browse-card"][data-name="${name}"]`);
	if (!found) throw new Error(`no card ${name}`);
	return found;
}

const text = (markup: string, testId: string) =>
	markup.match(new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`))?.[1];

test("a listing shows its byline, description, what it adds, its links and action, and never an author-chosen image", () => {
	const withImage = { ...WEATHER, image: "https://example.com/preview.png" };
	const markup = render(loaded([withImage, CARDS, JIRA]));
	expect(markup).not.toContain("<img");
	expect(markup).not.toContain("example.com");

	const weather = render(loaded([withImage]));
	expect(weather).toContain("Weather");
	expect(text(weather, "extension-browse-byline")).toBe("by Jane Doe · v1.2.0");
	expect(weather).toContain("Forecasts in chat.");
	expect(text(weather, "extension-browse-adds")).toBe("Adds agent features · chat cards");
	expect(weather).toContain('href="https://www.npmjs.com/package/thinkrail-ext-weather"');
	expect(weather).toContain('href="https://github.com/jane/thinkrail-ext-weather"');
	expect(text(weather, "extension-browse-repository")).toBe("Source ↗");
	expect(weather).toMatch(/data-testid="extension-browse-install"(?![^>]*disabled)[^>]*>Install</);

	const installed = render(loaded([CARDS]));
	expect(installed).toContain('data-testid="extension-browse-installed"');
	expect(installed).not.toContain('data-testid="extension-browse-install"');
	expect(text(installed, "extension-browse-byline")).toBe("v0.3.1");
	expect(text(installed, "extension-browse-adds")).toBe("Adds chat cards");

	const jira = render(loaded([JIRA]));
	expect(text(jira, "extension-browse-incompatible")).toBe("Needs a newer ThinkRail");
	expect(jira).toContain("Built for extension API 2.0, which this ThinkRail can&#x27;t load.");
	expect(jira).not.toContain("extension-browse-adds");
	expect(jira).toMatch(/data-testid="extension-browse-install" disabled=""[^>]*>Install</);
});

test("one safety note sits above the listings and the footer stays reachable in every state", () => {
	const reads: ExtensionBrowseRead[] = [
		loaded([WEATHER]),
		loaded([]),
		{ status: "loading" },
		{ status: "failed", code: "EXTENSION_CATALOG_OFFLINE" },
	];
	for (const read of reads) {
		const markup = render(read);
		expect(markup.match(/data-testid="extension-browse-trust"/g)).toHaveLength(1);
		expect(markup).toContain(
			"Community extensions aren&#x27;t reviewed. Each one runs code on your computer — install ones you trust.",
		);
		const root = parseMarkup(markup);
		const footer = root.querySelector('[data-testid="extension-browse-footer"]');
		expect(footer?.getAttribute("data-setting-row")).toBe("extension-browse-footer");
		expect(footer?.getAttribute("data-setting-id")).toBe("install-package");
		const install = footer?.querySelector('[data-testid="packages-install"]');
		expect(install?.getAttribute("aria-haspopup")).toBe("dialog");
		expect(text(markup, "packages-install")).toBe("Install from a link…");
		const hrefs = [
			"extensions-gallery-link",
			"packages-gallery-link",
			"extension-browse-build",
		].map((id) => footer?.querySelector(`[data-testid="${id}"]`)?.getAttribute("href"));
		expect(hrefs).toEqual([EXTENSIONS_SHOWCASE_URL, PI_GALLERY_URL, AUTHORING_GUIDE_URL]);
		expect(markup.indexOf("extension-browse-trust")).toBeLessThan(
			markup.indexOf("extension-browse-footer"),
		);
	}
});

test("a listing's byline and Adds line read in plain words", () => {
	expect(listingByline(t, { author: "Jane", version: "1.0.0" })).toBe("by Jane · v1.0.0");
	expect(listingByline(t, { author: "Jane" })).toBe("by Jane");
	expect(listingByline(t, {})).toBeNull();
	expect(listingAddsLine(t, ["server"])).toBe("Adds agent features");
	expect(listingAddsLine(t, ["server", "web"])).toBe("Adds agent features · chat cards");
	expect(listingAddsLine(t, ["server"])).not.toMatch(/tool/);
	expect(listingAddsLine(t, [])).toBeNull();
});

test("listings are one keyboard list after the search field, said in visible text", () => {
	const markup = render(loaded([WEATHER, CARDS, JIRA]));
	expect(markup).toContain('data-setting-id="extension-browse"');
	expect(markup).toMatch(
		/data-setting-row="extension-browse-search"[^>]*>[\s\S]*data-testid="extension-browse-search"/,
	);
	expect(markup).toContain('data-focus-list="extension-browse"');
	expect(markup).toContain(`data-focus-row="${WEATHER.name}"`);
	expect(markup).toMatch(/<li[^>]*data-setting-row="extension-browse\/[^"]+"[^>]*tabindex="-1"/);
	expect(markup).toMatch(/aria-haspopup="dialog"[^>]*data-testid="extension-browse-install"/);
	expect(markup).not.toContain("data-setting-primary");
	expect(markup).toMatch(/tabindex="(0|-1)"[^>]*data-testid="extension-browse-install"/);
	expect(markup).toMatch(/tabindex="(0|-1)"[^>]*data-testid="extension-browse-npm"/);
	expect(markup).not.toContain("truncate");
	expect(markup).not.toContain(" title=");
});

test("the search narrows by title, name, description or author and says when nothing matches", () => {
	expect(matchesBrowseQuery(WEATHER, "jane")).toBe(true);
	expect(matchesBrowseQuery(WEATHER, "FORECAST")).toBe(true);
	expect(matchesBrowseQuery(CARDS, "weather")).toBe(false);
	expect(matchesBrowseQuery(CARDS, "  ")).toBe(true);
	const none = render(loaded([WEATHER]), "zzz");
	expect(none).toContain('data-testid="extension-browse-no-match"');
	expect(none).toContain("zzz");
});

test("an empty catalog links to the authoring guide", () => {
	const markup = render(loaded([]));
	expect(markup).toMatch(
		/data-setting-row="extension-browse-empty"[^>]*data-testid="extension-browse-empty"/,
	);
	expect(markup).toContain(`href="${AUTHORING_GUIDE_URL}"`);
	expect(markup).not.toContain("extension-browse-search");
});

test("an unreachable, offline or invalid catalog says so with a retry", () => {
	const unreachable = render({ status: "failed", code: "EXTENSION_CATALOG_UNREACHABLE" });
	expect(unreachable).toContain("Can&#x27;t reach the extension catalog.");
	expect(unreachable).toContain("Your installed extensions keep working.");
	expect(unreachable).toContain('data-testid="extension-browse-retry"');
	expect(unreachable).toMatch(
		/data-testid="extension-browse-failed"[^>]*data-setting-row="extension-browse-failed"/,
	);
	expect(render({ status: "failed", code: undefined })).toContain(
		"Can&#x27;t reach the extension catalog.",
	);
	expect(render({ status: "failed", code: "EXTENSION_CATALOG_OFFLINE" })).toContain("offline mode");
	expect(render({ status: "failed", code: "EXTENSION_CATALOG_INVALID" })).toContain(
		"couldn&#x27;t be read",
	);
	expect(render({ status: "loading" })).toContain('data-status="loading"');
});

test("the row walk reaches a listing's Install after its links, and Install has no twin", () => {
	const root = parseMarkup(render(loaded([WEATHER])));
	const walkKeys = localKeys(null, "settings", LOCAL_KEY_DEFAULTS.settings);
	const landed: (string | null)[] = [];
	let target = root.querySelector('[data-testid="extension-browse-npm"]');
	for (let step = 0; step < 2 && target; step++) {
		resetDom();
		settingsKeyDown(
			{ defaultPrevented: false, nativeEvent: press("ArrowRight") },
			root,
			target,
			walkKeys,
			{ toNav: () => {} },
		);
		const focused: FakeNode | null = dom.focused;
		landed.push(focused?.getAttribute("data-testid") ?? null);
		target = focused;
	}
	expect(landed).toEqual(["extension-browse-repository", "extension-browse-install"]);
	expect(card(root, WEATHER.name).querySelectorAll('[aria-haspopup="dialog"]')).toHaveLength(1);
});
