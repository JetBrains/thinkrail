import { realpathSync, rmSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { SessionResources, WsClientMessage, WsParams } from "@thinkrail/contracts";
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

async function newestFirst(page: Page): Promise<void> {
	await page.addInitScript(() => {
		localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
	});
}

async function box(locator: Locator) {
	const value = await locator.boundingBox();
	if (!value) throw new Error("element has no layout box");
	return value;
}

async function serveRunningCommand(page: Page): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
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
					subagents: [],
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
	});
}

async function openChatWithRunningCommand(page: Page, title: string): Promise<() => void> {
	await serveRunningCommand(page);
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [{ role: "user", text: "Start the dev server.", timestamp: Date.now() }],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	return () => rmSync(seeded.path, { force: true });
}

test("newest first puts the island in the chat header and opens the message box under it", async ({
	page,
}) => {
	await newestFirst(page);
	await openWorkspaceChat(page);
	const toolbar = page.getByTestId("chat-toolbar");
	const composer = toolbar.getByTestId("chat-composer");
	const shell = page.getByTestId("chat-composer-shell");
	await expect(composer).toHaveCount(1);
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	const headerRow = await box(page.getByTestId("chat-header-more"));
	const island = await box(shell);
	expect(island.height).toBeLessThanOrEqual(28);
	expect(
		Math.abs(island.y + island.height / 2 - (headerRow.y + headerRow.height / 2)),
	).toBeLessThanOrEqual(2);
	expect(island.x + island.width).toBeLessThanOrEqual(headerRow.x);

	const input = page.getByTestId("chat-input");
	const element = await input.elementHandle();
	await input.focus();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await page.keyboard.press("Escape");
	await shell.click();
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.type("/");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	expect(await input.evaluate((node, initial) => node === initial, element)).toBe(true);
	const open = await box(shell);
	expect(open.y).toBeGreaterThanOrEqual(headerRow.y + headerRow.height);
	const transcript = await box(page.getByTestId("chat-scroll").filter({ visible: true }));
	expect(transcript.y).toBeGreaterThanOrEqual(open.y + open.height);

	const menu = page.locator('[data-testid="slash-command"]').first();
	await expect(menu).toBeVisible();
	expect((await box(menu)).y).toBeGreaterThan(open.y + open.height - 1);
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "true");
});

test("newest first mirrors the chrome: the question dock sits under the header, above the transcript", async ({
	page,
}) => {
	await newestFirst(page);
	await openWorkspaceChat(page);
	const order = await page.evaluate(() => {
		const dock = document.querySelector('[data-testid="chat-dock"]');
		const transcript = [...document.querySelectorAll('[data-testid="chat-scroll"]')].find(
			(node) => (node as HTMLElement).offsetParent !== null,
		);
		const toolbar = document.querySelector('[data-testid="chat-toolbar"]');
		if (!dock || !transcript || !toolbar) return null;
		return {
			dockAfterHeader: Boolean(
				toolbar.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING,
			),
			dockBeforeTranscript: Boolean(
				dock.compareDocumentPosition(transcript) & Node.DOCUMENT_POSITION_FOLLOWING,
			),
		};
	});
	expect(order).toEqual({ dockAfterHeader: true, dockBeforeTranscript: true });
});

test("newest first bubbles ride the header island and open their cards downward", async ({
	page,
}) => {
	await newestFirst(page);
	const cleanup = await openChatWithRunningCommand(page, "newest bubbles");
	try {
		await expect(page.getByTestId("island-bubbles")).toHaveAttribute("data-placement", "header");
		const bubble = page.getByTestId("island-bubble-commands");
		const header = page.getByTestId("chat-toolbar");
		const transcript = page.getByTestId("chat-scroll").filter({ visible: true });
		await bubble.click();
		const card = page.getByTestId("resources-card");
		await expect(card).toHaveAttribute("data-placement", "floating");
		const floating = await box(card);
		expect(floating.y).toBeGreaterThan((await box(bubble)).y);
		expect(floating.y).toBeGreaterThanOrEqual((await box(header)).y + (await box(header)).height);
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "true");

		await page.getByTestId("resources-card-pin").click();
		await expect(card).toHaveAttribute("data-placement", "docked");
		const docked = await box(card);
		expect(docked.y).toBeGreaterThanOrEqual((await box(header)).y + (await box(header)).height);
		expect((await box(transcript)).y).toBeGreaterThanOrEqual(docked.y + docked.height - 1);
		await page.getByTestId("resources-card-pin").click();
		await expect(card).toHaveAttribute("data-placement", "floating");
	} finally {
		cleanup();
	}
});

test("newest first keeps the Resources card at the bottom when the Chat setting says so, live", async ({
	page,
}) => {
	await newestFirst(page);
	const cleanup = await openChatWithRunningCommand(page, "newest bottom card");
	try {
		const bubble = page.getByTestId("island-bubble-commands");
		const header = page.getByTestId("chat-toolbar");
		const transcript = page.getByTestId("chat-scroll").filter({ visible: true });
		const chat = page.getByTestId("chat-view").filter({ visible: true });
		const card = page.getByTestId("resources-card");
		const pin = page.getByTestId("resources-card-pin");

		await bubble.click();
		await pin.click();
		await expect(card).toHaveAttribute("data-placement", "docked");
		const underHeader = await box(card);
		expect(underHeader.y + underHeader.height).toBeLessThanOrEqual((await box(transcript)).y + 1);

		await openSettingsSection(page, "chat");
		const bottom = page.getByTestId("resources-card-edge-bottom");
		await expect(page.getByTestId("resources-card-edge-header")).toHaveAttribute(
			"data-active",
			"true",
		);
		await bottom.click();
		await expect(bottom).toHaveAttribute("data-active", "true");
		await closeSettings(page);

		await expect(card).toHaveAttribute("data-placement", "docked");
		const docked = await box(card);
		const below = await box(transcript);
		expect(below.y + below.height).toBeLessThanOrEqual(docked.y + 1);
		const pane = await box(chat);
		expect(docked.y + docked.height).toBeLessThanOrEqual(pane.y + pane.height + 1);

		await pin.click();
		await expect(card).toHaveAttribute("data-placement", "floating");
		await page.keyboard.press("Escape");
		await expect(card).toHaveCount(0);
		const headerRow = await box(header);
		expect((await box(bubble)).y).toBeLessThan(headerRow.y + headerRow.height);
		await bubble.click();
		await expect(card).toHaveAttribute("data-placement", "floating");
		const floating = await box(card);
		const reading = await box(transcript);
		expect(floating.y).toBeGreaterThan(reading.y + reading.height / 2);
		expect(floating.y + floating.height).toBeLessThanOrEqual(pane.y + pane.height + 1);
		await expect(page.getByTestId("island-bubbles")).toHaveAttribute("data-placement", "header");
	} finally {
		cleanup();
	}
});
