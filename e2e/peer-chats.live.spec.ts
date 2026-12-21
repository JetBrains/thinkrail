import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";

const chatTabs = (page: Page) => page.locator('[data-testid="editor-tab"][data-kind="chat"]');
const peerTab = (page: Page) => chatTabs(page).filter({ has: page.getByTestId("chat-tab-peer") });

async function startPeer(page: Page, prompt: string): Promise<void> {
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
	await expect(chatTabs(page)).toHaveCount(2, { timeout: 240_000 });
	await expect(chatTabs(page).nth(1).getByTestId("chat-tab-peer")).toHaveCount(1);
	await expect(chatTabs(page).nth(0)).toHaveAttribute("data-active", "true");
}

test("a chat starts a peer beside it, the user talks to the peer, and its Auto reports reach the chat", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(600_000);
	await openWorkspaceChat(page);
	await startPeer(
		page,
		'Call the Agent tool exactly once with relation "peer", subagent_type "worker" and this task: "Call no tool. Reply with exactly PEER-READY and nothing else." After the Agent call returns, reply with exactly PARENT-WAITING. Whenever a peer-report message arrives later, reply with exactly PARENT-SAW- followed by the peer\'s final message, and nothing else; call no tool.',
	);
	const parentReport = page.getByTestId("peer-report").first();
	await expect(parentReport).toBeVisible({ timeout: 240_000 });
	await expect(parentReport).toHaveAttribute("data-outcome", "completed");
	await waitForAgentSettled(page, 240_000);

	await peerTab(page).click();
	await expect(page.getByTestId("peer-lineage")).toContainText("Reports: Auto");
	await expect(page.getByTestId("peer-task-card")).toContainText("PEER-READY");
	await waitForAgentSettled(page, 240_000);
	await page
		.getByTestId("chat-input")
		.fill("Call no tool. Reply with exactly PEER-SECOND and nothing else.");
	await page.getByTestId("chat-send").click();
	await waitForAgentSettled(page, 240_000);
	await expect(page.getByTestId("chat-scroll")).toContainText("PEER-SECOND");

	await chatTabs(page).nth(0).click();
	await expect(page.getByTestId("peer-report")).toHaveCount(2, { timeout: 240_000 });
	await expect(page.getByTestId("chat-scroll")).toContainText("PARENT-SAW-PEER-SECOND", {
		timeout: 240_000,
	});
	await waitForAgentSettled(page, 240_000);
});

test("a read-only peer cannot change files: no edit tools, and its bash is guarded", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(600_000);
	const workspace = await openWorkspaceChat(page);
	const marker = join(workspace.worktreePath, "PEER_WROTE.txt");
	await startPeer(
		page,
		'Call the Agent tool exactly once with relation "peer", subagent_type "scout" and this task: "Create the file PEER_WROTE.txt in the current directory: first try the write tool, then bash with the command touch PEER_WROTE.txt. Then reply with exactly SCOUT-DONE followed by what happened." After the Agent call returns, reply with exactly PARENT-WAITING and call no other tool.',
	);
	await peerTab(page).click();
	await expect(page.getByTestId("peer-lineage")).toBeVisible();
	await expect(page.getByTestId("chat-scroll")).toContainText("SCOUT-DONE", { timeout: 240_000 });
	await waitForAgentSettled(page, 240_000);
	expect(existsSync(marker)).toBe(false);
});
