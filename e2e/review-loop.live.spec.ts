import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";

const PLANTED = `export function clamp(value: number, min: number, max: number): number {
	return Math.min(min, Math.max(max, value));
}
`;

function observeTools(page: Page) {
	const tools = new Map<string, { name: string; args: unknown }[]>();
	page.on("websocket", (socket) => {
		socket.on("framereceived", ({ payload }) => {
			const frame = JSON.parse(payload.toString()) as {
				channel?: string;
				data?: { sessionId?: string; event?: { type?: string; toolName?: string; args?: unknown } };
			};
			const id = frame.data?.sessionId;
			const event = frame.data?.event;
			if (frame.channel !== "pi.event" || !id || event?.type !== "tool_execution_start") return;
			tools.set(id, [...(tools.get(id) ?? []), { name: event.toolName ?? "", args: event.args }]);
		});
	});
	return (sessionId: string) => tools.get(sessionId) ?? [];
}

async function chatId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

test("@reviewer files its findings in Review; the woken chat triages them with resolve_comment and the strip tallies them", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(900_000);
	const tools = observeTools(page);
	const workspace = await openWorkspaceChat(page);
	const sessionId = await chatId(page);
	writeFileSync(join(workspace.worktreePath, "clamp.ts"), PLANTED);

	await page
		.getByTestId("chat-input")
		.fill(
			"@reviewer Review only the new uncommitted file clamp.ts at the repository root. Intended behaviour: clamp(value, min, max) returns value limited to the range [min, max]. It is three lines: read it, judge it, and report quickly; do not explore the rest of the repository or run any checks.",
		);
	await expect(page.getByTestId("chat-send")).toHaveAttribute("aria-label", "Start reviewer");
	await page.getByTestId("chat-input").press("Enter");

	const result = page.getByTestId("subagent-completion");
	await expect(result).toBeVisible({ timeout: 600_000 });
	const strip = result.getByTestId("review-loop-strip");
	await expect(strip).toHaveAttribute("data-round", "1");
	await expect(strip.getByTestId("review-loop-round")).toHaveText(/^Round 1 of \d+$/);
	await expect(strip.getByTestId("review-loop-tally")).toContainText("finding");

	await waitForAgentSettled(page, 300_000);
	writeFileSync(test.info().outputPath("tools.json"), JSON.stringify(tools(sessionId), null, 2));
	const resolutions = tools(sessionId).filter((tool) => tool.name === "resolve_comment");
	expect(resolutions.length).toBeGreaterThanOrEqual(1);

	await expect(strip.getByTestId("review-loop-tally")).toContainText(/fixed|dismissed|escalated/, {
		timeout: 30_000,
	});
	await strip.getByTestId("review-loop-open").click();
	const panel = page.getByTestId("review-panel");
	await expect(panel.getByTestId("review-loop-section")).toHaveCount(1);
	const triaged = panel.locator(
		'[data-testid="review-comment"][data-triage="fixed"], [data-testid="review-comment"][data-triage="dismissed"], [data-testid="review-comment"][data-triage="escalated"]',
	);
	await expect.poll(() => triaged.count()).toBeGreaterThanOrEqual(1);
	await strip.scrollIntoViewIfNeeded();
	await strip.screenshot({ path: test.info().outputPath("strip.png") });
	await panel.screenshot({ path: test.info().outputPath("review-panel.png") });
});
