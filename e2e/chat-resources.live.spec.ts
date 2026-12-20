import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openChatMenu, openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";
import { resolveBunExecutable } from "./fixtures/executables";
import { E2E_DATA_DIR } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";

const commandRows = '[data-testid="resource-command"]';
const childRows = '[data-testid="resource-subagent"]';

function observeParentStarts(page: Page) {
	const starts = new Map<string, number>();
	page.on("websocket", (socket) => {
		socket.on("framereceived", ({ payload }) => {
			const frame = JSON.parse(payload.toString()) as {
				channel?: string;
				data?: { sessionId?: string; event?: { type?: string } };
			};
			const id = frame.data?.sessionId;
			if (frame.channel === "pi.event" && id && frame.data?.event?.type === "agent_start") {
				starts.set(id, (starts.get(id) ?? 0) + 1);
			}
		});
	});
	return (sessionId: string) => starts.get(sessionId) ?? 0;
}

async function currentParentId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached parent chat");
	return sessionId;
}

async function send(page: Page, prompt: string) {
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

async function openResources(page: Page) {
	const pane = page.getByTestId("resources-pane");
	if (!(await pane.isVisible())) {
		await openChatMenu(page);
		await page.getByTestId("resources-trigger").click();
	}
	await expect(pane).toBeVisible();
	return pane;
}

/** A section without live work starts collapsed to its header; open it to read its history. */
async function openSection(pane: Locator, section: "subagent" | "command") {
	const toggle = pane.locator(
		`[data-testid="resources-section-toggle"][data-section="${section}"]`,
	);
	if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

async function stopRow(row: Locator) {
	await row.hover();
	await row.getByTestId("resource-stop").click();
}

test("command logs and Stop stay scoped through parent Stop, tab closure, reload and another chat", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(300_000);
	const starts = observeParentStarts(page);
	await openWorkspaceChat(page);
	const command =
		"i=0; while [ $i -lt 2100 ]; do printf 'line-%s\\n' \"$i\"; i=$((i+1)); done; printf '<script>RESOURCE_SAFE</script>\\nWATCH_READY\\n'; sleep 180";
	await send(
		page,
		`This is an execution-lifecycle probe, not a coding task. Call background_command exactly once with action start, name resource-watch, timeout 240 and command ${JSON.stringify(command)}. After that tool acknowledges start, call the ordinary bash tool with command "sleep 180". Do not launch other commands or subagents.`,
	);
	const trigger = page.getByTestId("chat-header-more");
	await expect(trigger).toHaveAttribute("data-resources-active", "1", { timeout: 180_000 });
	await expect(
		page.locator('[data-testid="stream-indicator"][data-phase="running-tool"]'),
	).toContainText("Running bash…", { timeout: 120_000 });
	const parentId = await currentParentId(page);
	await expect(page.getByTestId("island-bubble-commands")).toBeVisible();
	const pane = await openResources(page);
	await expect(page.getByTestId("island-bubble-commands")).toBeVisible();
	const row = pane.locator(commandRows).filter({ hasText: "resource-watch" });
	await expect(row).toHaveAttribute("data-status", "running");
	const commandId = await row.getAttribute("data-resource-id");
	expect(commandId).toBeTruthy();
	await row.getByRole("treeitem").click();
	await expect(row).toHaveAttribute("data-selected", "true");
	const detail = page.getByTestId("resource-tab");
	const output = detail.getByTestId("command-log-output");
	await expect(output).toContainText("WATCH_READY");
	await expect(output).toContainText("<script>RESOURCE_SAFE</script>");
	await expect(output.locator("script")).toHaveCount(0);
	await expect(detail).toContainText(/truncat|bounded tail/i);
	await shot(detail, "chat-resources", "running-command-logs");
	await page.keyboard.press("Escape");
	await expect(detail).toHaveCount(0);
	await expect(page.getByTestId("island-bubble-commands")).toBeVisible();

	await page.getByTestId("chat-abort").click();
	await expect(page.getByTestId("chat-scroll")).toHaveAttribute("data-streaming", "false", {
		timeout: 30_000,
	});
	await expect(trigger).toHaveAttribute("data-resources-active", "1");
	const parentTab = page.locator(`[data-testid="editor-tab"][data-session-id="${parentId}"]`);
	await parentTab.getByTestId("editor-tab-close").click();
	await expect(parentTab).toHaveCount(0);
	await page.getByTestId("chat-history").first().click();
	await page.locator(`[data-testid="closed-chat-item"][data-session-id="${parentId}"]`).click();
	await expect(trigger).toHaveAttribute("data-resources-active", "1");
	await page.reload();
	await expect(trigger).toHaveAttribute("data-resources-active", "1");

	await page.getByTestId("new-chat").first().click();
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(2);
	await expect(parentTab).toHaveAttribute("data-active", "false");
	await expect(trigger).toHaveAttribute("data-resources-active", "0");
	const newChatResources = await openResources(page);
	await expect(newChatResources.getByTestId("resources-empty")).toBeVisible();
	await expect(page.locator(commandRows)).toHaveCount(0);
	await parentTab.locator("button").first().click();
	await expect(trigger).toHaveAttribute("data-resources-active", "1");
	const turnsBeforeStop = starts(parentId);
	expect(turnsBeforeStop).toBeGreaterThan(0);
	await openResources(page);
	await expect(row).toHaveAttribute("data-resource-id", commandId ?? "");
	await stopRow(row);
	await expect(trigger).toHaveAttribute("data-resources-active", "0");
	await openSection(pane, "command");
	await expect(row).toHaveAttribute("data-status", "stopped");
	await expect(row).toHaveAttribute("data-state", "stopped");
	await expect(row.getByTestId("resource-stop")).toHaveCount(0);
	await shot(pane, "chat-resources", "stopped-command");
	await expect(page.getByTestId("background-command-completion")).toHaveAttribute(
		"data-status",
		"stopped",
	);
	await expect(page.getByTestId("chat-scroll")).toHaveAttribute("data-streaming", "false");
	expect(starts(parentId)).toBe(turnsBeforeStop);
});

test("natural command completion refreshes Resources and survives transcript hydration", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(240_000);
	await openWorkspaceChat(page);
	await send(
		page,
		'Call background_command once with action start, name resource-finish, timeout 60, and command "sleep 25; printf RESOURCE_DONE". Then reply with the single word started. Do not call output or list, and do not wait for completion.',
	);
	const trigger = page.getByTestId("chat-header-more");
	await expect(trigger).toHaveAttribute("data-resources-active", "1", { timeout: 180_000 });
	const bubble = page.getByTestId("island-bubble-commands");
	await expect(bubble).toHaveAccessibleName("1 command running");
	await bubble.click();
	const card = page.getByTestId("resources-card");
	await expect(card.locator(commandRows)).toHaveAttribute("data-status", "running");
	await page.keyboard.press("Escape");
	const pane = await openResources(page);
	await expect(pane.locator(commandRows)).toHaveAttribute("data-status", "running");
	await expect(trigger).toHaveAttribute("data-resources-active", "0", { timeout: 60_000 });
	await expect(bubble).toHaveCount(0);
	const result = page.getByTestId("background-command-completion");
	await expect(result).toHaveAttribute("data-status", "completed", { timeout: 60_000 });
	await expect(result).toHaveAttribute("data-expanded", "false");
	await expect(result.getByTestId("background-result-teaser")).toContainText("RESOURCE_DONE");
	await waitForAgentSettled(page, 120_000);
	await expect(page.getByTestId("turn-divider")).toHaveCount(2);
	await result.getByTestId("background-result-toggle").click();
	await expect(result.getByTestId("background-result-body")).toContainText("RESOURCE_DONE");
	await result.getByTestId("background-result-open").click();
	const resourceTab = page.getByTestId("resource-tab");
	await expect(resourceTab).toHaveAttribute("data-resource", "command");
	await expect(resourceTab).toContainText("resource-finish");
	await expect(resourceTab.getByTestId("command-log-output")).toContainText("RESOURCE_DONE");
	await expect(resourceTab).toHaveAttribute("data-preview", "true");
	await expect
		.poll(() =>
			page.evaluate(() => !!document.activeElement?.closest('[data-testid="resource-tab"]')),
		)
		.toBe(true);
	await page.keyboard.press("Escape");
	await expect(resourceTab).toHaveCount(0);
	await page.reload();
	await expect(page.getByTestId("background-command-completion")).toHaveAttribute(
		"data-status",
		"completed",
	);
	await expect(trigger).toHaveAttribute("data-resources-active", "0");
});

test("individual subagent Stop and confirmed Stop all retain transcripts without waking the parent", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(360_000);
	const starts = observeParentStarts(page);
	await openWorkspaceChat(page);
	await send(
		page,
		'Call Agent TWICE in one reply with subagent_type "worker" and run_in_background true. First task: "RESOURCE_CHILD_A: Monitor README.md for new lines with the foreground bash command tail -n 0 -f README.md, without a timeout. Keep monitoring until the user stops you through the Resources UI; do not stop yourself or modify files." Second task: "RESOURCE_CHILD_B: Monitor README.md for new lines with the foreground bash command tail -n 0 -f README.md, without a timeout. Keep monitoring until the user stops you through the Resources UI; do not stop yourself or modify files." These are explicitly authorized long-lived file watchers for a user-driven cancellation test. After both starts are acknowledged, reply with exactly READY. Do not wait or call get_subagent_result.',
	);
	const trigger = page.getByTestId("chat-header-more");
	await expect(trigger).toHaveAttribute("data-resources-active", "2", { timeout: 180_000 });
	await waitForAgentSettled(page, 120_000);
	const parentId = await currentParentId(page);
	const turnsBeforeStop = starts(parentId);
	expect(turnsBeforeStop).toBeGreaterThan(0);
	const pane = await openResources(page);
	const first = pane.locator(childRows).filter({ hasText: "RESOURCE_CHILD_A" });
	await first.getByRole("treeitem").click();
	const tab = page.getByTestId("resource-tab");
	const transcript = tab.getByTestId("subagent-transcript");
	await expect(transcript).toContainText("RESOURCE_CHILD_A", { timeout: 30_000 });
	await shot(tab, "chat-resources", "active-subagent-transcript");
	await page.keyboard.press("Escape");
	await expect(tab).toHaveCount(0);
	await first.hover();
	await expect(first.getByTestId("resource-stop")).toBeEnabled();
	await first.getByTestId("resource-stop").click();
	await expect(trigger).toHaveAttribute("data-resources-active", "1");
	await page.getByTestId("resources-stop-all").click();
	const confirm = page.getByTestId("resources-stop-all-confirm");
	await expect(confirm).toContainText("1");
	await page.keyboard.press("Escape");
	await expect(confirm).not.toBeVisible();
	await expect(trigger).toHaveAttribute("data-resources-active", "1");
	await openResources(page);
	await page.getByTestId("resources-stop-all").click();
	await confirm.click();
	await expect(trigger).toHaveAttribute("data-resources-active", "0");
	await expect(confirm).not.toBeVisible();
	await openResources(page);
	await openSection(pane, "subagent");
	await expect(pane.locator(`${childRows}[data-status="aborted"]`)).toHaveCount(2);
	await expect(pane.locator(childRows).getByTestId("resource-stop")).toHaveCount(0);
	await shot(pane, "chat-resources", "stopped-subagents");
	await expect(page.getByTestId("subagent-completion")).toHaveCount(2);
	await expect(page.getByTestId("chat-scroll")).toHaveAttribute("data-streaming", "false");
	expect(starts(parentId)).toBe(turnsBeforeStop);

	await send(
		page,
		'Call Agent once with subagent_type "echo", task "Reply with exactly RESOURCE_REUSE_OK", and run_in_background false. Then reply done.',
	);
	await openResources(page);
	await waitForAgentSettled(page, 120_000);
	// The echo run starting and finishing changed the Subagents default, which retired the manual open.
	await openSection(pane, "subagent");
	const reused = pane.locator(childRows).filter({ hasText: "RESOURCE_REUSE_OK" });
	await expect(reused).toHaveAttribute("data-status", "completed", { timeout: 180_000 });
	await reused.getByRole("treeitem").click();
	await expect(tab.getByTestId("subagent-transcript")).toContainText("RESOURCE_REUSE_OK");
});

test("a command serving a local port shows its chip, opens it from the row and the tab, and dims it once the socket closes", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(300_000);
	const server = fileURLToPath(new URL("./fixtures/port-server.ts", import.meta.url));
	const closeMarker = join(E2E_DATA_DIR, "port-server.close");
	rmSync(closeMarker, { force: true });
	await openWorkspaceChat(page);
	await send(
		page,
		`Call background_command once with action start, name port-serve, timeout 180, and command ${JSON.stringify(`${resolveBunExecutable()} ${server} ${closeMarker}`)}. Then reply with the single word started. Do not call output or list, and do not wait for completion.`,
	);
	const trigger = page.getByTestId("chat-header-more");
	await expect(trigger).toHaveAttribute("data-resources-active", "1", { timeout: 180_000 });
	const pane = await openResources(page);
	const row = pane.locator(commandRows).filter({ hasText: "port-serve" });
	const chip = row.getByTestId("resource-port");
	await expect(chip).toHaveAttribute("data-listening", "true", { timeout: 30_000 });
	const port = await chip.getAttribute("data-port");
	const url = `http://localhost:${port}/`;
	await expect(chip).toHaveAttribute("href", url);
	await expect(row.getByRole("treeitem").getByTestId("resource-port")).toHaveCount(0);
	await shot(pane, "chat-resources", "port-chip");
	const popup = page.context().waitForEvent("page");
	await chip.click();
	const opened = await popup;
	await expect(opened.locator("body")).toContainText("PORT_OK");
	expect(opened.url()).toBe(url);
	await opened.close();

	await row.getByRole("treeitem").click();
	const tab = page.getByTestId("resource-tab");
	await expect(tab.getByTestId("resource-detail-open-port")).toHaveText(`Open :${port}`);
	await expect(tab.getByTestId("command-log-output").getByRole("link")).toHaveAttribute(
		"href",
		url,
	);
	writeFileSync(closeMarker, "");
	await expect(tab.getByTestId("command-log-output")).toContainText("PORT_CLOSED", {
		timeout: 30_000,
	});
	await expect(chip).toHaveAttribute("data-listening", "false", { timeout: 10_000 });
	await expect(chip).not.toHaveAttribute("href");
	await expect(tab.getByTestId("resource-detail-open-port")).toHaveCount(0);
	await stopRow(row);
	await expect(pane.getByTestId("resource-port")).toHaveCount(0);
});
