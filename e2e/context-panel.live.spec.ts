import { expect, test } from "@playwright/test";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";

test("the chat header's context figure opens the Context tool on pi's exact total after a real run", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(240_000);
	await openWorkspaceChat(page);
	await page
		.getByTestId("chat-input")
		.fill("Use the read tool to read README.md, then reply with the single word: done.");
	await page.getByTestId("chat-send").click();
	await waitForAgentSettled(page, 210_000);

	await page.getByTestId("session-stats-context").click();
	const pane = page.getByTestId("context-rail-pane");
	await expect(pane).toBeVisible();
	await expect(pane).toHaveAttribute("data-exact", "true", { timeout: 15_000 });
	await expect(page.getByTestId("context-share")).toBeVisible();
	await expect(page.getByTestId("context-threshold")).toBeVisible();

	const results = page.locator('[data-testid="context-row"][data-cell="toolResults"]');
	await results.getByRole("button").click();
	await expect(page.getByTestId("context-items-toolResults")).toContainText("read README.md");
	await expect(page.getByTestId("context-compact")).toBeEnabled();
});
