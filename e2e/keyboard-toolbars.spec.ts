import { realpathSync, rmSync, utimesSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	createWorkspaceViaDialog,
	enterDefaultWorkspace,
	openFixtureProject,
	revealWorkbenchTool,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_701_500_000_000;

const filesToolbar = (page: Page) => page.getByRole("toolbar", { name: "Files view" });
const feed = (page: Page) => page.locator("[data-transcript-feed]");

function containsFocus(container: Locator): Promise<boolean> {
	return container.evaluate((element) => element.contains(document.activeElement));
}

function isFocused(locator: Locator): Promise<boolean> {
	return locator.evaluate((element) => element === document.activeElement);
}

async function expectOnlyStop(toolbar: Locator, stop: Locator): Promise<void> {
	await expect(toolbar.locator('[tabindex="0"]')).toHaveCount(1);
	await expect(stop).toHaveAttribute("tabindex", "0");
}

test("the Files header is one Tab stop that arrows and Home/End walk without pressing anything", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");
	const toolbar = filesToolbar(page);
	const all = page.getByTestId("files-mode-all");
	const changed = page.getByTestId("files-mode-changed");
	const collapse = page.getByTestId("files-collapse-all");
	await expect(collapse).toBeVisible();
	await expect(all).toHaveAttribute("aria-pressed", "true");
	await expectOnlyStop(toolbar, all);

	await all.focus();
	await page.keyboard.press("ArrowRight");
	await expect(changed).toBeFocused();
	await expectOnlyStop(toolbar, changed);
	await expect(all).toHaveAttribute("aria-pressed", "true");
	await expect(changed).toHaveAttribute("aria-pressed", "false");

	await page.keyboard.press("ArrowRight");
	await expect(collapse).toBeFocused();
	await page.keyboard.press("ArrowRight");
	await expect(all).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await expect(collapse).toBeFocused();
	await page.keyboard.press("Home");
	await expect(all).toBeFocused();
	await page.keyboard.press("End");
	await expect(collapse).toBeFocused();
	await expectOnlyStop(toolbar, collapse);
	await expect(all).toHaveAttribute("aria-pressed", "true");

	await page.keyboard.press("Tab");
	await expect.poll(() => containsFocus(toolbar)).toBe(false);
	await expect.poll(() => containsFocus(page.getByRole("tree", { name: "Files" }))).toBe(true);
	await page.keyboard.press("Shift+Tab");
	await expect(collapse).toBeFocused();
	await expectOnlyStop(toolbar, collapse);
});

test("the Artifacts view menu opens on ArrowDown from its toolbar stop and Esc returns there", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "artifacts");
	const toolbar = page.getByRole("toolbar", { name: "Artifacts" });
	const view = page.getByTestId("artifacts-view");
	const filter = page.getByTestId("artifacts-filter-all");

	await filter.focus();
	await expectOnlyStop(toolbar, filter);
	for (let press = 0; press < 4 && !(await isFocused(view)); press += 1) {
		await page.keyboard.press("ArrowRight");
	}
	await expect(view).toBeFocused();
	await expectOnlyStop(toolbar, view);

	await page.keyboard.press("ArrowDown");
	const menu = page.getByTestId("artifacts-view-menu");
	await expect(menu).toBeVisible();
	await expect.poll(() => containsFocus(menu)).toBe(true);
	await page.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	await expect(view).toBeFocused();
	await expectOnlyStop(toolbar, view);
});

test("Esc on a side panel's toolbar still climbs to the chat feed", async ({ page }) => {
	await openFixtureProject(page);
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "toolbar escape",
		messages: [
			{ role: "user", text: "Which toolbar keys move?", timestamp: BASE_TS },
			{
				role: "assistant",
				text: "Arrows and Home/End move between a toolbar's buttons.",
				stopReason: "stop",
				timestamp: BASE_TS + 1_000,
			},
		],
	});
	utimesSync(session.path, new Date(BASE_TS + 50_000), new Date(BASE_TS + 50_000));
	try {
		await enterDefaultWorkspace(page);
		await expect(
			page.locator("[data-chat-row-id]").filter({ hasText: "Arrows and Home/End move" }),
		).toBeVisible();
		await revealWorkbenchTool(page, "files");
		const all = page.getByTestId("files-mode-all");
		await all.focus();
		await page.keyboard.press("ArrowRight");
		await expect(page.getByTestId("files-mode-changed")).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(feed(page)).toBeFocused();
		await expect(page.getByTestId("files-mode-changed")).toHaveAttribute("tabindex", "0");
	} finally {
		rmSync(session.path, { force: true });
	}
});
