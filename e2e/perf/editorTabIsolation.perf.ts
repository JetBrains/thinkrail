import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createWorkspaceViaDialog, openFixtureProject, revealWorkbenchTool } from "../fixtures/app";
import { nextFrames, profileEveryTest, renders } from "./profiling";
import { assertProfilingReady, readRenderProfile, resetRenderProfile } from "./renderProfiler";

// Pins shell/layout/SPEC.md's GroupTabBody contract against editor-tab cache writes.

profileEveryTest();

test("a review tab's own write re-renders only its body, never sibling bodies or the Changes list", async ({
	page,
}) => {
	await openFixtureProject(page);
	await assertProfilingReady(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(join(workspace.worktreePath, "script.ts"), "export const edited = true;\n");
	await revealWorkbenchTool(page, "changes");
	const row = page.getByTestId("change-item").filter({ hasText: "script.ts" });
	await row.click();
	const section = page.locator('[data-testid="changes-section"][data-path="script.ts"]');
	await expect(section.getByTestId("changes-section-toggle")).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	await nextFrames(page);

	await resetRenderProfile(page);
	await section.getByTestId("changes-section-toggle").click();
	await expect(section).toHaveAttribute("data-collapsed", "true");
	await nextFrames(page);
	const profile = await readRenderProfile(page);

	expect(renders(profile, "ChangesReviewPane")).toBeGreaterThan(0);
	expect(renders(profile, "GroupTabBody")).toBe(0);
	expect(renders(profile, "ChangesPanel")).toBe(0);
});
