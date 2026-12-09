import { expect, type Locator, type Page } from "@playwright/test";
import { openSettingsSection } from "./app";

/** Settings → Extensions on its Installed tab's list (the page's first view). */
export async function openExtensionsSettings(page: Page): Promise<Locator> {
	await openSettingsSection(page, "extensions");
	const back = page.getByTestId("settings-back");
	if (await back.isVisible()) await back.click();
	const installed = page.getByTestId("extensions-tab-installed");
	if ((await installed.count()) > 0 && (await installed.getAttribute("aria-selected")) !== "true") {
		await installed.click();
	}
	const section = page.getByTestId("settings-extensions");
	await expect(section).toBeVisible();
	return section;
}

/** The Installed list's row of one extension or pi package, by its name. */
export function extensionRow(page: Page, name: string): Locator {
	return page.locator(`[data-testid="extension-list-row"][data-name="${name}"]`);
}

/** Opens a row's details view from the Installed list. */
export async function openExtensionDetails(page: Page, name: string): Promise<Locator> {
	await extensionRow(page, name).getByTestId("extension-list-open").click();
	const details = page.getByTestId("extension-details");
	await expect(details).toBeVisible();
	return details;
}

/** Leaves a details view or Advanced for the Installed list. */
export async function backToExtensions(page: Page): Promise<Locator> {
	await page.getByTestId("settings-back").click();
	const section = page.getByTestId("settings-extensions");
	await expect(section).toBeVisible();
	return section;
}

/** Selects the Discover tab, which hosts Browse. */
export async function openDiscover(page: Page): Promise<Locator> {
	const tab = page.getByTestId("extensions-tab-discover");
	await tab.click();
	await expect(tab).toHaveAttribute("aria-selected", "true");
	return page.getByTestId("settings-extensions");
}

/** Opens Advanced (extension files added by hand) from the bottom of the Installed list. */
export async function openAdvanced(page: Page): Promise<Locator> {
	await page.getByTestId("extensions-advanced-link").click();
	const advanced = page.getByTestId("extensions-advanced");
	await expect(advanced).toBeVisible();
	return advanced;
}

/** Every pi package row in the Installed list. */
export function packageRows(page: Page): Locator {
	return page.locator('[data-testid="extension-list-row"][data-kind="package"]');
}
