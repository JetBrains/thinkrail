import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { createWorkspaceViaDialog, openFixtureProject, revealWorkbenchTool } from "./fixtures/app";
import { commitFile } from "./fixtures/git";
import { E2E_DATA_DIR } from "./fixtures/paths";
import { pierreLineLayout, pierreLines, selectPierreLine } from "./fixtures/pierre";
import { E2eWire } from "./fixtures/wire";

const LONG_LINE = `export const payload = "${"abcdefghij".repeat(60)}";`;

async function expectWrapped(surface: Locator) {
	await expect
		.poll(async () => {
			const layout = await pierreLineLayout(surface, LONG_LINE);
			return layout.height > layout.lineHeight * 2 && layout.scrollWidth <= layout.width + 1;
		})
		.toBe(true);
}

for (const lineCount of [3, 1_500]) {
	test(`source diff wrapping reflows ${lineCount} lines in both layouts and preserves review anchors and reloads`, async ({
		page,
	}) => {
		await openFixtureProject(page);
		await createWorkspaceViaDialog(page);
		const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
		const before = Array.from(
			{ length: lineCount },
			(_, index) => `export const v${index} = ${index};`,
		);
		commitFile(worktree, "wrap.ts", `${before.join("\n")}\n`, "seed long-line diff");
		const after = [...before];
		after[1] = LONG_LINE;
		writeFileSync(join(worktree, "wrap.ts"), `${after.join("\n")}\n`);
		await revealWorkbenchTool(page, "changes");
		await page.getByTestId("change-item").filter({ hasText: "wrap.ts" }).dblclick();

		const surface = page.getByTestId("diff-view");
		const toggle = page.getByTestId("diff-toggle-wrap");
		await expect(pierreLines(surface, LONG_LINE).last()).toBeVisible();
		await expect(toggle).toHaveAttribute("aria-pressed", "false");
		const unwrapped = await pierreLineLayout(surface, LONG_LINE);
		expect(unwrapped.height).toBeLessThanOrEqual(unwrapped.lineHeight * 1.2);
		if (lineCount === 3) await page.screenshot({ path: test.info().outputPath("diff-scroll.png") });

		const scrollOwner = await surface.elementHandle();
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-pressed", "true");
		await expectWrapped(surface);
		expect(await scrollOwner?.evaluate((node) => node.isConnected)).toBe(true);
		if (lineCount === 3) await page.screenshot({ path: test.info().outputPath("diff-wrap.png") });
		await selectPierreLine(surface, LONG_LINE);
		await expect(page.getByTestId("review-composer")).toContainText("Line 2");
		await page.getByTestId("review-composer-cancel").click();
		await expect(page.getByTestId("review-composer")).toHaveCount(0);
		await page.getByTestId("diff-toggle-inline").click();
		await expectWrapped(surface);
		await selectPierreLine(surface, LONG_LINE);
		await expect(page.getByTestId("review-composer")).toContainText("Line 2");
		await page.getByTestId("review-composer-input").fill("Review the original source line.");
		await page.getByTestId("review-composer-save").click();
		await expect(surface.getByTestId("review-thread-card")).toContainText(
			"Review the original source line.",
		);
		await page.getByTestId("diff-toggle-split").click();
		await expectWrapped(surface);

		await page.reload();
		await expect(toggle).toHaveAttribute("aria-pressed", "true");
		await expectWrapped(surface);
		await expect(surface.getByTestId("review-thread-card")).toContainText(
			"Review the original source line.",
		);
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-pressed", "false");
		await expect
			.poll(async () => {
				const layout = await pierreLineLayout(surface, LONG_LINE);
				return layout.height <= layout.lineHeight * 1.2;
			})
			.toBe(true);
	});
}

async function expectWrapKeepsLine(page: Page, target: Locator, scroller: Locator) {
	await expect(target).toBeAttached();
	const owner = await scroller.elementHandle();
	if (!owner) throw new Error("Missing scroll owner");
	const offset = () =>
		target.evaluate(
			(line, root) => line.getBoundingClientRect().top - root.getBoundingClientRect().top,
			owner,
		);
	await scroller.hover();
	await page.mouse.wheel(0, 40);
	await expect
		.poll(async () => {
			const delta = await offset();
			await owner.evaluate((root, by) => {
				root.scrollTop += by;
			}, delta);
			return Math.abs(delta);
		})
		.toBeLessThan(1);
	await page.waitForTimeout(100);
	const settled = await offset();
	const toggle = page.getByTestId("diff-toggle-wrap");
	for (const pressed of ["true", "false"]) {
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-pressed", pressed);
		await expect.poll(async () => Math.abs((await offset()) - settled)).toBeLessThan(2);
	}
}

const insertedBlock = (count: number) =>
	Array.from({ length: count }, (_, index) =>
		index % 3 === 0
			? `export const added${index} = "${"y".repeat(400)}";`
			: `export const added${index} = ${index};`,
	);

test("in Split, wrapping inside an inserted block keeps the inserted line it shows in place", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	const head = Array.from({ length: 20 }, (_, index) => `export const head${index} = ${index};`);
	const tail = Array.from({ length: 20 }, (_, index) => `export const tail${index} = ${index};`);
	commitFile(worktree, "insert.ts", `${[...head, ...tail].join("\n")}\n`, "seed an insertion");
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await wire.request("workspace.setDiffBase", { id: workspace.id, ref: "HEAD" });
	} finally {
		wire.close();
	}
	writeFileSync(
		join(worktree, "insert.ts"),
		`${[...head, ...insertedBlock(240), ...tail].join("\n")}\n`,
	);
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "insert.ts" }).dblclick();
	await page.getByTestId("diff-toggle-split").click();
	const surface = page.getByTestId("diff-view");
	await expectWrapKeepsLine(
		page,
		pierreLines(surface, "export const added151 = 151;").last(),
		surface,
	);
});

test("in the stacked review, wrapping keeps the line at the top of the list in place", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	writeFileSync(join(worktree, "stacked.ts"), `${insertedBlock(240).join("\n")}\n`);
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "stacked.ts" }).click();
	const section = page.locator('[data-testid="changes-section"][data-path="stacked.ts"]');
	await expectWrapKeepsLine(
		page,
		pierreLines(section.getByTestId("diff-view"), "export const added121 = 121;").last(),
		page.getByTestId("changes-review").getByTestId("virtuoso-scroller"),
	);
});

test("toggling wrap mid-file keeps the first visible line where it was", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	const lines = Array.from({ length: 300 }, (_, index) =>
		index % 3 === 0
			? `export const long${index} = "${"x".repeat(400)}";`
			: `export const v${index} = ${index};`,
	);
	writeFileSync(join(worktree, "anchor.ts"), `${lines.join("\n")}\n`);
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "anchor.ts" }).dblclick();
	const surface = page.getByTestId("diff-view");
	await expectWrapKeepsLine(page, pierreLines(surface, "export const v200 = 200;").last(), surface);
});
