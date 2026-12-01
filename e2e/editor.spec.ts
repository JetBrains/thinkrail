import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { createWorkspaceViaDialog, openFixtureProject, revealWorkbenchTool } from "./fixtures/app";
import { asciiPdf, lfsPointer } from "./fixtures/repo";

test("opens a file in a center Monaco tab, focuses on re-open, and closes", async ({ page }) => {
	await openFixtureProject(page);

	await createWorkspaceViaDialog(page);
	const chatTab = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await chatTab.hover();
	await chatTab.getByTestId("editor-tab-close").click();
	await expect(chatTab).toHaveCount(0);
	await revealWorkbenchTool(page, "files");
	const readme = page.getByTestId("file-node").filter({ hasText: "README.md" });
	await expect(readme).toBeVisible();

	await readme.dblclick();
	await expect(page.getByTestId("editor-tab").filter({ hasText: "README.md" })).toBeVisible();
	await expect(page.getByTestId("markdown-preview")).toContainText("sample-project");
	await expect(page.getByTestId("view-toggle-markdown")).toHaveAttribute("data-active", "true");

	await page.getByTestId("view-toggle-code").click();
	await expect(page.getByTestId("markdown-preview")).toHaveCount(0);
	await expect(page.getByTestId("editor-pane")).toContainText("# sample-project");
	await page.getByTestId("view-toggle-markdown").click();
	await expect(page.getByTestId("markdown-preview")).toContainText("sample-project");

	await readme.dblclick();
	await expect(page.getByTestId("editor-tab")).toHaveCount(1);

	const tab = page.getByTestId("editor-tab");
	await tab.hover();
	await tab.getByTestId("editor-tab-close").click();
	await expect(page.getByTestId("editor-tab")).toHaveCount(0);
	await expect(page.getByTestId("workspace-ready")).toContainText("Workspace ready");
	await expect(page.getByTestId("workspace-ready")).toContainText(
		"Files, chats, changes, and terminals are scoped to this workspace",
	);
});

test("hides YAML frontmatter in the rendered view but shows it in source", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	const spec = page.getByTestId("file-node").filter({ hasText: "SPEC.md" });
	await expect(spec).toBeVisible();
	await spec.dblclick();

	const preview = page.getByTestId("markdown-preview");
	await expect(preview).toContainText("Goal");
	await expect(preview).not.toContainText("goal-and-requirements");
	await expect(preview).not.toContainText("id: sample-root");

	await page.getByTestId("view-toggle-code").click();
	await expect(page.getByTestId("markdown-preview")).toHaveCount(0);
	await expect(page.getByTestId("editor-pane")).toContainText("id: sample-root");
});

test("opens a non-markdown file straight to Monaco with no rendered-view toggle", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	const notes = page.getByTestId("file-node").filter({ hasText: "notes.txt" });
	await expect(notes).toBeVisible();
	await notes.dblclick();

	await expect(page.getByTestId("editor-tab").filter({ hasText: "notes.txt" })).toBeVisible();
	await expect(page.getByTestId("editor-pane")).toContainText("plain-text-fixture");
	await expect(page.getByTestId("resource-view-toggle")).toHaveCount(0);
	await expect(page.getByTestId("markdown-preview")).toHaveCount(0);
});

test("opens JSON with Tree and Source candidates, defaulting to Tree", async ({ page }) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "sample.json" }).dblclick();
	await expect(page.getByTestId("view-toggle-json")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("view-toggle-code")).toBeVisible();
	await expect(page.getByTestId("json-view")).toContainText("sample-project");
	await expect(page.getByTestId("json-dialect")).toHaveCount(0);

	const jsonPath = join(workspace.worktreePath, "sample.json");
	writeFileSync(jsonPath, '{\n  // a note\n  "project": "sample-project",\n}\n');
	await expect(page.getByTestId("json-dialect")).toContainText("Parsed as JSONC");
	await expect(page.getByTestId("json-view")).toContainText("sample-project");

	writeFileSync(jsonPath, "{ not json");
	await expect(page.getByTestId("json-invalid")).toContainText("Not valid JSON");
	await page.getByTestId("view-toggle-code").click();
	await expect(page.locator(".monaco-editor").first()).toBeVisible();
});

test("opens CSV with Table and Source candidates, defaulting to Table", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "sample.csv" }).dblclick();
	await expect(page.getByTestId("view-toggle-csv")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("view-toggle-code")).toBeVisible();
	await expect(page.getByTestId("csv-view")).toContainText("Table");
});

test("selects a large CSV range without replacing the editor with an error", async ({ page }) => {
	test.setTimeout(90_000);
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(
		join(workspace.worktreePath, "large-selection.csv"),
		`id,name\n${Array.from({ length: 200_000 }, (_, i) => `${i},item-${i}`).join("\n")}`,
	);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "large-selection.csv" }).dblclick();
	const csv = page.getByTestId("csv-view");
	await expect(csv).toBeVisible();
	await csv.getByRole("button", { name: "name", exact: true }).click();
	await csv.locator("[data-virtuoso-scroller]").evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	await csv
		.getByRole("button", { name: "item-199999", exact: true })
		.click({ modifiers: ["Shift"] });
	await expect(csv).toBeVisible();
	expect(errors).toEqual([]);
	await expect(
		csv.getByRole("button", { name: "item-199999", exact: true }).locator(".."),
	).toHaveClass(/outline-primary/);
});

test("opens a notebook with Notebook and Source candidates", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "sample.ipynb" }).dblclick();
	await expect(page.getByTestId("view-toggle-notebook")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("view-toggle-code")).toBeVisible();
	await expect(page.getByTestId("notebook-view")).toContainText("Notebook fixture");
	await expect(page.getByTestId("notebook-view")).toContainText("notebook-output");
	const cellImage = page.getByTestId("notebook-view").locator('img[alt="fixture-logo"]');
	await expect(cellImage).toHaveAttribute("src", /\/files\/[^/]+\/logo\.png$/);
	await expect
		.poll(() => cellImage.evaluate((el: HTMLImageElement) => el.naturalWidth))
		.toBeGreaterThan(0);
});

test("opens an HTML preview with active content disabled", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "sample.html" }).dblclick();
	await expect(page.getByTestId("view-toggle-html")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("view-toggle-code")).toBeVisible();
	await expect(page.getByTestId("html-disabled-notice")).toContainText(
		"Scripts and external resources are disabled",
	);
});

test("opens an uncompressed PDF in the PDF renderer and its change in the PDF diff", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "RENDERERS.pdf" }).dblclick();
	await expect(page.getByTestId("view-toggle-pdf")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("view-toggle-binary")).toBeVisible();
	const firstPage = page.getByTestId("pdf-view").locator("canvas").first();
	await expect(firstPage).toBeVisible();
	await expect
		.poll(() =>
			firstPage.evaluate((element) => {
				const canvas = element as HTMLCanvasElement;
				const pixels = canvas
					.getContext("2d")
					?.getImageData(0, 0, canvas.width, canvas.height).data;
				if (!pixels) return 0;
				let drawn = 0;
				for (let index = 0; index < pixels.length; index += 4) {
					if ((pixels[index] ?? 255) < 240) drawn += 1;
				}
				return drawn;
			}),
		)
		.toBeGreaterThan(100);

	writeFileSync(join(workspace.worktreePath, "RENDERERS.pdf"), asciiPdf("CHANGED PDF FIXTURE"));
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "RENDERERS.pdf" }).dblclick();
	await expect(page.getByTestId("pdf-diff")).toBeVisible();
	await expect(page.getByTestId("pdf-diff-page")).toHaveCount(1);
});

test("a Git LFS pointer shows as a card in the view and per side in the diff, with Source one toggle away", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "LFS-ASSET.png" }).dblclick();
	await expect(page.getByTestId("view-toggle-lfs")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("lfs-pointer")).toContainText("Stored in Git LFS");
	await expect(page.getByTestId("lfs-pointer-size")).toHaveText("12 KB");
	await page.getByTestId("view-toggle-code").click();
	await expect(page.getByTestId("editor-pane")).toContainText("oid sha256:4d7a");

	writeFileSync(join(workspace.worktreePath, "LFS-ASSET.png"), lfsPointer("beef", 4_000_000));
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "LFS-ASSET.png" }).dblclick();
	await expect(page.getByTestId("lfs-diff")).toBeVisible();
	await expect(page.getByTestId("lfs-pointer-original-size")).toHaveText("12 KB");
	await expect(page.getByTestId("lfs-pointer-modified-size")).toHaveText("3.8 MB");
});

test("renders a PNG and opens its changed version in the 2-up image diff", async ({ page }) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "RENDERERS.png" }).dblclick();
	await expect(page.getByTestId("view-toggle-image")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("image-resource")).toBeVisible();

	const imagePath = join(workspace.worktreePath, "RENDERERS.png");
	writeFileSync(imagePath, Buffer.concat([readFileSync(imagePath), Buffer.from("changed")]));
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "RENDERERS.png" }).dblclick();
	await expect(page.getByTestId("image-diff-mode")).toBeVisible();
	await expect(page.getByTestId("image-diff-2-up")).toHaveAttribute("data-active", "true");
});

const longSource = (label: string) =>
	`${Array.from({ length: 400 }, (_, index) => `export const ${label}${index} = ${index};`).join("\n")}\n`;

function visibleEditor(page: Page) {
	return page.locator('[data-testid="editor-pane"]:visible .monaco-editor');
}

async function firstVisibleLine(page: Page) {
	return visibleEditor(page)
		.locator(".margin-view-overlays .line-numbers")
		.evaluateAll((nodes) => {
			const rows = nodes.map((node) => ({
				line: Number(node.textContent),
				top: node.parentElement?.getBoundingClientRect().top ?? 0,
			}));
			rows.sort((a, b) => a.top - b.top);
			return rows[0]?.line ?? 0;
		});
}

test("read-only Vim mode switches modes and opens directional search", async ({ page }) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(join(workspace.worktreePath, "vim.ts"), longSource("vim"));
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "vim.ts" }).dblclick();
	await expect(visibleEditor(page)).toContainText("vim0");

	const toggle = page.getByTestId("vim-mode-toggle");
	await expect(toggle).toContainText("Vim: Off");
	await toggle.click();
	await expect(toggle).toContainText("Vim: Normal");

	await visibleEditor(page).click();
	await page.keyboard.press("i");
	await expect(toggle).toContainText("Vim: Insert");
	await page.keyboard.press("Escape");
	await page.keyboard.press("v");
	await expect(toggle).toContainText("Vim: Visual");
	await page.keyboard.press("Escape");
	await expect(toggle).toContainText("Vim: Normal");

	await page.keyboard.press("/");
	const search = page.getByTestId("vim-search-input");
	await expect(search).toBeFocused();
	await search.fill("vim10");
	await search.press("Enter");
	await expect(search).toHaveCount(0);
	await expect(visibleEditor(page)).toContainText("vim10");
});

test("Monaco restores scroll across a tab switch", async ({ page }) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(join(workspace.worktreePath, "long.ts"), longSource("row"));
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "long.ts" }).dblclick();
	await expect(visibleEditor(page)).toContainText("row0");
	await visibleEditor(page).getByText("export const row2 = 2;", { exact: true }).click();
	for (let step = 0; step < 4; step += 1) await page.keyboard.press("PageDown");
	let scrolledTo = 0;
	await expect
		.poll(async () => {
			const before = scrolledTo;
			scrolledTo = await firstVisibleLine(page);
			return scrolledTo > 50 && scrolledTo === before;
		})
		.toBe(true);

	await page.getByTestId("file-node").filter({ hasText: "notes.txt" }).dblclick();
	await expect(visibleEditor(page)).toContainText("plain-text-fixture");
	await page.getByTestId("editor-tab").filter({ hasText: "long.ts" }).click();
	await expect(visibleEditor(page)).toContainText(`row${scrolledTo - 1} `);
	expect(await firstVisibleLine(page)).toBe(scrolledTo);
});

test("closing and reopening a file tab mounts exactly one Monaco editor without page errors", async ({
	page,
}) => {
	const pageErrors: string[] = [];
	page.on("pageerror", (error) => pageErrors.push(error.message));
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");
	const notes = page.getByTestId("file-node").filter({ hasText: "notes.txt" });

	await notes.dblclick();
	await expect(visibleEditor(page)).toContainText("plain-text-fixture");
	const tab = page.getByTestId("editor-tab").filter({ hasText: "notes.txt" });
	await tab.hover();
	await tab.getByTestId("editor-tab-close").click();
	await expect(tab).toHaveCount(0);
	await expect(page.locator(".monaco-editor")).toHaveCount(0);

	await notes.dblclick();
	await expect(visibleEditor(page)).toContainText("plain-text-fixture");
	await expect(page.locator(".monaco-editor")).toHaveCount(1);
	expect(pageErrors).toEqual([]);
});

test("an on-disk change updates the open Monaco editor in place", async ({ page }) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	const path = join(workspace.worktreePath, "live.ts");
	writeFileSync(path, "export const before = 1;\n");
	await revealWorkbenchTool(page, "files");

	await page.getByTestId("file-node").filter({ hasText: "live.ts" }).dblclick();
	await expect(visibleEditor(page)).toContainText("before");
	await visibleEditor(page).evaluate((node) => {
		node.setAttribute("data-e2e-mount", "first");
	});

	writeFileSync(path, "export const after = 2;\n");
	await expect(visibleEditor(page)).toContainText("after", { timeout: 10_000 });
	await expect(visibleEditor(page)).not.toContainText("before");
	await expect(visibleEditor(page)).toHaveAttribute("data-e2e-mount", "first");
});
