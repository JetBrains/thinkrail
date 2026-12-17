import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { DEFAULT_CONFIG } from "@thinkrail/contracts";
import {
	createWorkspaceViaDialog,
	openFixtureProject,
	openPersistedChat,
	revealWorkbenchTool,
} from "./fixtures/app";
import { commitFile, gitAs } from "./fixtures/git";
import { E2E_DATA_DIR } from "./fixtures/paths";
import {
	holdPierreWorkers,
	pierreDeletionsSide,
	pierreLineLayout,
	selectPierreLine,
} from "./fixtures/pierre";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const reviewTab = (page: Page) => page.locator('[data-testid="editor-tab"][data-kind="changes"]');
const diffTab = (page: Page) => page.locator('[data-testid="editor-tab"][data-kind="diff"]');
const sections = (page: Page) => page.getByTestId("changes-section");
const section = (page: Page, path: string) =>
	page.locator(`[data-testid="changes-section"][data-path="${path}"]`);
const row = (page: Page, name: string) => page.getByTestId("change-item").filter({ hasText: name });

async function seedThreeChanges(page: Page): Promise<string> {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	writeFileSync(join(worktree, "README.md"), "# sample-project\n\nedited by e2e\n");
	writeFileSync(join(worktree, "script.ts"), "export const edited = true;\n");
	writeFileSync(join(worktree, "notes.txt"), "a note edited by e2e\n");
	await revealWorkbenchTool(page, "changes");
	await expect(row(page, "notes.txt")).toBeVisible();
	return worktree;
}

test("a single click opens one continuous review tab in preview with a section per changed file", async ({
	page,
}) => {
	await seedThreeChanges(page);

	await row(page, "script.ts").click();
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(reviewTab(page)).toHaveAttribute("data-preview", "true");
	await expect(diffTab(page)).toHaveCount(0);
	await expect(page.getByTestId("changes-review-summary")).toContainText("3 files");
	await expect(sections(page)).toHaveCount(3);
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("0/3 viewed");

	// each section dispatches the registry renderer the per-file tab would use
	await expect(section(page, "README.md").getByTestId("rendered-diff")).toContainText(
		"edited by e2e",
	);
	await expect(section(page, "README.md").getByTestId("view-toggle-markdown")).toHaveAttribute(
		"data-active",
		"true",
	);
	await expect(
		section(page, "script.ts").getByTestId("diff-view").getByText("edited = true").last(),
	).toBeVisible();

	// the clicked file is the active one in the navigator; another click reveals another section
	await expect(row(page, "script.ts")).toHaveAttribute("data-active", "true");
	await row(page, "notes.txt").click();
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(row(page, "notes.txt")).toHaveAttribute("data-active", "true");

	// viewed state is shared by the section header and the sidebar row
	await section(page, "script.ts").getByTestId("changes-section-viewed").click();
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("1/3 viewed");
	await expect(row(page, "script.ts")).toHaveAttribute("data-viewed", "true");
	await expect(section(page, "script.ts")).toHaveAttribute("data-viewed", "true");

	// collapse / expand all
	await page.getByTestId("changes-review-collapse-all").click();
	await expect(page.locator('[data-testid="changes-section"][data-collapsed="true"]')).toHaveCount(
		3,
	);
	await expect(section(page, "README.md").getByTestId("rendered-diff")).toHaveCount(0);
	await page.getByTestId("changes-review-expand-all").click();
	await expect(page.locator('[data-testid="changes-section"][data-collapsed="true"]')).toHaveCount(
		0,
	);
	await section(page, "README.md").getByTestId("changes-section-toggle").click();
	await expect(section(page, "README.md")).toHaveAttribute("data-collapsed", "true");
});

test("the Split/Inline and whitespace toggles are hidden when no file in the scope supports them", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	// a Markdown-only change renders with the rendered-diff renderer, which ignores split/unified
	writeFileSync(join(worktree, "README.md"), "# sample-project\n\nedited by e2e\n");
	await revealWorkbenchTool(page, "changes");
	await row(page, "README.md").click();
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(section(page, "README.md").getByTestId("rendered-diff")).toBeVisible();
	await expect(page.getByTestId("changes-review-toggle-split")).toHaveCount(0);
	await expect(page.getByTestId("changes-review-toggle-inline")).toHaveCount(0);
	await expect(page.getByTestId("changes-review-toggle-whitespace")).toHaveCount(0);
	await expect(page.getByTestId("diff-toggle-wrap")).toHaveCount(0);
	await section(page, "README.md").getByTestId("view-toggle-code").click();
	const wrap = page.getByTestId("diff-toggle-wrap");
	await expect(wrap).toHaveAttribute("aria-pressed", "false");
	await wrap.click();
	await expect(wrap).toHaveAttribute("aria-pressed", "true");
	await section(page, "README.md").getByTestId("view-toggle-markdown").click();
	await expect(wrap).toHaveCount(0);
	await section(page, "README.md").getByTestId("view-toggle-code").click();
	await expect(wrap).toHaveAttribute("aria-pressed", "true");
});

test("the Split/Inline and whitespace toggles are hidden for an image-only scope", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	// a PNG resolves to the image renderer (layout: false) even before its bytes load
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
		"base64",
	);
	writeFileSync(join(worktree, "pixel.png"), png);
	await revealWorkbenchTool(page, "changes");
	await row(page, "pixel.png").click();
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(section(page, "pixel.png").getByTestId("image-diff")).toBeVisible();
	await expect(page.getByTestId("changes-review-toggle-split")).toHaveCount(0);
	await expect(page.getByTestId("changes-review-toggle-inline")).toHaveCount(0);
	await expect(page.getByTestId("changes-review-toggle-whitespace")).toHaveCount(0);
	await expect(page.getByTestId("diff-toggle-wrap")).toHaveCount(0);
});

test("the Split/Inline and whitespace toggles appear when a code file is in the scope", async ({
	page,
}) => {
	await seedThreeChanges(page);
	await row(page, "notes.txt").click();
	await expect(reviewTab(page)).toHaveCount(1);
	await page.getByTestId("changes-review-toggle-split").click();
	await expect(page.getByTestId("changes-review-toggle-split")).toHaveAttribute(
		"data-active",
		"true",
	);
	await expect(page.getByTestId("changes-review-toggle-whitespace")).toBeVisible();
	const codeDiff = section(page, "notes.txt").getByTestId("diff-view");
	await expect(pierreDeletionsSide(codeDiff)).toHaveCount(1);
	await expect(codeDiff.locator("[data-unified]")).toHaveCount(0);
	await page.getByTestId("changes-review-toggle-inline").click();
	await expect(page.getByTestId("changes-review-toggle-inline")).toHaveAttribute(
		"data-active",
		"true",
	);
	await expect(codeDiff.locator("[data-unified]")).toHaveCount(1);
});

test("diff tabs adapt to pane width and font size until each tab chooses a layout", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1800, height: 1000 });
	await seedThreeChanges(page);
	await row(page, "notes.txt").click();
	const reviewInline = page.getByTestId("changes-review-toggle-inline");
	const reviewSplit = page.getByTestId("changes-review-toggle-split");
	const reviewDiff = section(page, "notes.txt").getByTestId("diff-view");
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await expect(reviewSplit).toHaveAttribute("data-active", "true");
		await expect(pierreDeletionsSide(reviewDiff)).toHaveCount(1);
		await page.setViewportSize({ width: 1000, height: 1000 });
		await expect(reviewInline).toHaveAttribute("data-active", "true");
		await expect(reviewDiff.locator("[data-unified]")).toHaveCount(1);
		await expect(
			section(page, "script.ts").getByTestId("diff-view").locator("[data-unified]"),
		).toHaveCount(1);
		await page.getByTestId("changes-review-layout-single").click();
		await expect(page.getByTestId("changes-review-walk")).toBeVisible();
		await expect(reviewInline).toHaveAttribute("data-active", "true");
		await expect(reviewDiff.locator("[data-unified]")).toHaveCount(1);
		await page.setViewportSize({ width: 1800, height: 1000 });
		await expect(reviewSplit).toHaveAttribute("data-active", "true");
		await expect(pierreDeletionsSide(reviewDiff)).toHaveCount(1);
		await page.getByTestId("changes-review-layout-stacked").click();
		await expect(page.getByTestId("changes-review-walk")).toHaveCount(0);

		await page.setViewportSize({ width: 1440, height: 1000 });
		await expect(reviewSplit).toHaveAttribute("data-active", "true");
		await wire.request("settings.update", { config: { codeFontSize: 24 } });
		await expect(reviewInline).toHaveAttribute("data-active", "true");
		await expect(reviewDiff.locator("[data-unified]")).toHaveCount(1);
		await wire.request("settings.update", {
			config: { codeFontSize: DEFAULT_CONFIG.codeFontSize },
		});
		await expect(reviewSplit).toHaveAttribute("data-active", "true");
		await reviewInline.click();
		await page.setViewportSize({ width: 1800, height: 1000 });
		await expect(reviewInline).toHaveAttribute("data-active", "true");
		await expect(reviewDiff.locator("[data-unified]")).toHaveCount(1);

		await reviewTab(page).dblclick();
		await row(page, "notes.txt").dblclick();
		const single = page.getByTestId("diff-pane");
		await expect(single.getByTestId("diff-toggle-split")).toHaveAttribute("data-active", "true");
		await page.setViewportSize({ width: 1000, height: 1000 });
		await expect(single.getByTestId("diff-toggle-inline")).toHaveAttribute("data-active", "true");
		await expect(single.getByTestId("diff-view").locator("[data-unified]")).toHaveCount(1);
		await single.getByTestId("diff-toggle-split").click();
		await expect(pierreDeletionsSide(single.getByTestId("diff-view"))).toHaveCount(1);
		await reviewTab(page).click();
		await expect(reviewInline).toHaveAttribute("data-active", "true");
		await diffTab(page).click();
		await expect(single.getByTestId("diff-toggle-split")).toHaveAttribute("data-active", "true");
		await expect(pierreDeletionsSide(single.getByTestId("diff-view"))).toHaveCount(1);
		await page.screenshot({ path: test.info().outputPath("narrow-explicit-split.png") });
	} finally {
		await wire.request("settings.update", {
			config: { codeFontSize: DEFAULT_CONFIG.codeFontSize },
		});
		wire.close();
	}
});

test("a code diff colors tokens through the shared code variables", async ({ page }) => {
	await seedThreeChanges(page);
	await row(page, "script.ts").click();
	const codeDiff = section(page, "script.ts").getByTestId("diff-view");
	await expect(codeDiff.locator('span[style*="--code-keyword"]').first()).toBeVisible();
});

test("the review toolbar wraps every source section and keeps the choice in One file", async ({
	page,
}) => {
	const worktree = await seedThreeChanges(page);
	const longLine = "long-source-token".repeat(45);
	writeFileSync(join(worktree, "notes.txt"), `${longLine}\n`);
	writeFileSync(join(worktree, "script.ts"), `export const payload = "${longLine}";\n`);
	await row(page, "notes.txt").click();
	await page.getByTestId("diff-toggle-wrap").click();
	for (const path of ["notes.txt", "script.ts"]) {
		await row(page, path).click();
		const surface = section(page, path).getByTestId("diff-view");
		await expect
			.poll(async () => {
				const layout = await pierreLineLayout(surface, longLine);
				return layout.height > layout.lineHeight * 2 && layout.scrollWidth <= layout.width + 1;
			})
			.toBe(true);
	}
	await row(page, "notes.txt").click();
	await page.getByTestId("changes-review-layout-single").click();
	await expect(page.getByTestId("diff-toggle-wrap")).toHaveAttribute("aria-pressed", "true");
	await expect
		.poll(async () => {
			const layout = await pierreLineLayout(section(page, "notes.txt"), longLine);
			return layout.height > layout.lineHeight * 2;
		})
		.toBe(true);
});

test("a double click opens the per-file tab and a section's Open as tab does the same", async ({
	page,
}) => {
	await seedThreeChanges(page);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "README.md" }).click();
	await expect(page.locator('[data-testid="editor-tab"][data-kind="file"]')).toHaveCount(1);
	await revealWorkbenchTool(page, "changes");

	await row(page, "script.ts").dblclick();
	await expect(page.locator('[data-testid="editor-tab"][data-kind="file"]')).toHaveCount(0);
	await expect(diffTab(page)).toHaveCount(1);
	await expect(diffTab(page)).toHaveAttribute("data-preview", "false");
	await expect(reviewTab(page)).toHaveCount(0);
	await expect(page.getByTestId("diff-pane")).toBeVisible();

	await row(page, "notes.txt").click();
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(diffTab(page)).toHaveCount(1);

	await section(page, "README.md").getByTestId("changes-section-open-tab").click();
	await expect(diffTab(page)).toHaveCount(2);
	await expect(page.getByTestId("diff-pane").getByTestId("rendered-diff")).toContainText(
		"edited by e2e",
	);
});

test("One file mode walks the scope with Prev / Next and V, sharing progress with the stacked view", async ({
	page,
}) => {
	await seedThreeChanges(page);
	// files are ordered by localeCompare: notes.txt, README.md, script.ts
	await row(page, "notes.txt").click();
	await expect(sections(page)).toHaveCount(3);

	await page.getByTestId("changes-review-layout-single").click();
	await expect(page.getByTestId("changes-review-walk")).toBeVisible();
	await expect(page.getByTestId("changes-review-counter")).toHaveText("1 / 3");
	await expect(sections(page)).toHaveCount(1);
	await expect(section(page, "notes.txt")).toBeVisible();
	await expect(page.getByTestId("changes-review-prev")).toBeDisabled();

	await page.getByTestId("changes-review-next").click();
	await expect(page.getByTestId("changes-review-counter")).toHaveText("2 / 3");
	await expect(section(page, "README.md")).toBeVisible();
	await expect(row(page, "README.md")).toHaveAttribute("data-active", "true");

	await page.keyboard.press("v");
	await expect(page.getByTestId("changes-review-counter")).toHaveText("3 / 3");
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("1/3 viewed");
	await expect(row(page, "README.md")).toHaveAttribute("data-viewed", "true");
	await expect(section(page, "script.ts")).toBeVisible();
	await expect(page.getByTestId("changes-review-next")).toBeDisabled();

	await page.getByTestId("changes-review-layout-stacked").click();
	await expect(page.getByTestId("changes-review-walk")).toHaveCount(0);
	await expect(sections(page)).toHaveCount(3);
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("1/3 viewed");
	await expect(section(page, "README.md")).toHaveAttribute("data-viewed", "true");
	await expect(row(page, "script.ts")).toHaveAttribute("data-active", "true");
});

test("returning to Stacked restores the first file rather than an earlier reveal anchor", async ({
	page,
}) => {
	await seedThreeChanges(page);
	await row(page, "script.ts").click();
	await expect(section(page, "script.ts").getByTestId("hunk-keep")).toBeVisible();
	await page.getByTestId("changes-review-layout-single").click();
	await page.getByTestId("changes-review-prev").click();
	await page.getByTestId("changes-review-prev").click();
	await expect(page.getByTestId("changes-review-counter")).toHaveText("1 / 3");
	await page.getByTestId("changes-review-layout-stacked").click();
	await expect(page.getByTestId("changes-review-walk")).toHaveCount(0);
	await expect(section(page, "notes.txt").getByTestId("changes-section-header")).toBeInViewport();
	await expect(row(page, "notes.txt")).toHaveAttribute("data-active", "true");
});

test("the review tab survives a reload and a large file mounts collapsed behind Expand", async ({
	page,
}) => {
	const worktree = await seedThreeChanges(page);
	writeFileSync(
		join(worktree, "big.lock"),
		Array.from({ length: 450 }, (_, index) => `line ${index}`).join("\n"),
	);
	await expect(row(page, "big.lock")).toBeVisible();

	await row(page, "README.md").click();
	await expect(reviewTab(page)).toHaveCount(1);
	const big = section(page, "big.lock");
	await expect(big).toHaveAttribute("data-collapsed", "true");
	await expect(big.getByTestId("changes-section-collapsed")).toContainText("collapsed by default");
	await big.getByTestId("changes-section-expand").click();
	await expect(big).not.toHaveAttribute("data-collapsed", "true");
	await expect(big.getByTestId("diff-view").getByText("line 449").last()).toBeVisible();

	await page.reload();
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(page.getByTestId("changes-review-summary")).toContainText("4 files");
	await expect(sections(page).first()).toBeVisible();
});

test("scrolling to the end makes even a header-only last file active, so V marks that file", async ({
	page,
}) => {
	const worktree = await seedThreeChanges(page);
	writeFileSync(join(worktree, "zz.txt"), "the last file, edited by e2e\n");
	await expect(row(page, "zz.txt")).toBeVisible();
	await row(page, "README.md").click();
	const last = section(page, "zz.txt");
	await last.scrollIntoViewIfNeeded();
	await last.getByTestId("changes-section-toggle").click();
	await expect(last).toHaveAttribute("data-collapsed", "true");
	await expect(last.getByTestId("changes-section-collapsed")).toHaveCount(0);
	await expect(last.getByTestId("diff-view")).toHaveCount(0);

	await section(page, "notes.txt").scrollIntoViewIfNeeded();
	await section(page, "notes.txt").hover();
	await expect(async () => {
		await page.mouse.wheel(0, 1_000);
		await expect(row(page, "zz.txt")).toHaveAttribute("data-active", "true", { timeout: 500 });
	}).toPass();
	await page.keyboard.press("v");
	await expect(last).toHaveAttribute("data-viewed", "true");
	await expect(section(page, "script.ts")).not.toHaveAttribute("data-viewed", "true");
});

test("hunk triage: Keep marks hunks, a fully kept file becomes viewed, and the bar walks the rest", async ({
	page,
}) => {
	await seedThreeChanges(page);
	await row(page, "notes.txt").click();
	await expect(sections(page)).toHaveCount(3);
	await expect(page.getByTestId("changes-section-loading")).toHaveCount(0);
	await expect(section(page, "README.md")).toContainText("edited by e2e");

	const bar = page.getByTestId("changes-review-triage");
	await expect(bar).toContainText("0 of 3 reviewed");

	// one hunk per file: keeping script.ts's only hunk completes that file
	const script = section(page, "script.ts");
	await expect(script.getByTestId("changes-section-kept")).toHaveText("0/1 kept");
	await script.getByTestId("hunk-keep").click();
	await expect(script.getByTestId("hunk-toolbar")).toHaveAttribute("data-kept", "true");
	await expect(script.getByTestId("changes-section-kept")).toHaveText("1/1 kept");
	await expect(script).toHaveAttribute("data-viewed", "true");
	await expect(row(page, "script.ts")).toHaveAttribute("data-viewed", "true");
	await expect(bar).toContainText("1 of 3 reviewed");

	// undoing the keep leaves the file viewed — viewed is a one-way file-level decision
	await script.getByTestId("hunk-keep").click();
	await expect(script.getByTestId("changes-section-kept")).toHaveText("0/1 kept");
	await expect(script).toHaveAttribute("data-viewed", "true");

	// J walks to the next unreviewed file after the active one, wrapping
	await expect(row(page, "notes.txt")).toHaveAttribute("data-active", "true");
	await page.keyboard.press("j");
	await expect(row(page, "README.md")).toHaveAttribute("data-active", "true");

	await page.getByTestId("changes-review-mark-all").click();
	await expect(bar).toContainText("3 of 3 reviewed");
	await expect(page.getByTestId("changes-review-mark-all")).toBeDisabled();
	await expect(page.getByTestId("changes-review-next-unreviewed")).toBeDisabled();
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("3/3 viewed");

	// the per-file tab offers no triage: revert/ask-agent only
	await row(page, "script.ts").dblclick();
	await expect(page.getByTestId("diff-pane")).toBeVisible();
	await expect(page.getByTestId("diff-pane").getByTestId("hunk-toolbar")).toBeVisible();
	await expect(page.getByTestId("diff-pane").getByTestId("hunk-keep")).toHaveCount(0);
});

test("review shortcuts leave files alone while a scope menu owns keyboard input", async ({
	page,
}) => {
	await seedThreeChanges(page);
	await row(page, "script.ts").click();
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("0/3 viewed");
	await page.getByTestId("changes-scope-trigger").click();
	await expect(page.getByRole("menu")).toBeVisible();
	await page.keyboard.press("v");
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("0/3 viewed");
	await page.keyboard.press("Escape");
	await expect(page.getByRole("menu")).not.toBeVisible();
	await page.keyboard.press("v");
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("1/3 viewed");
});

test("an explicitly unviewed fully kept file stays unviewed after its section remounts", async ({
	page,
}) => {
	await seedThreeChanges(page);
	await row(page, "script.ts").click();
	const script = section(page, "script.ts");
	await script.getByTestId("hunk-keep").click();
	await expect(script).toHaveAttribute("data-viewed", "true");
	await script.getByTestId("changes-section-viewed").click();
	await expect(script).not.toHaveAttribute("data-viewed", "true");

	await page.getByTestId("changes-review-layout-single").click();
	await expect(script.getByTestId("changes-section-kept")).toHaveText("1/1 kept");
	await expect(page.getByTestId("changes-review-viewed-count")).toHaveText("0/3 viewed");
	await expect(script).not.toHaveAttribute("data-viewed", "true");

	await page.getByTestId("changes-review-layout-stacked").click();
	await expect(page.getByTestId("changes-review-walk")).toHaveCount(0);
	await expect(script.getByTestId("changes-section-kept")).toHaveText("1/1 kept");
	await expect(script).not.toHaveAttribute("data-viewed", "true");
});

test("a round's receipt comes from the host's turn snapshot and Review turn opens the Last-turn scope", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	const worktree = workspace.worktreePath;
	const baseTree = gitAs(worktree, "rev-parse", "HEAD^{tree}");
	commitFile(worktree, "feature.ts", "export const feature = true;\n", "agent: add the feature");
	const headTree = gitAs(worktree, "rev-parse", "HEAD^{tree}");
	const promptAt = 1_700_000_000_000;
	const seeded = seedWorkspaceSession(worktree, {
		name: "Add the feature flag",
		messages: [
			{ role: "user", text: "add the feature flag", timestamp: promptAt },
			{ role: "assistant", text: "Added feature.ts with the flag.", timestamp: promptAt + 4_000 },
		],
	});
	writeFileSync(
		join(E2E_DATA_DIR, "turns.json"),
		JSON.stringify({
			version: 1,
			byWorkspace: {
				[workspace.id]: [
					{
						id: `${seeded.id}:${promptAt + 500}`,
						workspaceId: workspace.id,
						sessionId: seeded.id,
						startedAt: promptAt + 500,
						settledAt: promptAt + 3_500,
						baseTree,
						headTree,
						changes: [{ path: "feature.ts", status: "added", added: 1, removed: 0 }],
					},
				],
			},
		}),
	);

	await page.reload();
	await openPersistedChat(page, "Add the feature flag");
	const divider = page.getByTestId("turn-divider").first();
	await expect(divider.getByTestId("turn-divider-files")).toContainText("1 file changed · +1 −0");

	await divider.getByTestId("turn-divider-review").click();
	await expect(page.getByTestId("changes-scope-label")).toHaveText("Last turn");
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(page.getByTestId("changes-review-scope")).toContainText("Last turn");
	const feature = section(page, "feature.ts");
	await expect(feature.getByTestId("diff-view").getByText("feature = true").last()).toBeVisible();
	await expect(feature.getByTestId("changes-section-revert")).toHaveCount(0);
	await expect(page.getByTestId("hunk-keep")).toHaveCount(0);
	await expect(row(page, "feature.ts")).toBeVisible();

	await page.getByTestId("changes-scope-trigger").click();
	await expect(page.getByTestId("changes-scope-last-turn")).toContainText("Last turn · 1 file");
	await expect(page.getByTestId("changes-scope-last-turn")).toHaveAttribute("data-active", "true");
});

test("the review guide walks the reviewer's reading order and findings with N", async ({
	page,
}) => {
	const worktree = await seedThreeChanges(page);
	writeFileSync(
		join(worktree, "script.ts"),
		Array.from({ length: 100 }, (_, i) => `export const value${i + 1} = true;`).join("\n"),
	);
	const workspaceId = JSON.parse(readFileSync(join(E2E_DATA_DIR, "workspaces.json"), "utf8")).find(
		(w: { worktreePath: string }) => w.worktreePath === worktree,
	).id as string;
	const baseSha = gitAs(worktree, "rev-parse", "HEAD");
	mkdirSync(join(E2E_DATA_DIR, "reviews"), { recursive: true });
	writeFileSync(
		join(E2E_DATA_DIR, "reviews", `${workspaceId}.json`),
		JSON.stringify({
			review: {
				id: "rev_seeded",
				workspaceId,
				status: "open",
				baseSha,
				createdAt: 1,
				guide: {
					summary: "Small and coherent; one risk in the script.",
					readingOrder: [
						{ path: "notes.txt", why: "Context first." },
						{ path: "script.ts", why: "The actual change." },
					],
					verdict: "request_changes",
					todoId: "t1",
					sessionId: "seeded",
					reviewedSha: baseSha,
					at: 1,
				},
			},
			comments: [
				{
					id: "finding-1",
					reviewId: "rev_seeded",
					kind: "diff",
					anchor: {
						path: "script.ts",
						side: "worktree",
						selectors: [{ kind: "lineRange", startLine: 85, endLine: 85 }],
					},
					body: "RISK: the flag is exported without a reader.",
					status: "draft",
					anchorState: "anchored",
					author: "agent",
					origin: { todoId: "t1", reviewedSha: baseSha, sessionId: "seeded" },
					createdAt: 1,
				},
			],
		}),
	);

	await page.reload();
	await revealWorkbenchTool(page, "changes");
	await row(page, "README.md").click();
	await expect(reviewTab(page)).toHaveCount(1);
	const guide = page.getByTestId("changes-review-guide");
	await expect(guide).toBeVisible();
	await expect(guide.getByTestId("changes-review-guide-summary")).toContainText(
		"one risk in the script",
	);
	await expect(guide.getByTestId("changes-review-guide-step")).toHaveCount(2);
	await expect(guide.getByTestId("changes-review-guide-finding")).toHaveCount(1);

	await guide.getByTestId("changes-review-guide-next").click();
	await expect(row(page, "notes.txt")).toHaveAttribute("data-active", "true");
	await expect(guide.getByTestId("changes-review-guide-step").first()).toHaveAttribute(
		"data-active",
		"true",
	);
	await page.keyboard.press("n");
	await expect(row(page, "script.ts")).toHaveAttribute("data-active", "true");
	await page.keyboard.press("n");
	await expect(guide.getByTestId("changes-review-guide-finding")).toHaveAttribute(
		"data-active",
		"true",
	);
	const finding = page.locator('[data-comment-id="finding-1"]');
	await expect(finding).toBeInViewport();
	await expect(finding.locator(":focus")).toHaveCount(1);
	await expect(guide.getByTestId("changes-review-guide-fix")).toBeVisible();
	await expect(guide.getByTestId("changes-review-guide-next")).toContainText("Restart");

	const previous = guide.getByTestId("changes-review-guide-prev");
	await previous.focus();
	await page.keyboard.press("Enter");
	await expect(guide.getByTestId("changes-review-guide-step").nth(1)).toHaveAttribute(
		"data-active",
		"true",
	);
	await expect(finding).not.toBeInViewport();
	await expect(previous).toBeFocused();
	const next = guide.getByTestId("changes-review-guide-next");
	await next.focus();
	await page.keyboard.press("Enter");
	await expect(guide.getByTestId("changes-review-guide-finding")).toHaveAttribute(
		"data-active",
		"true",
	);
	await expect(finding).toBeInViewport();
	await expect(next).toBeFocused();

	await page.getByTestId("changes-review-guide-toggle").click();
	await expect(guide).toHaveCount(0);
	await page.getByTestId("changes-review-guide-toggle").click();
	await expect(page.getByTestId("changes-review-guide")).toBeVisible();
});

test("the guide reveals a finding deep inside a bounded (virtualized) section", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	// a >1000-line code file => bounded section with its own inner virtualized scroller, where the
	// finding's line (and its card) is not in the DOM until the inner virtualizer reveals it.
	writeFileSync(
		join(worktree, "script.ts"),
		`${Array.from({ length: 1600 }, (_, i) => `export const value${i + 1} = true;`).join("\n")}\n`,
	);
	await revealWorkbenchTool(page, "changes");
	const workspaceId = JSON.parse(readFileSync(join(E2E_DATA_DIR, "workspaces.json"), "utf8")).find(
		(w: { worktreePath: string }) => w.worktreePath === worktree,
	).id as string;
	const baseSha = gitAs(worktree, "rev-parse", "HEAD");
	mkdirSync(join(E2E_DATA_DIR, "reviews"), { recursive: true });
	writeFileSync(
		join(E2E_DATA_DIR, "reviews", `${workspaceId}.json`),
		JSON.stringify({
			review: {
				id: "rev_seeded",
				workspaceId,
				status: "open",
				baseSha,
				createdAt: 1,
				guide: {
					summary: "One deep risk.",
					readingOrder: [{ path: "script.ts", why: "The actual change." }],
					verdict: "request_changes",
					todoId: "t1",
					sessionId: "seeded",
					reviewedSha: baseSha,
					at: 1,
				},
			},
			comments: [
				{
					id: "finding-1",
					reviewId: "rev_seeded",
					kind: "diff",
					anchor: {
						path: "script.ts",
						side: "worktree",
						selectors: [{ kind: "lineRange", startLine: 1500, endLine: 1500 }],
					},
					body: "RISK deep in the file.",
					status: "draft",
					anchorState: "anchored",
					author: "agent",
					origin: { todoId: "t1", reviewedSha: baseSha, sessionId: "seeded" },
					createdAt: 1,
				},
			],
		}),
	);

	const workers = await holdPierreWorkers(page);
	await page.reload();
	await revealWorkbenchTool(page, "changes");
	await row(page, "script.ts").click();
	const guide = page.getByTestId("changes-review-guide");
	await expect(guide).toBeVisible();
	await guide.getByTestId("changes-review-guide-next").click();
	await guide.getByTestId("changes-review-guide-next").click();
	await expect(guide.getByTestId("changes-review-guide-finding")).toHaveAttribute(
		"data-active",
		"true",
	);
	await workers.requested;
	workers.release();
	await expect(page.locator('[data-comment-id="finding-1"]')).toBeInViewport({ timeout: 8000 });
	await expect(page.locator('[data-comment-id="finding-1"]')).toContainText(
		"RISK deep in the file",
	);
});

test("revealing a file stays anchored while slow diffs determine the virtual list height", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		const delayed = new Set<string>();
		browser.onMessage((message) => {
			const frame = JSON.parse(String(message));
			if (frame.method === "git.diffFile") delayed.add(frame.id);
			server.send(message);
		});
		server.onMessage((message) => {
			const frame = JSON.parse(String(message));
			if (delayed.delete(frame.id)) {
				setTimeout(() => browser.send(message), 2_500);
			} else browser.send(message);
		});
	});
	const worktree = await seedThreeChanges(page);
	for (let file = 0; file < 60; file += 1) {
		writeFileSync(
			join(worktree, `slow-${String(file).padStart(3, "0")}.ts`),
			Array.from({ length: 100 }, (_, line) => `export const value${line} = ${file};`).join("\n"),
		);
	}
	await expect(page.getByTestId("change-item")).toHaveCount(63);
	await row(page, "slow-030.ts").click();
	await expect(section(page, "slow-030.ts").getByTestId("diff-view")).toContainText("value99", {
		timeout: 15_000,
	});
	await expect(section(page, "slow-030.ts").getByTestId("changes-section-header")).toBeInViewport();
	await expect(row(page, "slow-030.ts")).toHaveAttribute("data-active", "true");
});

test("a draft written inside a section counts toward the tab's Send review, and review progress keeps the preview tab", async ({
	page,
}) => {
	await seedThreeChanges(page);
	await row(page, "script.ts").click();
	await expect(reviewTab(page)).toHaveAttribute("data-preview", "true");
	await expect(page.getByTestId("changes-review-send")).toHaveCount(0);
	await page.reload();
	await expect(reviewTab(page)).toHaveAttribute("data-preview", "true");
	await section(page, "notes.txt").getByTestId("changes-section-viewed").click();
	await expect(reviewTab(page)).not.toHaveAttribute("data-preview", "true");

	await selectPierreLine(section(page, "script.ts").getByTestId("diff-view"), "edited = true");
	await expect(page.getByTestId("review-composer")).toBeVisible();
	await page.getByTestId("review-composer-input").fill("Name this flag after what it gates.");
	await page.getByTestId("review-composer-save").click();
	await expect(page.getByTestId("changes-review-send")).toContainText("Send review (1)");
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "README.md" }).click();
	await expect(reviewTab(page)).toHaveCount(1);
	await expect(page.locator('[data-testid="editor-tab"][data-kind="file"]')).toHaveCount(1);
});

test("a large diff scrolled in One file keeps its offset after returning to Stacked", async ({
	page,
}) => {
	const worktree = await seedThreeChanges(page);
	writeFileSync(
		join(worktree, "big.ts"),
		`${Array.from({ length: 1_500 }, (_, index) => `export const v${index} = ${index};`).join("\n")}\n`,
	);
	await row(page, "big.ts").click();
	await page.getByTestId("changes-review-layout-single").click();
	const view = section(page, "big.ts").getByTestId("diff-view");
	await expect(view).toBeVisible();
	await view.hover();
	await page.mouse.wheel(0, 3_000);
	await expect.poll(() => view.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
	const offset = await view.evaluate((element) => element.scrollTop);

	await page.getByTestId("changes-review-layout-stacked").click();
	await expect(page.getByTestId("changes-review-walk")).toHaveCount(0);
	await expect
		.poll(() =>
			section(page, "big.ts")
				.getByTestId("diff-view")
				.evaluate((element) => element.scrollTop),
		)
		.toBe(offset);
});
