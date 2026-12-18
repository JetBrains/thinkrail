import { expect, test } from "@playwright/test";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";

const agentCards = '[data-testid="tool-card"][data-tool="Agent"]';

test("tagging two agents makes the parent delegate to both, and the sent message keeps its tags", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(300_000);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("@ech");
	await expect(page.getByTestId("mention-item").first()).toContainText("echo");
	await input.press("Enter");
	await input.pressSequentially(
		"reply with exactly ALPHA-MARKER, and @scout list the top-level entries of this repository in one line.",
	);
	await expect(page.getByTestId("mention-delegation-note")).toHaveText(
		"Delegates to echo and scout, in parallel",
	);
	await page.getByTestId("chat-send").click();

	const tags = page.getByTestId("user-mention");
	await expect(tags).toHaveText(["@echo", "@scout"], { timeout: 60_000 });
	const cards = page.locator(agentCards);
	await expect(cards).toHaveCount(2, { timeout: 180_000 });
	await expect(cards.filter({ hasText: "echo" })).toHaveCount(1);
	await expect(cards.filter({ hasText: "scout" })).toHaveCount(1);
	await waitForAgentSettled(page, 180_000);
	await expect(page.getByTestId("mention-undelegated")).toHaveCount(0);
});
