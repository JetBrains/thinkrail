import { realpathSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	pressPlatformShortcut,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_700_500_000_000;
const repoCwd = () => realpathSync(E2E_FIXTURE_REPO);
const usage = {
	input: 10,
	output: 10,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 20,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

test("the step-details setting opens thinking and tool steps without a manual toggle", async ({
	page,
}) => {
	await openFixtureProject(page);
	seedWorkspaceSession(repoCwd(), {
		name: "expanded steps",
		messages: [
			{ role: "user", text: "Check the watcher output.", timestamp: BASE_TS },
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Inspect the watcher test first." },
					{
						type: "toolCall",
						id: "read-watcher",
						name: "read",
						arguments: { path: "watch.test.ts" },
					},
				],
				usage,
				stopReason: "toolUse",
				timestamp: BASE_TS + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "read-watcher",
				toolName: "read",
				content: [{ type: "text", text: "const watcher = 1;" }],
				isError: false,
				timestamp: BASE_TS + 2_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "The watcher output is stable." }],
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 3_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "expanded steps");

	const activity = page.getByTestId("activity-group").first();
	await expect(activity).toHaveAttribute("data-expanded", "false");

	try {
		await openSettingsSection(page, "chat");
		await page.getByTestId("show-step-details-toggle").click();
		await closeSettings(page);
		await expect(activity).toHaveAttribute("data-expanded", "true");
		await expect(activity.getByTestId("activity-step").first()).toHaveAttribute(
			"data-expanded",
			"true",
		);
		await page.getByTestId("chat-input").focus();
		await pressPlatformShortcut(page, "ArrowUp");
		await page.keyboard.press("Home");
		await page.keyboard.press("j");
		const activityRow = page.locator('[data-chat-row-id^="activity:"]');
		await expect(activityRow).toBeFocused();
		await page.keyboard.press("ArrowRight");
		const thinking = page.locator(
			'article[data-transcript-item$=":thinking:0"]:not([data-transcript-item^="activity:"])',
		);
		await expect(thinking).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(page.locator('[data-transcript-item="read-watcher"]')).toBeFocused();
	} finally {
		if (!page.isClosed()) {
			await openSettingsSection(page, "chat");
			const toggle = page.getByTestId("show-step-details-toggle");
			if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
			await closeSettings(page);
		}
	}
});
