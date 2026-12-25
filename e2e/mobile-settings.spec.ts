import { expect, type Page, test } from "@playwright/test";
import { defaultWorkspaceRow, openAppFresh } from "./fixtures/app";

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

async function openPhone(page: Page): Promise<void> {
	await openAppFresh(page);
	await expect(page.getByTestId("mobile-shell")).toBeVisible();
}

const sheet = (page: Page) => page.getByTestId("settings-dialog");

async function swipeDown(page: Page, from: { x: number; y: number }, by: number): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(from.x, from.y + by / 2, { steps: 6 });
	await page.mouse.move(from.x, from.y + by, { steps: 6 });
	await page.mouse.up();
}

test("on a phone Settings is a bottom sheet over a list of sections, with a Back button", async ({
	page,
}) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	await expect(sheet(page)).toHaveAttribute("data-presentation", "sheet");
	await expect(page.getByTestId("drawer-handle")).toBeVisible();
	await expect(page.getByTestId("settings-nav-people")).toBeVisible();
	await expect(page.getByTestId("settings-nav-notifications")).toBeVisible();
	await expect(page.getByTestId("settings-sheet-back")).toHaveCount(0);

	await page.getByTestId("settings-nav-providers").tap();
	await expect(page.locator("[data-settings-content]")).toBeVisible();
	await page.getByTestId("settings-sheet-back").tap();
	await expect(page.getByTestId("settings-nav-providers")).toBeVisible();
	await expect(page.locator("[data-settings-content]")).toHaveCount(0);
});

test("a tap on a search field in the sheet works with the keyboard open and finds a setting", async ({
	page,
}) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	await page.getByTestId("settings-search").tap();
	await page.setViewportSize({ width: 393, height: 460 });
	await page.getByTestId("settings-search").fill("notif");
	await expect(page.getByRole("option").first()).toBeVisible();
	await page.getByRole("option").first().tap();
	await expect(page.getByTestId("settings-sheet-back")).toBeVisible();
	await expect(page.locator("[data-settings-content]")).toBeVisible();
});

test("the sheet returns to its full height when the keyboard closes", async ({ page }) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	const box = async () => {
		const found = await sheet(page).boundingBox();
		if (!found) throw new Error("no sheet");
		return { top: Math.round(found.y), bottom: Math.round(found.y + found.height) };
	};
	await expect.poll(async () => (await box()).bottom).toBe(852);
	const open = await box();
	await page.getByTestId("settings-search").tap();
	for (const height of [700, 460]) await page.setViewportSize({ width: 393, height });
	await expect.poll(async () => (await box()).bottom).toBe(460);
	await expect(page.getByTestId("settings-search")).toBeInViewport();
	await page.setViewportSize({ width: 393, height: 852 });
	await expect.poll(box).toEqual(open);
});

test("the sheet closes with a swipe down on its handle, not while a section scrolls, and with Escape", async ({
	page,
}) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	await page.getByTestId("settings-nav-providers").tap();
	const scroller = page.getByTestId("settings-scroller");
	await scroller.evaluate((node) => {
		node.scrollTop = 200;
	});
	const box = await scroller.boundingBox();
	if (!box) throw new Error("no scroller");
	await swipeDown(page, { x: box.x + box.width / 2, y: box.y + 100 }, 300);
	await expect(sheet(page)).toBeVisible();

	const handle = await page.getByTestId("drawer-handle").boundingBox();
	if (!handle) throw new Error("no handle");
	await swipeDown(page, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, 400);
	await expect(sheet(page)).toHaveCount(0);

	await page.getByTestId("mobile-tab-settings").tap();
	await expect(sheet(page)).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(sheet(page)).toHaveCount(0);
});

test("a link that names a settings section opens that section in the sheet", async ({ page }) => {
	await openPhone(page);
	await page.getByTestId("add-project-menu").tap();
	await page.getByTestId("menu-open-project").tap();
	await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
	await page.getByTestId("mobile-start-chat").tap();
	await page.getByTestId("mobile-chip-resources").tap();
	await page.getByTestId("resources-mcp-settings").tap();
	await expect(sheet(page)).toHaveAttribute("data-presentation", "sheet");
	await expect(page.locator("[data-settings-content]")).toBeVisible();
	await expect(page.getByTestId("settings-sheet-back")).toBeVisible();
	await page.getByTestId("settings-sheet-back").tap();
	await expect(page.getByTestId("settings-nav-mcp")).toBeVisible();
});

test("Escape in an open section goes back to the list, and Escape on the list closes the sheet", async ({
	page,
}) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	await page.getByTestId("settings-nav-providers").tap();
	await expect(page.locator("[data-settings-content]")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(sheet(page)).toBeVisible();
	await expect(page.getByTestId("settings-nav-providers")).toBeVisible();
	await expect(page.locator("[data-settings-content]")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(sheet(page)).toHaveCount(0);
});
