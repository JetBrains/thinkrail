import { realpathSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { enterDefaultWorkspace, openFixtureProject, openPersistedChat } from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

test("the page asks the host for live text only of the chat it shows", async ({ page }) => {
	const watched: string[][] = [];
	page.on("websocket", (socket) =>
		socket.on("framesent", ({ payload }) => {
			const frame = JSON.parse(String(payload)) as { watch?: string[] };
			if (frame.watch) watched.push(frame.watch);
		}),
	);
	await openFixtureProject(page);
	expect(watched[0]).toEqual([]);
	const repo = realpathSync(E2E_FIXTURE_REPO);
	const chats = ["Watched one", "Watched two"].map((title) => ({
		title,
		id: seedWorkspaceSession(repo, {
			name: title,
			messages: [{ role: "user", text: title, timestamp: 1_700_900_000_000 }],
		}).id,
	}));
	await enterDefaultWorkspace(page);
	const tab = (title: string) =>
		page.locator('[data-testid="editor-tab"][data-kind="chat"]').filter({ hasText: title });
	for (const { title, id } of chats) {
		await openPersistedChat(page, title);
		await tab(title).click();
		await expect.poll(() => watched.at(-1)).toEqual([id]);
	}
	await tab("Watched one").click();
	await expect.poll(() => watched.at(-1)).toEqual([chats[0]?.id]);

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect.poll(() => watched.at(-1)).toEqual([chats[0]?.id]);
});
