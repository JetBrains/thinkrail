import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
	enterDefaultWorkspace,
	loadPersistedWorkspaces,
	openChatMenu,
	openFixtureProject,
	openPersistedChat,
} from "./fixtures/app";
import { seedWorkspaceSession } from "./fixtures/sessions";

test("a chat restored on a fresh watcher asks for no skills reload until a skill really changes", async ({
	page,
}) => {
	const pushes: string[] = [];
	page.on("websocket", (socket) => {
		socket.on("framereceived", ({ payload }) => {
			if (payload.includes('"channel":"workspace.fsChanged"')) pushes.push(payload.toString());
		});
	});
	const skillsStale = async () => {
		const menu = await openChatMenu(page);
		const stale = await menu.getByTestId("open-skills").getAttribute("data-stale");
		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		return stale;
	};

	await openFixtureProject(page);
	const worktree = loadPersistedWorkspaces()[0]?.worktreePath ?? "";
	seedWorkspaceSession(worktree, {
		name: "Restored chat",
		messages: [
			{ role: "user", text: "hello", timestamp: 1_700_700_000_000 },
			{ role: "assistant", text: "hi", stopReason: "stop", timestamp: 1_700_700_004_000 },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Restored chat");
	await expect.poll(() => pushes.some((push) => push.includes('"truncated":true'))).toBe(true);
	expect(await skillsStale()).toBeNull();

	const skill = join(worktree, ".claude", "skills", "e2e-startup");
	try {
		mkdirSync(skill, { recursive: true });
		writeFileSync(
			join(skill, "SKILL.md"),
			"---\nname: e2e-startup\ndescription: e2e demo skill\n---\n\nWritten after the chat opened.\n",
		);
		await expect.poll(skillsStale).toBe("true");
	} finally {
		rmSync(skill, { recursive: true, force: true });
	}
});
