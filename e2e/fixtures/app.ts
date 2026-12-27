import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { SessionSummary, Workspace } from "@thinkrail/contracts";
import { removeTree } from "@thinkrail/shared/removeTree";
import {
	isRealCentralE2e,
	preserveStagedCentralArtifact,
	removeCentralModeLocalSeeds,
	writeE2eAgentSettings,
} from "./centralAgent";
import { git, gitQuiet, gitText } from "./git";
import {
	E2E_CENTRAL_ARTIFACT,
	E2E_CENTRAL_LOG,
	E2E_CENTRAL_STATE,
	E2E_DATA_DIR,
	E2E_FIXTURE_REPO,
	E2E_GH_LOG,
	E2E_GH_SCENARIO,
	E2E_PI_AGENT_DIR,
	E2E_PI_MODELS_SEED,
	E2E_PICK_DIR_POINTER,
	E2E_PLAIN_DIR,
} from "./paths";
import { fixtureRepoHealthy, seedFixtureRepo } from "./repo";
import { baselineExtensionSources } from "./standaloneExtensions";
import { E2eWire } from "./wire";

export const PHONE_VIEWPORT = { width: 390, height: 780 } as const;

/** Gives the context's pages the Linux keyboard platform CI reports, for a test of Ctrl/Alt chords or their labels. */
export async function useLinuxKeyboard(page: Page): Promise<void> {
	await page.context().addInitScript(() => {
		Object.defineProperty(Navigator.prototype, "platform", { get: () => "Linux x86_64" });
	});
}

/** A chord's keys as the page's platform writes them, e.g. ⌃⌥I on Apple and Ctrl Alt I elsewhere. */
export async function keysPattern(
	page: Page,
	apple: readonly string[],
	other: readonly string[],
): Promise<RegExp> {
	const mac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? ""));
	return new RegExp((mac ? apple : other).join("\\s*"));
}

export async function pressPlatformShortcut(page: Page, key: string): Promise<void> {
	const apple = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? ""));
	await page.keyboard.press(`${apple ? "Meta" : "Control"}+${key}`);
}

export async function hideAuxiliaryWorkbench(page: Page): Promise<void> {
	for (const [testId, shortcut] of [
		["left-stack", "B"],
		["right-stack", "J"],
		["bottom-panel", "Shift+J"],
	] as const) {
		const panel = page.getByTestId(testId);
		if ((await panel.count()) === 0) continue;
		await pressPlatformShortcut(page, shortcut);
		await expect(panel).toHaveCount(0);
	}
}

function resetState(): void {
	rmSync(join(E2E_DATA_DIR, "projects.json"), { force: true });
	rmSync(join(E2E_DATA_DIR, "turns.json"), { force: true });
	removeTree(join(E2E_DATA_DIR, "reviews"));
	removeTree(join(E2E_DATA_DIR, "artifacts"));
	removeTree(join(E2E_DATA_DIR, "resource-history"));
	removeTree(join(E2E_DATA_DIR, "worktrees"));
	removeTree(join(E2E_PI_AGENT_DIR, "sessions"));
	if (isRealCentralE2e()) {
		preserveStagedCentralArtifact();
		writeE2eAgentSettings();
		removeCentralModeLocalSeeds();
	} else {
		rmSync(E2E_CENTRAL_ARTIFACT, { force: true });
		const modelsPath = join(E2E_PI_AGENT_DIR, "models.json");
		if (existsSync(E2E_PI_MODELS_SEED)) copyFileSync(E2E_PI_MODELS_SEED, modelsPath);
		else rmSync(modelsPath, { force: true });
		rmSync(`${modelsPath}.bak`, { force: true });
	}
	writeFileSync(E2E_CENTRAL_STATE, "");
	rmSync(E2E_CENTRAL_LOG, { force: true });

	if (!fixtureRepoHealthy()) seedFixtureRepo();

	try {
		const head = gitText(E2E_FIXTURE_REPO, "symbolic-ref", "--short", "HEAD").trim();
		if (head !== "main") {
			gitQuiet(E2E_FIXTURE_REPO, "checkout", "-f", "main");
		}
	} catch {}

	try {
		gitQuiet(E2E_FIXTURE_REPO, "remote", "remove", "origin");
	} catch {}
	for (const key of ["core.sshCommand", "ssh.variant"]) {
		try {
			gitQuiet(E2E_FIXTURE_REPO, "config", "--unset-all", key);
		} catch {}
	}
	rmSync(E2E_GH_SCENARIO, { force: true });
	rmSync(E2E_GH_LOG, { force: true });

	git(E2E_FIXTURE_REPO, "worktree", "prune");
	for (let sweep = 0; sweep < 2; sweep += 1) {
		const branches = gitText(
			E2E_FIXTURE_REPO,
			"for-each-ref",
			"--format=%(refname:short)",
			"refs/heads",
		)
			.split("\n")
			.map((b) => b.trim())
			.filter((b) => b && b !== "main");
		if (branches.length === 0) break;
		for (const branch of branches) {
			try {
				gitQuiet(E2E_FIXTURE_REPO, "branch", "-D", branch);
			} catch {}
		}
	}

	rmSync(join(E2E_DATA_DIR, "workspaces.json"), { force: true });
	resetChats();
	resetInstalledExtensions();

	writeFileSync(E2E_PICK_DIR_POINTER, E2E_FIXTURE_REPO);
}

function resetInstalledExtensions(): void {
	const file = join(E2E_DATA_DIR, "extensions.json");
	let declared: unknown = [];
	try {
		declared = JSON.parse(readFileSync(file, "utf8")).extensions ?? [];
	} catch {
		return;
	}
	const baseline = baselineExtensionSources();
	if (JSON.stringify(declared) === JSON.stringify(baseline)) return;
	writeFileSync(file, `${JSON.stringify({ extensions: baseline }, null, 2)}\n`);
}

function resetChats(): void {
	const file = join(E2E_DATA_DIR, "chats.json");
	let container: unknown = null;
	try {
		container = JSON.parse(readFileSync(file, "utf8")).container ?? null;
	} catch {}
	removeTree(join(E2E_DATA_DIR, "chats"));
	if (!container) {
		rmSync(file, { force: true });
		return;
	}
	mkdirSync(join(E2E_DATA_DIR, "chats"), { recursive: true });
	const staged = `${file}.reset`;
	writeFileSync(staged, `${JSON.stringify({ version: 1, container, chats: [] })}\n`);
	renameSync(staged, file);
}

export async function stagePlainFolder(): Promise<string> {
	await disposeLiveWork();
	resetState();
	rmSync(E2E_PLAIN_DIR, { recursive: true, force: true });
	mkdirSync(E2E_PLAIN_DIR, { recursive: true });
	writeFileSync(join(E2E_PLAIN_DIR, "notes.txt"), "hello from a plain folder\n");
	writeFileSync(E2E_PICK_DIR_POINTER, E2E_PLAIN_DIR);
	return E2E_PLAIN_DIR;
}

export function loadPersistedWorkspaces(): Workspace[] {
	try {
		return JSON.parse(readFileSync(join(E2E_DATA_DIR, "workspaces.json"), "utf8")) as Workspace[];
	} catch {
		return [];
	}
}

async function disposeLiveWork(): Promise<void> {
	const workspaces = loadPersistedWorkspaces();
	if (workspaces.length === 0) return;
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("The fixture reset needs the project's host baseURL");
	const hostUrl = new URL(baseURL);
	const port = Number(hostUrl.port) || (hostUrl.protocol === "https:" ? 443 : 80);
	const wire = await E2eWire.connect(port);
	try {
		for (const workspace of workspaces) {
			const sessions: SessionSummary[] = await wire.request(
				"session.list",
				{ workspaceId: workspace.id },
				30_000,
			);
			for (const session of sessions) {
				if (session.live) {
					await wire.request("session.dispose", { sessionId: session.sessionId }, 30_000);
				}
			}
			const { tabs } = await wire.request("terminal.list", { workspaceId: workspace.id }, 30_000);
			for (const tab of tabs) {
				await wire.request(
					"terminal.close",
					{ workspaceId: workspace.id, tabKey: tab.tabKey, force: true },
					30_000,
				);
			}
		}
	} finally {
		wire.close();
	}
}

const SLOW_HOST_STEP_MS = 15_000;
const SHELL_PROMPT_END = /[$%#>]\s*$/;
const SHELL_PROMPT_WAIT_MS = 3_000;

export async function createWorkspaceViaDialog(page: Page): Promise<Workspace> {
	const before = new Set(loadPersistedWorkspaces().map((w) => w.id));
	const dialog = page.getByTestId("new-workspace-dialog");
	await expect(async () => {
		if (!(await dialog.isVisible())) await page.getByTestId("add-workspace").first().click();
		await expect(dialog).toBeVisible({ timeout: 5_000 });
	}).toPass({ timeout: 30_000 });
	await page.getByTestId("create-workspace").click();
	await expect(dialog).toBeHidden({ timeout: SLOW_HOST_STEP_MS });
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]').first()).toBeVisible({
		timeout: SLOW_HOST_STEP_MS,
	});
	const created = loadPersistedWorkspaces().find((w) => !before.has(w.id) && w.kind !== "default");
	if (!created) throw new Error("Workspace was not persisted after creation");
	return created;
}

export async function resetApp(): Promise<void> {
	await disposeLiveWork();
	resetState();
}

export async function openAppFresh(page: Page): Promise<void> {
	await resetApp();
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
}

export async function openFixtureProject(page: Page): Promise<void> {
	await openAppFresh(page);
	await page.getByTestId("add-project-menu").click();
	await page.getByTestId("menu-open-project").click();
	await expect(page.getByTestId("project-item").first()).toBeVisible({
		timeout: SLOW_HOST_STEP_MS,
	});
	await expect(page.getByTestId("welcome")).toBeVisible();
	await expect(defaultWorkspaceRow(page)).toBeVisible({ timeout: SLOW_HOST_STEP_MS });
}

export async function enterDefaultWorkspace(page: Page): Promise<void> {
	await page.getByTestId("welcome-action").filter({ hasText: "Work in project folder" }).click();
	await expect(defaultWorkspaceRow(page)).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("center-tabs")).toBeVisible();
}

// Use this helper when a pane must be visible; rail controls toggle on each click, and the app may reveal a tool itself between the read and the click. "files" means Files in All mode, "changes" Files in Changed mode.
export async function revealWorkbenchTool(
	page: Page,
	tool:
		| "projects"
		| "specs"
		| "files"
		| "changes"
		| "review"
		| "plan"
		| "artifacts"
		| "context"
		| "resources",
): Promise<void> {
	const railTool = tool === "changes" ? "files" : tool;
	const control = page.getByTestId(`tool-rail-${railTool}`);
	await expect(control).toBeVisible();
	await expect(async () => {
		if ((await control.getAttribute("aria-pressed")) !== "true") await control.click();
		await expect(control).toHaveAttribute("aria-pressed", "true", { timeout: 2_000 });
	}).toPass();
	if (railTool !== "files") return;
	const mode = page.getByTestId(tool === "changes" ? "files-mode-changed" : "files-mode-all");
	if ((await mode.getAttribute("aria-pressed")) !== "true") await mode.click();
	await expect(mode).toHaveAttribute("aria-pressed", "true");
}

export async function openPersistedChat(page: Page, title: string): Promise<void> {
	const chatTab = page
		.locator('[data-testid="editor-tab"][data-kind="chat"]')
		.filter({ hasText: title });
	const historyButton = page.getByTestId("chat-history").first();
	const historyItem = page.getByTestId("closed-chat-item").filter({ hasText: title });
	const clickUnlessOpened = async (target: Locator) => {
		try {
			await target.click({ timeout: 5_000 });
		} catch (error) {
			if (!(await chatTab.isVisible())) throw error;
		}
	};

	await expect
		.poll(async () => (await chatTab.isVisible()) || (await historyButton.isVisible()), {
			timeout: 30_000,
		})
		.toBe(true);
	if (await chatTab.isVisible()) return;

	await clickUnlessOpened(historyButton);
	if (await chatTab.isVisible()) return;
	await expect
		.poll(async () => (await chatTab.isVisible()) || (await historyItem.isVisible()), {
			timeout: 30_000,
		})
		.toBe(true);
	if (await chatTab.isVisible()) return;

	await clickUnlessOpened(historyItem);
	await expect(chatTab).toBeVisible({ timeout: 30_000 });
}

export async function revealFirstProjectWorkspaces(page: Page): Promise<void> {
	const expand = page.getByTestId("project-expand").first();
	await expect(expand).toBeVisible();
	if ((await expand.getAttribute("data-expanded")) !== "true") await expand.click();
}

export async function openPeerApp(page: Page): Promise<void> {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await revealFirstProjectWorkspaces(page);
}

export async function openPeerPage(context: BrowserContext): Promise<Page> {
	const page = await context.newPage();
	await openPeerApp(page);
	return page;
}

export function defaultWorkspaceRow(page: Page): Locator {
	return page.locator('[data-testid="workspace-item"][data-kind="default"]');
}

export function worktreeRows(page: Page): Locator {
	return page.locator('[data-testid="workspace-item"]:not([data-kind="default"])');
}

export function worktreeRow(page: Page, name: string): Locator {
	return worktreeRows(page).filter({
		has: page.getByTestId("workspace-name").getByText(name, { exact: true }),
	});
}

export async function setWindowFocus(page: Page, focused: boolean): Promise<void> {
	await page.evaluate((value) => {
		Object.defineProperty(document, "hasFocus", { configurable: true, value: () => value });
		window.dispatchEvent(new Event(value ? "focus" : "blur"));
	}, focused);
}

export function activeWorktreeRow(page: Page): Locator {
	return worktreeRows(page).and(page.locator('[data-active="true"]'));
}

export async function openWorkspaceMenu(row: Locator): Promise<void> {
	await row.hover();
	await row.getByTestId("workspace-menu").click();
}

export async function goProjectHome(page: Page): Promise<void> {
	await page.getByTestId("project-item").first().getByText("sample-project").click();
	await expect(page.getByTestId("welcome")).toBeVisible();
}

export async function openChatMenu(page: Page): Promise<Locator> {
	await page.getByTestId("chat-header-more").filter({ visible: true }).first().click();
	const menu = page.getByTestId("chat-header-menu");
	await expect(menu).toBeVisible();
	return menu;
}

export async function expectResourcesCount(
	page: Page,
	count: string,
	timeout?: number,
): Promise<void> {
	await expect(
		page.getByTestId("chat-header-more").filter({ visible: true }).first(),
	).toHaveAttribute("data-resources-active", count, timeout ? { timeout } : {});
}

export async function keepComposerFull(page: Page): Promise<void> {
	await page.addInitScript(() => {
		localStorage.setItem(`thinkrail-composer-collapse:${location.origin}`, "false");
	});
}

export async function openWorkspaceChat(page: Page): Promise<Workspace> {
	await openFixtureProject(page);
	let workspace: Workspace | undefined;
	await expect(async () => {
		if ((await worktreeRows(page).count()) === 0) {
			workspace = await createWorkspaceViaDialog(page);
		}
		await worktreeRows(page).first().getByRole("treeitem").click();
		await expect(activeWorktreeRow(page)).toHaveCount(1, {
			timeout: 5_000,
		});
	}).toPass({ timeout: 30_000 });
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(1);
	await expect(page.getByTestId("chat-input")).toBeVisible();
	workspace ??= loadPersistedWorkspaces().find((candidate) => candidate.kind !== "default");
	if (!workspace) throw new Error("Workspace chat opened without a persisted worktree");
	return workspace;
}

export async function waitForAgentSettled(page: Page, timeout = 90_000): Promise<void> {
	const chatScroll = page.getByTestId("chat-scroll");
	const responseSurface = page.locator(
		'[data-testid="chat-message"][data-role="assistant"], [data-testid="activity-group"], [data-testid="activity-step"], [data-testid="review-package-summary"]',
	);
	await expect
		.poll(
			async () =>
				(await chatScroll.getAttribute("data-streaming")) === "true" ||
				(await responseSurface.count()) > 0,
			{ timeout },
		)
		.toBe(true);
	await expect(chatScroll).toHaveAttribute("data-streaming", "false", { timeout });
}

export async function openChatAndSend(page: Page, prompt: string): Promise<void> {
	await openWorkspaceChat(page);
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

export function routineActivityRows(page: Page): Locator {
	return page.locator(
		'[data-testid="thinking-group"], [data-testid="activity-group"], [data-testid="activity-step"]',
	);
}

export async function expandAllRoutineGroups(page: Page): Promise<void> {
	const collapsed = page.locator(
		'[data-testid="thinking-group"][data-expanded="false"], [data-testid="activity-group"][data-expanded="false"]',
	);
	while ((await collapsed.count()) > 0) {
		await collapsed.first().getByRole("button").first().click();
	}
}

export async function expandActivityStep(page: Page, tool: string): Promise<Locator> {
	await expandAllRoutineGroups(page);
	const step = page.locator(`[data-testid="activity-step"][data-tool="${tool}"]`).first();
	await expect(step).toBeVisible();
	if ((await step.getAttribute("data-expanded")) !== "true") {
		await step.getByTestId("activity-step-toggle").click();
		await expect(step).toHaveAttribute("data-expanded", "true");
	}
	return step;
}

/** Waits for the agent to settle, then expands its first step that used `tool`. */
export async function expandToolStep(page: Page, tool: string): Promise<Locator> {
	await waitForAgentSettled(page);
	return expandActivityStep(page, tool);
}

export function settingsDialog(page: Page): Locator {
	return page.getByTestId("settings-dialog");
}

export async function openSettingsSection(page: Page, section: string): Promise<Locator> {
	const dialog = settingsDialog(page);
	if (!(await dialog.isVisible())) await page.getByTestId("open-settings").click();
	const tab = page.getByTestId(`settings-nav-${section}`);
	await tab.click();
	await expect(tab).toHaveAttribute("data-active", "true");
	return dialog;
}

/** Closes Settings with its Close button: Esc steps back through the field and section list first. */
export async function closeSettings(page: Page): Promise<void> {
	const dialog = settingsDialog(page);
	if (!(await dialog.isVisible())) return;
	await dialog.getByRole("button", { name: "Close", exact: true }).click();
	await expect(dialog).toBeHidden();
}

/** Opens an `aria-expanded` disclosure (a Settings theme list, layout Advanced, …) unless it is already open. */
export async function expandDisclosure(toggle: Locator): Promise<void> {
	await expect(toggle).toBeVisible();
	if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export function modelGroupToggle(page: Page, provider: string): Locator {
	return page.locator(`[data-testid="model-group-toggle"][data-provider="${provider}"]`);
}

/**
 * Model pickers collapse every provider group except the current model's, so an option of another
 * provider renders only once its group is expanded.
 */
export async function expandModelGroup(page: Page, provider: string): Promise<void> {
	await expandDisclosure(modelGroupToggle(page, provider));
}

/**
 * Waits until an open picker has rendered its catalog — its provider groups, or the empty-catalog
 * hint — first unfolding a composer picker's pinned/recent shortlist. An absent group is then
 * evidence, not a not-yet-rendered list.
 */
export async function revealModelGroups(page: Page): Promise<void> {
	const showAll = page.getByTestId("model-show-all");
	const groups = page.getByTestId("model-group-toggle");
	const empty = page.getByText("No models to show.", { exact: false });
	await expect(showAll.or(groups).or(empty).first()).toBeVisible();
	if (await showAll.isVisible()) await showAll.click();
	await expect(groups.or(empty).first()).toBeVisible();
}

export function visibleTerminal(page: Page): Locator {
	return page.locator('[data-testid="terminal-instance"][data-visible="true"]');
}

export function visibleTerminalScreen(page: Page): Locator {
	return visibleTerminal(page).locator(".xterm-rows");
}

export function pseudoBackgroundColor(element: Locator, pseudo: string): Promise<string> {
	return element.evaluate(
		(node, pseudoElement) => getComputedStyle(node, pseudoElement).backgroundColor,
		pseudo,
	);
}

export async function waitTerminalReady(page: Page): Promise<void> {
	await expect(visibleTerminal(page)).toHaveAttribute("data-ready", "true");
}

export async function openTerminal(page: Page): Promise<void> {
	const tabs = page.getByTestId("terminal-tab");
	const previousCount = await tabs.count();
	await page.getByTestId("terminal-add").click();
	await expect(tabs).toHaveCount(previousCount + 1);
	await waitTerminalReady(page);
}

export async function waitShellPrompt(page: Page): Promise<void> {
	await expect
		.poll(
			() =>
				visibleTerminalScreen(page).evaluate(
					(rows) =>
						[...rows.children]
							.map((row) => row.textContent ?? "")
							.filter((text) => text.trim() !== "")
							.at(-1) ?? "",
				),
			{ timeout: SHELL_PROMPT_WAIT_MS },
		)
		.toMatch(SHELL_PROMPT_END)
		.catch(() => {});
}

export async function runInTerminal(page: Page, command: string): Promise<void> {
	await waitShellPrompt(page);
	await visibleTerminal(page).locator(".xterm-helper-textarea").focus();
	await page.keyboard.type(command);
	await page.keyboard.press("Enter");
}
