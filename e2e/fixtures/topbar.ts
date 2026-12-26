import { expect, type Page, type TestInfo } from "@playwright/test";
import { createWorkspaceViaDialog, openFixtureProject, worktreeRow } from "./app";

export async function revalidate(page: Page): Promise<void> {
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

export async function attachTopbarShot(
	page: Page,
	testInfo: TestInfo,
	name: string,
): Promise<void> {
	await testInfo.attach(name, {
		body: await page.getByTestId("topbar").screenshot({ path: testInfo.outputPath(`${name}.png`) }),
		contentType: "image/png",
	});
}

/** Two workspaces with workspace-2 active after workspace-1, so browser Back returns to workspace-1. */
export async function openTwoWorkspaces(page: Page) {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const second = await createWorkspaceViaDialog(page);
	const currentHash = () => page.evaluate(() => window.location.hash);
	await worktreeRow(page, "workspace-1")
		.getByRole("treeitem", { name: "workspace-1", exact: true })
		.click();
	await expect(page.getByTestId("scope-name")).toHaveText("workspace-1");
	const firstHash = await currentHash();
	await worktreeRow(page, "workspace-2")
		.getByRole("treeitem", { name: "workspace-2", exact: true })
		.click();
	await expect(page.getByTestId("scope-name")).toHaveText("workspace-2");
	await expect.poll(currentHash).not.toBe(firstHash);
	return { second, currentHash, firstHash };
}
