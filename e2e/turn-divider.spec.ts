import { realpathSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { enterDefaultWorkspace, openFixtureProject, openPersistedChat } from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

test("a divider chip opened from the keyboard reveals its tool but keeps focus on the chip", async ({
	page,
}) => {
	await openFixtureProject(page);
	const at = Date.now() - 60_000;
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Divider focus",
		messages: [
			{ role: "user", text: "write a file and a spec", timestamp: at },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "w1",
						name: "write",
						arguments: { path: "a.md", content: "a\n" },
					},
					{
						type: "toolCall",
						id: "s1",
						name: "spec_create",
						arguments: {
							path: ".thinkrail/context/TASK-x.md",
							id: "task-x",
							type: "task-spec",
							title: "X",
						},
					},
				],
				stopReason: "toolUse",
				timestamp: at + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "w1",
				toolName: "write",
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: at + 2_000,
			},
			{
				role: "toolResult",
				toolCallId: "s1",
				toolName: "spec_create",
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: at + 3_000,
			},
			{ role: "assistant", text: "Done.", stopReason: "stop", timestamp: at + 4_000 },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Divider focus");

	for (const [chipId, toolTab] of [
		["files", "tab-files"],
		["specs", "tab-specs"],
	] as const) {
		const chip = page.getByTestId(`turn-divider-${chipId}`).first();
		await chip.focus();
		await page.keyboard.press("Enter");
		await expect(chip).toHaveAttribute("aria-expanded", "true");
		await expect(page.getByTestId(`turn-divider-${chipId}-list-item`)).toHaveCount(1);
		await expect(page.getByTestId(toolTab)).toHaveAttribute("data-active", "true");
		// A shown region takes focus one animation frame after it renders; let two frames pass first.
		await page.evaluate(
			() =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
				),
		);
		expect(await chip.evaluate((element) => element === document.activeElement)).toBe(true);
		await page.keyboard.press("Enter");
		await expect(chip).toHaveAttribute("aria-expanded", "false");
	}
});
