import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { PROJECT_ORDER_PROTOCOL_VERSION } from "@thinkrail/contracts";
import {
	createWorkspaceViaDialog,
	defaultWorkspaceRow,
	handleOptionalIssueAssociation,
	openAppFresh,
	openFixtureProject,
	skipIssueAssociation,
	stagePlainFolder,
	worktreeRows,
} from "./fixtures/app";
import { git } from "./fixtures/git";
import {
	E2E_DATA_DIR,
	E2E_FIXTURE_REPO,
	E2E_PICK_DIR_POINTER,
	E2E_PLAIN_DIR,
} from "./fixtures/paths";

test.beforeEach(async ({ page }) => {
	await handleOptionalIssueAssociation(page);
});

function parseWsFrame(message: unknown): Record<string, unknown> | null {
	if (typeof message !== "string") return null;
	try {
		const frame: unknown = JSON.parse(message);
		return frame !== null && typeof frame === "object" ? (frame as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function signal() {
	let send = () => {};
	const received = new Promise<void>((resolve) => {
		send = resolve;
	});
	return { received, send };
}

async function holdNextPickerReply(page: Page, pickerPath: string) {
	const held = signal();
	const release = signal();
	const acknowledged = signal();
	const barrier = signal();
	let pickerRequestId: string | null = null;
	let barrierArmed = false;
	let staleOpenSent = false;
	await page.routeWebSocket(/\/ws(?:\?|$)/, (browserSocket) => {
		const serverSocket = browserSocket.connectToServer();
		browserSocket.onMessage((message) => {
			const frame = parseWsFrame(message);
			if (frame?.method === "dialog.selectDirectory" && typeof frame.id === "string") {
				pickerRequestId = frame.id;
			}
			if (
				pickerRequestId !== null &&
				Array.isArray(frame?.ack) &&
				frame.ack.includes(pickerRequestId)
			) {
				acknowledged.send();
			}
			if (barrierArmed) {
				const params =
					frame?.params !== null && typeof frame?.params === "object"
						? (frame.params as Record<string, unknown>)
						: null;
				if (frame?.method === "project.open" && params?.path === pickerPath) staleOpenSent = true;
				if (frame?.method === "provider.status") barrier.send();
			}
			serverSocket.send(message);
		});
		serverSocket.onMessage((message) => {
			const frame = parseWsFrame(message);
			if (pickerRequestId !== null && frame?.id === pickerRequestId) {
				held.send();
				void release.received.then(() => browserSocket.send(message));
				return;
			}
			browserSocket.send(message);
		});
	});
	return {
		held: held.received,
		release: release.send,
		acknowledged: acknowledged.received,
		armBarrier: () => {
			barrierArmed = true;
		},
		barrier: barrier.received,
		staleOpenWasSent: () => staleOpenSent,
	};
}

async function openProjectActions(page: Page, row: Locator): Promise<Locator> {
	await row.click({ button: "right" });
	const menu = page.getByTestId("project-actions");
	await expect(menu).toBeVisible();
	return menu;
}

function seedSecondRepo(name = "second-project"): string {
	const repo = join(E2E_DATA_DIR, name);
	rmSync(repo, { recursive: true, force: true });
	mkdirSync(repo, { recursive: true });
	git(repo, "init", "-b", "main");
	git(repo, "config", "user.email", "e2e@thinkrail.test");
	git(repo, "config", "user.name", "ThinkRail E2E");
	git(repo, "config", "commit.gpgsign", "false");
	writeFileSync(join(repo, "README.md"), "# second project\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "seed");
	writeFileSync(E2E_PICK_DIR_POINTER, repo);
	return repo;
}

async function openSecondProject(page: Page, name?: string): Promise<string> {
	const repo = seedSecondRepo(name);
	await page.removeLocatorHandler(page.getByTestId("issues-associate-dialog"));
	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-open-project").click();
	await skipIssueAssociation(page);
	await handleOptionalIssueAssociation(page);
	return repo;
}

async function startProjectDrag(page: Page, name: Locator, over: Locator, yFraction: number) {
	const from = await name.boundingBox();
	const to = await over.boundingBox();
	if (!from || !to) throw new Error("Project drag endpoints have no bounding box");
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 8, { steps: 4 });
	await page.mouse.move(to.x + to.width / 2, to.y + to.height * yFraction, { steps: 8 });
}

test("dragging a project name reorders whole groups in every window, never past the pinned Chats section", async ({
	page,
	context,
}) => {
	await openFixtureProject(page);
	await openSecondProject(page);
	const names = page.getByTestId("project-name");
	await expect(names).toHaveText(["second-project", "sample-project"]);
	const tree = page.getByTestId("project-tree");
	const sample = page
		.getByTestId("project-group")
		.filter({ has: names.filter({ hasText: "sample-project" }) });
	const second = page
		.getByTestId("project-group")
		.filter({ has: names.filter({ hasText: "second-project" }) });
	const activeWorkspace = sample.getByTestId("workspace-item").first();
	await activeWorkspace.click();
	await expect(activeWorkspace).toHaveAttribute("data-active", "true");
	await expect(second.getByTestId("workspace-item").first()).toBeVisible();
	const location = page.url();
	const children = await sample.getByTestId("workspace-item").allTextContents();
	const observer = await context.newPage();
	await observer.goto(location);
	const observerNames = observer.getByTestId("project-name");
	await expect(observerNames).toHaveText(["second-project", "sample-project"]);

	await startProjectDrag(page, sample.getByTestId("project-name"), second, 0.25);
	await expect(second.locator('[data-placement="before"]')).toHaveAttribute(
		"data-drop-active",
		"true",
	);
	await expect(tree.locator("[data-drop-active]")).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(tree.locator("[data-drop-active]")).toHaveCount(0);
	await page.mouse.up();
	await expect(names).toHaveText(["second-project", "sample-project"]);

	await startProjectDrag(page, sample.getByTestId("project-name"), second, 0.25);
	await expect(second.locator('[data-placement="before"]')).toHaveAttribute(
		"data-drop-active",
		"true",
	);
	await page.mouse.up();
	await expect(names).toHaveText(["sample-project", "second-project"]);
	await expect(observerNames).toHaveText(["sample-project", "second-project"]);
	await expect(activeWorkspace).toHaveAttribute("data-active", "true");
	expect(page.url()).toBe(location);
	await expect(sample.getByTestId("workspace-item")).toHaveText(children);

	const chats = page.getByTestId("chats-section");
	await startProjectDrag(page, second.getByTestId("project-name"), chats, 0.5);
	await expect(second).toHaveAttribute("data-dragging", "true");
	await expect(tree.locator("[data-drop-active]")).toHaveCount(0);
	await page.mouse.up();
	await expect(second).not.toHaveAttribute("data-dragging");
	await expect(tree.locator(":scope > *").first()).toHaveAttribute("data-testid", "chats-section");
	await expect(names).toHaveText(["sample-project", "second-project"]);

	await page.reload();
	await expect(names).toHaveText(["sample-project", "second-project"]);
});

test("keyboard and menu moves keep focus and announce, and an opened project lands on top", async ({
	page,
}) => {
	await openFixtureProject(page);
	const secondRepo = await openSecondProject(page);
	const names = page.getByTestId("project-name");
	await expect(names).toHaveText(["second-project", "sample-project"]);
	const secondName = names.filter({ hasText: "second-project" });
	const status = page.getByTestId("project-move-status");

	await secondName.focus();
	await page.keyboard.press("Alt+Shift+ArrowDown");
	await expect(names).toHaveText(["sample-project", "second-project"]);
	await expect(secondName).toBeFocused();
	await expect(status).toHaveText("second-project moved to position 2 of 2");

	await page.keyboard.press("Shift+F10");
	await expect(page.getByTestId("project-menu-move-down")).toHaveAttribute("aria-disabled", "true");
	await page.getByTestId("project-menu-move-up").click();
	await expect(names).toHaveText(["second-project", "sample-project"]);
	await expect(secondName).toBeFocused();
	await expect(status).toHaveText("second-project moved to position 1 of 2");

	await openSecondProject(page, "third-project");
	await expect(names).toHaveText(["third-project", "second-project", "sample-project"]);
	await secondName.click({ button: "right" });
	await page.getByTestId("project-menu-close").click();
	await page.getByTestId("confirm-close-project").click();
	await expect(names).toHaveText(["third-project", "sample-project"]);
	await page.getByTestId("add-project-menu").click();
	await page.getByRole("menuitem").filter({ hasText: secondRepo }).click();
	await expect(names).toHaveText(["second-project", "third-project", "sample-project"]);
});

test("a host before the project order protocol ignores Alt+Shift+arrows on a project name", async ({
	page,
}) => {
	const methods: unknown[] = [];
	await page.routeWebSocket(/\/ws(?:\?|$)/, (browserSocket) => {
		const serverSocket = browserSocket.connectToServer();
		browserSocket.onMessage((message) => {
			methods.push(parseWsFrame(message)?.method);
			serverSocket.send(message);
		});
		serverSocket.onMessage((message) => {
			const frame = parseWsFrame(message);
			if (frame?.channel !== "server.welcome") {
				browserSocket.send(message);
				return;
			}
			browserSocket.send(
				JSON.stringify({
					...frame,
					data: {
						...(frame.data as Record<string, unknown>),
						protocolVersion: PROJECT_ORDER_PROTOCOL_VERSION - 1,
					},
				}),
			);
		});
	});
	await openFixtureProject(page);
	await openSecondProject(page);
	const names = page.getByTestId("project-name");
	await expect(names).toHaveText(["second-project", "sample-project"]);
	const secondName = names.filter({ hasText: "second-project" });
	await expect(secondName).not.toHaveAttribute("aria-keyshortcuts");

	await secondName.focus();
	methods.length = 0;
	await page.keyboard.press("Alt+Shift+ArrowDown");
	await page.keyboard.press("Enter");
	await expect.poll(() => methods).toContain("workspace.list");
	expect(methods).not.toContain("project.move");
	await expect(names).toHaveText(["second-project", "sample-project"]);
});

test("opens a git repo as a project via the directory picker", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-open-project").click();

	await expect(
		page.getByTestId("project-item").filter({ hasText: basename(E2E_FIXTURE_REPO) }),
	).toBeVisible();
});

test("opens a project from an explicit host path", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-enter-host-path").click();

	const dialog = page.getByTestId("open-project-path-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText("computer running ThinkRail");
	await expect(dialog.getByTestId("open-project-picker-error")).toHaveCount(0);
	const input = dialog.getByTestId("open-project-path-input");
	await expect(input).toBeFocused();
	await input.fill(E2E_FIXTURE_REPO);
	await input.press("Enter");

	await expect(dialog).toHaveCount(0);
	await expect(
		page.getByTestId("project-item").filter({ hasText: basename(E2E_FIXTURE_REPO) }),
	).toBeVisible();
});

test("picker failure falls back to host-path entry on every host platform", async ({ page }) => {
	const failure = "Deterministic picker failure from the e2e host";
	writeFileSync(E2E_PICK_DIR_POINTER, `error:${failure}`);
	try {
		await page.goto("/");
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

		await page.getByTestId("add-project-menu").click();
		await page.getByTestId("menu-open-project").click();

		const dialog = page.getByTestId("open-project-path-dialog");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("open-project-picker-error")).toContainText(failure);
		await dialog.getByTestId("open-project-path-input").fill(E2E_FIXTURE_REPO);
		await dialog.getByTestId("open-project-path-submit").click();

		await expect(dialog).toHaveCount(0);
		await expect(
			page.getByTestId("project-item").filter({ hasText: basename(E2E_FIXTURE_REPO) }),
		).toBeVisible();
	} finally {
		writeFileSync(E2E_PICK_DIR_POINTER, E2E_FIXTURE_REPO);
	}
});

test("manual path from the rail supersedes a picker started from Welcome", async ({ page }) => {
	const pickerReply = await holdNextPickerReply(page, E2E_FIXTURE_REPO);
	await openAppFresh(page);
	await page.removeLocatorHandler(page.getByTestId("issues-associate-dialog"));
	const manualRepo = seedSecondRepo();
	writeFileSync(E2E_PICK_DIR_POINTER, E2E_FIXTURE_REPO);

	await page.getByTestId("welcome-action").filter({ hasText: "Open project" }).click();
	await page.getByTestId("menu-open-project").click();
	await pickerReply.held;

	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-enter-host-path").click();
	const pathDialog = page.getByTestId("open-project-path-dialog");
	await pathDialog.getByTestId("open-project-path-input").fill(manualRepo);
	await pathDialog.getByTestId("open-project-path-submit").click();
	await expect(page.getByTestId("welcome-title")).toHaveText("second-project");
	await skipIssueAssociation(page);

	pickerReply.release();
	await pickerReply.acknowledged;
	pickerReply.armBarrier();
	await page.getByTestId("open-settings").click();
	await pickerReply.barrier;
	expect(pickerReply.staleOpenWasSent()).toBe(false);
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
	await expect(page.getByTestId("welcome-title")).toHaveText("second-project");
	await expect(
		page.getByTestId("project-item").filter({ hasText: basename(E2E_FIXTURE_REPO) }),
	).toHaveCount(0);
});

test("opening a non-git folder offers to initialise a repo, then opens it end-to-end", async ({
	page,
}) => {
	await stagePlainFolder(page);
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-open-project").click();
	const confirmInit = page.getByTestId("confirm-init-repo");
	await expect(confirmInit).toBeVisible();
	await confirmInit.click();

	await expect(
		page.getByTestId("project-item").filter({ hasText: basename(E2E_PLAIN_DIR) }),
	).toBeVisible();

	await createWorkspaceViaDialog(page);
	await expect(worktreeRows(page).first()).toBeVisible();
});

test("rail expansion is per-browser view state that survives a reload", async ({ page }) => {
	await openFixtureProject(page);
	const row = page.getByTestId("project-item").filter({ hasText: "sample-project" });
	const expand = row.getByTestId("project-expand");

	await expect(expand).toHaveAttribute("data-expanded", "true");
	await expect(defaultWorkspaceRow(page)).toBeVisible();

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(expand).toHaveAttribute("data-expanded", "true");
	await expect(defaultWorkspaceRow(page)).toBeVisible();

	await expand.click();
	await expect(expand).toHaveAttribute("data-expanded", "false");
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(expand).toHaveAttribute("data-expanded", "false");
	await expect(defaultWorkspaceRow(page)).toHaveCount(0);
});

test("activating a workspace in one project keeps the other project's rail expansion", async ({
	page,
}) => {
	await openFixtureProject(page);
	seedSecondRepo();
	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-open-project").click();

	const fixtureExpand = page
		.getByTestId("project-item")
		.filter({ hasText: "sample-project" })
		.getByTestId("project-expand");
	const secondExpand = page
		.getByTestId("project-item")
		.filter({ hasText: "second-project" })
		.getByTestId("project-expand");
	await expect(secondExpand).toHaveAttribute("data-expanded", "true");
	await expect(fixtureExpand).toHaveAttribute("data-expanded", "true");

	const fixtureDefaultRow = page
		.locator("li")
		.filter({ has: page.getByTestId("project-item").filter({ hasText: "sample-project" }) })
		.locator('[data-testid="workspace-item"][data-kind="default"]');
	await fixtureDefaultRow.click();
	await expect(fixtureDefaultRow).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("center-tabs")).toBeVisible();

	await expect(secondExpand).toHaveAttribute("data-expanded", "true");
	await expect(fixtureExpand).toHaveAttribute("data-expanded", "true");
});

test("renaming a project from its context menu persists across reload and close/reopen", async ({
	page,
}) => {
	await openFixtureProject(page);
	const rail = page.getByTestId("project-tree");
	const row = rail.getByTestId("project-item").first();
	await expect(row.getByTestId("project-name")).toHaveText("sample-project");

	await row.click({ button: "right" });
	await page.getByTestId("project-menu-rename").click();
	const input = row.getByTestId("project-name-input");
	await expect(input).toBeFocused();
	await input.press("Escape");
	await expect(row.getByTestId("project-name")).toHaveText("sample-project");

	await row.click({ button: "right" });
	await page.getByTestId("project-menu-rename").click();
	await expect(input).toBeFocused();
	await input.fill("  Renamed Project  ");
	await input.press("Enter");
	await expect(row.getByTestId("project-name")).toHaveText("Renamed Project");

	await page.reload();
	await expect(rail.getByTestId("project-name").first()).toHaveText("Renamed Project");

	await rail.getByTestId("project-item").first().click({ button: "right" });
	await page.getByTestId("project-menu-close").click();
	await page.getByTestId("confirm-close-project").click();
	await expect(rail.getByTestId("project-item")).toHaveCount(0);
	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-open-project").click();
	await expect(rail.getByTestId("project-name").first()).toHaveText("Renamed Project");
});

test("project context actions stay compact and close/reopen is lossless across clients", async ({
	page,
	context,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);

	const fixtureRow = page.getByTestId("project-item").filter({ hasText: "sample-project" });
	const fixtureName = fixtureRow.getByTestId("project-name");
	const expand = fixtureRow.getByTestId("project-expand");
	const addWorkspace = fixtureRow.getByTestId("add-workspace");
	await expect(expand).toBeVisible();
	await expect(addWorkspace).toBeVisible();
	await expect(expand).toHaveCSS("opacity", "1");
	await expect(addWorkspace).toHaveCSS("opacity", "1");
	await expect(fixtureRow.getByTestId("close-project")).toHaveCount(0);
	await expect(fixtureRow.getByLabel(/project actions/i)).toHaveCount(0);

	await expand.click();
	const count = fixtureRow.getByTestId("project-workspace-count");
	await expect(count).toHaveText("1");
	expect(
		await count.evaluate((element) => element.nextElementSibling?.getAttribute("data-testid")),
	).toBe("add-workspace");

	const projectActions = page.getByTestId("project-actions");
	await fixtureName.focus();
	await page.keyboard.press("Shift+F10");
	await expect(projectActions).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(fixtureName).toBeFocused();
	await fixtureName.focus();
	await page.keyboard.press("ContextMenu");
	await expect(projectActions).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(fixtureName).toBeFocused();

	const fixtureBox = await fixtureRow.boundingBox();
	if (!fixtureBox) throw new Error("Fixture project row has no bounding box");
	const pointer = { x: fixtureBox.x + 72, y: fixtureBox.y + fixtureBox.height / 2 };
	await page.mouse.click(pointer.x, pointer.y, { button: "right" });
	await expect(projectActions).toBeVisible();
	await expect(fixtureRow).toHaveAttribute("data-menu-open", "true");
	await expect(page.getByTestId("center-tabs")).toBeVisible();
	const menuBox = await projectActions.boundingBox();
	if (!menuBox) throw new Error("Project context menu has no bounding box");
	expect(Math.abs(menuBox.x - pointer.x)).toBeLessThan(8);
	expect(Math.abs(menuBox.y - pointer.y)).toBeLessThan(8);

	const createFromMenu = page.getByTestId("project-menu-create-workspace");
	const openExistingFromMenu = page.getByTestId("project-menu-open-existing-worktree");
	const renameFromMenu = page.getByTestId("project-menu-rename");
	const closeFromMenu = page.getByTestId("project-menu-close");
	const menuParts = projectActions.locator('[role="menuitem"], [role="separator"]');
	await expect(menuParts).toHaveCount(8);
	await expect(menuParts.nth(0)).toHaveText("Create workspace");
	await expect(menuParts.nth(1)).toHaveText("Open existing worktree…");
	await expect(menuParts.nth(2)).toHaveAttribute("role", "separator");
	await expect(menuParts.nth(3)).toHaveText("Move up");
	await expect(menuParts.nth(3)).toHaveAttribute("aria-disabled", "true");
	await expect(menuParts.nth(4)).toHaveText("Move down");
	await expect(menuParts.nth(4)).toHaveAttribute("aria-disabled", "true");
	await expect(menuParts.nth(5)).toHaveAttribute("role", "separator");
	await expect(menuParts.nth(6)).toHaveText("Rename");
	await expect(menuParts.nth(7)).toHaveText("Close project");
	await expect(createFromMenu.locator("svg.remixicon")).toHaveCount(1);
	await expect(openExistingFromMenu.locator("svg.remixicon")).toHaveCount(1);
	await expect(renameFromMenu.locator("svg.remixicon")).toHaveCount(1);
	await expect(closeFromMenu.locator("svg.remixicon")).toHaveCount(1);
	await page.keyboard.press("ArrowDown");
	await expect(createFromMenu).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(openExistingFromMenu).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(renameFromMenu).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(closeFromMenu).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(fixtureName).toBeFocused();
	await expect(fixtureRow).toHaveAttribute("data-menu-open", "false");

	await fixtureRow.dispatchEvent("pointerdown", {
		pointerType: "touch",
		pointerId: 1,
		isPrimary: true,
		button: 0,
		buttons: 1,
		clientX: pointer.x,
		clientY: pointer.y,
	});
	await fixtureRow.dispatchEvent("pointermove", {
		pointerType: "touch",
		pointerId: 1,
		isPrimary: true,
		button: 0,
		buttons: 1,
		clientX: pointer.x + 16,
		clientY: pointer.y,
	});
	await page.waitForTimeout(750);
	await expect(projectActions).toHaveCount(0);
	await fixtureRow.dispatchEvent("pointerup", {
		pointerType: "touch",
		pointerId: 1,
		isPrimary: true,
		button: 0,
		buttons: 0,
		clientX: pointer.x + 16,
		clientY: pointer.y,
	});

	await fixtureRow.dispatchEvent("pointerdown", {
		pointerType: "touch",
		pointerId: 2,
		isPrimary: true,
		button: 0,
		buttons: 1,
		clientX: pointer.x,
		clientY: pointer.y,
	});
	await page.waitForTimeout(550);
	await expect(projectActions).toHaveCount(0);
	await expect(projectActions).toBeVisible({ timeout: 500 });
	await fixtureRow.dispatchEvent("pointerup", {
		pointerType: "touch",
		pointerId: 2,
		isPrimary: true,
		button: 0,
		buttons: 0,
		clientX: pointer.x,
		clientY: pointer.y,
	});
	await page.keyboard.press("Escape");
	await expect(fixtureName).toBeFocused();

	await openProjectActions(page, fixtureRow);
	await page.getByTestId("project-menu-create-workspace").click();
	await expect(page.getByTestId("new-workspace-dialog")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(fixtureName).toBeFocused();

	const secondRepo = seedSecondRepo();
	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-open-project").click();
	await expect(page.getByTestId("welcome-title")).toHaveText("second-project");

	const observer = await context.newPage();
	await observer.goto(page.url());
	await expect(observer.getByTestId("connection-status")).toHaveAttribute(
		"data-status",
		"connected",
	);
	await expect(observer.getByTestId("welcome-title")).toHaveText("second-project");

	const secondRow = page.getByTestId("project-item").filter({ hasText: "second-project" });
	const secondName = secondRow.getByTestId("project-name");
	await openProjectActions(page, secondRow);
	await page.getByTestId("project-menu-close").click();
	const confirm = page.getByTestId("confirm-dialog");
	await expect(confirm).toBeVisible();
	await expect(confirm).toHaveAttribute("role", "alertdialog");
	await expect(confirm).toContainText("Close second-project?");
	await expect(confirm).toContainText(
		"Removes this project from the open projects list. Its repository, workspaces, chats, and running activity are kept. Reopen it from Add project → Recents.",
	);
	const cancel = confirm.getByRole("button", { name: "Cancel" });
	await expect(cancel).toBeFocused();
	await cancel.click();
	await expect(secondRow).toBeVisible();
	await expect(secondName).toBeFocused();

	await openProjectActions(page, secondRow);
	await page.getByTestId("project-menu-close").click();
	await page.getByTestId("dialog-overlay").click({ position: { x: 4, y: 4 } });
	await expect(confirm).toHaveCount(0);
	await expect(secondName).toBeFocused();
	await openProjectActions(page, secondRow);
	await page.getByTestId("project-menu-close").click();
	await expect(confirm).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(confirm).toHaveCount(0);
	await expect(secondName).toBeFocused();

	await openProjectActions(page, secondRow);
	await page.getByTestId("project-menu-close").click();
	await page.getByTestId("confirm-close-project").click();
	await expect(secondRow).toHaveCount(0);
	await expect(
		observer.getByTestId("project-item").filter({ hasText: "second-project" }),
	).toHaveCount(0);
	await expect(page.getByTestId("welcome-title")).toHaveText("sample-project");
	await expect(observer.getByTestId("welcome-title")).toHaveText("sample-project");
	await expect(page.getByTestId("center-tabs")).toHaveCount(0);
	await expect(fixtureName).toBeFocused();

	const remainingRow = page.getByTestId("project-item").filter({ hasText: "sample-project" });
	await openProjectActions(page, remainingRow);
	await page.getByTestId("project-menu-close").click();
	await page.getByTestId("confirm-close-project").click();
	await expect(page.getByTestId("project-item")).toHaveCount(0);
	await expect(observer.getByTestId("project-item")).toHaveCount(0);
	await expect(page.getByTestId("welcome-title")).toHaveText("ThinkRail");
	await expect(observer.getByTestId("welcome-title")).toHaveText("ThinkRail");
	await expect(page.getByTestId("add-project-menu")).toBeFocused();

	await page.getByTestId("add-project-menu").click();
	const fixtureRecent = page.getByRole("menuitem").filter({ hasText: E2E_FIXTURE_REPO });
	await expect(fixtureRecent).toBeVisible();
	await expect(page.getByRole("menuitem").filter({ hasText: secondRepo })).toBeVisible();
	await fixtureRecent.click();
	await expect(page.getByTestId("welcome-title")).toHaveText("sample-project");
	await expect(
		observer.getByTestId("project-item").filter({ hasText: "sample-project" }),
	).toBeVisible();
	await expect(observer.getByTestId("welcome-title")).toHaveText("sample-project");
	await expect(page.getByTestId("center-tabs")).toHaveCount(0);
	await expect(worktreeRows(page).filter({ hasText: workspace.name })).toBeVisible();

	await openAppFresh(page);
});

function fixtureProjectId(): string {
	const projects = JSON.parse(readFileSync(join(E2E_DATA_DIR, "projects.json"), "utf8")) as {
		id: string;
		path: string;
	}[];
	const project = projects.find((candidate) => candidate.path.endsWith("sample-project"));
	if (!project) throw new Error("the fixture project is not persisted");
	return project.id;
}

async function routeWorkspaceLists(
	page: Page,
	answer: (params: { projectId?: string; includeDiffStats?: boolean }) => "pass" | "fail" | "hold",
) {
	const held: (() => void)[] = [];
	const sockets: { close: () => Promise<void> }[] = [];
	await page.routeWebSocket(/\/ws(?:\?|$)/, (browserSocket) => {
		const serverSocket = browserSocket.connectToServer();
		sockets.push(browserSocket);
		browserSocket.onMessage((message) => {
			const frame = parseWsFrame(message);
			const params = (frame?.params ?? {}) as { projectId?: string; includeDiffStats?: boolean };
			const verdict = frame?.method === "workspace.list" ? answer(params) : "pass";
			if (verdict === "fail") {
				browserSocket.send(
					JSON.stringify({ id: frame?.id, ok: false, error: "git worktree list failed" }),
				);
			} else if (verdict === "hold") {
				held.push(() => serverSocket.send(message));
			} else serverSocket.send(message);
		});
		serverSocket.onMessage((message) => browserSocket.send(message));
	});
	return {
		release: () => {
			for (const send of held.splice(0)) send();
		},
		dropSocket: async () => {
			for (const socket of sockets.splice(0)) await socket.close();
		},
	};
}

test("a project whose workspace list fails says so with Retry and its cause, and Retry, re-expanding or a reconnect load it", async ({
	page,
}) => {
	await openFixtureProject(page);
	const projectId = fixtureProjectId();
	let failures = 0;
	let requests = 0;
	const route = await routeWorkspaceLists(page, (params) => {
		if (params.projectId !== projectId || params.includeDiffStats !== false) return "pass";
		requests += 1;
		if (failures === 0) return "pass";
		failures -= 1;
		return "fail";
	});
	const failure = page.getByTestId("workspace-list-error");
	const reloadFailing = async () => {
		failures = 1;
		await page.reload();
		await expect(failure).toBeVisible();
		await expect(defaultWorkspaceRow(page)).toHaveCount(0);
	};

	await reloadFailing();
	await expect(failure).toContainText("Couldn't load workspaces");
	await failure.getByTestId("workspace-list-error-message").hover();
	await expect(page.getByRole("tooltip")).toContainText("git worktree list failed");
	const settled = requests;
	await page.waitForTimeout(500);
	expect(requests).toBe(settled);
	await failure.getByTestId("workspace-list-retry").click();
	await expect(defaultWorkspaceRow(page)).toBeVisible();
	await expect(failure).toHaveCount(0);

	await reloadFailing();
	const expand = page.getByTestId("project-expand").first();
	await expand.click();
	await expect(failure).toHaveCount(0);
	await expand.click();
	await expect(defaultWorkspaceRow(page)).toBeVisible();

	await reloadFailing();
	await route.dropSocket();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(defaultWorkspaceRow(page)).toBeVisible();
	await expect(failure).toHaveCount(0);
});

test("a project's workspace rows appear without waiting for their diff stats", async ({ page }) => {
	await openFixtureProject(page);
	const projectId = fixtureProjectId();
	let statsRequests = 0;
	const route = await routeWorkspaceLists(page, (params) => {
		if (params.projectId !== projectId || params.includeDiffStats === false) return "pass";
		statsRequests += 1;
		return "hold";
	});
	await page.reload();
	await expect(defaultWorkspaceRow(page)).toBeVisible();
	await expect.poll(() => statsRequests).toBeGreaterThan(0);
	route.release();
});
