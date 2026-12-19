import { expect, type Page, test } from "@playwright/test";
import {
	closeSettings,
	createWorkspaceViaDialog,
	enterDefaultWorkspace,
	openFixtureProject,
	openSettingsSection,
	openWorkspaceMenu,
	waitTerminalReady,
	worktreeRows,
} from "./fixtures/app";
import { installChannelHold } from "./fixtures/channelHold";
import { E2eWire } from "./fixtures/wire";

async function openSubagentSettings(page: Page): Promise<void> {
	await openSettingsSection(page, "subagents");
	await expect(page.getByTestId("settings-subagents")).toBeVisible();
}

async function openAgentSettings(page: Page): Promise<void> {
	await openSettingsSection(page, "agents");
	await expect(page.getByTestId("settings-agents")).toBeVisible();
}

function controls(page: Page) {
	return {
		global: page.getByTestId("subagents-global-toggle"),
		choice: page.getByTestId("subagents-workspace-toggle"),
		useGlobal: page.getByTestId("subagents-workspace-global"),
		on: page.getByTestId("subagents-workspace-on"),
		off: page.getByTestId("subagents-workspace-off"),
		overrideRow: page.getByTestId("subagents-workspace-row"),
		resetOverride: page.getByTestId("settings-reset-subagents-workspace"),
		globalLimit: page.getByTestId("subagent-limit-global-input"),
		workspaceLimit: page.getByTestId("subagent-limit-workspace-input"),
		limitRow: page.getByTestId("subagent-limit-workspace-row"),
		resetLimit: page.getByTestId("settings-reset-subagents-workspace-limit"),
		globalReadOnly: page.getByTestId("subagents-access-global-read-only"),
		globalEdit: page.getByTestId("subagents-access-global-edit"),
		globalVerify: page.getByTestId("subagents-access-global-verify"),
		accessVerify: page.getByTestId("subagents-workspace-access-verify"),
		strongestModel: page.getByTestId("subagents-strongest-model"),
		fastModel: page.getByTestId("subagents-fast-model"),
		advisorModel: page.getByTestId("subagents-advisor-model"),
		checksInput: page.getByTestId("subagents-checks-input"),
		checksSave: page.getByTestId("subagents-checks-save"),
		checksDetect: page.getByTestId("subagents-checks-detect"),
		resetGlobalAccess: page.getByTestId("settings-reset-subagents-access"),
		accessRow: page.getByTestId("subagents-workspace-access-row"),
		accessGlobal: page.getByTestId("subagents-workspace-access-global"),
		accessReadOnly: page.getByTestId("subagents-workspace-access-read-only"),
		accessEdit: page.getByTestId("subagents-workspace-access-edit"),
		resetAccess: page.getByTestId("settings-reset-subagents-workspace-access"),
		depth: page.getByTestId("subagents-depth-global-input"),
		background: page.getByTestId("subagents-background-global-toggle"),
		treeTurns: page.getByTestId("subagents-tree-turns-global-input"),
		treeTurnsMax: page.getByTestId("subagents-tree-turns-max-input"),
		treeCost: page.getByTestId("subagents-tree-cost-global-input"),
		hostLimit: page.getByTestId("subagents-host-limit-input"),
		workspaceDepth: page.getByTestId("subagents-workspace-depth-input"),
		workspaceDepthRow: page.getByTestId("subagents-workspace-depth-row"),
		workspaceBackgroundOff: page.getByTestId("subagents-workspace-background-off"),
		workspaceBackgroundRow: page.getByTestId("subagents-workspace-background-row"),
		workspaceTurnsRow: page.getByTestId("subagents-workspace-tree-turns-row"),
		workspaceTurnsCustom: page.getByTestId("subagents-workspace-tree-turns-custom"),
		workspaceTurnsOff: page.getByTestId("subagents-workspace-tree-turns-off"),
		workspaceTurns: page.getByTestId("subagents-workspace-tree-turns-input"),
		workspaceCostRow: page.getByTestId("subagents-workspace-tree-cost-row"),
		workspaceCostCustom: page.getByTestId("subagents-workspace-tree-cost-custom"),
		workspaceCost: page.getByTestId("subagents-workspace-tree-cost-input"),
	};
}

const LIMIT_RESETS = [
	"settings-reset-subagents-workspace-depth",
	"settings-reset-subagents-workspace-background",
	"settings-reset-subagents-workspace-tree-turns",
	"settings-reset-subagents-workspace-tree-cost",
	"settings-reset-subagents-depth",
	"settings-reset-subagents-background",
	"settings-reset-subagents-tree-turns",
	"settings-reset-subagents-tree-turns-max",
	"settings-reset-subagents-tree-cost",
	"settings-reset-subagents-host-limit",
];

const MODEL_RESETS = [
	"settings-reset-subagents-strongest-model",
	"settings-reset-subagents-fast-model",
	"settings-reset-subagents-advisor-model",
];

async function restoreSubagentBaseline(page: Page): Promise<void> {
	if (page.isClosed()) return;
	await closeSettings(page);
	await openSubagentSettings(page);
	const current = controls(page);
	if ((await current.global.getAttribute("data-active")) !== "true") {
		await current.global.click();
		await expect(current.global).toHaveAttribute("data-active", "true");
	}
	for (const reset of [
		current.resetOverride,
		current.resetLimit,
		current.resetAccess,
		current.resetGlobalAccess,
		...[...LIMIT_RESETS, ...MODEL_RESETS].map((id) => page.getByTestId(id)),
	]) {
		if ((await reset.count()) > 0) {
			await reset.click();
			await expect(reset).toHaveCount(0);
		}
	}
	if ((await current.globalLimit.inputValue()) !== "4") {
		await current.globalLimit.fill("4");
		await current.globalLimit.press("Enter");
		await expect(current.workspaceLimit).toHaveAttribute("placeholder", "4");
	}
	await closeSettings(page);
}

async function enableAgentRoles(page: Page): Promise<void> {
	await closeSettings(page);
	await openAgentSettings(page);
	for (const name of ["scout", "worker"]) {
		const toggle = page.getByTestId(`agent-toggle-${name}`);
		if ((await toggle.getAttribute("data-active")) === "false") await toggle.click();
		await expect(toggle).toHaveAttribute("data-active", "true");
	}
}

test("an agent switch renders only the authoritative push and persists across reload", async ({
	page,
}) => {
	const channelHold = await installChannelHold(page);
	let release = () => {};
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await enableAgentRoles(page);
		const builtins = page.getByTestId("agents-group-builtin");
		await expect(builtins.getByTestId("agent-row-scout")).toBeVisible();
		await expect(
			page.getByTestId("agents-group-personal").getByTestId("agent-row-echo"),
		).toBeVisible();
		await expect(builtins.getByTestId("agent-capabilities-scout")).toHaveText(
			"Read only · Starts no subagents · No background commands",
		);
		await expect(builtins.getByTestId("agent-capabilities-worker")).toHaveText(
			"Edit · Starts subagents 1 level down · Background commands",
		);
		const toggle = page.getByTestId("agent-toggle-scout");

		const held = channelHold.arm("settings.changed");
		release = held.release;
		await toggle.click();
		await held.held;
		await expect(toggle).toHaveAttribute("data-active", "true");
		release();
		await expect(toggle).toHaveAttribute("data-active", "false");

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openAgentSettings(page);
		await expect(toggle).toHaveAttribute("data-active", "false");
	} finally {
		release();
		if (!page.isClosed()) await enableAgentRoles(page);
	}
});

test("two windows disabling different roles from the same snapshot both converge", async ({
	page,
	context,
}) => {
	const releases: (() => void)[] = [];
	let peer: Page | undefined;
	try {
		await openFixtureProject(page);
		await enableAgentRoles(page);
		peer = await context.newPage();
		const peerHold = await installChannelHold(peer);
		await peer.goto(page.url());
		await expect(peer.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openAgentSettings(peer);
		await expect(peer.getByTestId("agent-toggle-scout")).toHaveAttribute("data-active", "true");

		const first = peerHold.arm("settings.changed");
		releases.push(first.release);
		await page.getByTestId("agent-toggle-scout").click();
		await first.held;
		const second = peerHold.arm("settings.changed");
		releases.push(second.release);
		await peer.getByTestId("agent-toggle-worker").click();
		await second.held;
		first.release();
		second.release();
		for (const client of [page, peer]) {
			for (const name of ["scout", "worker"]) {
				await expect(client.getByTestId(`agent-toggle-${name}`)).toHaveAttribute(
					"data-active",
					"false",
				);
			}
		}
	} finally {
		for (const release of releases) release();
		await peer?.close();
		if (!page.isClosed()) await enableAgentRoles(page);
	}
});

test("agent availability controls are inaccessible while disconnected and return after reconnect", async ({
	page,
}) => {
	let offline = false;
	let disconnect = async () => {};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		if (offline) {
			void browser.close({ code: 1012, reason: "Offline availability probe" });
			return;
		}
		const server = browser.connectToServer();
		disconnect = () => browser.close({ code: 1012, reason: "Offline availability probe" });
		browser.onMessage((message) => server.send(message));
		server.onMessage((message) => browser.send(message));
	});
	try {
		await openFixtureProject(page);
		await openAgentSettings(page);
		const toggle = page.getByTestId("agent-toggle-scout");
		const refresh = page.getByTestId("agents-refresh");
		await expect(toggle).toBeEnabled();
		await expect(refresh).toBeEnabled();
		offline = true;
		await disconnect();
		await expect(page.getByTestId("connection-status")).not.toHaveAttribute(
			"data-status",
			"connected",
		);
		await expect(toggle).toHaveCount(0);
		await expect(refresh).toHaveCount(0);
		await expect(page.getByTestId("settings-nav-agents")).toHaveCount(0);
	} finally {
		offline = false;
	}
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(page.getByTestId("settings-agents")).toBeVisible();
	await expect(page.getByTestId("agent-toggle-scout")).toBeEnabled();
	await expect(page.getByTestId("agents-refresh")).toBeEnabled();
});

test("a maximal unbroken workspace name stays contained on a phone-sized settings pane", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	const row = worktreeRows(page).first();
	const longName = "W".repeat(60);
	await openWorkspaceMenu(row);
	await page.getByTestId("workspace-rename").click();
	const input = row.getByRole("textbox", { name: "Workspace name" });
	await input.fill(longName);
	await input.press("Enter");
	await expect(row.getByTestId("workspace-name")).toHaveText(longName);

	await page.setViewportSize({ width: 390, height: 780 });
	await openSubagentSettings(page);
	const heading = page.getByTestId("subagents-workspace-heading");
	await expect(heading).toContainText(longName);
	for (const element of [heading, page.getByTestId("settings-subagents")]) {
		expect(await element.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
	}
});

test("without a workspace only the global settings show, with a line about workspace overrides", async ({
	page,
}) => {
	await openFixtureProject(page);
	await openSubagentSettings(page);
	const current = controls(page);
	await expect(current.global).toBeVisible();
	await expect(current.globalLimit).toBeVisible();
	await expect(page.getByTestId("subagents-workspace-heading")).toHaveCount(0);
	await expect(page.getByTestId("subagents-workspace-hint")).toHaveText(
		"Workspace overrides appear when a workspace is open.",
	);
	await closeSettings(page);
});

test("global and workspace subagent switches converge from authoritative pushes", async ({
	page,
	context,
}) => {
	const channelHold = await installChannelHold(page);
	let releaseGlobal = () => {};
	let releaseWorkspace = () => {};
	let peer: Page | undefined;
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await restoreSubagentBaseline(page);

		peer = await context.newPage();
		await peer.goto(page.url());
		await expect(peer.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await openSubagentSettings(peer);
		const source = controls(page);
		const observer = controls(peer);
		await expect(source.global).toHaveAttribute("data-active", "true");
		await expect(source.useGlobal).toHaveAttribute("aria-selected", "true");
		await expect(source.overrideRow).not.toHaveAttribute("data-changed");
		await expect(source.overrideRow).toContainText("now on");

		const globalFrame = channelHold.arm("settings.changed");
		releaseGlobal = globalFrame.release;
		await source.global.click();
		await globalFrame.held;
		await expect(source.global).toHaveAttribute("data-active", "true");
		await expect(observer.global).toHaveAttribute("data-active", "false");
		releaseGlobal();
		await expect(source.global).toHaveAttribute("data-active", "false");
		await expect(source.useGlobal).toHaveAttribute("aria-selected", "true");
		await expect(source.overrideRow).toContainText("now off");

		const workspaceFrame = channelHold.arm("workspace.updated");
		releaseWorkspace = workspaceFrame.release;
		await source.on.click();
		await workspaceFrame.held;
		await expect(source.useGlobal).toHaveAttribute("aria-selected", "true");
		await expect(observer.on).toHaveAttribute("aria-selected", "true");
		await expect(observer.overrideRow).toHaveAttribute("data-changed", "true");
		releaseWorkspace();
		await expect(source.on).toHaveAttribute("aria-selected", "true");
		await expect(source.overrideRow).toHaveAttribute("data-changed", "true");

		await source.global.click();
		await source.off.click();
		for (const current of [source, observer]) {
			await expect(current.global).toHaveAttribute("data-active", "true");
			await expect(current.off).toHaveAttribute("aria-selected", "true");
			await expect(current.overrideRow).toHaveAttribute("data-changed", "true");
			await expect(current.workspaceLimit).toBeDisabled();
		}

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await expect(source.global).toHaveAttribute("data-active", "true");
		await expect(source.off).toHaveAttribute("aria-selected", "true");

		await source.resetOverride.click();
		for (const current of [source, observer]) {
			await expect(current.useGlobal).toHaveAttribute("aria-selected", "true");
			await expect(current.overrideRow).not.toHaveAttribute("data-changed");
			await expect(current.workspaceLimit).toBeEnabled();
		}
	} finally {
		releaseGlobal();
		releaseWorkspace();
		await restoreSubagentBaseline(page).catch(() => {});
		await peer?.close();
	}
});

test("global and workspace subagent limits persist, inherit, and converge across clients", async ({
	page,
	context,
}) => {
	let peer: Page | undefined;
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await restoreSubagentBaseline(page);
		peer = await context.newPage();
		await peer.goto(page.url());
		await expect(peer.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await openSubagentSettings(peer);
		const source = controls(page);
		const observer = controls(peer);

		await expect(source.globalLimit).toHaveValue("4");
		await expect(source.workspaceLimit).toHaveValue("");
		await expect(source.workspaceLimit).toHaveAttribute("placeholder", "4");
		await expect(source.limitRow).not.toHaveAttribute("data-changed");

		await source.globalLimit.fill("0");
		await expect(source.globalLimit).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText("Use 1–16")).toBeVisible();
		await source.globalLimit.press("Escape");
		await expect(source.globalLimit).toHaveValue("4");
		await expect(page.getByTestId("settings-dialog")).toBeVisible();
		await source.globalLimit.fill("6");
		await source.globalLimit.press("Enter");
		await expect(observer.globalLimit).toHaveValue("6");
		await expect(observer.workspaceLimit).toHaveAttribute("placeholder", "6");

		await source.workspaceLimit.fill("2");
		await source.workspaceLimit.press("Enter");
		for (const current of [source, observer]) {
			await expect(current.workspaceLimit).toHaveValue("2");
			await expect(current.limitRow).toHaveAttribute("data-changed", "true");
		}

		await observer.resetLimit.click();
		for (const current of [source, observer]) {
			await expect(current.workspaceLimit).toHaveValue("");
			await expect(current.limitRow).not.toHaveAttribute("data-changed");
		}
		await observer.workspaceLimit.fill("2");
		await observer.workspaceLimit.press("Enter");
		await expect(source.workspaceLimit).toHaveValue("2");

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await expect(source.globalLimit).toHaveValue("6");
		await expect(source.workspaceLimit).toHaveValue("2");

		await source.workspaceLimit.selectText();
		await source.workspaceLimit.press("Backspace");
		await expect(source.workspaceLimit).toHaveValue("");
		await source.workspaceLimit.press("Enter");
		for (const current of [source, observer]) {
			await expect(current.workspaceLimit).toHaveValue("");
			await expect(current.limitRow).not.toHaveAttribute("data-changed");
		}
	} finally {
		await restoreSubagentBaseline(page).catch(() => {});
		await peer?.close();
	}
});

test("global and workspace subagent access persist, override upward, and converge across clients", async ({
	page,
	context,
}) => {
	let peer: Page | undefined;
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await restoreSubagentBaseline(page);
		peer = await context.newPage();
		await peer.goto(page.url());
		await expect(peer.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await openSubagentSettings(peer);
		const source = controls(page);
		const observer = controls(peer);

		await expect(source.globalEdit).toHaveAttribute("aria-selected", "true");
		await expect(source.accessGlobal).toHaveAttribute("aria-selected", "true");
		await expect(source.accessRow).toContainText("now Edit");
		await expect(source.resetGlobalAccess).toHaveCount(0);

		await source.globalReadOnly.click();
		for (const current of [source, observer]) {
			await expect(current.globalReadOnly).toHaveAttribute("aria-selected", "true");
			await expect(current.accessRow).toContainText("now Read only");
			await expect(current.accessRow).not.toHaveAttribute("data-changed");
		}

		await observer.accessEdit.click();
		for (const current of [source, observer]) {
			await expect(current.accessEdit).toHaveAttribute("aria-selected", "true");
			await expect(current.accessRow).toHaveAttribute("data-changed", "true");
			await expect(current.accessRow).toContainText("even when it allows more");
		}

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await expect(source.globalReadOnly).toHaveAttribute("aria-selected", "true");
		await expect(source.accessEdit).toHaveAttribute("aria-selected", "true");

		await source.off.click();
		await expect(source.accessEdit).toBeDisabled();
		await source.resetOverride.click();
		await expect(source.accessEdit).toBeEnabled();

		await source.resetAccess.click();
		await source.resetGlobalAccess.click();
		for (const current of [source, observer]) {
			await expect(current.accessGlobal).toHaveAttribute("aria-selected", "true");
			await expect(current.globalEdit).toHaveAttribute("aria-selected", "true");
			await expect(current.accessRow).not.toHaveAttribute("data-changed");
		}
	} finally {
		await restoreSubagentBaseline(page).catch(() => {});
		await peer?.close();
	}
});

test("depth, background commands, budgets and the host cap persist, override per workspace and converge", async ({
	page,
	context,
}) => {
	let peer: Page | undefined;
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await restoreSubagentBaseline(page);
		peer = await context.newPage();
		await peer.goto(page.url());
		await expect(peer.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await openSubagentSettings(peer);
		const source = controls(page);
		const observer = controls(peer);

		await expect(source.depth).toHaveValue("2");
		await expect(source.background).toHaveAttribute("data-active", "true");
		await expect(source.treeTurns).toHaveValue("200");
		await expect(source.treeTurnsMax).toHaveValue("600");
		await expect(source.treeCost).toHaveValue("");
		await expect(source.treeCost).toHaveAttribute("placeholder", "No cap");
		await expect(source.hostLimit).toHaveValue("16");
		await expect(page.getByTestId("subagents-global")).toContainText(
			"Per chat or subagent at once",
		);

		await source.depth.fill("5");
		await expect(source.depth).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText("Use 1–4")).toBeVisible();
		await source.depth.fill("3");
		await source.depth.press("Enter");
		await source.background.click();
		await source.treeTurns.selectText();
		await source.treeTurns.press("Backspace");
		await source.treeTurns.press("Enter");
		await source.treeTurnsMax.fill("900");
		await source.treeTurnsMax.press("Enter");
		await source.treeCost.fill("2.5");
		await source.treeCost.press("Enter");
		await source.hostLimit.fill("8");
		await source.hostLimit.press("Enter");
		for (const current of [source, observer]) {
			await expect(current.depth).toHaveValue("3");
			await expect(current.background).toHaveAttribute("data-active", "false");
			await expect(current.treeTurns).toHaveValue("");
			await expect(current.treeTurns).toHaveAttribute("placeholder", "Off");
			await expect(current.treeTurnsMax).toHaveValue("900");
			await expect(current.treeCost).toHaveValue("2.5");
			await expect(current.hostLimit).toHaveValue("8");
			await expect(current.workspaceDepth).toHaveAttribute("placeholder", "3");
			await expect(current.workspaceTurnsRow).toContainText("now Off");
			await expect(current.workspaceCostRow).toContainText("now $2.5");
		}

		await source.workspaceDepth.fill("4");
		await source.workspaceDepth.press("Enter");
		await source.workspaceBackgroundOff.click();
		await source.workspaceTurnsCustom.click();
		await expect(source.workspaceTurns).toHaveValue("200");
		await source.workspaceTurns.fill("1200");
		await source.workspaceTurns.press("Enter");
		await source.workspaceCostCustom.click();
		await expect(source.workspaceCost).toHaveValue("2.5");
		await source.workspaceCost.fill("12");
		await source.workspaceCost.press("Enter");
		for (const current of [source, observer]) {
			await expect(current.workspaceDepth).toHaveValue("4");
			await expect(current.workspaceDepthRow).toHaveAttribute("data-changed", "true");
			await expect(current.workspaceBackgroundOff).toHaveAttribute("aria-selected", "true");
			await expect(current.workspaceTurns).toHaveValue("1200");
			await expect(current.workspaceTurnsRow).toHaveAttribute("data-changed", "true");
			await expect(current.workspaceCost).toHaveValue("12");
			await expect(current.workspaceCostRow).toContainText("even when it allows more");
		}

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await expect(source.depth).toHaveValue("3");
		await expect(source.hostLimit).toHaveValue("8");
		await expect(source.workspaceTurns).toHaveValue("1200");

		await source.workspaceTurnsOff.click();
		await expect(observer.workspaceTurns).toHaveCount(0);
		await expect(observer.workspaceTurnsOff).toHaveAttribute("aria-selected", "true");

		await source.off.click();
		await expect(source.workspaceDepth).toBeDisabled();
		await expect(source.workspaceBackgroundOff).toBeDisabled();
		await source.resetOverride.click();
		await expect(source.workspaceDepth).toBeEnabled();

		for (const id of LIMIT_RESETS) await page.getByTestId(id).click();
		for (const current of [source, observer]) {
			await expect(current.depth).toHaveValue("2");
			await expect(current.background).toHaveAttribute("data-active", "true");
			await expect(current.treeTurns).toHaveValue("200");
			await expect(current.treeTurnsMax).toHaveValue("600");
			await expect(current.treeCost).toHaveValue("");
			await expect(current.hostLimit).toHaveValue("16");
			await expect(current.workspaceDepth).toHaveValue("");
			await expect(current.workspaceBackgroundRow).not.toHaveAttribute("data-changed");
			await expect(current.workspaceTurnsRow).not.toHaveAttribute("data-changed");
			await expect(current.workspaceCostRow).not.toHaveAttribute("data-changed");
		}
	} finally {
		await restoreSubagentBaseline(page).catch(() => {});
		await peer?.close();
	}
});

test("Read and run checks, the subagent models and the project's checks persist and converge across clients", async ({
	page,
	context,
}) => {
	let peer: Page | undefined;
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await restoreSubagentBaseline(page);
		peer = await context.newPage();
		await peer.goto(page.url());
		await expect(peer.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await openSubagentSettings(peer);
		const source = controls(page);
		const observer = controls(peer);

		await source.globalVerify.click();
		for (const current of [source, observer]) {
			await expect(current.globalVerify).toHaveAttribute("aria-selected", "true");
			await expect(current.accessRow).toContainText("now Read and run checks");
		}
		await expect(page.getByTestId("settings-subagents")).toContainText(
			"Subagents read and may run the project's checks",
		);
		await observer.accessVerify.click();
		await expect(source.accessVerify).toHaveAttribute("aria-selected", "true");
		await source.resetAccess.click();
		await source.resetGlobalAccess.click();
		for (const current of [source, observer])
			await expect(current.globalEdit).toHaveAttribute("aria-selected", "true");

		await expect(source.strongestModel).toHaveText("Auto");
		await expect(source.fastModel).toHaveText("Auto");
		await expect(source.advisorModel).toHaveText("Strongest, other provider (auto)");
		await source.advisorModel.click();
		await page.getByTestId("subagents-advisor-model-strongest-same-provider").click();
		for (const current of [source, observer])
			await expect(current.advisorModel).toHaveText("Strongest, same provider (auto)");
		const hostWire = await E2eWire.connect(Number(new URL(page.url()).port));
		try {
			await hostWire.request("settings.update", {
				config: {
					subagentFastModel: {
						provider: "e2e-provider",
						id: "e2e-fast",
						name: "E2E fast model",
						contextWindow: 1000,
						reasoning: false,
						thinkingLevels: [],
					},
				},
			});
		} finally {
			hostWire.close();
		}
		for (const current of [source, observer])
			await expect(current.fastModel).toContainText("E2E fast model");
		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await expect(source.advisorModel).toHaveText("Strongest, same provider (auto)");
		await expect(source.fastModel).toContainText("E2E fast model");
		await page.getByTestId("settings-reset-subagents-advisor-model").click();
		await page.getByTestId("settings-reset-subagents-fast-model").click();
		for (const current of [source, observer]) {
			await expect(current.advisorModel).toHaveText("Strongest, other provider (auto)");
			await expect(current.fastModel).toHaveText("Auto");
		}

		await expect(
			page.getByTestId("subagents-project").locator('[data-scope="project"]'),
		).toBeVisible();
		await source.checksInput.fill("bun run test\nbun run lint -- --quiet\n");
		await source.checksSave.click();
		for (const current of [source, observer])
			await expect(current.checksInput).toHaveValue("bun run test\nbun run lint -- --quiet");
		await expect(source.checksSave).toBeDisabled();
		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await expect(source.checksInput).toHaveValue("bun run test\nbun run lint -- --quiet");
		await source.checksDetect.click();
		const readWire = await E2eWire.connect(Number(new URL(page.url()).port));
		try {
			await expect
				.poll(async () => {
					const projects = await readWire.request("project.list", {});
					const project = projects.find((candidate) => candidate.kind !== "chats");
					return (project?.checkCommands ?? []).join("\n");
				})
				.not.toBe("bun run test\nbun run lint -- --quiet");
			const projects = await readWire.request("project.list", {});
			const detected =
				projects.find((candidate) => candidate.kind !== "chats")?.checkCommands ?? [];
			for (const current of [source, observer])
				await expect(current.checksInput).toHaveValue(detected.join("\n"));
		} finally {
			readWire.close();
		}
	} finally {
		await restoreSubagentBaseline(page).catch(() => {});
		await peer?.close();
	}
});
