import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { revealWorkbenchTool } from "./app";

export async function chatSessionId(page: Page): Promise<string> {
	const sessionId = await page
		.locator('[data-testid="editor-tab"][data-kind="chat"]')
		.first()
		.getAttribute("data-session-id");
	if (!sessionId) throw new Error("chat tab exposes no session id");
	return sessionId;
}

export function writePlan(worktreePath: string, sessionId: string, plan: object): string {
	const todosDir = join(worktreePath, ".thinkrail", "context", "todos");
	mkdirSync(todosDir, { recursive: true });
	writeFileSync(join(todosDir, `${sessionId}.json`), JSON.stringify(plan));
	return todosDir;
}

export async function openPlanPage(page: Page): Promise<Locator> {
	await revealWorkbenchTool(page, "plan");
	await page.getByTestId("plan-rail-pane").getByTestId("todo-open-plan").click();
	const pane = page.getByTestId("plan-pane");
	await expect(pane).toBeVisible();
	return pane;
}
