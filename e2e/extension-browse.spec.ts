import { expect, test } from "@playwright/test";
import { closeSettings, openAppFresh } from "./fixtures/app";
import { openDiscover } from "./fixtures/extensionsPage";
import {
	type CatalogListing,
	clearInstalledExtensions,
	declareExtensions,
	openExtensionsSettings,
	PALETTE_DIR,
	PALETTE_NAME,
	serveExtensionCatalog,
} from "./fixtures/installedExtensions";

const LISTINGS: CatalogListing[] = [
	{
		name: PALETTE_NAME,
		version: "0.1.0",
		title: "Palette",
		description: "Colour palettes from a base colour, shown as swatches.",
		author: "ThinkRail",
		api: "1.0",
		halves: ["server", "web"],
		repository: "https://github.com/JetBrains/thinkrail",
	},
	{
		name: "thinkrail-ext-jira",
		version: "2.0.0",
		title: "Jira",
		description: "Jira issues as agent tools.",
		author: "Sam Lee",
		api: "9.0",
		halves: ["server"],
	},
	{
		name: "thinkrail-ext-weather",
		version: "1.2.0",
		title: "Weather",
		description: "Forecasts in chat.",
		author: "Jane Doe",
		api: "1.0",
		halves: ["server", "web"],
		image: "https://thinkrail-e2e.invalid/preview.png",
		repository: "https://github.com/jane/thinkrail-ext-weather",
	},
];

test.afterEach(async ({ page }) => {
	if (page.isClosed() || !page.url().startsWith("http")) return;
	try {
		await serveExtensionCatalog(page, null);
		await clearInstalledExtensions(page);
	} finally {
		await closeSettings(page);
	}
});

function card(page: import("@playwright/test").Page, name: string) {
	return page.locator(`[data-testid="extension-browse-card"][data-name="${name}"]`);
}

test("Discover lists the catalog with search, installed and incompatible marks, installs from its confirm step and never contacts another origin", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const requested: string[] = [];
	page.on("request", (request) => {
		if (/^https?:/.test(request.url())) requested.push(request.url());
	});
	await openAppFresh(page);
	await serveExtensionCatalog(page, LISTINGS);
	await declareExtensions(page, [PALETTE_DIR]);
	const section = await openExtensionsSettings(page);
	await section.getByTestId("extensions-add").click();
	await expect(page.getByTestId("extensions-tab-discover")).toHaveAttribute(
		"aria-selected",
		"true",
	);
	const browse = section.getByTestId("settings-extension-browse");
	await expect(browse.getByTestId("extension-browse-trust")).toHaveText(
		"Community extensions aren't reviewed. Each one runs code on your computer — install ones you trust.",
	);
	await expect(browse.getByTestId("extension-browse-card")).toHaveCount(3);

	const weather = card(page, "thinkrail-ext-weather");
	await expect(weather).toContainText("Weather");
	await expect(weather.getByTestId("extension-browse-byline")).toHaveText("by Jane Doe · v1.2.0");
	await expect(weather).toContainText("Forecasts in chat.");
	await expect(weather.getByTestId("extension-browse-adds")).toHaveText(
		"Adds agent features · chat cards",
	);
	await expect(weather.getByTestId("extension-browse-npm")).toHaveAttribute(
		"href",
		"https://www.npmjs.com/package/thinkrail-ext-weather",
	);
	await expect(weather.getByTestId("extension-browse-repository")).toHaveAttribute(
		"href",
		"https://github.com/jane/thinkrail-ext-weather",
	);
	for (const listing of await browse.getByTestId("extension-browse-card").all()) {
		await listing.scrollIntoViewIfNeeded();
	}
	await expect(browse.locator("img")).toHaveCount(0);

	await expect(card(page, PALETTE_NAME).getByTestId("extension-browse-installed")).toBeVisible();
	await expect(card(page, PALETTE_NAME).getByTestId("extension-browse-install")).toHaveCount(0);
	const jira = card(page, "thinkrail-ext-jira");
	await expect(jira.getByTestId("extension-browse-incompatible")).toHaveText(
		"Needs a newer ThinkRail",
	);
	await expect(jira.getByTestId("extension-browse-install")).toBeDisabled();

	const search = browse.getByTestId("extension-browse-search");
	await search.fill("forecast");
	await expect(browse.getByTestId("extension-browse-card")).toHaveCount(1);
	await expect(card(page, "thinkrail-ext-weather")).toBeVisible();
	await search.fill("no-such-extension");
	await expect(browse.getByTestId("extension-browse-no-match")).toBeVisible();
	await search.fill("");
	await expect(browse.getByTestId("extension-browse-card")).toHaveCount(3);
	await search.focus();
	await page.keyboard.press("ArrowDown");
	await expect(browse.getByTestId("extension-browse-card").first()).toBeFocused();
	await search.fill("zzz");
	await search.press("Escape");
	await expect(search).toHaveValue("");

	await weather.getByTestId("extension-browse-install").click();
	const dialog = page.getByTestId("install-package-dialog");
	await expect(dialog.getByTestId("install-package-body")).toHaveAttribute("data-step", "confirm");
	await expect(dialog).toContainText("Install Weather?");
	await expect(dialog).toContainText("by Jane Doe · v1.2.0");
	await expect(dialog.getByTestId("install-package-confirm-adds")).toHaveText(
		"Adds agent features · chat cards",
	);
	await expect(dialog.getByTestId("install-package-confirm-source")).toHaveText(
		"npm:thinkrail-ext-weather",
	);
	await expect(dialog).toContainText("runs code on this machine and in the app");
	await expect(dialog.getByTestId("install-package-scope")).toHaveCount(0);
	await dialog.getByTestId("install-package-confirm").click();
	await expect(dialog.getByTestId("install-package-body")).toHaveAttribute("data-step", "failed", {
		timeout: 60_000,
	});
	await expect(dialog.getByTestId("install-package-error")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	const hostOrigin = new URL(page.url()).origin;
	expect(requested.filter((url) => new URL(url).origin !== hostOrigin)).toEqual([]);
});

test("Discover says when the catalog is unreachable, keeps the Installed list working and recovers on Retry", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await openAppFresh(page);
	await serveExtensionCatalog(page, null);
	await declareExtensions(page, [PALETTE_DIR]);
	const section = await openExtensionsSettings(page);
	await openDiscover(page);
	const browse = section.getByTestId("settings-extension-browse");
	await expect(browse.getByTestId("extension-browse-failed")).toContainText(
		"Can't reach the extension catalog.",
	);
	await expect(browse.getByTestId("extension-browse-failed")).toContainText(
		"Your installed extensions keep working.",
	);
	await expect(
		browse.getByTestId("extension-browse-footer").getByTestId("packages-install"),
	).toBeVisible();
	await page.getByTestId("extensions-tab-installed").click();
	await expect(
		section.locator(`[data-testid="extension-list-row"][data-name="${PALETTE_NAME}"]`),
	).toHaveAttribute("data-state", "loaded");
	await expect(section.getByTestId("extensions-all")).toBeVisible();

	await serveExtensionCatalog(page, []);
	await openDiscover(page);
	await browse.getByTestId("extension-browse-retry").click();
	await expect(browse.getByTestId("extension-browse-empty")).toBeVisible();
	await expect(browse.getByTestId("extension-browse-guide")).toHaveAttribute(
		"href",
		"https://thinkrail.ai/docs/build-an-extension/",
	);
});

test("at 320 px a listing's actions wrap under its text, so Install is reachable without scrolling sideways", async ({
	page,
}) => {
	await openAppFresh(page);
	await serveExtensionCatalog(page, LISTINGS);
	await openExtensionsSettings(page);
	await openDiscover(page);
	await page.setViewportSize({ width: 320, height: 720 });
	const weather = card(page, "thinkrail-ext-weather");
	const install = weather.getByTestId("extension-browse-install");
	await install.scrollIntoViewIfNeeded();
	const content = page.locator("[data-settings-content]");
	const overflow = await content.evaluate((node) => node.scrollWidth - node.clientWidth);
	expect(overflow, "the settings content scrolls sideways").toBeLessThanOrEqual(0);
	const [row, button, text] = await Promise.all([
		weather.boundingBox(),
		install.boundingBox(),
		weather.getByText("Forecasts in chat.").boundingBox(),
	]);
	if (!row || !button || !text) throw new Error("the listing is not laid out");
	expect(button.x + button.width).toBeLessThanOrEqual(row.x + row.width);
	expect(button.x + button.width).toBeLessThanOrEqual(320);
	expect(button.y).toBeGreaterThanOrEqual(text.y + text.height);
});
