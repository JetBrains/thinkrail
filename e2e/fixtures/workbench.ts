import { expect, type Locator, type Page } from "@playwright/test";
import {
	enterDefaultWorkspace,
	openFixtureProject,
	revealWorkbenchTool,
	waitTerminalReady,
} from "./app";

export async function waitForLayoutSettled(page: Page): Promise<void> {
	await expect(page.getByTestId("workspace-workbench")).toHaveAttribute(
		"data-layout-status",
		"settled",
	);
}

export async function openDefaultWorkbench(page: Page): Promise<void> {
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await waitTerminalReady(page);
	await waitForLayoutSettled(page);
}

export async function reloadDefaultWorkbench(page: Page): Promise<void> {
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(page.getByTestId("center-tabs")).toBeVisible();
}

export async function openKeptFiles(page: Page, names: readonly string[]): Promise<void> {
	await revealWorkbenchTool(page, "files");
	for (const name of names) {
		await page.getByTestId("file-node").filter({ hasText: name }).dblclick();
	}
	await expect(page.getByTestId("editor-tab")).toHaveCount(names.length);
}

export async function dragHandle(page: Page, handle: Locator, x: number, y: number): Promise<void> {
	const box = await handle.boundingBox();
	if (!box) throw new Error("resize handle has no bounding box");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(x, y, { steps: 12 });
	await page.mouse.up();
}

export async function startDrag(page: Page, source: Locator): Promise<void> {
	const box = await source.boundingBox();
	if (!box) throw new Error("drag source has no bounding box");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 8, { steps: 4 });
}

export async function finishDrag(page: Page, target: Locator) {
	await expect(target).toBeVisible();
	const box = await target.boundingBox();
	if (!box) throw new Error("drop target has no bounding box");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
	await expect(target).toHaveAttribute("data-drop-active", "true");
	await page.mouse.up();
	return box;
}

export async function drag(page: Page, source: Locator, target: Locator): Promise<void> {
	await startDrag(page, source);
	await finishDrag(page, target);
}
