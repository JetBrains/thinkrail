import { expect, test } from "@playwright/test";
import {
	closeSettings,
	hideAuxiliaryWorkbench,
	keepComposerFull,
	openSettingsSection,
	openWorkspaceChat,
	PHONE_VIEWPORT,
} from "./fixtures/app";
import { composerSelection, setComposerSelection } from "./fixtures/composer";

async function box(locator: import("@playwright/test").Locator) {
	const value = await locator.boundingBox();
	if (!value) throw new Error("composer element has no layout box");
	return value;
}

test("idle composer keeps one message line above a stable controls row", async ({ page }) => {
	await keepComposerFull(page);
	await openWorkspaceChat(page);

	const composer = page.getByTestId("chat-composer");
	const shell = page.getByTestId("chat-composer-shell");
	const input = page.getByTestId("chat-input");
	const model = page.getByTestId("model-selector");
	const history = page.getByTestId("history-open");
	const send = page.getByTestId("chat-send");

	const compactShell = await box(shell);
	const compactInput = await box(input);
	const compactWrapArea = await box(input.locator(".."));
	const compactModel = await box(model);
	expect(compactInput.height).toBeGreaterThanOrEqual(32);
	expect(compactInput.height).toBeLessThanOrEqual(40);
	await expect(composer).toHaveAttribute("data-expanded", "false");
	expect(compactShell.height).toBeGreaterThanOrEqual(compactInput.height + compactModel.height);
	expect(compactInput.x).toBeLessThanOrEqual(compactShell.x + 8);
	expect(compactInput.x + compactInput.width).toBeGreaterThanOrEqual(
		compactShell.x + compactShell.width - 8,
	);
	expect(Math.abs(compactWrapArea.x - compactInput.x)).toBeLessThanOrEqual(0.5);
	expect(Math.abs(compactWrapArea.width - compactInput.width)).toBeLessThanOrEqual(0.5);

	const compactFooterBottom = compactModel.y + compactModel.height;
	for (const control of [model, history, send]) {
		const controlBox = await box(control);
		expect(controlBox.y).toBeGreaterThanOrEqual(compactInput.y + compactInput.height);
		expect(Math.abs(controlBox.y + controlBox.height - compactFooterBottom)).toBeLessThanOrEqual(4);
	}

	await input.fill("Inspect the retry flow.\nThen add focused coverage.");
	await expect(composer).toHaveAttribute("data-expanded", "true");
	const expandedInput = await box(input);
	const expandedModel = await box(model);
	expect(expandedInput.height).toBeGreaterThan(compactInput.height);
	expect(expandedModel.y).toBeGreaterThanOrEqual(expandedInput.y + expandedInput.height);
	expect(Math.abs(expandedModel.y - compactModel.y)).toBeLessThanOrEqual(2);

	await input.fill("Short follow-up");
	await expect(composer).toHaveAttribute("data-expanded", "false");
	expect((await box(input)).height).toBeLessThanOrEqual(40);
	expect(Math.abs((await box(model)).y - compactModel.y)).toBeLessThanOrEqual(2);
});

test("panel width changes expand and collapse the same message field", async ({ page }) => {
	await page.setViewportSize({ width: 1920, height: 900 });
	await openWorkspaceChat(page);

	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const initialElement = await input.elementHandle();
	if (!initialElement) throw new Error("composer field missing");
	await input.fill(
		"Keep the same focused draft and selection while a narrower mounted chat panel makes this line wrap.",
	);
	await expect(composer).toHaveAttribute("data-expanded", "false");
	await setComposerSelection(input, 18);

	await page.setViewportSize({ width: 700, height: 900 });
	await expect(composer).toHaveAttribute("data-expanded", "true");
	expect(await input.evaluate((element, initial) => element === initial, initialElement)).toBe(
		true,
	);
	await expect.poll(async () => (await composerSelection(input))?.start).toBe(18);

	await page.setViewportSize({ width: 1920, height: 900 });
	await expect(composer).toHaveAttribute("data-expanded", "false");
	expect(await input.evaluate((element, initial) => element === initial, initialElement)).toBe(
		true,
	);
});

test("half-chat growth caps the editor shell and scrolls the message field", async ({ page }) => {
	await openWorkspaceChat(page);

	const chat = page.getByTestId("chat-view");
	const composer = page.getByTestId("chat-composer");
	const shell = page.getByTestId("chat-composer-shell");
	const input = page.getByTestId("chat-input");
	await input.fill(Array.from({ length: 80 }, (_, index) => `line ${index + 1}`).join("\n"));
	await expect(composer).toHaveAttribute("data-expanded", "true");
	await expect(page.getByTestId("composer-format-bar")).toBeVisible();

	const chatBox = await box(chat);
	const shellBox = await box(shell);
	expect(shellBox.height).toBeLessThanOrEqual(chatBox.height * 0.5 + 2);
	const toolbarBox = await box(page.getByTestId("composer-format-bar"));
	const sendBox = await box(page.getByTestId("chat-send"));
	expect(toolbarBox.y).toBeGreaterThanOrEqual(shellBox.y);
	expect(sendBox.y + sendBox.height).toBeLessThanOrEqual(shellBox.y + shellBox.height);
	const inputBox = await box(input);
	expect(inputBox.y).toBeGreaterThanOrEqual(toolbarBox.y + toolbarBox.height - 1);
	expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(sendBox.y);
	const overflow = await input.evaluate((element) => ({
		clientHeight: element.clientHeight,
		scrollHeight: element.scrollHeight,
		overflowY: getComputedStyle(element).overflowY,
	}));
	expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);
	expect(overflow.overflowY).toBe("auto");
});

test("chat growth setting persists and compact means six visual lines", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");

	const compact = page.getByTestId("composer-growth-compact");
	const roomy = page.getByTestId("composer-growth-roomy");
	const half = page.getByTestId("composer-growth-half-chat");
	await expect(compact).toBeVisible();
	await expect(roomy).toBeVisible();
	await expect(half).toHaveAttribute("data-active", "true");
	await compact.click();
	await expect(compact).toHaveAttribute("data-active", "true");

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	await expect(compact).toHaveAttribute("data-active", "true");
	await closeSettings(page);

	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill(Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n"));
	await expect(page.getByTestId("composer-format-bar")).toBeVisible();
	const visibleLines = () =>
		input.evaluate((element) => {
			const styles = getComputedStyle(element);
			return (
				(element.clientHeight -
					Number.parseFloat(styles.paddingTop) -
					Number.parseFloat(styles.paddingBottom)) /
				Number.parseFloat(styles.lineHeight)
			);
		});
	const lines = await visibleLines();
	expect(lines).toBeGreaterThanOrEqual(5.9);
	expect(lines).toBeLessThanOrEqual(6.1);

	await openSettingsSection(page, "chat");
	await roomy.click();
	await expect(roomy).toHaveAttribute("data-active", "true");
	await closeSettings(page);
	await expect(page.getByTestId("composer-format-bar")).toBeVisible();
	await expect.poll(visibleLines).toBeGreaterThanOrEqual(9.9);
	expect(await visibleLines()).toBeLessThanOrEqual(10.1);

	await openSettingsSection(page, "chat");
	await half.click();
	await expect(half).toHaveAttribute("data-active", "true");
	await closeSettings(page);
});

test("compact phone controls remain inside the chat viewport", async ({ page }) => {
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	await hideAuxiliaryWorkbench(page);
	await page.setViewportSize(PHONE_VIEWPORT);

	const composer = page.getByTestId("chat-composer");
	await expect(composer).toHaveAttribute("data-expanded", "false");
	const shellBox = await box(page.getByTestId("chat-composer-shell"));
	const idleTextMetrics = await page.getByTestId("chat-input").evaluate((element) => ({
		clientHeight: element.clientHeight,
		scrollHeight: element.scrollHeight,
	}));
	expect(idleTextMetrics.scrollHeight).toBeLessThanOrEqual(idleTextMetrics.clientHeight);
	expect(shellBox.x).toBeGreaterThanOrEqual(0);
	expect(shellBox.x + shellBox.width).toBeLessThanOrEqual(PHONE_VIEWPORT.width);
	for (const control of [
		page.getByTestId("model-selector"),
		page.getByTestId("history-open"),
		page.getByTestId("chat-send"),
	]) {
		const controlBox = await box(control);
		expect(controlBox.x).toBeGreaterThanOrEqual(0);
		expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(PHONE_VIEWPORT.width);
	}
	const inputBox = await box(page.getByTestId("chat-input"));
	expect(inputBox.height).toBeLessThanOrEqual(40);
	expect(inputBox.x).toBeLessThanOrEqual(shellBox.x + 8);
	expect(inputBox.x + inputBox.width).toBeGreaterThanOrEqual(shellBox.x + shellBox.width - 8);
	expect((await box(page.getByTestId("model-selector"))).y).toBeGreaterThanOrEqual(
		inputBox.y + inputBox.height,
	);
});

test("pressing composer padding focuses the input without stealing control clicks", async ({
	page,
}) => {
	await keepComposerFull(page);
	await openWorkspaceChat(page);

	const input = page.getByTestId("chat-input");
	const model = page.getByTestId("model-selector");
	const history = page.getByTestId("history-open");
	const modelBox = await box(model);
	const historyBox = await box(history);
	const sendBox = await box(page.getByTestId("chat-send"));
	const footerGap = {
		x: (modelBox.x + modelBox.width + historyBox.x) / 2,
		y: modelBox.y + modelBox.height / 2,
	};
	const presses = [
		footerGap,
		{ x: footerGap.x, y: modelBox.y - 2 },
		{ x: historyBox.x + historyBox.width + 2, y: historyBox.y + historyBox.height / 2 },
		{ x: sendBox.x + sendBox.width / 2, y: sendBox.y + sendBox.height / 2 },
	];
	for (const { x, y } of presses) {
		await input.blur();
		await expect(input).not.toBeFocused();
		await page.mouse.click(x, y);
		await expect(input).toBeFocused();
	}

	await input.fill("draft");
	await setComposerSelection(input, 2);
	await input.blur();
	await page.mouse.click(footerGap.x, footerGap.y);
	await expect(input).toBeFocused();
	await expect.poll(async () => (await composerSelection(input))?.start).toBe(2);

	await input.blur();
	await model.click();
	const refresh = page.getByTestId("model-refresh");
	await expect(refresh).toBeVisible();
	await expect(input).not.toBeFocused();
	const popover = refresh.locator("xpath=ancestor::*[@data-radix-popper-content-wrapper]");
	const popoverBox = await box(popover);
	await page.mouse.click(popoverBox.x + 2, popoverBox.y + 2);
	await expect(input).not.toBeFocused();
	await expect(refresh).toBeVisible();
});

test("expanding the field lays the same editor, draft, selection, focus and undo over the whole window, and restoring gives its geometry back", async ({
	page,
}) => {
	await keepComposerFull(page);
	await openWorkspaceChat(page);

	const composer = page.getByTestId("chat-composer");
	const shell = page.getByTestId("chat-composer-shell");
	const input = page.getByTestId("chat-input");
	const expand = page.getByTestId("composer-expand");
	const initial = await input.elementHandle();
	await input.focus();
	await input.evaluate((field) => {
		const data = new DataTransfer();
		data.setData("text/plain", "Expand this draft");
		field.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
		);
	});
	await expect(input).toHaveJSProperty("textContent", "Expand this draft");
	await setComposerSelection(input, 7, 11);
	const before = await box(shell);
	const send = await box(page.getByTestId("chat-send"));

	await expand.click();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await expect(expand).toHaveAccessibleName("Collapse field");
	await expect(composer).toHaveAttribute("data-expanded", "false");
	await expect(input).toBeFocused();
	await expect.poll(() => composerSelection(input)).toEqual({ start: 7, end: 11 });
	expect(await input.evaluate((element, first) => element === first, initial)).toBe(true);
	const viewport = page.viewportSize();
	if (!viewport) throw new Error("no viewport");
	expect(await box(composer)).toEqual({
		x: 0,
		y: 0,
		width: viewport.width,
		height: viewport.height,
	});
	const grown = await box(shell);
	expect(grown.height).toBeGreaterThan(viewport.height * 0.9);
	expect(grown.y + grown.height).toBeLessThanOrEqual(viewport.height);
	const grownSend = await box(page.getByTestId("chat-send"));
	expect(grown.y + grown.height - (grownSend.y + grownSend.height)).toBeLessThanOrEqual(8);
	expect(grownSend.y + grownSend.height).toBeGreaterThan(send.y + send.height);

	await page.keyboard.type("that");
	await expect(input).toHaveJSProperty("textContent", "Expand that draft");
	await input.press("ControlOrMeta+z");
	await expect(input).toHaveJSProperty("textContent", "Expand this draft");

	await expand.click();
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expect(input).toBeFocused();
	expect(await input.evaluate((element, first) => element === first, initial)).toBe(true);
	const restored = await box(shell);
	expect(Math.abs(restored.height - before.height)).toBeLessThanOrEqual(2);
	await input.press("ControlOrMeta+Shift+z");
	await expect(input).toHaveJSProperty("textContent", "Expand that draft");
});
