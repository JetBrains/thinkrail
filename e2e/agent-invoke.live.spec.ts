import { expect, type Page, test } from "@playwright/test";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";

function observeChatStarts(page: Page) {
	const starts = new Map<string, number>();
	page.on("websocket", (socket) => {
		socket.on("framereceived", ({ payload }) => {
			const frame = JSON.parse(payload.toString()) as {
				channel?: string;
				data?: { sessionId?: string; event?: { type?: string } };
			};
			const id = frame.data?.sessionId;
			if (frame.channel === "pi.event" && id && frame.data?.event?.type === "agent_start")
				starts.set(id, (starts.get(id) ?? 0) + 1);
		});
	});
	return (sessionId: string) => starts.get(sessionId) ?? 0;
}

async function chatId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

async function startAgent(page: Page, draft: string, agent: string) {
	await page.getByTestId("chat-input").fill(draft);
	await expect(page.getByTestId("chat-send")).toHaveAttribute("aria-label", `Start ${agent}`);
	await page.getByTestId("chat-input").press("Enter");
}

test("@scout in an idle chat starts with no chat turn, and its report wakes the chat", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(300_000);
	const starts = observeChatStarts(page);
	await openWorkspaceChat(page);
	const sessionId = await chatId(page);
	await startAgent(
		page,
		"@scout Do not use any tools. Reply with exactly: SCOUT-IDLE-MARKER",
		"scout",
	);

	const card = page.getByTestId("user-agent-run");
	await expect(card).toHaveCount(1, { timeout: 30_000 });
	await expect(card.getByTestId("user-agent-run-header")).toContainText("@scout");
	await expect(page.locator('[data-testid="chat-message"][data-role="assistant"]')).toHaveCount(0);
	expect(starts(sessionId)).toBe(0);

	const result = page.getByTestId("subagent-completion");
	await expect(result).toBeVisible({ timeout: 180_000 });
	await expect(result).toHaveAttribute("data-status", "completed");
	await expect(result.getByTestId("background-result-hand-to-chat")).toBeVisible();
	await expect(card.getByTestId("subagent-run-line")).toHaveAttribute("data-state", "done", {
		timeout: 30_000,
	});
	await expect.poll(() => starts(sessionId), { timeout: 60_000 }).toBe(1);
	await waitForAgentSettled(page, 180_000);
	await expect(
		page.locator('[data-testid="chat-message"][data-role="assistant"]').first(),
	).toBeVisible();
	await result.getByTestId("background-result-toggle").click();
	await expect(result.getByTestId("background-result-body")).toContainText("SCOUT-IDLE-MARKER");

	await result.getByTestId("background-result-hand-to-chat").click();
	await expect(page.getByTestId("chat-input")).toHaveValue("Act on the scout report above: ");
});

test("@scout while the chat works runs alongside; its report waits for the chat's turn to end", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(300_000);
	const starts = observeChatStarts(page);
	await openWorkspaceChat(page);
	const sessionId = await chatId(page);
	await page
		.getByTestId("chat-input")
		.fill(
			'Call the bash tool exactly once with the command "sleep 45 && echo SLEEP-DONE". After it returns, reply with exactly: CHAT-DONE. Do not call any other tool.',
		);
	await page.getByTestId("chat-send").click();
	const scroll = page.getByTestId("chat-scroll");
	await expect(scroll).toHaveAttribute("data-streaming", "true", { timeout: 60_000 });
	await expect(page.getByTestId("stream-indicator")).toHaveAttribute("data-phase", "running-tool", {
		timeout: 120_000,
	});

	await startAgent(
		page,
		"@scout Do not use any tools. Reply with exactly: SCOUT-BUSY-MARKER",
		"scout",
	);
	const card = page.getByTestId("user-agent-run");
	await expect(card).toHaveCount(1, { timeout: 30_000 });
	await expect(card.getByTestId("subagent-run-line")).toHaveAttribute("data-state", "done", {
		timeout: 120_000,
	});
	await expect(scroll).toHaveAttribute("data-streaming", "true");
	await expect(page.getByTestId("stream-indicator")).toHaveAttribute("data-phase", "running-tool");
	await expect(page.getByTestId("subagent-completion")).toHaveCount(0);

	const result = page.getByTestId("subagent-completion");
	await expect(result).toBeVisible({ timeout: 120_000 });
	await waitForAgentSettled(page, 180_000);
	expect(starts(sessionId)).toBe(1);
	await expect(result.getByTestId("background-result-receipt")).toHaveText("Agent received");
	await result.getByTestId("background-result-toggle").click();
	await expect(result.getByTestId("background-result-body")).toContainText("SCOUT-BUSY-MARKER");
});
