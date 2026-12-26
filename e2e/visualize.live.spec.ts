import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
	closeSettings,
	openSettingsSection,
	openWorkspaceChat,
	waitForAgentSettled,
} from "./fixtures/app";

async function openChatAndSend(page: Page, prompt: string): Promise<void> {
	await openWorkspaceChat(page);
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

async function setVisualizeEnabled(page: Page, enabled: boolean): Promise<void> {
	await openSettingsSection(page, "extensions");
	const toggle = page.getByTestId("extension-toggle-visualize");
	if ((await toggle.getAttribute("data-active")) !== String(enabled)) await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", String(enabled));
	await closeSettings(page);
}

async function awaitExpandedCard(page: Page, tool: string): Promise<Locator> {
	const card = page.locator(`[data-testid="tool-card"][data-tool="${tool}"]`).first();
	await expect(card).toBeVisible({ timeout: 90_000 });
	await expect(card).toHaveAttribute("data-expanded", "true", { timeout: 90_000 });
	return card;
}

test("a disabled visualize extension is not offered to the agent", { tag: "@agent" }, async ({
	page,
}) => {
	test.setTimeout(150_000);
	await openWorkspaceChat(page);
	await setVisualizeEnabled(page, false);
	try {
		await page
			.getByTestId("chat-input")
			.fill(
				"If you have a tool named visualize, call it with type='diagram' and mermaid `flowchart TD; A --> B`. If you do not have it, reply with exactly NO_VISUALIZE_TOOL and call no tools.",
			);
		await page.getByTestId("chat-send").click();
		await waitForAgentSettled(page);
		await expect(page.locator('[data-testid="tool-card"][data-tool="visualize"]')).toHaveCount(0);
		await expect(
			page.locator('[data-testid="chat-message"][data-role="assistant"]').last(),
		).toContainText("NO_VISUALIZE_TOOL");
	} finally {
		if (!page.isClosed()) await setVisualizeEnabled(page, true);
	}
});

test("visualize (diagram) renders mermaid as an SVG", { tag: "@agent" }, async ({ page }) => {
	test.setTimeout(150_000);
	await openChatAndSend(
		page,
		"Use the visualize tool with type='diagram' and this exact mermaid source: `flowchart TD; User --> Server --> Database`. Use only that tool.",
	);
	const card = await awaitExpandedCard(page, "visualize");
	await expect(card.getByTestId("tool-visualize")).toBeVisible();
	await expect(card.getByTestId("tool-visualize-diagram")).toBeVisible();
	await expect(card.getByTestId("mermaid-svg").locator("svg").first()).toBeVisible({
		timeout: 30_000,
	});
});

test("visualize (comparison) renders option cards with a recommended pick", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(150_000);
	await openChatAndSend(
		page,
		"Use the visualize tool with type='comparison' to compare REST and GraphQL — give each two pros and one con, and mark exactly one option as recommended. Use only that tool.",
	);
	const card = await awaitExpandedCard(page, "visualize");
	const body = card.getByTestId("tool-visualize-comparison");
	await expect(body).toBeVisible();
	await expect(body).toContainText("REST");
	await expect(body).toContainText("GraphQL");
	await expect(body.locator('[data-recommended="true"]').first()).toBeVisible();
});

test("a proposed UI change is shown as a rendered before/after mockup file", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(240_000);
	await openChatAndSend(
		page,
		"I want to change the empty state of a todo list from a plain 'No items' line to a friendly illustration-free card with a heading and a short hint. Show me what you propose — before and after. Do not edit any project files.",
	);
	await waitForAgentSettled(page, 210_000);
	const card = page
		.locator('[data-testid="tool-card"][data-tool="visualize"]')
		.filter({ has: page.getByTestId("tool-visualize-file") })
		.last();
	await expect(card).toBeVisible();
	await expect(card).toHaveAttribute("data-status", "done");
	const links = card.getByTestId("tool-visualize-file-link");
	await expect(links.first()).toContainText(".thinkrail/context/mockups/");
	await expect(card.getByTestId("resource-preview-diff")).toBeVisible();
	await expect(card.getByTestId("resource-preview-diff").locator("iframe")).toHaveCount(2);
});
