import { realpathSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	revealWorkbenchTool,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

function contextRow(page: Page, cell: string) {
	return page.locator(`[data-testid="context-row"][data-cell="${cell}"]`);
}

test("the Context tool breaks down the active chat's context with its heaviest tool results", async ({
	page,
}) => {
	await openFixtureProject(page);
	const root = realpathSync(E2E_FIXTURE_REPO);
	const at = Date.now() - 60_000;
	seedWorkspaceSession(root, {
		name: "context breakdown",
		messages: [
			{ role: "user", text: "Read the retry helper.", timestamp: at },
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Reading it." },
					{
						type: "toolCall",
						id: "read-1",
						name: "read",
						arguments: { path: `${root}/src/retry.ts` },
					},
				],
				stopReason: "toolUse",
				timestamp: at + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "read-1",
				toolName: "read",
				content: [{ type: "text", text: "export const retry = 1;\n".repeat(400) }],
				isError: false,
				timestamp: at + 2_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "It retries once." }],
				stopReason: "stop",
				timestamp: at + 3_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "context breakdown");
	await revealWorkbenchTool(page, "context");
	const pane = page.getByTestId("context-rail-pane");
	await expect(pane).toBeVisible();
	await expect(page.getByTestId("context-waffle").locator("[data-cell]")).toHaveCount(100);
	for (const cell of ["system", "tools", "user", "assistant", "toolResults"])
		await expect(contextRow(page, cell)).toBeVisible();
	await expect(contextRow(page, "summary")).toHaveCount(0);

	const results = contextRow(page, "toolResults");
	await results.getByRole("button").click();
	await expect(results.getByRole("button")).toHaveAttribute("aria-expanded", "true");
	await expect(page.getByTestId("context-items-toolResults")).toContainText("read src/retry.ts");

	await expect(page.getByTestId("context-compact")).toBeVisible();
});

test("a host-side tool toggle refreshes a new chat's Context baseline without a prompt", async ({
	page,
}) => {
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await page.getByTestId("new-chat").click();
	await expect(page.getByTestId("chat-input")).toBeVisible();
	await revealWorkbenchTool(page, "context");
	const pane = page.getByTestId("context-rail-pane");
	await expect(pane).toHaveAttribute("data-exact", "false");
	const tools = contextRow(page, "tools");
	await tools.getByRole("button").click();
	const items = page.getByTestId("context-items-tools");
	await expect(items).toContainText("Agent");
	try {
		await openSettingsSection(page, "subagents");
		await page.getByTestId("subagents-workspace-off").click();
		await closeSettings(page);
		await expect(items).not.toContainText("Agent");
	} finally {
		if (!page.isClosed()) {
			await openSettingsSection(page, "subagents");
			const reset = page.getByTestId("settings-reset-subagents-workspace");
			if ((await reset.count()) > 0) await reset.click();
			await closeSettings(page);
		}
	}
});

test("without a chat the Context tool says so; a new chat shows its baseline as an estimate and cannot be compacted yet", async ({
	page,
}) => {
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await revealWorkbenchTool(page, "context");
	await expect(page.getByTestId("context-rail-empty")).toHaveText(
		"Open a chat to see its context here.",
	);

	await page.getByTestId("new-chat").click();
	await expect(page.getByTestId("chat-input")).toBeVisible();

	await revealWorkbenchTool(page, "context");
	const pane = page.getByTestId("context-rail-pane");
	await expect(pane).toHaveAttribute("data-exact", "false");
	await expect(page.getByTestId("context-used")).toContainText("≈");
	await expect(contextRow(page, "tools")).toBeVisible();
	await expect(contextRow(page, "system")).toBeVisible();
	await expect(page.getByTestId("context-compact")).toBeDisabled();
	await expect(page.getByTestId("context-chat-action")).toHaveCount(0);
});
