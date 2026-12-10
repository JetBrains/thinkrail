import { expect, test } from "@playwright/test";
import { closeSettings, openSettingsSection, openWorkspaceChat } from "./fixtures/app";

test("an idle message box is an island until the field is used", async ({ page }) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const model = page.getByTestId("model-selector");

	await input.focus();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(model).toBeHidden();
	await expect(input).toBeFocused();

	await page.keyboard.type("S");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(model).toBeVisible();
	await expect(input).toHaveValue("S");
	await page.keyboard.press("Backspace");
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	await page.keyboard.press("Tab");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(input).toBeFocused();

	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	await page.getByTestId("chat-composer-shell").click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(input).toBeFocused();
});

test("an unfocused draft collapses into the island and keeps its text", async ({ page }) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const draft = "Also add the same example to the README usage block";

	await input.fill(draft);
	await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(9, 9));
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(input).toHaveValue(draft);
	await expect(page.getByTestId("chat-send-pill")).toHaveAttribute("data-armed", "true");
	expect(await input.evaluate((element) => element.scrollLeft)).toBe(0);

	await page.getByTestId("chat-composer-shell").click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	expect(await input.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(9);
});

test("turning the setting off keeps the full message box", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	const toggle = page.getByTestId("composer-collapse-toggle");
	await expect(toggle).toBeChecked();
	await toggle.click();
	await expect(toggle).not.toBeChecked();

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	await expect(page.getByTestId("composer-collapse-toggle")).not.toBeChecked();
	await closeSettings(page);

	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	await page.getByTestId("chat-input").focus();
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(page.getByTestId("model-selector")).toBeVisible();
});
