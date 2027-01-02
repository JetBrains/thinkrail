import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type WebSocket } from "@playwright/test";
import {
	WORKSPACE_SETTLE_PROTOCOL_VERSION,
	type Workspace,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import type { AskUserQuestionArgs } from "@thinkrail/pi-ask-user-question/core";
import {
	closeSettings,
	createWorkspaceViaDialog,
	openFixtureProject,
	openSettingsSection,
	PHONE_VIEWPORT,
	pressPlatformShortcut,
	worktreeRows,
} from "./fixtures/app";
import { E2E_DATA_DIR } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const DAY_MS = 24 * 60 * 60_000;
const PAST_NOTICE_QUIET_MS = 3_000;

function ageWorkspace(id: string, days: number): void {
	const file = join(E2E_DATA_DIR, "workspaces.json");
	const rows = JSON.parse(readFileSync(file, "utf8")) as Workspace[];
	const row = rows.find((candidate) => candidate.id === id);
	if (!row) throw new Error(`workspace ${id} is not persisted`);
	row.lastActiveAt = Date.now() - days * DAY_MS;
	writeFileSync(file, JSON.stringify(rows));
}

// The Settled shelf: quiet workspaces leave the live list for a collapsed group under the project.
// Merged-PR settling needs a forge and is pinned by unit tests; idle settling is staged by ageing a
// persisted record. These journeys cover the manual overrides, the topbar mirror, force-reveal, and the
// one-time first-move notice end to end.

test("a workspace settles by hand and comes back with Keep active", async ({ page }, testInfo) => {
	await openFixtureProject(page);
	const first = await createWorkspaceViaDialog(page);
	const second = await createWorkspaceViaDialog(page);

	const shelf = page.getByTestId("settled-shelf");
	await expect(shelf).toHaveAttribute("data-count", "0");
	await expect(worktreeRows(page)).toHaveCount(2);
	// The rail lists the newest created workspace first.
	await expect(worktreeRows(page).getByTestId("workspace-name")).toHaveText([
		second.name,
		first.name,
	]);

	// Hover ✓ on the quiet sibling parks it; the collapsed shelf hides the row and counts it.
	const firstRow = worktreeRows(page).filter({ hasText: first.name });
	await firstRow.hover();
	await firstRow.getByTestId("workspace-settle").click();
	await expect(shelf).toHaveAttribute("data-count", "1");
	await expect(worktreeRows(page)).toHaveCount(1);

	await page.getByTestId("settled-shelf-toggle").click();
	const settledRow = page.locator('[data-testid="workspace-item"][data-settled="override"]');
	await expect(settledRow).toHaveCount(1);
	await expect(settledRow.getByTestId("workspace-settled-reason")).toHaveText("by you");
	await testInfo.attach("shelf-expanded", {
		body: await page
			.getByTestId("project-tree")
			.screenshot({ path: testInfo.outputPath("shelf.png") }),
		contentType: "image/png",
	});

	// The topbar switcher mirrors the partition: live siblings, then a Settled submenu.
	await page.getByTestId("scope-workspace").click();
	await expect(page.getByTestId("scope-workspace-settled")).toHaveCount(0);
	await page.getByTestId("scope-workspace-settled-group").hover();
	await expect(page.getByTestId("scope-workspace-settled-option")).toHaveCount(1);
	await page.keyboard.press("Escape");

	// Opening a settled workspace keeps it settled: force-revealed in the shelf, tagged in the topbar pill.
	await settledRow.getByRole("treeitem", { name: first.name, exact: true }).click();
	await expect(page.getByTestId("scope-name")).toHaveText(first.name);
	await expect(page.getByTestId("scope-workspace-settled")).toBeVisible();
	await expect(page.getByTestId("scope-workspace")).toHaveAccessibleDescription("settled");
	await expect(settledRow).toHaveAttribute("data-active", "true");
	await expect(shelf).toHaveAttribute("data-count", "1");

	// Squeezed to its 64px minimum, the pill gives the room to the name and lets the tag go first.
	const viewport = page.viewportSize();
	await page.setViewportSize(PHONE_VIEWPORT);
	await page.evaluate(() => {
		document.documentElement.style.setProperty("--window-chrome-inset-left", "80px");
		document.documentElement.style.setProperty("--window-chrome-inset-right", "138px");
	});
	await expect
		.poll(async () => (await page.getByTestId("scope-workspace").boundingBox())?.width)
		.toBe(64);
	const nameWidth = (await page.getByTestId("scope-name").boundingBox())?.width ?? 0;
	const tagWidth = (await page.getByTestId("scope-workspace-settled").boundingBox())?.width ?? 0;
	expect(nameWidth).toBeGreaterThan(24);
	expect(nameWidth).toBeGreaterThan(tagWidth);
	await expect(page.getByTestId("scope-workspace")).toHaveAccessibleDescription("settled");
	await page.evaluate(() => {
		document.documentElement.style.removeProperty("--window-chrome-inset-left");
		document.documentElement.style.removeProperty("--window-chrome-inset-right");
	});
	if (viewport) await page.setViewportSize(viewport);

	// Keep active from the topbar menu returns it to the live list.
	await page.getByTestId("scope-workspace").click();
	await page.getByTestId("scope-workspace-keep-active").click();
	await expect(shelf).toHaveAttribute("data-count", "0");
	await expect(page.getByTestId("scope-workspace-settled")).toHaveCount(0);
	await expect(worktreeRows(page).filter({ hasText: first.name })).toHaveAttribute(
		"data-active",
		"true",
	);
	await expect(worktreeRows(page).getByTestId("workspace-name")).toHaveText([
		second.name,
		first.name,
	]);
});

test("the shelf's first automatic move is announced once, and Show opens it", async ({ page }) => {
	await openFixtureProject(page);
	const quiet = await createWorkspaceViaDialog(page);
	await createWorkspaceViaDialog(page);
	ageWorkspace(quiet.id, 30);
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

	const shelf = page.getByTestId("settled-shelf");
	await expect(shelf).toHaveAttribute("data-count", "1");
	await expect(shelf).toHaveAttribute("data-expanded", "false");
	const notice = page
		.getByTestId("toast")
		.filter({ hasText: "Moved 1 quiet workspace to Settled" });
	await expect(notice).toBeVisible();
	await notice.getByTestId("toast-action").click();
	await expect(shelf).toHaveAttribute("data-expanded", "true");
	const idleRow = page.locator('[data-testid="workspace-item"][data-settled="idle"]');
	await expect(idleRow).toHaveCount(1);
	await expect(idleRow.getByTestId("workspace-settled-reason")).toHaveText("idle 4w");

	await page.reload();
	await expect(shelf).toHaveAttribute("data-count", "1");
	await page.waitForTimeout(PAST_NOTICE_QUIET_MS);
	await expect(page.getByTestId("toast").filter({ hasText: "quiet workspace" })).toHaveCount(0);
	await expect(shelf).toHaveAttribute("data-expanded", "false");
});

test("a pre-v78 host keeps the legacy workspace list without shelf affordances", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
		const server = socket.connectToServer();
		server.onMessage((message) => {
			const frame = JSON.parse(String(message)) as {
				channel?: string;
				data: { protocolVersion: number };
			};
			if (frame.channel === WS_CHANNELS.serverWelcome) {
				frame.data.protocolVersion = WORKSPACE_SETTLE_PROTOCOL_VERSION - 1;
				socket.send(JSON.stringify(frame));
			} else socket.send(message);
		});
	});
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await createWorkspaceViaDialog(page);

	const rows = worktreeRows(page);
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0).getByTestId("workspace-name")).toHaveText("workspace-1");
	await expect(rows.nth(1).getByTestId("workspace-name")).toHaveText("workspace-2");
	await expect(page.getByTestId("settled-shelf")).toHaveCount(0);
	await rows.nth(0).hover();
	await expect(rows.nth(0).getByTestId("workspace-settle")).toHaveCount(0);

	await page.getByTestId("scope-workspace").click();
	const options = page.getByTestId("scope-workspace-option");
	await expect(options).toHaveCount(2);
	await expect(options.nth(0)).toContainText("Default");
	await expect(options.nth(1)).toContainText("workspace-1");
	await expect(page.getByTestId("scope-workspace-settled-group")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await page.getByTestId("open-settings").click();
	await expect(page.getByTestId("settings-nav-workspaces")).toHaveCount(0);
});

test("the settle window is an expensive choice that survives a reload and resets to 7 days", async ({
	page,
}) => {
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "workspaces");
	const settle = dialog.getByRole("listbox", { name: "Settle idle workspaces after" });
	const option = (name: string) => settle.getByRole("option", { name });
	const row = dialog.locator('[data-setting-row="settle-idle"]');
	await expect(option("7 days")).toHaveAttribute("aria-selected", "true");
	await expect(row).toContainText("A week idle before it settles.");

	// A click applies at once.
	await option("14 days").click();
	await expect(option("14 days")).toHaveAttribute("aria-selected", "true");
	await expect(row).toContainText("Only long-dormant workspaces leave the list.");
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "workspaces");
	await expect(option("14 days")).toHaveAttribute("aria-selected", "true");

	// Arrows only move a pending option, described in the row, until Enter applies it.
	await option("14 days").focus();
	await page.keyboard.press("ArrowRight");
	await expect(option("Never")).toBeFocused();
	await expect(option("Never")).toHaveAttribute("data-pending", "true");
	await expect(option("14 days")).toHaveAttribute("aria-selected", "true");
	await expect(row).toContainText("Press Enter to apply");
	await expect(row).toContainText(
		"Only a merged or closed pull request, or Settle by hand, moves a workspace.",
	);
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await expect(option("7 days")).toHaveAttribute("data-pending", "true");
	await expect(option("14 days")).toHaveAttribute("aria-selected", "true");
	await page.keyboard.press("Enter");
	await expect(option("7 days")).toHaveAttribute("aria-selected", "true");
	await expect(row).not.toContainText("Press Enter to apply");
	await expect(row.getByTestId("settings-reset-settle-idle")).toHaveCount(0);

	// Never is a change too, so Reset puts back 7 days instead of clearing the setting.
	await option("Never").click();
	await expect(option("Never")).toHaveAttribute("aria-selected", "true");
	await row.getByTestId("settings-reset-settle-idle").click();
	await expect(option("7 days")).toHaveAttribute("aria-selected", "true");
	await closeSettings(page);
});

async function setSettledRemovalDays(baseURL: string | undefined, days: number | null) {
	const wire = await E2eWire.connect(Number(new URL(baseURL ?? "").port));
	try {
		await wire.request("settings.update", { config: { settledRemovalDays: days } });
	} finally {
		wire.close();
	}
}

test("long-settled workspaces are suggested for removal, reviewed, and only clean ones removed", async ({
	page,
	baseURL,
}) => {
	await setSettledRemovalDays(baseURL, null);
	await openFixtureProject(page);
	const settings = await openSettingsSection(page, "workspaces");
	const row = settings.locator('[data-setting-row="settled-removal"]');
	const days = row.getByTestId("settled-removal-input");
	const reset = row.getByTestId("settings-reset-settled-removal");
	await expect(row).toContainText("Suggest removing settled workspaces after");
	await expect(days).toHaveValue("");
	await expect(days).toHaveAttribute("placeholder", "Never");
	await expect(reset).toHaveCount(0);

	await days.fill("365");
	await days.press("Enter");
	await expect(days).toHaveAttribute("data-setting-clean", "");
	await expect(days).toHaveValue("365");
	await expect(row.getByText("days", { exact: true })).toBeVisible();
	await expect(reset).toBeVisible();
	await days.fill("");
	await days.press("Enter");
	await expect(reset).toHaveCount(0);
	await expect(days).toHaveValue("");
	await expect(days).toHaveAttribute("placeholder", "Never");
	await days.fill("30");
	await days.press("Enter");
	await expect(days).toHaveAttribute("data-setting-clean", "");
	await expect(days).toHaveValue("30");
	await closeSettings(page);

	const clean = await createWorkspaceViaDialog(page);
	const dirty = await createWorkspaceViaDialog(page);
	await createWorkspaceViaDialog(page);
	writeFileSync(join(dirty.worktreePath, "draft.txt"), "draft\n");
	ageWorkspace(clean.id, 60);
	ageWorkspace(dirty.id, 60);
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

	const notice = page.getByTestId("toast").filter({ hasText: "2 workspaces can be removed" });
	await expect(notice).toBeVisible();
	await notice.getByTestId("toast-action").click();

	const dialog = page.getByTestId("settled-removal-dialog");
	const rows = dialog.getByTestId("settled-removal-row");
	await expect(rows).toHaveCount(2);
	await expect(rows.filter({ hasText: dirty.name })).toHaveAttribute("data-flag", "dirty");
	await expect(rows.filter({ hasText: clean.name })).toHaveAttribute("data-flag", "safe");
	await dialog.getByTestId("confirm-settled-removal").click();
	await expect(dialog).toBeHidden();

	await expect(
		page.getByTestId("toast").filter({ hasText: "Removed 1 settled workspace" }),
	).toBeVisible();
	const shelf = page.getByTestId("settled-shelf");
	await expect(shelf).toHaveAttribute("data-count", "1");
	await expect(page.getByTestId("settled-shelf-review-removal")).toHaveText("Review 1");
	await expect(worktreeRows(page)).toHaveCount(1);

	const toggle = page.getByTestId("settled-shelf-toggle");
	await toggle.focus();
	await page.keyboard.press("Shift+F10");
	const reviewItem = page.getByTestId("settled-shelf-menu-review-removal");
	await expect(reviewItem).toHaveText("Review 1 to remove");
	await reviewItem.press("Enter");
	await expect(dialog).toBeVisible();
	await expect(rows).toHaveCount(1);
	await expect(rows).toHaveAttribute("data-flag", "dirty");
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await expect(toggle).toBeFocused();

	await pressPlatformShortcut(page, "b");
	await expect(page.getByTestId("left-layout-rail")).toBeVisible();
	await expect(shelf).toHaveCount(0);
	await pressPlatformShortcut(page, "k");
	const palette = page.getByTestId("search-palette");
	await expect(palette).toBeVisible();
	await page.getByTestId("search-input").fill("Review settled workspaces to remove");
	await palette.locator('[data-item-id="command:workspace.reviewSettledRemoval"]').click();
	await expect(dialog).toBeVisible();
	await expect(rows).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await pressPlatformShortcut(page, "b");
	await expect(shelf).toBeVisible();
	await expect(dialog).toBeHidden();
	await setSettledRemovalDays(baseURL, null);
});

test("a blank transcript leaves other attention visible and recovers without reloading", async ({
	page,
}) => {
	await openFixtureProject(page);
	const healthy = await createWorkspaceViaDialog(page);
	const recovering = await createWorkspaceViaDialog(page);
	await createWorkspaceViaDialog(page);
	const seed = (path: string) =>
		seedWorkspaceSession(path, {
			messages: [
				{ role: "user", text: "Finish the task.", timestamp: Date.now() - 2_000 },
				{ role: "assistant", text: "All done.", timestamp: Date.now() - 1_000 },
			],
		});
	const first = seed(healthy.worktreePath);
	const second = seed(recovering.worktreePath);
	const transcript = readFileSync(second.path);
	try {
		writeFileSync(second.path, "");
		await page.reload();
		const row = (name: string) => worktreeRows(page).filter({ hasText: name });
		await expect(row(healthy.name)).toHaveAttribute("data-attention", "true");
		await expect(row(recovering.name)).not.toHaveAttribute("data-attention", "true");
		writeFileSync(second.path, transcript);
		await expect(row(recovering.name)).toHaveAttribute("data-attention", "true", {
			timeout: 15_000,
		});
	} finally {
		rmSync(first.path, { force: true });
		rmSync(second.path, { force: true });
	}
});

test("workspaces with unread results or unanswered questions can be settled from the rail checkmark", async ({
	page,
}) => {
	await openFixtureProject(page);
	const unread = await createWorkspaceViaDialog(page);
	const question = await createWorkspaceViaDialog(page);
	const anchor = await createWorkspaceViaDialog(page);

	const askArgs = {
		questions: [
			{
				question: "Which target?",
				header: "Target",
				options: [
					{ label: "Alpha", description: "First option" },
					{ label: "Beta", description: "Second option" },
				],
			},
		],
	} satisfies AskUserQuestionArgs;
	const now = Date.now();
	const unreadSession = seedWorkspaceSession(unread.worktreePath, {
		name: "unread completion",
		messages: [
			{ role: "user", text: "Finish the task.", timestamp: now - 2_000 },
			{ role: "assistant", text: "All done.", timestamp: now - 1_000 },
		],
	});
	const questionSession = seedWorkspaceSession(question.worktreePath, {
		name: "open question",
		messages: [
			{ role: "user", text: "Ask a question.", timestamp: now - 2_000 },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "settle-open-question",
						name: "ask_user_question",
						arguments: askArgs,
					},
				],
				stopReason: "toolUse",
				timestamp: now - 1_000,
			},
		],
	});

	try {
		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		// Keep an unrelated workspace active so neither seeded sibling clears unread on visit.
		await worktreeRows(page)
			.filter({ hasText: anchor.name })
			.getByRole("treeitem", { name: anchor.name, exact: true })
			.click();

		const unreadRow = worktreeRows(page).filter({ hasText: unread.name });
		const questionRow = worktreeRows(page).filter({ hasText: question.name });
		await expect(unreadRow).toHaveAttribute("data-attention", "true");
		await expect(questionRow).toHaveAttribute("data-attention", "true");

		// Settling the unread workspace works via ✓ and clears its unread green dot.
		await unreadRow.hover();
		await expect(unreadRow.getByTestId("workspace-settle")).toBeEnabled();
		await unreadRow.getByTestId("workspace-settle").click();

		const shelf = page.getByTestId("settled-shelf");
		await expect(shelf).toHaveAttribute("data-count", "1");

		// Settling the unanswered-question workspace works via ✓ and stays quiet while settled.
		await questionRow.hover();
		await expect(questionRow.getByTestId("workspace-settle")).toBeEnabled();
		await questionRow.getByTestId("workspace-settle").click();
		await expect(shelf).toHaveAttribute("data-count", "2");

		// Collapsing the project stays quiet too — even after a full reload while collapsed.
		const project = page.getByTestId("project-item").first();
		const expand = project.getByTestId("project-expand");
		await expand.click();
		await expect(project).not.toHaveAttribute("data-attention", /.+/);
		await expect(project).not.toHaveAttribute("data-running", /.+/);

		const stateListLoaded = new Promise<void>((resolve) => {
			let requestId: number | string | null = null;
			const onSocket = (ws: WebSocket) => {
				ws.on("framesent", (frame) => {
					try {
						const msg = JSON.parse(String(frame.payload)) as {
							id?: number | string;
							method?: string;
						};
						if (msg.method === "session.stateList" && msg.id !== undefined) requestId = msg.id;
					} catch {}
				});
				ws.on("framereceived", (frame) => {
					if (requestId === null) return;
					try {
						const msg = JSON.parse(String(frame.payload)) as {
							id?: number | string;
							result?: { workspaceId?: string; state?: { needsInput?: unknown } }[];
						};
						if (
							msg.id === requestId &&
							Array.isArray(msg.result) &&
							msg.result.some(
								(record) => record.workspaceId === question.id && record.state?.needsInput !== null,
							)
						) {
							page.off("websocket", onSocket);
							resolve();
						}
					} catch {}
				});
			};
			page.on("websocket", onSocket);
		});

		await page.goto("/");
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await stateListLoaded;
		const reloadedProject = page.getByTestId("project-item").first();
		await expect(reloadedProject.getByTestId("project-expand")).toHaveAttribute(
			"data-expanded",
			"false",
		);
		await expect(reloadedProject.getByTestId("project-workspace-count")).toHaveText("3");
		await page.evaluate(
			() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
		);
		await expect(reloadedProject).not.toHaveAttribute("data-attention", /.+/);
		await expect(reloadedProject).not.toHaveAttribute("data-running", /.+/);
		await expect(page.getByTestId("projects-section-toggle")).not.toHaveAttribute(
			"data-attention",
			/.+/,
		);
		await reloadedProject.getByTestId("project-expand").click();

		// Expanding Settled shows both rows quiet.
		await page.getByTestId("settled-shelf-toggle").click();
		const settledUnread = page
			.locator('[data-testid="workspace-item"][data-settled="override"]')
			.filter({ hasText: unread.name });
		const settledQuestion = page
			.locator('[data-testid="workspace-item"][data-settled="override"]')
			.filter({ hasText: question.name });
		await expect(settledUnread).not.toHaveAttribute("data-attention", /.+/);
		await expect(settledQuestion).not.toHaveAttribute("data-attention", /.+/);

		// Keep active brings unread back WITHOUT a dot (it was marked read on settle),
		// and brings the unanswered-question workspace back WITH its dot intact.
		await settledUnread.hover();
		await settledUnread.getByTestId("workspace-keep-active").click();
		await expect(worktreeRows(page).filter({ hasText: unread.name })).not.toHaveAttribute(
			"data-attention",
			/.+/,
		);

		await settledQuestion.hover();
		await settledQuestion.getByTestId("workspace-keep-active").click();
		await expect(worktreeRows(page).filter({ hasText: question.name })).toHaveAttribute(
			"data-attention",
			"true",
		);
	} finally {
		rmSync(unreadSession.path, { force: true });
		rmSync(questionSession.path, { force: true });
	}
});
