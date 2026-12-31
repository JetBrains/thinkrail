import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { SubagentResourceSummary } from "@thinkrail/contracts";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";
import { commitFile } from "./fixtures/git";
import { shot } from "./fixtures/screenshots";
import { E2eWire } from "./fixtures/wire";

const FILE = "ISOLATED.txt";

async function rootSessionId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

async function send(page: Page, prompt: string): Promise<void> {
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

function isolatedWorker(task: string): string {
	return `Call the Agent tool exactly once with subagent_type "worker", access "isolated" and this task: "${task} Use the edit tool once and nothing else; do not run commands, do not commit." After it returns, reply with the single word done. Do not call any other tool.`;
}

test("an isolated worker edits its own worktree, the workspace stays untouched until Apply, and a conflict opens the dialog", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(600_000);
	const workspace = await openWorkspaceChat(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const target = join(workspace.worktreePath, FILE);
		commitFile(workspace.worktreePath, FILE, "alpha\nbeta\n", "add the isolated fixture");
		const root = await rootSessionId(page);
		const runs = async (): Promise<SubagentResourceSummary[]> =>
			(await wire.request("session.resources", { workspaceId: workspace.id, sessionId: root }))
				.subagents;

		await send(page, isolatedWorker(`In ${FILE}, replace the line beta with gamma.`));
		await waitForAgentSettled(page, 360_000);
		const [first] = await runs();
		expect(first?.isolated).toMatchObject({ state: "ready", files: 1, added: 1, removed: 1 });
		expect(readFileSync(target, "utf8")).toBe("alpha\nbeta\n");

		const cards = page.locator('[data-testid="tool-card"][data-tool="Agent"]');
		await cards.first().getByTestId("tool-card-toggle").click();
		const changes = cards.first().getByTestId("isolated-changes");
		await expect(changes).toHaveAttribute("data-isolated-state", "ready", { timeout: 30_000 });
		await shot(cards.first(), "subagent-isolated", "ready");
		await changes.getByTestId("isolated-apply").click();
		await expect(changes).toHaveAttribute("data-isolated-state", "applied", { timeout: 30_000 });
		expect(readFileSync(target, "utf8")).toBe("alpha\ngamma\n");

		await send(page, isolatedWorker(`In ${FILE}, replace the line alpha with ONE.`));
		await waitForAgentSettled(page, 360_000);
		const second = (await runs()).find((run) => run.childSessionId !== first?.childSessionId);
		expect(second?.isolated).toMatchObject({ state: "ready", files: 1 });
		writeFileSync(target, "TWO\ngamma\n");

		await cards.nth(1).getByTestId("tool-card-toggle").click();
		const conflicting = cards.nth(1).getByTestId("isolated-changes");
		await expect(conflicting).toHaveAttribute("data-isolated-state", "ready", { timeout: 30_000 });
		await conflicting.getByTestId("isolated-apply").click();
		const dialog = page.getByTestId("isolated-conflict-dialog");
		await expect(dialog).toBeVisible({ timeout: 30_000 });
		await expect(dialog.getByTestId("isolated-conflict-files")).toHaveText(FILE);
		await shot(dialog, "subagent-isolated", "conflict");
		expect(readFileSync(target, "utf8")).toBe("TWO\ngamma\n");
		await dialog.getByTestId("isolated-conflict-discard").click();
		await expect
			.poll(
				async () =>
					(await runs()).find((run) => run.childSessionId === second?.childSessionId)?.isolated,
			)
			.toBeUndefined();
		expect(readFileSync(target, "utf8")).toBe("TWO\ngamma\n");
	} finally {
		wire.close();
	}
});
