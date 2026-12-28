import { realpathSync, rmSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import type { SessionResources, WsClientMessage, WsParams } from "@thinkrail/contracts";
import {
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	revealWorkbenchTool,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const now = Date.now();
const messages = [
	{
		role: "user" as const,
		text: "Split the island polish across subagents, keep the dev server running and run the island e2e.",
		timestamp: now - 120_000,
	},
	{
		role: "assistant" as const,
		content: [
			{
				type: "toolCall" as const,
				id: "call-linear",
				name: "mcp__linear__list_issues",
				arguments: { team: "web" },
			},
		],
		stopReason: "toolUse" as const,
		timestamp: now - 115_000,
	},
	{
		role: "toolResult" as const,
		toolCallId: "call-linear",
		toolName: "mcp__linear__list_issues",
		content: [{ type: "text" as const, text: "4 issues" }],
		details: { server: "linear", tool: "list_issues" },
		isError: false,
		timestamp: now - 114_000,
	},
	{
		role: "assistant" as const,
		text: "I split the work: a scout maps the composer, a worker implements, the dev server keeps running, and the island e2e runs in the background.",
		timestamp: now - 110_000,
	},
];

async function seedResources(page: Page) {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const sessionId = scope.sessionId;
				const at = Date.now();
				const result: SessionResources = {
					...scope,
					commands: [
						{
							id: "cmd-dev",
							sessionId,
							name: "dev",
							command: "bun run dev",
							status: "running",
							startedAt: now - 134_000,
						},
						{
							id: "cmd-e2e",
							sessionId,
							name: "e2e",
							command: "bun run e2e composer-island",
							status: "running",
							startedAt: now - 51_000,
						},
						{
							id: "cmd-test",
							sessionId,
							name: "test",
							command: "bun test apps/cli",
							status: "completed",
							exitCode: 0,
							startedAt: at - 62_000,
							finishedAt: at - 1_500,
						},
						{
							id: "cmd-lint",
							sessionId,
							name: "lint",
							command: "bun run lint",
							status: "completed",
							exitCode: 1,
							startedAt: now - 280_000,
							finishedAt: now - 250_000,
						},
						{
							id: "cmd-watch",
							sessionId,
							name: "watch",
							command: "bun run watch",
							status: "stopped",
							exitCode: 130,
							startedAt: now - 600_000,
							finishedAt: now - 300_000,
						},
					],
					subagents: [
						{
							childSessionId: "c-worker",
							parentSessionId: sessionId,
							roleName: "worker",
							task: "Implement the live island in Composer",
							status: "running",
							createdAt: new Date(now - 190_000).toISOString(),
						},
						{
							childSessionId: "c-scout",
							parentSessionId: sessionId,
							roleName: "scout",
							task: "Find where the composer is rendered",
							status: "running",
							createdAt: new Date(now - 42_000).toISOString(),
						},
						{
							childSessionId: "c-review",
							parentSessionId: sessionId,
							roleName: "reviewer",
							task: "Review the island diff",
							status: "completed",
							createdAt: new Date(now - 400_000).toISOString(),
							finishedAt: now - 300_000,
							durationMs: 62_000,
						},
						{
							childSessionId: "c-docs",
							parentSessionId: sessionId,
							roleName: "writer",
							task: "Update the chat SPEC",
							status: "aborted",
							createdAt: new Date(now - 380_000).toISOString(),
							finishedAt: now - 330_000,
							durationMs: 50_000,
						},
					],
					mcpServers: [
						{ name: "figma", state: "needs-sign-in", transport: "http" },
						{ name: "linear", state: "connected", toolCount: 12, transport: "stdio" },
						{ name: "docs", state: "connected", toolCount: 3, transport: "stdio" },
					],
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			if ("method" in frame && frame.method === "backgroundCommand.output") {
				const params = frame.params as WsParams<"backgroundCommand.output">;
				const result = {
					available: true,
					command: {
						id: params.commandId,
						sessionId: params.sessionId,
						name: "dev",
						command: "bun run dev --host 127.0.0.1 --port 5173",
						status: "running",
						startedAt: now - 134_000,
					},
					output: {
						text: "$ vite\n\nvite v6.3.5 dev server running\n  ➜  Local:   http://localhost:5173/\n  ➜  press h + enter to show help\n11:42:07 [vite] hmr update /src/chat/Composer.tsx\n11:42:31 [vite] hmr update /src/chat/IslandBubbles.tsx\n",
						truncated: false,
					},
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			if ("method" in frame && frame.method === "subagent.getTranscript") {
				const result = {
					status: "running",
					messages: [
						{
							role: "user",
							content: [{ type: "text", text: "Implement the live island in Composer" }],
							timestamp: now - 180_000,
						},
						{
							role: "assistant",
							content: [
								{
									type: "text",
									text: "The composer already keeps one textarea; I will restyle the shell instead of mounting a separate pill, so focus recovery keeps working.",
								},
								{
									type: "toolCall",
									id: "t1",
									name: "edit",
									arguments: { path: "apps/web/src/chat/Composer.tsx", oldText: "a", newText: "b" },
								},
							],
							timestamp: now - 20_000,
							api: "anthropic-messages",
							provider: "anthropic",
							model: "claude-sonnet-4-5",
							usage: {
								input: 1,
								output: 1,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 2,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
							stopReason: "toolUse",
						},
					],
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
	});
}

async function openPreviewChat(page: Page, name: string) {
	await page.setViewportSize({ width: 1280, height: 860 });
	await seedResources(page);
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), { name, messages });
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, name);
	return seeded;
}

test("a Resources tool row previews its command's full text and output on hover, closes on leave and still opens its tab on click", async ({
	page,
}) => {
	const seeded = await openPreviewChat(page, "preview tool");
	try {
		await revealWorkbenchTool(page, "resources");
		const pane = page.locator('[data-tool-body="resources"]');
		const dev = pane.locator('[data-resource-id="cmd-dev"] [role="treeitem"]');
		const preview = page.getByTestId("resource-preview");
		await dev.hover();
		await expect(preview).toBeVisible();
		await expect(preview).toHaveAttribute("data-kind", "command");
		await expect(preview).toContainText("bun run dev");
		await expect(preview).toContainText("hmr update /src/chat/IslandBubbles.tsx");
		await expect(preview).toContainText("Running");
		await page.mouse.move(5, 5);
		await expect(preview).toHaveCount(0);

		await pane.getByTestId("resources-mcp-trigger").click();
		await page
			.locator('[data-testid="resources-mcp-popover-row"][data-name="linear"]')
			.getByTestId("resources-mcp-popover-open")
			.click();
		await expect(page.getByTestId("resource-tab")).toHaveAttribute("data-resource", "mcp");
		const linear = pane.locator('[data-testid="resources-mcp-chip"][data-name="linear"]');
		await expect(linear).toHaveAttribute("data-selected", "true");
		await linear.getByTestId("resources-mcp-chip-open").hover();
		await expect(preview).toHaveAttribute("data-kind", "mcp");
		await expect(preview).toContainText("1 call in this chat");
		await expect(preview).toContainText("list_issues");
		await page.mouse.move(5, 5);
		await expect(preview).toHaveCount(0);

		await dev.hover();
		await expect(preview).toBeVisible();
		await dev.click();
		await expect(preview).toHaveCount(0);
		await expect(page.getByTestId("resource-tab")).toHaveAttribute("data-resource", "command");
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("keyboard focus on a row opens its preview without moving focus", async ({ page }) => {
	const seeded = await openPreviewChat(page, "preview keyboard");
	try {
		await revealWorkbenchTool(page, "resources");
		const option = page.locator(
			'[data-tool-body="resources"] [data-resource-id="cmd-e2e"] [role="treeitem"]',
		);
		await expect(option).toBeVisible();
		await page.keyboard.press("Shift");
		await option.focus();
		const preview = page.getByTestId("resource-preview");
		await expect(preview).toBeVisible();
		await expect(preview).toContainText("bun run e2e composer-island");
		await expect(option).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(preview).toHaveCount(0);
		await expect(option).toBeFocused();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a card row previews a subagent's task, latest step and last message", async ({ page }) => {
	const seeded = await openPreviewChat(page, "preview card");
	try {
		await page.getByTestId("island-bubble-subagents").click();
		const card = page.getByTestId("resources-card");
		await expect(card).toHaveAttribute("data-placement", "floating");
		const row = card.locator('[data-resource-id="c-worker"] [data-testid="resource-inspect"]');
		await row.hover();
		const preview = page.getByTestId("resource-preview");
		await expect(preview).toHaveAttribute("data-kind", "subagent");
		await expect(preview).toContainText("Implement the live island in Composer");
		await expect(preview).toContainText("edit · apps/web/src/chat/Composer.tsx");
		await expect(preview).toContainText("focus recovery keeps working");
		const previewBox = await preview.boundingBox();
		const cardBox = await card.boundingBox();
		expect((previewBox?.y ?? 0) + (previewBox?.height ?? 0)).toBeLessThanOrEqual(
			(cardBox?.y ?? 0) + 1,
		);
		await page.mouse.move(5, 5);
		await expect(preview).toHaveCount(0);
		await expect(card).toBeVisible();
		await row.hover();
		await expect(preview).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(preview).toHaveCount(0);
		await expect(card).toHaveCount(0);
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("Escape over a card row leaves the next preview its hover delay", async ({ page }) => {
	const seeded = await openPreviewChat(page, "preview delay");
	try {
		await revealWorkbenchTool(page, "resources");
		await page.getByTestId("chat-scroll").filter({ visible: true }).click();
		await page.getByTestId("island-bubble-subagents").click();
		const card = page.getByTestId("resources-card");
		const preview = page.getByTestId("resource-preview");
		await card.locator('[data-resource-id="c-worker"] [data-testid="resource-inspect"]').hover();
		await expect(preview).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(card).toHaveCount(0);
		await page.waitForTimeout(600);
		await page
			.locator('[data-tool-body="resources"] [data-resource-id="cmd-e2e"] [role="treeitem"]')
			.hover();
		await expect(preview).toHaveAttribute("data-state", "delayed-open");
	} finally {
		rmSync(seeded.path, { force: true });
	}
});
