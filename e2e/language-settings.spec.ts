import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	closeSettings,
	enterDefaultWorkspace,
	openAppFresh,
	openFixtureProject,
	openSettingsSection,
	revealWorkbenchTool,
} from "./fixtures/app";
import { git } from "./fixtures/git";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";

const BUILT_IN_TRANSLATION = /\/assets\/[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*-[\w-]{8}\.json$/;

const LOCALES_DIR = join(E2E_DATA_DIR, "locales");

function writeLocale(name: string, content: string): void {
	mkdirSync(LOCALES_DIR, { recursive: true });
	writeFileSync(join(LOCALES_DIR, name), content);
}

function removeLocale(name: string): void {
	rmSync(join(LOCALES_DIR, name), { force: true });
}

async function openLanguageSettings(page: Page) {
	await openSettingsSection(page, "language");
	const section = page.getByTestId("settings-language");
	await expect(section).toBeVisible();
	return section;
}

async function selectRussian(page: Page) {
	const section = await openLanguageSettings(page);
	await section.getByTestId("language-ru").click();
	await expect(page.locator("html")).toHaveAttribute("lang", "ru");
	const dialog = page.getByTestId("settings-dialog");
	await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
	await expect(dialog).toBeHidden();
}

test.afterEach(async ({ page }) => {
	for (const name of ["de.json", "fr.json", "ja.json"]) removeLocale(name);
	if (page.isClosed()) return;
	const section = await openLanguageSettings(page);
	const system = section.getByTestId("language-system");
	if ((await system.getAttribute("data-active")) !== "true") await system.click();
	await expect(system).toHaveAttribute("data-active", "true");
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("a local language file is listed, selectable, live-reloaded, and survives deletion", async ({
	page,
}) => {
	writeLocale(
		"de.json",
		JSON.stringify({ "settings.language.title": "Sprache", "settings.nav.language": "Sprache" }),
	);
	await openFixtureProject(page);
	const section = await openLanguageSettings(page);

	const german = section.getByTestId("language-de");
	await expect(german).toContainText("Deutsch");
	await expect(german).toContainText("Local file");
	await expect(section.getByTestId("language-en")).toContainText("Built-in");

	await german.click();
	await expect(german).toHaveAttribute("data-active", "true");
	await expect(page.locator("html")).toHaveAttribute("lang", "de");
	await expect(page.getByTestId("settings-nav-language")).toContainText("Sprache");

	writeLocale(
		"de.json",
		JSON.stringify({ "settings.language.title": "Sprache", "settings.nav.language": "Sprachen" }),
	);
	await expect(page.getByTestId("settings-nav-language")).toContainText("Sprachen");

	writeLocale("fr.json", "{ not json");
	const broken = section.getByTestId("language-broken-fr.json");
	await expect(broken).toContainText("isn't valid JSON");
	await expect(broken).toBeDisabled();

	await page.reload();
	await openLanguageSettings(page);
	await expect(page.locator("html")).toHaveAttribute("lang", "de");

	removeLocale("de.json");
	await expect(page.getByTestId("language-missing-de")).toHaveAttribute("data-active", "true");
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	await expect(page.getByTestId("settings-nav-language")).toContainText("Language");

	writeLocale("de.json", JSON.stringify({ "settings.nav.language": "Sprache" }));
	await expect(page.getByTestId("language-de")).toHaveAttribute("data-active", "true");
	await expect(page.locator("html")).toHaveAttribute("lang", "de");
});

test("a built-in translation downloads only when picked and renders after a reload", async ({
	page,
}) => {
	const translationFiles: string[] = [];
	page.on("request", (request) => {
		if (BUILT_IN_TRANSLATION.test(request.url())) {
			translationFiles.push(request.url());
		}
	});
	await openFixtureProject(page);
	const section = await openLanguageSettings(page);
	expect(translationFiles).toEqual([]);

	// The language is an expensive choice: arrows only move a pending pick, Enter applies it.
	const spanish = section.getByTestId("language-es");
	await spanish.focus();
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("ArrowDown");
	await expect(spanish).toBeFocused();
	await expect(spanish).toHaveAttribute("data-pending", "true");
	await expect(section.getByText("Press Enter to apply")).toBeVisible();
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	expect(translationFiles).toEqual([]);
	await page.keyboard.press("Enter");
	await expect(page.locator("html")).toHaveAttribute("lang", "es");
	await expect(page.getByTestId("settings-nav-language")).toContainText("Idioma");
	expect(translationFiles).toHaveLength(1);
	expect(translationFiles[0]).toContain("/assets/es-");

	await page.reload();
	await openLanguageSettings(page);
	await expect(page.locator("html")).toHaveAttribute("lang", "es");
	await expect(page.getByTestId("settings-nav-language")).toContainText("Idioma");
});

test("a local file for a built-in language downloads its translation only when that language is picked", async ({
	page,
}) => {
	writeLocale("ja.json", JSON.stringify({ "settings.nav.language": "言語 (local)" }));
	const translationFiles: string[] = [];
	page.on("request", (request) => {
		if (BUILT_IN_TRANSLATION.test(request.url())) {
			translationFiles.push(request.url());
		}
	});
	await openFixtureProject(page);
	const section = await openLanguageSettings(page);
	await expect(section.getByTestId("language-ja")).toContainText(
		"Built-in, customized by local file",
	);
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	expect(translationFiles).toEqual([]);

	await section.getByTestId("language-es").click();
	await expect(page.getByTestId("settings-nav-language")).toContainText("Idioma");
	expect(translationFiles).toHaveLength(1);
	expect(translationFiles[0]).toContain("/assets/es-");

	await section.getByTestId("language-ja").click();
	await expect(page.locator("html")).toHaveAttribute("lang", "ja");
	await expect(page.getByTestId("settings-nav-language")).toContainText("言語 (local)");
	expect(translationFiles).toHaveLength(2);
	expect(translationFiles[1]).toContain("/assets/ja-");
});

test("a translation that failed to download offers a Retry that loads it", async ({ page }) => {
	const translation = /\/assets\/es-[\w-]+\.json$/;
	const attempts: string[] = [];
	page.on("request", (request) => {
		if (translation.test(request.url())) attempts.push(request.url());
	});
	await page.route(translation, (route) => route.abort());
	await openFixtureProject(page);
	const section = await openLanguageSettings(page);
	await section.getByTestId("language-es").click();
	const failure = page.getByTestId("toast").filter({ hasText: "Couldn't load the translation" });
	await expect(failure).toBeVisible();
	await expect(section.getByTestId("language-es")).toHaveAttribute("data-active", "true");
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	await expect(page.getByTestId("settings-nav-language")).toContainText("Language");
	expect(attempts).toHaveLength(1);

	await page.unroute(translation);
	await failure.getByTestId("toast-action").click();
	await expect(page.locator("html")).toHaveAttribute("lang", "es");
	await expect(page.getByTestId("settings-nav-language")).toContainText("Idioma");
	expect(attempts).toHaveLength(2);
});

test("switching language re-renders cached labels, markup strings and a mounted editor's controls, including live catalog edits", async ({
	page,
}) => {
	const german = (files: string) =>
		JSON.stringify({
			"workbench.tool.files": files,
			"settings.language.add.steps": "Lade <0>en.json</0> herunter und übersetze die Werte.",
			"review.widget.commentOnSelection": "Auswahl kommentieren",
		});
	writeLocale("de.json", german("Dateien"));
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	const filesTool = page.getByTestId("tool-rail-files");
	await expect(filesTool).toHaveAccessibleName(/Files/);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "notes.txt" }).click();
	const commentButton = page.getByTestId("review-add-icon");
	await expect(commentButton).toHaveAttribute("title", "Comment on selection");

	const section = await openLanguageSettings(page);
	await section.getByTestId("language-de").click();
	await expect(section.getByTestId("language-add")).toContainText("Lade en.json herunter");
	await closeSettings(page);
	await expect(filesTool).toHaveAccessibleName(/Dateien/);
	await expect(commentButton).toHaveAttribute("title", "Auswahl kommentieren");
	await expect(commentButton).toHaveAttribute("aria-label", "Auswahl kommentieren");

	writeLocale("de.json", german("Dateiliste"));
	await expect(filesTool).toHaveAccessibleName(/Dateiliste/);
	await expect(page.getByTestId("center-tabs")).toBeVisible();
});

test("the projectless chat menu and model search use compact Russian copy", async ({ page }) => {
	await openAppFresh(page);
	await selectRussian(page);
	await page.getByTestId("add-chat").click();
	await expect(page.getByTestId("scope-context")).toHaveAttribute("data-context", "chat");
	await page.getByTestId("scope-workspace").click();
	const menu = page.getByTestId("scope-chat-menu");
	await expect(menu).toBeVisible();
	await shot(menu, "russian-localization", "chat-menu");
	await expect.soft(menu.getByText("Чаты", { exact: true })).toBeVisible();
	await expect.soft(menu.getByTestId("scope-chat-new")).toHaveText("Новый чат без проекта");
	await expect
		.soft(menu.getByTestId("scope-chat-continue"))
		.toHaveText("Продолжить в рабочей области…");
	await expect.soft(menu.getByTestId("scope-chat-delete")).toHaveText("Удалить чат…");
	await page.keyboard.press("Escape");

	await page.getByTestId("model-selector").last().click();
	const search = page.locator("[cmdk-input]");
	await expect(search).toBeFocused();
	await shot(search.locator(".."), "russian-localization", "model-search");
	await expect.soft(search).toHaveAttribute("placeholder", "Поиск моделей… (opus high)");
	await page.keyboard.press("Escape");
});

test("long Russian labels stay clear of the setup icon and branch status", async ({ page }) => {
	const specs = ["SPEC.md", join("module-a", "SPEC.md")];
	for (const spec of specs) rmSync(join(E2E_FIXTURE_REPO, spec), { force: true });
	try {
		await openFixtureProject(page);
		await expect(page.getByTestId("welcome-cta")).toContainText("Set up project");
	} finally {
		git(E2E_FIXTURE_REPO, "checkout", "--", ...specs);
	}
	await selectRussian(page);

	const setup = page.getByTestId("welcome-cta");
	const badge = setup.getByText("сначала спецификация", { exact: true });
	await expect(badge).toBeVisible();
	await shot(setup, "russian-localization", "welcome-card");
	const [badgeBox, iconBox] = await Promise.all([
		badge.boundingBox(),
		setup.locator("svg").boundingBox(),
	]);
	if (!badgeBox || !iconBox) throw new Error("The setup badge and icon must be visible");
	expect.soft(iconBox.x + iconBox.width).toBeLessThanOrEqual(badgeBox.x);

	await page.getByTestId("welcome-action").filter({ hasText: "Открыть папку проекта" }).click();
	await page.getByTestId("scope-branch-trigger").click();
	const card = page.getByTestId("scope-branch-popover");
	const summary = card.getByTestId("scope-remote-summary");
	await expect(summary).toHaveText("Нет удалённого репозитория origin");
	await shot(card, "russian-localization", "branch-card");
	const captionRight = await card
		.getByText("Удалённый репозиторий", { exact: true })
		.evaluate((caption) => {
			const text = document.createRange();
			text.selectNodeContents(caption);
			return text.getBoundingClientRect().right;
		});
	const summaryBox = await summary.boundingBox();
	if (!summaryBox) throw new Error("The remote summary must be visible");
	expect.soft(captionRight).toBeLessThanOrEqual(summaryBox.x);
	await page.keyboard.press("Escape");
});
