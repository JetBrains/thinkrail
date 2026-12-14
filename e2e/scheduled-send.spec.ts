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
