import { expect, type Page, test } from "@playwright/test";
import {
	createWorkspaceViaDialog,
	openFixtureProject,
	openPersistedChat,
	revealWorkbenchTool,
} from "./fixtures/app";
import { commitFile } from "./fixtures/git";
import { seedFinishedTurn } from "./fixtures/turns";

const reviewTab = (page: Page) => page.locator('[data-testid="editor-tab"][data-kind="changes"]');

test("Review turn on a pruned snapshot opens that turn's review tab even when the Changes tool is not mounted", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	commitFile(
		workspace.worktreePath,
		"feature.ts",
		"export const feature = true;\n",
		"agent: add the feature",
	);
	seedFinishedTurn(workspace, {
		name: "Add the feature flag",
		baseTree: "a".repeat(40),
		headTree: "b".repeat(40),
	});

	await page.reload();
	await openPersistedChat(page, "Add the feature flag");
	await revealWorkbenchTool(page, "review");
	await expect(page.getByTestId("changes-view-toggle")).toHaveCount(0);

	await page.getByTestId("turn-divider").first().getByTestId("turn-divider-review").click();
	await expect(page.getByTestId("changes-review-error")).toContainText(
		"That agent turn's snapshot is no longer in this repository.",
	);
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(page.getByTestId("changes-review-scope")).toContainText("Last turn");
	await expect(page.getByTestId("changes-review-retry")).toHaveCount(0);

	await page.getByTestId("changes-review-all-changes").click();
	await expect(page.getByTestId("changes-review-scope")).toContainText("All changes");
	await expect(page.getByTestId("changes-review-error")).toHaveCount(0);
	await expect(
		page.locator('[data-testid="changes-section"][data-path="feature.ts"]'),
	).toBeVisible();
});
