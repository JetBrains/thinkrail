import { rmSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { expandAllRoutineGroups, openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";
import { resolveBunExecutable } from "./fixtures/executables";
import { MCP_STDIO_SERVER, USER_MCP_CONFIG, writeUserMcpServers } from "./fixtures/mcp";
import { shot } from "./fixtures/screenshots";

const TOOL = "mcp__fixture__write_note";

async function send(page: Page, prompt: string) {
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

test("an MCP call asks on its card; Always allow runs it unasked from then on until revoked in Settings", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(300_000);
	writeUserMcpServers({
		fixture: { command: resolveBunExecutable(), args: [MCP_STDIO_SERVER], exposure: "direct" },
	});
	try {
		await openWorkspaceChat(page);
		await send(
			page,
			`This is a tool-permission probe, not a coding task. Call the ${TOOL} tool exactly once with text "first". Do not call any other tool.`,
		);
		const step = page.locator(`[data-testid="activity-step"][data-tool="${TOOL}"]`).first();
		const prompt = step.getByTestId("ext-ui-prompt");
		await expect(prompt).toBeVisible({ timeout: 180_000 });
		await expect(prompt.getByTestId("ext-ui-option")).toHaveText([
			"Deny",
			"Allow once",
			"Allow in this chat",
			"Always allow",
		]);
		const input = prompt.getByTestId("ext-ui-tool-input");
		await expect(input.locator("dt")).toHaveText(["text"]);
		await expect(input.locator("dd")).toHaveText(["first"]);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await shot(step, "mcp-approval", "asks-on-card");
		await prompt.getByTestId("ext-ui-option").filter({ hasText: "Always allow" }).click();
		await waitForAgentSettled(page, 180_000);
		await expandAllRoutineGroups(page);
		await expect(step).toHaveAttribute("data-status", "done");

		await page.getByTestId("new-chat").first().click();
		await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(2);
		await send(
			page,
			`This is a tool-permission probe, not a coding task. Call the ${TOOL} tool exactly once with text "second". Do not call any other tool.`,
		);
		await waitForAgentSettled(page, 180_000);
		await expandAllRoutineGroups(page);
		const again = page.locator(`[data-testid="activity-step"][data-tool="${TOOL}"]`).first();
		await expect(again).toHaveAttribute("data-status", "done");
		await expect(page.getByTestId("ext-ui-prompt")).toHaveCount(0);

		await page.getByTestId("open-settings").click();
		await page.getByTestId("settings-nav-mcp").click();
		const row = page.locator('[data-testid="mcp-server-row"][data-name="fixture"]');
		const allowed = row.getByTestId("mcp-always-allowed-tool");
		await expect(allowed).toHaveAttribute("data-tool", TOOL);
		await expect(allowed).toContainText("write_note");
		await shot(row, "mcp-approval", "always-allowed-in-settings");
		await row.getByTestId("mcp-always-allowed-revoke").click();
		await expect(row.getByTestId("mcp-always-allowed")).toHaveCount(0);
	} finally {
		rmSync(USER_MCP_CONFIG, { force: true });
	}
});
