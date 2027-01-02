import { realpathSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	createWorkspaceViaDialog,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_765_000_000_000;

async function captureSentFrames(page: Page): Promise<string[]> {
	const sent: string[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			if (typeof message === "string") sent.push(message);
			server.send(message);
		});
	});
	return sent;
}

function sentParams(frames: readonly string[], method: string): Record<string, unknown>[] {
	return frames.flatMap((frame) => {
		const parsed = JSON.parse(frame) as { method?: string; params?: Record<string, unknown> };
		return parsed.method === method && parsed.params ? [parsed.params] : [];
	});
}

test("@ lists matching agents above files; a picked or typed tag is tinted, named in the note and sent with the message", async ({
	page,
}) => {
	const frames = await captureSentFrames(page);
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const input = page.getByTestId("chat-input");
	const menu = page.getByTestId("mention-menu");
	const items = page.getByTestId("mention-item");
	const tags = page.locator('[data-testid="prompt-tint"] [data-tint="mention"]');
	const note = page.getByTestId("mention-delegation-note");

	await input.fill("Check this @ec");
	await expect(menu).toBeVisible();
	await expect(menu).toContainText("Agents");
	await expect(menu).toContainText("Tag to delegate");
	await expect(items.first()).toHaveAttribute("data-mention-kind", "agent");
	await expect(items.first()).toContainText("echo");
	await input.press("Enter");
	await expect(input).toHaveValue("Check this @echo ");
	await expect(menu).toHaveCount(0);
	await expect(tags).toHaveText(["@echo"]);
	await expect(note).toHaveText("Delegates to echo");

	await input.pressSequentially("and @recon");
	await expect(items.first()).toHaveAttribute("data-mention-kind", "agent");
	await expect(items.first()).toContainText("scout");
	await expect(items.first()).toContainText("read-only codebase recon");
	await input.press("Escape");
	await expect(menu).toHaveCount(0);

	await input.fill("@echo and @scout map the repo, not @nobody");
	await expect(tags).toHaveText(["@echo", "@scout"]);
	await expect(note).toHaveText("Delegates to echo and scout, in parallel");

	await input.press("Enter");
	await expect(input).toHaveValue("");
	await expect(note).toHaveCount(0);
	await expect(page.locator('[data-testid="chat-message"][data-role="user"]').last()).toContainText(
		"@echo and @scout map the repo",
	);
	await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-streaming", "false");
	await expect
		.poll(() => sentParams(frames, "session.prompt").at(-1)?.mentions)
		.toEqual([
			{ name: "echo", system: "thinkrail", spellings: ["echo"] },
			{ name: "scout", system: "thinkrail", spellings: ["scout"] },
		]);
});

test("a query no agent matches leaves the @ menu to files, as before", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const input = page.getByTestId("chat-input");
	await input.fill("See @READM");
	await expect(page.getByTestId("mention-menu")).toBeVisible();
	await expect(page.getByTestId("mention-item").first()).toHaveAttribute(
		"data-mention-kind",
		"file",
	);
	await expect(page.getByTestId("mention-menu")).not.toContainText("Agents");
	await expect(page.getByTestId("mention-delegation-note")).toHaveCount(0);
});

test("history shows a message's tags with their descriptions, a removed agent as unavailable, and a tag the reply never ran", async ({
	page,
}) => {
	await openFixtureProject(page);
	const title = "tagged agents";
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [
			{ role: "user", text: "@scout map the repo", timestamp: BASE_TS },
			{
				role: "custom",
				customType: "subagent-mention",
				text: "",
				details: {
					messageTimestamp: BASE_TS,
					mentions: [{ name: "scout", system: "thinkrail", token: "scout", spellings: ["scout"] }],
				},
				timestamp: BASE_TS + 1,
			},
			{ role: "assistant", text: "I looked myself instead.", timestamp: BASE_TS + 2 },
			{ role: "user", text: "@ui-designer tighten it", timestamp: BASE_TS + 3 },
			{
				role: "custom",
				customType: "subagent-mention",
				text: "",
				details: {
					messageTimestamp: BASE_TS + 3,
					mentions: [
						{ name: "ui-designer", system: "pi", token: "ui-designer", spellings: ["ui-designer"] },
					],
				},
				timestamp: BASE_TS + 4,
			},
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call-1",
						name: "subagent",
						arguments: { agent: "ui-designer", task: "tighten it" },
					},
				],
				stopReason: "toolUse",
				timestamp: BASE_TS + 5,
			},
			{
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "subagent",
				content: [{ type: "text", text: "done" }],
				isError: false,
				timestamp: BASE_TS + 6,
			},
			{ role: "assistant", text: "Delegated.", timestamp: BASE_TS + 7 },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);

	const tags = page.getByTestId("user-mention");
	await expect(tags).toHaveCount(2);
	const scout = tags.filter({ hasText: "@scout" });
	await expect(scout).toHaveAttribute("data-mention-state", "live");
	await scout.hover();
	await expect(page.getByTestId("user-mention-tooltip")).toContainText("read-only codebase recon");

	const gone = tags.filter({ hasText: "@ui-designer" });
	await expect(gone).toHaveAttribute("data-mention-state", "gone");
	await gone.focus();
	await expect(page.getByTestId("user-mention-tooltip")).toContainText("No longer available");

	await expect(page.getByTestId("mention-undelegated")).toHaveText([
		"@scout was tagged but not delegated to",
	]);

	const input = page.getByTestId("chat-input");
	await input.fill("@ui-designer again");
	await expect(page.getByTestId("mention-dead-hint")).toContainText(
		"@ui-designer isn't an agent any more",
	);
	await expect(page.getByTestId("mention-delegation-note")).toHaveCount(0);
});
