import { expect, test } from "@playwright/test";
import { unreachedInSection } from "./fixtures/settingsTree";

test("settings shows the Local GitHub status block and degrades gh gracefully", async ({
	page,
}) => {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	await expect(dialog).toBeVisible();

	await page.getByTestId("settings-nav-github").click();
	await expect(dialog).toContainText("Local GitHub");

	const status = page.getByTestId("settings-gh-status");
	await expect(status).toHaveAttribute("data-connected", "false");
	await expect(status).toContainText("Not connected");
	await expect(page.getByTestId("settings-gh-refresh")).toBeVisible();

	await page.getByTestId("settings-gh-refresh").click();
	await expect(status).toHaveAttribute("data-connected", "false");

	await page.keyboard.press("Escape");
	await expect(
		dialog.locator("[data-setting-row]").filter({ has: page.getByTestId("settings-gh-refresh") }),
	).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("settings-nav-github")).toBeFocused();
	await expect(dialog).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
});

test("a gh that couldn't confirm its account reads as a failed check in Settings, not as signed out", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(String(message));
			if (frame.method === "github.authStatus") {
				browser.send(
					JSON.stringify({
						id: frame.id,
						ok: true,
						result: { connected: false, unverified: true },
					}),
				);
			} else server.send(message);
		});
	});
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await page.getByTestId("open-settings").click();
	await page.getByTestId("settings-nav-github").click();

	const status = page.getByTestId("settings-gh-status");
	await expect(status).toContainText("Couldn't check the GitHub CLI");
	await expect(status).not.toHaveAttribute("data-connected");
	await expect(status).not.toContainText("Not connected");
});

test("a toast over Settings can be dismissed without closing Settings, and Escape still steps out and closes Settings", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	await page.getByTestId("settings-nav-language").click();
	await dialog.getByRole("button", { name: "Copy path" }).click();
	const copied = page.getByTestId("toast").filter({ hasText: "Folder path copied" });
	await expect(copied).toBeVisible();

	await copied.locator("button").click();
	await expect(copied).toBeHidden();
	await expect(dialog).toBeVisible();

	await dialog.getByRole("button", { name: "Copy path" }).click();
	await expect(copied).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(
		dialog.locator("[data-setting-row]").filter({ has: page.getByTestId("language-folder-path") }),
	).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("settings-nav-language")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
});

test("Settings is as tall as the window allows, no wider than its nav and a reading measure, on whole pixels, and its nav is a strip on a phone", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1601, height: 1000 });
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	const box = await dialog.boundingBox();
	expect(box?.height).toBe(1000 - 48);
	expect(box?.width).toBeLessThanOrEqual(1028);
	expect(box?.width).toBeGreaterThan(900);
	const pane = await page.getByTestId("settings-scroller").boundingBox();
	expect(pane?.x).toBe(Math.round(pane?.x ?? 0.5));
	const tablist = dialog.getByRole("tablist");
	const nav = await tablist.boundingBox();
	expect(nav?.width).toBeLessThanOrEqual(220);
	await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeVisible();

	await page.setViewportSize({ width: 1601, height: 800 });
	expect(await tablist.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
	const scrollingNav = await tablist.boundingBox();
	expect(scrollingNav?.y).toBe(Math.round(scrollingNav?.y ?? 0.5));

	await page.setViewportSize({ width: 390, height: 780 });
	await expect(tablist).toHaveAttribute("aria-orientation", "vertical");
	const first = await tablist.getByRole("tab").first().boundingBox();
	const second = await tablist.getByRole("tab").nth(1).boundingBox();
	expect(second?.y).toBe(first?.y);
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
});

test("Settings opened before its code arrives shows a skeleton, then focuses the selected tab", async ({
	page,
}) => {
	const held = Promise.withResolvers<void>();
	await page.route(/\/assets\/SettingsFrame-[^/]+\.js$/, async (route) => {
		await held.promise;
		await route.continue();
	});
	await page.goto("/");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	await expect(dialog.getByTestId("settings-loading")).toBeVisible();
	await expect(dialog).toBeFocused();

	held.resolve();
	await expect(dialog.getByRole("tab", { selected: true })).toBeFocused();
	await expect(dialog.getByTestId("settings-loading")).toHaveCount(0);
});

test("a Settings section whose code cannot load leaves the other sections usable", async ({
	page,
}) => {
	await page.route(/\/assets\/KeyboardSettings-[^/]+\.js$/, (route) => route.abort());
	await page.goto("/");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	await dialog.getByTestId("settings-nav-keyboard").click();
	await expect(dialog.getByRole("alert")).toBeVisible();
	expect(await unreachedInSection(page, "keyboard")).toEqual([]);

	await dialog.getByTestId("settings-nav-appearance").click();
	await expect(dialog.getByTestId("settings-appearance")).toBeVisible();
	await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("a search result in a section that is still loading lands once the section arrives", async ({
	page,
}) => {
	const held = Promise.withResolvers<void>();
	await page.route(/\/assets\/LayoutSettings-[^/]+\.js$/, async (route) => {
		await held.promise;
		await route.continue();
	});
	await page.goto("/");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	await dialog.getByTestId("settings-search").fill("Layout presets");
	await dialog.locator('[data-result-id="layout-presets"]').click();
	await expect(dialog.getByTestId("settings-section-loading")).toBeVisible();
	await page.evaluate(
		(frames) =>
			new Promise<void>((resolve) => {
				let left = frames;
				const tick = () => (left-- > 0 ? requestAnimationFrame(tick) : resolve());
				tick();
			}),
		90,
	);

	held.resolve();
	const target = dialog.locator('#settings-panel [data-setting-id="layout-presets"]');
	await expect(target).toBeVisible();
	await expect
		.poll(() => target.evaluate((element) => element.contains(document.activeElement)))
		.toBe(true);
});

test("Settings keeps its name when its code cannot load", async ({ page }) => {
	await page.route(/\/assets\/SettingsFrame-[^/]+\.js$/, (route) => route.abort());
	await page.goto("/");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
	await expect(dialog.getByRole("alert")).toBeVisible();
});

test("Enter on the tab of a section that is still loading enters it once it arrives", async ({
	page,
}) => {
	const held = Promise.withResolvers<void>();
	await page.route(/\/assets\/(?:Layout|Keyboard)Settings-[^/]+\.js$/, async (route) => {
		await held.promise;
		await route.continue();
	});
	await page.goto("/");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	const layout = dialog.getByTestId("settings-nav-layout");
	await layout.click();
	await page.keyboard.press("Enter");
	await expect(dialog.getByTestId("settings-section-loading")).toBeVisible();
	await expect(layout).toBeFocused();

	const keyboard = dialog.getByTestId("settings-nav-keyboard");
	await keyboard.click();
	await page.keyboard.press("ArrowRight");
	held.resolve();
	const panel = dialog.locator("#settings-panel");
	await expect
		.poll(() => panel.evaluate((element) => element.contains(document.activeElement)))
		.toBe(true);
	await expect(keyboard).toHaveAttribute("aria-selected", "true");

	await layout.click();
	await expect(panel.locator('[data-setting-id="layout-presets"]')).toBeVisible();
	await expect(layout).toBeFocused();
});

test("a jump into a section that is still loading leaves focus where the user moved it", async ({
	page,
}) => {
	const held = Promise.withResolvers<void>();
	await page.route(/\/assets\/LayoutSettings-[^/]+\.js$/, async (route) => {
		await held.promise;
		await route.continue();
	});
	await page.goto("/");
	await page.getByTestId("open-settings").click();
	const dialog = page.getByTestId("settings-dialog");
	const search = dialog.getByTestId("settings-search");
	await search.fill("Layout presets");
	await dialog.locator('[data-result-id="layout-presets"]').click();
	await expect(dialog.getByTestId("settings-section-loading")).toBeVisible();
	const close = dialog.getByRole("button", { name: "Close", exact: true });
	await close.focus();

	held.resolve();
	const preset = dialog.locator('#settings-panel [data-setting-id="layout-presets"]');
	await expect(preset).toBeVisible();
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				let left = 70;
				const tick = () => (left-- > 0 ? requestAnimationFrame(tick) : resolve());
				tick();
			}),
	);
	await expect(close).toBeFocused();
	await expect(preset).not.toHaveAttribute("data-setting-flash");
});
