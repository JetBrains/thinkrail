import { expect, type Page, test } from "@playwright/test";
import {
	closeSettings,
	createWorkspaceViaDialog,
	enterDefaultWorkspace,
	expandModelGroup,
	openFixtureProject,
	openSettingsSection,
	openWorkspaceMenu,
	revealModelGroups,
	waitTerminalReady,
	worktreeRows,
} from "./fixtures/app";
import { installChannelHold } from "./fixtures/channelHold";
import { connectCentral, openProviders, waitForCentralState } from "./fixtures/jbcentral";
import { E2eWire } from "./fixtures/wire";

async function openSubagentSettings(page: Page): Promise<void> {
	await openSettingsSection(page, "subagents");
	await expect(page.getByTestId("settings-subagents")).toBeVisible();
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
	};
}

async function restoreSubagentBaseline(page: Page): Promise<void> {
	if (page.isClosed()) return;
	await closeSettings(page);
	await openSubagentSettings(page);
	const current = controls(page);
	if ((await current.global.getAttribute("data-active")) !== "true") {
		await current.global.click();
		await expect(current.global).toHaveAttribute("data-active", "true");
	}
	for (const reset of [current.resetOverride, current.resetLimit]) {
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
	await openSubagentSettings(page);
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
		const catalog = page.getByTestId("settings-agent-catalog");
		await expect(catalog.getByTestId("agent-row-scout")).toContainText("Built-in");
		await expect(catalog.getByTestId("agent-row-echo")).toContainText("Personal");
		await expect(catalog.getByTestId("subagent-role-echo-model")).toContainText(
			"Use shared default",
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
		await openSubagentSettings(page);
		await expect(toggle).toHaveAttribute("data-active", "false");
	} finally {
		release();
		if (!page.isClosed()) await enableAgentRoles(page);
	}
});

test("Enter and Space open each subagent choice from its settings row", async ({ page }) => {
	await openFixtureProject(page);
	await openSubagentSettings(page);
	for (const [row, option] of [
		["effort-subagent-default", "subagent-default-effort-choice-chat"],
		["effort-subagent-role-worker", "subagent-role-worker-effort-choice-global"],
		["subagent-unavailable", "subagent-policy-stop"],
	] as const) {
		for (const key of ["Enter", "Space"]) {
			await page.locator(`[data-setting-row="${row}"]`).press(key);
			await expect(page.getByTestId(option)).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId(option)).toBeHidden();
		}
	}
});

test("a role picker keeps its search through Refresh and selects a newly available model", async ({
	page,
}) => {
	const base = {
		provider: "test",
		id: "base",
		name: "Base",
		contextWindow: 1000,
		reasoning: false,
		thinkingLevels: ["off"],
	};
	const models = [base];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const { id, method, params } = JSON.parse(message.toString());
			if (method === "model.list") {
				browser.send(JSON.stringify({ id, ok: true, result: models }));
			} else if (method === "model.refresh" && params.force) {
				models.push({ ...base, id: "newcomer", name: "Newcomer" });
				browser.send(JSON.stringify({ id, ok: true, result: { models, complete: true } }));
			} else server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const before = await wire.request("settings.update", { config: {} });
		try {
			await openSubagentSettings(page);
			const row = page.getByTestId("subagent-role-worker-model");
			await row.getByTestId("model-selector").click();
			const search = page.locator("[cmdk-input]");
			await search.fill("newcomer");
			const option = page.locator('[data-testid="model-option"][data-model-id="newcomer"]');
			await expect(option).toHaveCount(0);
			await page.getByTestId("model-refresh").click();
			await expect(option).toBeVisible();
			await expect(search).toHaveValue("newcomer");
			await option.click();
			await expect(row).toContainText("test/newcomer");
		} finally {
			const model = before.subagentDefaults.roles.worker?.model ?? null;
			await wire.request("settings.update", {
				config: { subagentDefaults: { roles: { worker: { model } } } },
			});
		}
	} finally {
		wire.close();
	}
});

test("shared defaults follow explicit chat fields; role choices and resets are independent", async ({
	page,
}) => {
	const hold = await installChannelHold(page);
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const before = await wire.request("settings.update", { config: {} });
	const { global, roles, unavailable } = before.subagentDefaults;
	const reset = { model: null, effort: null };
	let release = () => {};
	try {
		await wire.request("settings.update", {
			config: {
				defaultEffort: "low",
				subagentDefaults: {
					global: reset,
					roles: { worker: reset, scout: reset },
					unavailable: "fallback",
				},
			},
		});
		await openProviders(page);
		await waitForCentralState(page, "supported");
		await connectCentral(page);
		await waitForCentralState(page, "configured");
		await openSubagentSettings(page);
		const policy = page.getByTestId("subagent-policy");
		await expect(policy).toHaveText("Warn and fall back");
		await policy.click();
		await expect(page.locator('[data-testid^="subagent-policy-"]')).toHaveText([
			"Warn and fall back",
			"Warn and stop delegation",
		]);
		await page.getByTestId("subagent-policy-stop").click();
		await expect(policy).toHaveText("Warn and stop delegation");
		const worker = page.getByTestId("subagent-role-worker-model");
		const effort = page.getByTestId("subagent-role-worker-effort");
		const scout = page.getByTestId("subagent-role-scout-effort");
		const shared = page.getByTestId("subagent-default-effort-choice");
		const model = page.getByTestId("subagent-default-model").getByTestId("model-selector");
		await model.click();
		await page.getByTestId("model-source-chat").click();
		await expect(model).toContainText("Follow new chat default");
		await expect(shared).toHaveText("Inherit parent chat");
		await expect(worker).toContainText("Inherit parent chat");
		await expect(effort).toContainText("Inherit parent chat");
		await expect(scout).toContainText("Use shared default");
		await shared.click();
		const held = hold.arm("settings.changed");
		release = held.release;
		await page.getByTestId("subagent-default-effort-choice-chat").click();
		await held.held;
		await expect(shared).toHaveText("Inherit parent chat");
		release();
		await expect(scout).toContainText("low");
		await wire.request("settings.update", { config: { defaultEffort: "high" } });
		await expect(scout).toContainText("high");
		await worker.getByTestId("model-selector").click();
		await page.getByTestId("model-source-global").click();
		await expect(worker).toContainText("Use shared default");
		await page.getByTestId("subagent-role-worker-effort-choice").click();
		await page.getByTestId("subagent-role-worker-effort-choice-low").click();
		await expect(effort).toContainText("low");
		await wire.request("settings.update", {
			config: { subagentDefaults: { global: { model: { provider: "removed", id: "missing" } } } },
		});
		await expect(worker).toContainText("Unavailable: removed/missing");
		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openSubagentSettings(page);
		await expect(worker).toContainText("Unavailable: removed/missing");
		await page.getByTestId("subagent-default-model").locator("[data-setting-reset]").click();
		await expect(worker).not.toContainText("removed/missing");
		await worker.locator("[data-setting-reset]").click();
		await expect(worker).toContainText("Inherit parent chat");
		await expect(effort).toContainText("low");
		await effort.locator("[data-setting-reset]").click();
		await expect(effort).toContainText("Inherit parent chat");
		await expect(scout).toContainText("high");
	} finally {
		release();
		try {
			await wire.request("settings.update", {
				config: {
					defaultEffort: before.defaultEffort ?? null,
					subagentDefaults: {
						global: { ...reset, ...global },
						roles: { worker: { ...reset, ...roles.worker }, scout: { ...reset, ...roles.scout } },
						unavailable,
					},
				},
			});
		} finally {
			wire.close();
		}
		if (!page.isClosed()) {
			await openProviders(page);
			await page.getByTestId("jetbrains-disconnect").click();
			await waitForCentralState(page, "supported");
		}
	}
});

test("verification retries after provider invalidation, not incomplete replies; empty stays unverified", async ({
	page,
}) => {
	const refreshes: boolean[] = [];
	const models = [
		{
			provider: "test",
			id: "base",
			name: "Base",
			contextWindow: 1000,
			reasoning: false,
			thinkingLevels: ["off"],
		},
	];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const { id, method, params } = JSON.parse(message.toString()) as {
				id: string;
				method: string;
				params: { force?: boolean };
			};
			if (method === "model.list") {
				browser.send(JSON.stringify({ id, ok: true, result: models }));
			} else if (method === "model.refresh") {
				refreshes.push(params.force === true);
				if (refreshes.length === 1)
					browser.send(JSON.stringify({ channel: "provider.changed", data: {} }));
				const result = { models: params.force ? [] : models, complete: refreshes.length !== 2 };
				browser.send(JSON.stringify({ id, ok: true, result }));
			} else server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const before = await wire.request("settings.update", { config: {} });
	try {
		await wire.request("settings.update", {
			config: { subagentDefaults: { global: { model: { provider: "removed", id: "missing" } } } },
		});
		await openSubagentSettings(page);
		const row = page.getByTestId("subagent-default-model");
		await expect.poll(() => refreshes).toEqual([false, false]);
		await expect(row).toContainText("Unverified: removed/missing");
		await row.getByTestId("model-selector").click();
		const refresh = page.getByTestId("model-refresh");
		await refresh.click();
		await expect.poll(() => refreshes).toEqual([false, false, true]);
		await expect(refresh).toHaveAttribute("data-refreshing", "false");
		await expect(row).toContainText("Unverified: removed/missing");
	} finally {
		try {
			await wire.request("settings.update", {
				config: {
					subagentDefaults: { global: { model: before.subagentDefaults.global.model ?? null } },
				},
			});
		} finally {
			wire.close();
		}
	}
});

test("the subagent picker saves only the exact provider/id, leaving effort and chat defaults alone", async ({
	page,
}) => {
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const before = await wire.request("settings.update", { config: {} });
	const scout = before.subagentDefaults.roles.scout;
	try {
		await openProviders(page);
		await waitForCentralState(page, "supported");
		await connectCentral(page);
		await waitForCentralState(page, "configured");
		await openSubagentSettings(page);
		const row = page.getByTestId("subagent-role-scout-model");
		await row.getByTestId("model-selector").click();
		await revealModelGroups(page);
		await expandModelGroup(page, "e2e-central");
		await page
			.locator(
				'[data-testid="model-option"][data-provider="e2e-central"][data-model-id="e2e-central-model"]',
			)
			.last()
			.click();
		await expect(row).toContainText("e2e-central/e2e-central-model");
		const after = await wire.request("settings.update", { config: {} });
		expect(after.subagentDefaults.roles.scout).toEqual({
			...scout,
			model: { provider: "e2e-central", id: "e2e-central-model" },
		});
		expect(after.defaultModel).toEqual(before.defaultModel);
		expect(after.defaultEffort).toEqual(before.defaultEffort);
		await row.getByTestId("model-selector").click();
		await expect(page.getByTestId("thinking-section")).toHaveCount(0);
		await page.getByTestId("model-source-global").click();
		await expect(row).toContainText("Use shared default");
		await expect(row.locator("[data-setting-reset]")).toHaveCount(0);
	} finally {
		try {
			await wire.request("settings.update", {
				config: { subagentDefaults: { roles: { scout: { model: scout?.model ?? null } } } },
			});
		} finally {
			wire.close();
		}
		if (!page.isClosed()) {
			await openProviders(page);
			await page.getByTestId("jetbrains-disconnect").click();
			await waitForCentralState(page, "supported");
		}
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
		await openSubagentSettings(peer);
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
		await openSubagentSettings(page);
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
		await expect(page.getByTestId("settings-nav-subagents")).toHaveCount(0);
	} finally {
		offline = false;
	}
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(page.getByTestId("settings-subagents")).toBeVisible();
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
