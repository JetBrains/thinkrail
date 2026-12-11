import { realpathSync, rmSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	type PiEvent,
	type SessionResources,
	WS_CHANNELS,
	type WsClientMessage,
	type WsParams,
	type WsPush,
} from "@thinkrail/contracts";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	openWorkspaceChat,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { interceptAppWire, toolCallReplay } from "./fixtures/streamReplay";

const BASE_TS = 1_700_970_000_000;

test("an idle message box is an island until the field is used", async ({ page }) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const model = page.getByTestId("model-selector");

	await input.focus();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(model).toBeHidden();
	await expect(input).toBeFocused();

	await page.keyboard.type("S");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(model).toBeVisible();
	await expect(input).toHaveValue("S");
	await page.keyboard.press("Backspace");
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	await page.keyboard.press("Tab");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(input).toBeFocused();

	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	await page.getByTestId("chat-composer-shell").click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(input).toBeFocused();
});

test("an unfocused draft collapses into the island and keeps its text", async ({ page }) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const draft = "Also add the same example to the README usage block";

	await input.fill(draft);
	await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(9, 9));
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(input).toHaveValue(draft);
	await expect(page.getByTestId("chat-send-pill")).toHaveAttribute("data-armed", "true");
	expect(await input.evaluate((element) => element.scrollLeft)).toBe(0);

	await page.getByTestId("chat-composer-shell").click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	expect(await input.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(9);
});

test("turning the setting off keeps the full message box", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	const toggle = page.getByTestId("composer-collapse-toggle");
	await expect(toggle).toBeChecked();
	await toggle.click();
	await expect(toggle).not.toBeChecked();

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	await expect(page.getByTestId("composer-collapse-toggle")).not.toBeChecked();
	await closeSettings(page);

	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	await page.getByTestId("chat-input").focus();
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(page.getByTestId("model-selector")).toBeVisible();
});

test("a working turn rides the island and leaves a short outcome", async ({ page }) => {
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const title = "island live";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [
			{ role: "user", text: "Run the args test", timestamp: BASE_TS },
			{ role: "assistant", text: "On it.", timestamp: BASE_TS + 1_000 },
		],
	});
	try {
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, title);
		const composer = page.getByTestId("chat-composer");
		await expect(composer).toHaveAttribute("data-collapsed", "true");

		for (const frame of toolCallReplay(
			seeded.id,
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
			BASE_TS + 10_000,
		))
			wire().send(frame);
		const status = page.getByTestId("composer-island-status");
		await expect(status).toHaveAttribute("data-kind", "live");
		await expect(page.getByTestId("stream-indicator")).toHaveAttribute(
			"data-phase",
			"running-tool",
		);
		await expect(status).toContainText("Running bash…");
		await expect(page.getByTestId("chat-abort")).toBeVisible();
		await expect(page.getByTestId("chat-status-slot")).toHaveCount(0);

		await page.getByTestId("chat-composer-shell").click();
		await expect(composer).toHaveAttribute("data-collapsed", "false");
		await expect(page.getByTestId("stream-indicator")).toContainText("Running bash…");
		await page.getByTestId("chat-input").press("Escape");

		const push = (event: PiEvent) =>
			wire().send(
				JSON.stringify({
					channel: WS_CHANNELS.piEvent,
					data: { sessionId: seeded.id, event },
				} satisfies WsPush),
			);
		push({ type: "agent_end", messages: [], willRetry: false });
		push({ type: "agent_settled", terminal: null });
		await expect(status).toHaveAttribute("data-kind", "outcome");
		await expect(status).toHaveCount(0, { timeout: 6_000 });
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

async function mockBackgroundWork(page: Page): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const createdAt = new Date(Date.now() - 60_000).toISOString();
				const result: SessionResources = {
					...scope,
					commands: [
						{
							id: "cmd-dev",
							sessionId: scope.sessionId,
							name: "dev",
							command: "bun run dev",
							status: "running",
							startedAt: Date.now() - 60_000,
						},
					],
					subagents: ["scout", "worker"].map((roleName) => ({
						childSessionId: `child-${roleName}`,
						parentSessionId: scope.sessionId,
						roleName,
						task: `${roleName} the composer`,
						status: "running" as const,
						createdAt,
					})),
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
	});
}

async function box(locator: Locator) {
	const value = await locator.boundingBox();
	if (!value) throw new Error("element has no layout box");
	return value;
}

async function openBackgroundChat(page: Page, title: string) {
	await mockBackgroundWork(page);
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [
			{ role: "user", text: "Delegate it.", timestamp: Date.now() - 2_000 },
			{ role: "assistant", text: "Delegated.", timestamp: Date.now() - 1_000 },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	return seeded;
}

test("background work rides the island as bubbles that open one card on their column without opening the field", async ({
	page,
}) => {
	const seeded = await openBackgroundChat(page, "island bubbles");
	try {
		const composer = page.getByTestId("chat-composer");
		const subagents = page.getByTestId("island-bubble-subagents");
		await expect(composer).toHaveAttribute("data-collapsed", "true");
		await expect(subagents).toHaveAccessibleName("2 subagents running");
		await expect(page.getByTestId("island-bubble-commands")).toHaveAccessibleName(
			"1 command running",
		);
		await expect(page.getByTestId("island-bubbles")).toHaveAttribute("data-placement", "island");

		await subagents.click();
		const card = page.getByTestId("resources-card");
		const column = (kind: string) =>
			card.locator(`[data-testid="resources-card-column"][data-kind="${kind}"]`);
		await expect(card).toHaveAttribute("data-placement", "floating");
		await expect(column("subagent")).toHaveAttribute("data-highlighted", "true");
		await expect(column("command")).toHaveAttribute("data-highlighted", "false");
		await expect(column("subagent").getByTestId("resource-subagent")).toHaveCount(2);
		await expect(column("command").getByTestId("resource-command")).toHaveCount(1);
		await expect(composer).toHaveAttribute("data-collapsed", "true");
		await page.getByTestId("island-bubble-commands").click();
		await expect(column("command")).toHaveAttribute("data-highlighted", "true");
		await page.keyboard.press("Escape");
		await expect(card).toBeHidden();

		await page.getByTestId("turn-divider-running").click();
		await expect(column("subagent")).toHaveAttribute("data-highlighted", "true");
		await page.getByTestId("chat-scroll").filter({ visible: true }).click();
		await expect(card).toBeHidden();

		await page.getByTestId("chat-composer-shell").click();
		await expect(composer).toHaveAttribute("data-collapsed", "false");
		await expect(page.getByTestId("island-bubbles")).toHaveAttribute("data-placement", "footer");
		await page.getByTestId("chat-input").press("Escape");

		await page.setViewportSize({ width: 700, height: 720 });
		await expect(page.getByTestId("island-bubble-stack")).toHaveAccessibleName(
			"3 in the background",
		);
		await expect(subagents).toBeHidden();
		await page.getByTestId("island-bubble-stack").click();
		await expect(card).toBeVisible();
		await expect(column("subagent")).toHaveAttribute("data-highlighted", "true");
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a card row previews on click and keeps on double-click, and Open all hands the card to the Resources tool", async ({
	page,
}) => {
	const title = "card rows";
	const seeded = await openBackgroundChat(page, title);
	try {
		const subagents = page.getByTestId("island-bubble-subagents");
		const card = page.getByTestId("resources-card");
		const pane = page.getByTestId("resources-pane");
		const row = (id: string) =>
			card.locator(`[data-resource-id="${id}"]`).getByTestId("resource-inspect");
		const chatTab = page
			.locator('[data-testid="editor-tab"][data-kind="chat"]')
			.filter({ hasText: title });
		const resourceTab = (name: string) =>
			page.locator('[data-testid="editor-tab"][data-kind="resource"]').filter({ hasText: name });

		await subagents.click();
		await row("child-scout").click();
		await expect(resourceTab("scout")).toHaveAttribute("data-preview", "true");
		await expect(page.getByTestId("resource-tab")).toHaveAttribute("data-resource", "subagent");

		await chatTab.click();
		await subagents.click();
		await row("child-worker").dblclick();
		await expect(resourceTab("worker")).not.toHaveAttribute("data-preview", "true");

		await chatTab.click();
		await subagents.click();
		await card.getByTestId("resources-card-open-all").click();
		await expect(pane.getByTestId("resource-subagent")).toHaveCount(2);
		await expect(pane.getByTestId("resource-command")).toHaveCount(1);
		await expect(card).toHaveCount(0);
		await expect(subagents).toBeVisible();
		await subagents.click();
		await expect(card).toHaveCount(0);
		await expect(pane).toBeVisible();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("Pin docks the card between the transcript and the message box for every chat until unpinned, across a reload", async ({
	page,
}) => {
	const title = "card pin";
	const seeded = await openBackgroundChat(page, title);
	try {
		const card = page.getByTestId("resources-card");
		const pin = page.getByTestId("resources-card-pin");
		const transcript = page.getByTestId("chat-scroll").filter({ visible: true });
		await page.getByTestId("island-bubble-commands").click();
		await expect(page.getByTestId("resources-card-close")).toBeVisible();
		await pin.click();
		await expect(card).toHaveAttribute("data-placement", "docked");
		await expect(card).toHaveAttribute("data-pinned", "true");
		await expect(pin).toBeFocused();
		await expect(page.getByTestId("resources-card-close")).toHaveCount(0);
		await transcript.click();
		await expect(card).toBeVisible();
		const docked = await box(card);
		const scroll = await box(transcript);
		expect(scroll.y + scroll.height).toBeLessThanOrEqual(docked.y + 1);
		expect(docked.y + docked.height).toBeLessThanOrEqual(
			(await box(page.getByTestId("chat-composer-shell"))).y,
		);

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openPersistedChat(page, title);
		await expect(card).toHaveAttribute("data-placement", "docked");

		await pin.click();
		await expect(card).toHaveAttribute("data-placement", "floating");
		await expect(card).toHaveAttribute("data-pinned", "false");
		await transcript.click();
		await expect(card).toBeHidden();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});
