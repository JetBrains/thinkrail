import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { openWorkspaceChat, revealWorkbenchTool, waitForAgentSettled } from "./fixtures/app";

function observeChat(page: Page) {
	const starts = new Map<string, number>();
	const tools = new Map<string, string[]>();
	page.on("websocket", (socket) => {
		socket.on("framereceived", ({ payload }) => {
			const frame = JSON.parse(payload.toString()) as {
				channel?: string;
				data?: { sessionId?: string; event?: { type?: string; toolName?: string } };
			};
			const id = frame.data?.sessionId;
			const event = frame.data?.event;
			if (frame.channel !== "pi.event" || !id || !event) return;
			if (event.type === "agent_start") starts.set(id, (starts.get(id) ?? 0) + 1);
			if (event.type === "tool_execution_start" && event.toolName)
				tools.set(id, [...(tools.get(id) ?? []), event.toolName]);
		});
	});
	return {
		starts: (sessionId: string) => starts.get(sessionId) ?? 0,
		tools: (sessionId: string) => tools.get(sessionId) ?? [],
	};
}

async function chatId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

test("@planner's plan waits for the user; Implement here makes the chat write it into its TODO plan", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(600_000);
	const chat = observeChat(page);
	await openWorkspaceChat(page);
	const sessionId = await chatId(page);
	await page
		.getByTestId("chat-input")
		.fill(
			'@planner Plan adding a file named PLAN_APPROVED.md at the repository root whose only content is the line "approved". Keep the plan to exactly two short steps: create the file, then confirm its content. Do not explore the repository; write the plan with write_plan right away.',
		);
	await expect(page.getByTestId("chat-send")).toHaveAttribute("aria-label", "Start planner");
	await page.getByTestId("chat-input").press("Enter");

	const result = page.getByTestId("subagent-completion");
	await expect(result).toBeVisible({ timeout: 300_000 });
	const card = result.getByTestId("plan-card");
	await expect(card).toHaveAttribute("data-state", "waiting", { timeout: 30_000 });
	await expect(card.getByTestId("plan-card-waiting")).toBeVisible();
	await expect(page.getByTestId("user-agent-run").getByTestId("plan-card")).toBeVisible();
	await page.waitForTimeout(3_000);
	expect(chat.starts(sessionId)).toBe(0);
	const planPath = await card.getAttribute("data-plan-path");
	expect(planPath).toContain(".thinkrail/context/plans/");

	await card.getByTestId("plan-card-here").click();
	await expect(card).toHaveAttribute("data-state", "here", { timeout: 30_000 });
	await expect(page.getByTestId("plan-decision")).toHaveAttribute("data-decision", "here", {
		timeout: 60_000,
	});
	await waitForAgentSettled(page, 300_000);
	writeFileSync(test.info().outputPath("tools.txt"), chat.tools(sessionId).join("\n"));
	expect(chat.starts(sessionId)).toBeGreaterThanOrEqual(1);
	expect(chat.tools(sessionId)).toContain("todo_write");

	await revealWorkbenchTool(page, "plan");
	const pane = page.getByTestId("plan-rail-pane");
	const groups = pane.locator('[data-testid="todo-group"], [data-testid="todo-group-done"]');
	await expect(groups.first()).toBeVisible({ timeout: 15_000 });
	const done = pane.getByTestId("todo-group-done");
	if ((await done.count()) > 0) await done.first().click();
	await expect.poll(() => pane.getByTestId("todo-row").count()).toBeGreaterThanOrEqual(2);
	await expect(card.getByTestId("plan-card-here")).toHaveCount(0);
});
