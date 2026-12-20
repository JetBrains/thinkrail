import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { SubagentBatch } from "@thinkrail/contracts";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";
import { commitFile } from "./fixtures/git";
import { shot } from "./fixtures/screenshots";
import { E2eWire } from "./fixtures/wire";

const FILE_A = "PART_A.txt";
const FILE_B = "PART_B.txt";
const CHECK = `grep -qx ALPHA ${FILE_A} && grep -qx BETA ${FILE_B}`;

async function rootSessionId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

function part(file: string, from: string, to: string): string {
	return `{"title": "${file}", "task": "In ${file}, replace the line ${from} with ${to}. Use the edit tool once and nothing else; do not run commands, do not commit. Then reply with the single word done.", "owns": ["${file}"]}`;
}

const PROMPT = `Call the delegate_parallel tool exactly once with these arguments: {"goal": "Uppercase the two part files", "contract": "Each part changes only its own file and writes its word in capitals.", "parts": [${part(FILE_A, "alpha", "ALPHA")}, ${part(FILE_B, "beta", "BETA")}]}. Do not call any other tool. After it returns, reply with the single word waiting. When a later message tells you the parts were applied, reply with the single word integrated and call no tool.`;

test("the chat proposes two parts, the user approves, Apply all lands both, the checks run and the chat wakes", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(900_000);
	await page.setViewportSize({ width: 1500, height: 1300 });
	const workspace = await openWorkspaceChat(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		commitFile(workspace.worktreePath, FILE_A, "alpha\n", "add part A");
		commitFile(workspace.worktreePath, FILE_B, "beta\n", "add part B");
		await wire.request("project.setCheckCommands", { id: workspace.projectId, commands: [CHECK] });
		const sessionId = await rootSessionId(page);

		await page.getByTestId("chat-input").fill(PROMPT);
		await page.getByTestId("chat-send").click();
		const card = page.getByTestId("breakdown-card");
		await expect(card).toHaveAttribute("data-state", "open", { timeout: 180_000 });
		await expect(card.getByTestId("breakdown-part")).toHaveCount(2);
		await expect(card.getByTestId("breakdown-overlap")).toHaveCount(0);
		const approve = card.getByTestId("breakdown-approve");
		await expect(approve).toBeEnabled({ timeout: 60_000 });
		await shot(card, "parallel-writes", "live-breakdown");
		await approve.click();
		await expect(card).toHaveAttribute("data-state", "approve", { timeout: 60_000 });
		await waitForAgentSettled(page, 180_000);

		const settled = async (): Promise<SubagentBatch | undefined> =>
			(await wire.request("subagentBatch.list", { workspaceId: workspace.id, sessionId })).find(
				(batch) => batch.kind === "parallel",
			);
		await expect
			.poll(async () => (await settled())?.state, { timeout: 600_000, intervals: [2_000] })
			.toBe("settled");
		const batch = await settled();
		if (!batch) throw new Error("Expected a parallel batch");
		expect(batch.order).toEqual(["A", "B"]);
		expect(batch.members.map((member) => member.isolated?.files)).toEqual([1, 1]);
		expect(batch.members.every((member) => !member.outOfBounds)).toBe(true);
		expect(readFileSync(join(workspace.worktreePath, FILE_A), "utf8")).toBe("alpha\n");
		expect(readFileSync(join(workspace.worktreePath, FILE_B), "utf8")).toBe("beta\n");

		await card.getByTestId("breakdown-open").click();
		const pane = page.getByTestId("integration-pane");
		await expect(pane).toHaveAttribute("data-state", "settled", { timeout: 30_000 });
		await expect(pane.getByTestId("integration-row")).toHaveCount(2);
		await shot(page.getByTestId("resource-tab"), "parallel-writes", "live-integration");
		await pane.getByTestId("integration-apply-all").click();
		await expect(pane).toHaveAttribute("data-state", "applied", { timeout: 120_000 });
		expect(readFileSync(join(workspace.worktreePath, FILE_A), "utf8")).toBe("ALPHA\n");
		expect(readFileSync(join(workspace.worktreePath, FILE_B), "utf8")).toBe("BETA\n");
		await expect(
			pane.locator('[data-testid="integration-checks"] [data-testid="batch-check"]'),
		).toHaveAttribute("data-state", "passed", { timeout: 120_000 });
		await shot(page.getByTestId("resource-tab"), "parallel-writes", "live-applied");

		await page.locator('[data-testid="editor-tab"][data-kind="chat"]').first().click();
		const result = page.locator('[data-testid="batch-result"][data-kind="parallel"]');
		await expect(result).toBeVisible({ timeout: 120_000 });
		await expect(result).toContainText("Applied 2 parts in order (A, B)");
		await waitForAgentSettled(page, 300_000);
		await expect(page.getByTestId("chat-scroll")).toContainText(/integrated/i, { timeout: 60_000 });
	} finally {
		wire.close();
	}
});
