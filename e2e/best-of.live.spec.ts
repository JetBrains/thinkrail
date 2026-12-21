import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { SubagentBatch } from "@thinkrail/contracts";
import { openWorkspaceChat } from "./fixtures/app";
import { commitFile } from "./fixtures/git";
import { shot } from "./fixtures/screenshots";
import { E2eWire } from "./fixtures/wire";

const FILE = "BESTOF.txt";
const CHECK = `grep -qx gamma ${FILE}`;

async function rootSessionId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

test("best of 2: both candidates run blind with the check, Apply lands the winner and discards the other", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(900_000);
	await page.setViewportSize({ width: 1600, height: 1000 });
	const workspace = await openWorkspaceChat(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const target = join(workspace.worktreePath, FILE);
		commitFile(workspace.worktreePath, FILE, "alpha\nbeta\n", "add the best-of fixture");
		await wire.request("project.setCheckCommands", { id: workspace.projectId, commands: [CHECK] });
		const sessionId = await rootSessionId(page);

		await page
			.getByTestId("chat-input")
			.fill(
				`/best-of In ${FILE}, replace the line beta with gamma. Use the edit tool once and nothing else; do not run commands, do not commit. Then reply with the single word done.`,
			);
		await page.getByTestId("chat-input").press("Enter");
		const dialog = page.getByTestId("best-of-dialog");
		await expect(dialog).toBeVisible();
		await dialog.getByTestId("best-of-count-2").click();
		await expect(dialog.locator(`[data-check="${CHECK}"]`)).toHaveAttribute("aria-checked", "true");
		await dialog.getByTestId("best-of-start").click();
		await expect(dialog).toHaveCount(0, { timeout: 30_000 });

		const pane = page.getByTestId("batch-pane");
		await expect(pane).toBeVisible({ timeout: 30_000 });
		await expect(pane).toHaveAttribute("data-blind", "true");
		await expect(pane).toHaveAttribute("data-state", "settled", { timeout: 600_000 });
		await expect(pane.getByTestId("batch-column")).toHaveCount(2);
		await expect(pane.locator('[data-testid="batch-check"][data-state="passed"]')).toHaveCount(2, {
			timeout: 120_000,
		});
		await expect(pane.getByTestId("batch-model").first()).toHaveText(
			"Model hidden until you reveal",
		);
		await expect(pane.getByTestId("batch-file-row")).toHaveCount(1);
		expect(readFileSync(target, "utf8")).toBe("alpha\nbeta\n");
		await shot(page.getByTestId("resource-tab"), "best-of", "live-compare");

		const [batch] = await wire.request("subagentBatch.list", {
			workspaceId: workspace.id,
			sessionId,
		});
		if (!batch) throw new Error("Expected a batch");
		expect(batch.members.map((member) => member.model)).toEqual([undefined, undefined]);
		const worktree = (label: string) =>
			batch.members.find((member) => member.label === label)?.isolated;
		expect(worktree("A")?.state).toBe("ready");
		expect(worktree("B")?.state).toBe("ready");

		const leader = pane.locator('[data-testid="batch-column"][data-leader="true"]');
		const winner = (await leader.getAttribute("data-label")) ?? "A";
		await leader.getByTestId("batch-apply").click();
		await expect(pane).toHaveAttribute("data-state", "applied", { timeout: 60_000 });
		expect(readFileSync(target, "utf8")).toBe("alpha\ngamma\n");
		const applied: SubagentBatch = await wire.request("subagentBatch.get", {
			workspaceId: workspace.id,
			sessionId,
			batchId: batch.id,
		});
		expect(applied).toMatchObject({ state: "applied", winner, blind: false });
		const loser = applied.members.find((member) => member.label !== winner);
		expect(loser?.isolated?.state).toBe("discarded");
		expect(applied.members.every((member) => member.model)).toBe(true);
		await expect(page.getByTestId("batch-pane").getByTestId("batch-model").first()).not.toHaveText(
			"Model hidden until you reveal",
		);
		await shot(page.getByTestId("resource-tab"), "best-of", "live-applied");

		await page.locator('[data-testid="editor-tab"][data-kind="chat"]').first().click();
		await expect(page.getByTestId("batch-result")).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId("batch-result")).toContainText(`Applied candidate ${winner}`);
		expect(existsSync(target)).toBe(true);
	} finally {
		wire.close();
	}
});
