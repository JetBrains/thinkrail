import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
	enterDefaultWorkspace,
	loadPersistedWorkspaces,
	openChatMenu,
	openFixtureProject,
	openPersistedChat,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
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

	// What the fixture or an earlier spec wrote must be older than the time slack of the startup check.
	const folders = [".", ".claude", ".claude/skills", ".claude/skills/e2e-portable"];
	const written = folders.map((path) => statSync(join(E2E_FIXTURE_REPO, path)).ctimeMs);
	await expect.poll(() => Date.now() - Math.max(...written)).toBeGreaterThan(3_000);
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
