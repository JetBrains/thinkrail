import { expect, test } from "@playwright/test";
import {
	createWorkspaceViaDialog,
	openFixtureProject,
	openPeerApp,
	openPeerPage,
	openWorkspaceMenu,
	worktreeRows,
} from "./fixtures/app";
import { holdReconnect } from "./fixtures/reconnect";

test("workspace removal propagates — no zombie row in a second tab", async ({ page, context }) => {
	await openFixtureProject(page);
	const created = await createWorkspaceViaDialog(page);
	await expect(worktreeRows(page)).toHaveCount(1);

	const page2 = await openPeerPage(context);
	await expect(worktreeRows(page2)).toHaveCount(1);
	await worktreeRows(page2).first().click();
	await expect(worktreeRows(page2).first()).toHaveAttribute("data-active", "true");

	await openWorkspaceMenu(worktreeRows(page).first());
	await page.getByTestId("workspace-remove").click();
	await page.getByTestId("confirm-remove").click();
	await expect(worktreeRows(page)).toHaveCount(0);

	await expect(worktreeRows(page2)).toHaveCount(0);
	await expect(page2.getByTestId("welcome")).toBeVisible();
	await expect(page2.getByTestId("toast").filter({ hasText: created.name })).toBeVisible();
});

test("workspace rename propagates live and rehydrates a tab that missed a later snapshot", async ({
	page,
	context,
}) => {
	await openFixtureProject(page);
	const created = await createWorkspaceViaDialog(page);
	const sourceRow = worktreeRows(page).first();

	const page2 = await context.newPage();
	const peerReconnect = await holdReconnect(page2);
	await openPeerApp(page2);
	const peerRow = worktreeRows(page2).first();
	await expect(peerRow).toBeVisible();
	await openWorkspaceMenu(peerRow);
	await page2.getByTestId("workspace-rename").click();
	const peerInput = peerRow.getByRole("textbox", { name: "Workspace name" });
	await expect(peerInput).toHaveValue(created.name);

	await openWorkspaceMenu(sourceRow);
	await page.getByTestId("workspace-rename").click();
	let input = sourceRow.getByRole("textbox", { name: "Workspace name" });
	await input.fill("Shared Rename");
	await input.press("Enter");
	await expect(sourceRow.getByTestId("workspace-name")).toHaveText("Shared Rename");
	await expect(peerInput).toHaveValue(created.name);
	await peerInput.press("Enter");
	for (const row of [sourceRow, peerRow]) {
		await expect(row.getByTestId("workspace-name")).toHaveText("Shared Rename");
	}

	await peerReconnect.drop();

	await openWorkspaceMenu(sourceRow);
	await page.getByTestId("workspace-rename").click();
	input = sourceRow.getByRole("textbox", { name: "Workspace name" });
	await input.fill("Offline Rename");
	await input.press("Enter");
	await expect(sourceRow.getByTestId("workspace-name")).toHaveText("Offline Rename");
	await expect(peerRow.getByTestId("workspace-name")).toHaveText("Shared Rename");

	await peerReconnect.restore();

	for (const row of [sourceRow, peerRow]) {
		await expect(row.getByTestId("workspace-name")).toHaveText("Offline Rename");
		await expect(row.getByTestId("workspace-branch")).toHaveText(created.branch);
	}
});

test("removing the active workspace restores the previously selected workspace", async ({
	page,
}) => {
	await openFixtureProject(page);
	const previous = await createWorkspaceViaDialog(page);
	const removed = await createWorkspaceViaDialog(page);
	const previousRow = worktreeRows(page).filter({ hasText: previous.name });
	const removedRow = worktreeRows(page).filter({ hasText: removed.name });

	await previousRow.getByRole("treeitem").click();
	await removedRow.getByRole("treeitem").click();
	await expect(removedRow).toHaveAttribute("data-active", "true");

	await openWorkspaceMenu(removedRow);
	await page.getByTestId("workspace-remove").click();
	await page.getByTestId("confirm-remove").click();

	await expect(removedRow).toHaveCount(0);
	await expect(previousRow).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("welcome")).toHaveCount(0);
});

test("workspace creation propagates to a second tab's rail", async ({ page, context }) => {
	await openFixtureProject(page);

	const page2 = await openPeerPage(context);
	await expect(worktreeRows(page2)).toHaveCount(0);

	await createWorkspaceViaDialog(page);
	await expect(worktreeRows(page)).toHaveCount(1);

	await expect(worktreeRows(page2)).toHaveCount(1);
});
