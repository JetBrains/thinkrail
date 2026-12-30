import { realpathSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import type { WsClientMessage, WsParams, WsResult } from "@thinkrail/contracts";
import { enterDefaultWorkspace, openFixtureProject, openPersistedChat } from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const CHILD_ID = "e2e-resource-tab-child";
const TS = 1_700_000_000_000;

async function mockTranscript(page: Page) {
	const requests: WsParams<"subagent.getTranscript">[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "subagent.getTranscript") {
				requests.push(frame.params as WsParams<"subagent.getTranscript">);
				const result: WsResult<"subagent.getTranscript"> = {
					messages: [
						{ role: "user", content: [{ type: "text", text: "SCOUT_TASK" }], timestamp: TS },
					],
					status: "completed",
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
	return requests;
}

async function openAgentChat(page: Page) {
	await openFixtureProject(page);
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Resource tabs",
		messages: [
			{ role: "user", text: "Scout the retry paths.", timestamp: TS },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "agent-1",
						name: "Agent",
						arguments: { subagent_type: "scout", task: "Scout the retry paths" },
					},
				],
				stopReason: "toolUse",
				timestamp: TS + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "agent-1",
				toolName: "Agent",
				content: [{ type: "text", text: "Two retry paths have no ceiling." }],
				details: {
					childSessionId: CHILD_ID,
					roleName: "scout",
					task: "Scout the retry paths",
					status: "completed",
					usage: {
						input: 1_200,
						output: 300,
						cacheRead: 0,
						cacheWrite: 0,
						cost: 0.02,
						turns: 2,
						contextTokens: 0,
					},
					durationMs: 20_000,
				},
				isError: false,
				timestamp: TS + 2_000,
			},
			{ role: "assistant", text: "The scout is done.", timestamp: TS + 3_000 },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Resource tabs");
	await expect(page.getByTestId("chat-view")).toBeVisible();
}

async function openTranscript(page: Page) {
	const open = page.getByTestId("agent-open-transcript");
	if (!(await open.isVisible())) await page.getByRole("button", { name: /^Agent scout/ }).click();
	await open.click();
}

test("a subagent transcript opens as a preview tab that Esc closes back to its chat, and stays once kept", async ({
	page,
}) => {
	const requests = await mockTranscript(page);
	await openAgentChat(page);
	const chatTab = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	const resourceStripTab = page.locator('[data-testid="editor-tab"][data-kind="resource"]');
	const body = page.getByTestId("resource-tab");

	await openTranscript(page);
	await expect(resourceStripTab).toHaveAttribute("data-preview", "true");
	await expect(resourceStripTab).toHaveAttribute("data-active", "true");
	await expect(resourceStripTab).toContainText("scout");
	await expect(body).toHaveAttribute("data-resource", "subagent");
	await expect(body).toHaveAttribute("data-preview", "true");
	await expect(body.getByTestId("subagent-transcript")).toContainText("SCOUT_TASK");
	await expect(page.getByTestId("chat-view")).toHaveCount(0);
	expect(requests.at(-1)).toMatchObject({ childSessionId: CHILD_ID });
	await expect(body.locator("[data-focus-default]")).toBeFocused();

	await page.keyboard.press("Escape");
	await expect(resourceStripTab).toHaveCount(0);
	await expect(chatTab).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("chat-view")).toBeVisible();

	await openTranscript(page);
	await expect(resourceStripTab).toHaveAttribute("data-preview", "true");
	await resourceStripTab.getByRole("tab").dblclick();
	await expect(resourceStripTab).toHaveAttribute("data-preview", "false");
	await expect(body).not.toHaveAttribute("data-preview");
	await body.getByTestId("subagent-transcript").click();
	await page.keyboard.press("Escape");
	await expect(resourceStripTab).toHaveCount(1);
	await expect(resourceStripTab).toHaveAttribute("data-active", "true");
	await expect(body.getByTestId("subagent-transcript")).toContainText("SCOUT_TASK");
});
