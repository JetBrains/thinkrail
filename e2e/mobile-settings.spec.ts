import { expect, type Page, test } from "@playwright/test";
import { defaultWorkspaceRow, openAppFresh } from "./fixtures/app";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";
import { E2eWire } from "./fixtures/wire";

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

test("Escape after a jump from the search shows the results again, under the search field", async ({
	page,
}) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	await page.getByTestId("settings-search").fill("notif");
	const results = page.getByRole("option");
	const count = await results.count();
	expect(count).toBeGreaterThan(0);
	await results.first().tap();
	await expect(page.locator("[data-settings-content]")).toBeVisible();
	await expect(results).toHaveCount(0);
	await expect
		.poll(() =>
			page.evaluate(() => document.activeElement?.closest("[data-settings-content]") !== null),
		)
		.toBe(true);
	await page.keyboard.press("Escape");
	await expect(results).toHaveCount(count);
	await expect(page.getByTestId("settings-search")).toHaveValue("notif");
	await expect(page.getByTestId("settings-sheet-back")).toHaveCount(0);
	await expect(results.first()).toBeFocused();
});

test("Review on an access request shows the request over open search results, and Back shows the sections", async ({
	browser,
	page,
}) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	await page.getByTestId("settings-search").fill("notif");
	await expect(page.getByRole("option").first()).toBeVisible();
	const { port, origin } = new URL(page.url());
	const wire = await E2eWire.connect(Number(port));
	const guest = await browser.newContext({
		storageState: ANONYMOUS_STORAGE_STATE,
		baseURL: origin,
	});
	try {
		const invite = await wire.request("access.invite", {
			role: "viewer",
			name: "Misha",
			requireApproval: true,
		});
		const { linkFingerprint } = await wire.request("access.state", {});
		const joining = await guest.newPage();
		await joining.goto(
			`/join#${new URLSearchParams({ k: invite.token, fp: linkFingerprint ?? "" })}`,
		);
		await joining.getByTestId("access-person-name").fill("Misha");
		await joining.getByTestId("access-device-name").fill("Misha's laptop");
		await joining.getByTestId("access-submit").click();

		await page.getByTestId("toast-action").tap();
		await expect(page.getByTestId("access-pending")).toBeVisible();
		await expect(page.getByRole("option")).toHaveCount(0);
		await page.getByTestId("settings-sheet-back").tap();
		await expect(page.getByTestId("settings-nav-people")).toBeVisible();
		await expect(page.getByTestId("settings-search")).toHaveValue("");
	} finally {
		await guest.close();
		for (const join of (await wire.request("access.state", {})).pending) {
			await wire.request("access.denyJoin", { joinId: join.id });
		}
		wire.close();
	}
});

test("with a keyboard, arrows move along the list of sections and Enter opens the focused one", async ({
	page,
}) => {
	await openPhone(page);
	await page.getByTestId("mobile-tab-settings").tap();
	await page.getByTestId("settings-search").focus();
	await page.keyboard.press("Tab");
	await expect(page.getByTestId("settings-nav-providers")).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(page.getByTestId("settings-nav-subagents")).toBeFocused();
	await expect(page.getByTestId("settings-sheet-back")).toHaveCount(0);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("settings-sheet-back")).toBeVisible();
	await expect(page.locator("[data-settings-content]")).toHaveAttribute(
		"aria-labelledby",
		"settings-tab-subagents",
	);
});
