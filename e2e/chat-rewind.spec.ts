import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { enterDefaultWorkspace, openFixtureProject } from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_700_900_000_000;

test("rewind opens an editable fork without changing the original chat or worktree", async ({
	page,
}) => {
	await openFixtureProject(page);
	const cwd = realpathSync(E2E_FIXTURE_REPO);
	const source = seedWorkspaceSession(cwd, {
		name: "Original rewind chat",
		messages: [
			{ role: "user", text: "Read the initial plan", timestamp: BASE_TS },
			{ role: "assistant", text: "Initial plan read", timestamp: BASE_TS + 1000 },
			{ role: "user", text: "Try a different approach", timestamp: BASE_TS + 2000 },
			{ role: "assistant", text: "Second approach applied", timestamp: BASE_TS + 3000 },
		],
	});
	const sentinel = join(cwd, "rewind-local.txt");
	writeFileSync(sentinel, "Uncommitted work to keep\n");
	await enterDefaultWorkspace(page);
	await expect(page.getByText("Second approach applied")).toBeVisible();
	const original = readFileSync(source.path, "utf8");

	const input = page.getByTestId("chat-input");
	await input.fill("/rewind");
	await input.press("Enter");
	const dialog = page.getByRole("dialog", { name: "Rewind conversation" });
	await expect(dialog.getByRole("button", { name: "Try a different approach" })).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Open new chat" })).toBeDisabled();
	await dialog.getByRole("button", { name: "Cancel" }).click();

	const row = page.getByTestId("chat-message").filter({ hasText: "Try a different approach" });
	await row.hover();
	await row.getByRole("button", { name: "Rewind to here…" }).click();
	await expect(dialog.getByRole("button", { name: "Try a different approach" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await dialog.getByRole("button", { name: "Open new chat" }).click();
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(2);
	await expect(input).toHaveValue("Try a different approach");
	await expect(page.getByText("Initial plan read")).toBeVisible();
	await expect(page.getByText("Second approach applied")).toHaveCount(0);
	await expect(
		page.getByTestId("chat-message").filter({ hasText: "Try a different approach" }),
	).toHaveCount(0);
	expect(readFileSync(source.path, "utf8")).toBe(original);
	expect(readFileSync(sentinel, "utf8")).toBe("Uncommitted work to keep\n");
	await expect(page.getByRole("tab", { name: "Read the initial plan", exact: true })).toBeVisible();
	await page.getByRole("tab", { name: "Original rewind chat", exact: true }).click();
	await expect(page.getByText("Second approach applied")).toBeVisible();
});
