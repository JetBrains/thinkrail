import { realpathSync, rmSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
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

test("background work rides the island as bubbles that open cards without opening the field", async ({
	page,
}) => {
	await mockBackgroundWork(page);
	await openFixtureProject(page);
	const title = "island bubbles";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [{ role: "user", text: "Delegate it.", timestamp: Date.now() }],
	});
	try {
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, title);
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
		await expect(card).toHaveAttribute("data-kind", "subagent");
		await expect(card.getByTestId("resource-subagent")).toHaveCount(2);
		await expect(composer).toHaveAttribute("data-collapsed", "true");
		await page.keyboard.press("Escape");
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
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a card's Inspect previews its resource in a tab and Open Resources reveals the tool beside the bubbles", async ({
	page,
}) => {
	await mockBackgroundWork(page);
	await openFixtureProject(page);
	const title = "card inspect";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [{ role: "user", text: "Delegate it.", timestamp: Date.now() }],
	});
	try {
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, title);
		const subagents = page.getByTestId("island-bubble-subagents");
		const card = page.getByTestId("resources-card");
		const pane = page.getByTestId("resources-pane");
		await subagents.click();
		await card.getByTestId("resources-card-open").click();
		await expect(pane.getByTestId("resource-subagent")).toHaveCount(2);
		await expect(pane.getByTestId("resource-command")).toHaveCount(1);
		await expect(subagents).toBeVisible();

		await subagents.click();
		await card.locator('[data-resource-id="child-scout"]').getByTestId("resource-inspect").click();
		const strip = page.locator('[data-testid="editor-tab"][data-kind="resource"]');
		await expect(strip).toHaveAttribute("data-preview", "true");
		await expect(strip).toContainText("scout");
		await expect(page.getByTestId("resource-tab")).toHaveAttribute("data-resource", "subagent");
		await expect(pane.locator('[data-resource-id="child-scout"]')).toHaveAttribute(
			"data-selected",
			"true",
		);
		await expect(pane.getByTestId("resources-scope")).toHaveText(`· ${title}`);
	} finally {
		rmSync(seeded.path, { force: true });
	}
});
