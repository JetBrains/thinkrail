import { expect, test } from "@playwright/test";
import { openWorkspaceChat } from "./fixtures/app";

test("a message scheduled for later waits in its bubble across a reload, and Edit or Remove takes it back", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bubble = page.getByTestId("island-bubble-scheduled");
	const rows = page.getByTestId("scheduled-item");

	await input.fill("Rerun the flaky suite after the usage limit resets");
	await page.getByTestId("send-menu").click();
	const menu = page.getByTestId("send-later");
	await expect(menu).toBeVisible();
	await expect(page.getByTestId("send-later-tomorrowMorning")).toBeVisible();
	await page.getByTestId("send-later-1h").click();

	await expect(menu).toBeHidden();
	await expect(input).toHaveValue("");
	await expect(bubble).toHaveText("1");
	await bubble.click();
	await expect(rows).toHaveCount(1);
	await expect(rows.first()).toContainText("Rerun the flaky suite");
	await expect(rows.first().getByTestId("scheduled-item-when")).toContainText(
		/in (60 minutes|1 hour)/,
	);

	await page.reload();
	await expect(input).toBeVisible();
	await expect(bubble).toHaveText("1");

	await input.fill("Summarize what changed overnight");
	await page.getByTestId("send-menu").click();
	const custom = page.getByTestId("send-later-custom");
	await custom.fill("2000-01-01T09:00");
	await expect(page.getByTestId("send-later-problem")).toBeVisible();
	await expect(page.getByTestId("send-later-schedule")).toBeDisabled();
	const later = await page.evaluate(() => {
		const at = new Date(Date.now() + 2 * 3_600_000);
		const pad = (value: number) => String(value).padStart(2, "0");
		return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
	});
	await custom.fill(later);
	await page.getByTestId("send-later-schedule").click();
	await expect(bubble).toHaveText("2");

	await bubble.click();
	await expect(rows).toHaveCount(2);
	if (process.env.THINKRAIL_SCREENSHOT_DIR) {
		await page.screenshot({
			path: `${process.env.THINKRAIL_SCREENSHOT_DIR}/after-scheduled-card.png`,
		});
	}
	await rows.nth(1).getByTestId("scheduled-item-edit").click();
	await expect(input).toHaveValue("Summarize what changed overnight");
	await expect(bubble).toHaveText("1");

	await bubble.click();
	await rows.first().getByTestId("scheduled-item-remove").click();
	await expect(bubble).toBeHidden();
});

test("Edit puts the message above a template draft and keeps its slots in place", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bubble = page.getByTestId("island-bubble-scheduled");
	const rows = page.getByTestId("scheduled-item");
	await input.fill("Please preserve this exact sentence");
	await page.getByTestId("send-menu").click();
	await page.getByTestId("send-later-1h").click();
	await expect(bubble).toHaveText("1");

	await input.fill("/rev");
	await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
	await expect(input).toHaveValue(/^Review ⟨file⟩ for issues/);
	await bubble.click();
	await rows.first().getByTestId("scheduled-item-edit").click();
	await expect(input).toHaveValue(
		/^Please preserve this exact sentence\n\nReview ⟨file⟩ for issues/,
	);
	await expect(bubble).toBeHidden();

	await page.getByTestId("send-menu").click();
	await page.getByTestId("send-later-1h").click();
	await expect(bubble).toHaveText("1");
	await expect(rows).toHaveCount(0);
	await bubble.click();
	await expect(rows.first()).toContainText("Please preserve this exact sentence");
	await expect(rows.first()).toContainText("focusing on src/.");
	await expect(rows.first()).not.toContainText("⟨file⟩");
	await rows.first().getByTestId("scheduled-item-remove").click();
	await expect(bubble).toBeHidden();
});

for (const draft of ["", "A draft that keeps the composer open"]) {
	test(`removing a scheduled row by keyboard moves focus to the next row's Edit (${draft ? "open" : "collapsed"} composer)`, async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		const bubble = page.getByTestId("island-bubble-scheduled");
		const rows = page.getByTestId("scheduled-item");
		for (const [index, text] of ["first", "second", "third", "fourth"].entries()) {
			await input.fill(`${text} message`);
			await page.getByTestId("send-menu").click();
			await page.getByTestId("send-later-1h").click();
			await expect(bubble).toHaveText(String(index + 1));
		}
		await input.fill(draft);
		await bubble.click();
		await expect(rows).toHaveCount(4);
		const fourth = rows.filter({ hasText: "fourth message" });
		await rows.filter({ hasText: "third message" }).getByTestId("scheduled-item-remove").focus();
		await page.keyboard.press("Enter");
		await expect(rows).toHaveCount(3);
		await expect(fourth.getByTestId("scheduled-item-edit")).toBeFocused();
		if (!draft) await expect(page.getByTestId("model-bubble")).toBeVisible();

		while ((await rows.count()) > 0) {
			const left = await rows.count();
			await rows.first().getByTestId("scheduled-item-remove").click();
			await expect(rows).toHaveCount(left - 1);
		}
		await expect(bubble).toBeHidden();
	});
}
