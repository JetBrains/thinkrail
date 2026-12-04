import { realpathSync, rmSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { defaultWorkspaceRow, enterDefaultWorkspace, openFixtureProject } from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

test("section headers collapse their bodies; the + actions stay available and reveal on use", async ({
	page,
}) => {
	await openFixtureProject(page);
	const chatsToggle = page.getByTestId("chats-section-toggle");
	const projectsToggle = page.getByTestId("projects-section-toggle");
	await expect(chatsToggle).toHaveAttribute("data-expanded", "true");
	await expect(page.getByTestId("chats-empty")).toBeVisible();

	await chatsToggle.click();
	await expect(chatsToggle).toHaveAttribute("data-expanded", "false");
	await expect(page.getByTestId("chats-empty")).toHaveCount(0);
	await expect(page.getByTestId("add-chat")).toBeVisible();

	await page.getByTestId("add-chat").click();
	await expect(chatsToggle).toHaveAttribute("data-expanded", "true");
	await expect(page.getByTestId("chat-item")).toHaveCount(1);

	await chatsToggle.click();
	await expect(page.getByTestId("chat-item")).toHaveCount(0);
	await expect(page.getByTestId("chats-section-count")).toHaveText("1");
	await expect(page.getByTestId("add-chat")).toBeVisible();

	await expect(page.getByTestId("project-group")).toHaveCount(1);
	await projectsToggle.click();
	await expect(page.getByTestId("project-group")).toHaveCount(0);
	await expect(page.getByTestId("add-project-menu")).toBeVisible();
	await expect(page.getByTestId("projects-section-count")).toHaveText("1");
	await projectsToggle.click();
	await expect(page.getByTestId("project-group")).toHaveCount(1);
	await expect(page.getByTestId("projects-section-count")).toHaveCount(0);
});

test("a collapsed Chats section survives a reload; navigating to the chat reveals it", async ({
	page,
}) => {
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await page.getByTestId("add-chat").click();
	await expect(page.getByTestId("chat-item")).toHaveCount(1);
	await expect(page.getByTestId("chat-item")).toHaveAttribute("data-active", "true");
	const chatUrl = page.url();

	await defaultWorkspaceRow(page).click();
	await expect(defaultWorkspaceRow(page)).toHaveAttribute("data-active", "true");
	await page.getByTestId("chats-section-toggle").click();
	await expect(page.getByTestId("chat-item")).toHaveCount(0);

	await page.reload();
	await expect(page.getByTestId("chats-section-toggle")).toHaveAttribute("data-expanded", "false");
	await expect(page.getByTestId("chats-section-count")).toHaveText("1");

	await page.goto(chatUrl);
	await expect(page.getByTestId("chats-section-toggle")).toHaveAttribute("data-expanded", "true");
	await expect(page.getByTestId("chat-item")).toHaveAttribute("data-active", "true");
});

test("a collapsed Projects section stays collapsed across a project-home reload; entering a workspace reveals it", async ({
	page,
}) => {
	await openFixtureProject(page);
	await page.getByTestId("projects-section-toggle").click();
	await expect(page.getByTestId("project-group")).toHaveCount(0);

	await page.reload();
	await expect(page.getByTestId("projects-section-toggle")).toHaveAttribute(
		"data-expanded",
		"false",
	);
	await expect(page.getByTestId("welcome")).toBeVisible();

	await enterDefaultWorkspace(page);
	await expect(page.getByTestId("projects-section-toggle")).toHaveAttribute(
		"data-expanded",
		"true",
	);
	await expect(defaultWorkspaceRow(page)).toHaveAttribute("data-active", "true");
});

test("switching between chats never re-expands a collapsed Projects section", async ({ page }) => {
	await openFixtureProject(page);
	await page.getByTestId("add-chat").click();
	await expect(page.getByTestId("chat-item")).toHaveCount(1);
	await page.getByTestId("add-chat").click();
	await expect(page.getByTestId("chat-item")).toHaveCount(2);

	await page.getByTestId("projects-section-toggle").click();
	await expect(page.getByTestId("project-group")).toHaveCount(0);

	await page.getByTestId("chat-item").nth(1).click();
	await expect(page.getByTestId("chat-item").nth(1)).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("projects-section-toggle")).toHaveAttribute(
		"data-expanded",
		"false",
	);
	await expect(page.getByTestId("project-group")).toHaveCount(0);
	await expect(page.getByTestId("chats-section-toggle")).toHaveAttribute("data-expanded", "true");
});

test("Tab reaches the disclosure headers and Enter toggles them (WebKit skips buttons without a tab stop)", async ({
	page,
}) => {
	await openFixtureProject(page);
	const chatsToggle = page.getByTestId("chats-section-toggle");
	await expect(chatsToggle).toHaveAttribute("data-expanded", "true");

	await page.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
	});
	let reached = false;
	for (let i = 0; i < 60 && !reached; i++) {
		await page.keyboard.press("Tab");
		reached = await page.evaluate(
			() => document.activeElement?.getAttribute("data-testid") === "chats-section-toggle",
		);
	}
	expect(reached).toBe(true);

	await page.keyboard.press("Enter");
	await expect(chatsToggle).toHaveAttribute("data-expanded", "false");
	await page.keyboard.press("Enter");
	await expect(chatsToggle).toHaveAttribute("data-expanded", "true");
});

test("a collapsed section's header carries the attention of the rows it hides", async ({
	page,
}) => {
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const seeded: { path: string }[] = [];
	try {
		const { workspace, sessionId } = await wire.request("chat.create", {});
		await wire.request("session.dispose", { sessionId });
		const finished = [
			{ role: "user" as const, text: "draft", timestamp: Date.now() - 2_000 },
			{ role: "assistant" as const, text: "drafted", timestamp: Date.now() - 1_000 },
		];
		seeded.push(
			seedWorkspaceSession(workspace.worktreePath, {
				id: sessionId,
				name: "Unread chat",
				messages: finished,
			}),
			seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
				name: "Unread project chat",
				messages: finished,
			}),
		);
	} finally {
		wire.close();
	}
	try {
		await page.reload();
		const chatsToggle = page.getByTestId("chats-section-toggle");
		const projectsToggle = page.getByTestId("projects-section-toggle");
		await expect(page.getByTestId("chat-item")).toHaveAttribute("data-attention", "true");
		await expect(chatsToggle).not.toHaveAttribute("data-attention", /.+/);

		await chatsToggle.click();
		await expect(chatsToggle).toHaveAttribute("data-attention", "true");
		await expect(chatsToggle.getByTestId("attention-dot")).toBeVisible();
		await projectsToggle.click();
		await expect(projectsToggle).toHaveAttribute("data-attention", "true");
		await expect(projectsToggle.getByTestId("attention-dot")).toBeVisible();

		await chatsToggle.click();
		await expect(chatsToggle).not.toHaveAttribute("data-attention", /.+/);
		await expect(page.getByTestId("chat-item")).toHaveAttribute("data-attention", "true");
	} finally {
		for (const file of seeded) rmSync(file.path, { force: true });
	}
});
