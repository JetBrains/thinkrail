import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
} from "./fixtures/app";
import {
	extensionRow,
	openAdvanced,
	openExtensionDetails,
	openExtensionsSettings,
	openInstalledTab,
	openInstallFromLink,
	packageRows,
} from "./fixtures/extensionsPage";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO, E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { piExtensionSource, writePiPackageFixture } from "./fixtures/piPackage";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const FIXTURE_PACKAGE = join(E2E_DATA_DIR, "pi-package-fixture");
const SETTINGS_PATH = join(E2E_PI_AGENT_DIR, "settings.json");

function writeFixturePackage(): void {
	writePiPackageFixture(FIXTURE_PACKAGE, {
		name: "@e2e/pi-fixture-tools",
		description: "Fixture tools for the e2e lane",
		extension: { file: "hello.ts", tool: "fixture_hello", command: "fixture-hello" },
		skill: { name: "triage", description: "Fixture triage skill." },
	});
}

function readSettings(): Record<string, unknown> {
	if (!existsSync(SETTINGS_PATH)) return {};
	return JSON.parse(readFileSync(SETTINGS_PATH, "utf8")) as Record<string, unknown>;
}

function clearPackageSettings(): void {
	if (!existsSync(SETTINGS_PATH)) return;
	const settings = readSettings();
	delete settings.packages;
	delete settings.extensions;
	writeFileSync(SETTINGS_PATH, `${JSON.stringify(settings, null, 2)}\n`);
}

const FIXTURE_NAME = "@e2e/pi-fixture-tools";

interface HeldRequest {
	readonly id: string;
	readonly method: string;
	readonly text: string;
}

/** Holds the page's requests for `methods` until the test releases them to the host or answers them itself. */
async function holdRequests(page: Page, methods: readonly string[]) {
	const held: HeldRequest[] = [];
	let toServer: ((message: string) => void) | undefined;
	let toPage: ((message: string) => void) | undefined;
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		toServer = (message) => server.send(message);
		toPage = (message) => route.send(message);
		route.onMessage((message) => {
			const text = message.toString();
			const frame = JSON.parse(text) as { id?: string; method?: string };
			if (frame.id && frame.method && methods.includes(frame.method)) {
				held.push({ id: frame.id, method: frame.method, text });
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => route.send(message));
	});
	const take = async (method: string) => {
		await expect.poll(() => held.some((request) => request.method === method)).toBe(true);
		const taken = held.filter((request) => request.method === method);
		for (const request of taken) held.splice(held.indexOf(request), 1);
		return taken;
	};
	return {
		async release(method: string) {
			for (const request of await take(method)) toServer?.(request.text);
		},
		async answer(method: string, result: unknown) {
			for (const request of await take(method)) {
				toPage?.(JSON.stringify({ id: request.id, ok: true, result }));
			}
		},
	};
}

function declareFixturePackage(): void {
	const settings = readSettings();
	settings.packages = [FIXTURE_PACKAGE];
	writeFileSync(SETTINGS_PATH, `${JSON.stringify(settings, null, 2)}\n`);
}

/** The fixture package as an update check flags it: pi keys a declaration by scope and source. */
async function flaggedFixture(page: Page) {
	const key = await extensionRow(page, FIXTURE_NAME).getAttribute("data-key");
	const [, scope, source] = /^package:([a-z]+):(.*)$/.exec(key ?? "") ?? [];
	return [{ scope, source }];
}

test.beforeEach(() => {
	writeFixturePackage();
	clearPackageSettings();
});

test.afterEach(async ({ page }) => {
	clearPackageSettings();
	rmSync(FIXTURE_PACKAGE, { recursive: true, force: true });
	if (page.isClosed()) return;
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await wire.request("settings.update", { config: { disabledPackages: [] } });
	} finally {
		wire.close();
	}
});

test("a pi package installed from Settings reaches a chat, switches off and on, and is removed", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const section = await openExtensionsSettings(page);
		await expect(section.getByTestId("extensions-all")).toBeVisible();
		await expect(packageRows(page)).toHaveCount(0);
		await expect(section.getByTestId("settings-builtins")).toHaveCount(0);

		const dialog = await openInstallFromLink(page);
		await dialog
			.getByTestId("install-package-source")
			.fill("https://pi.dev/packages/@jals1212/pi-spaces");
		await expect(dialog.getByTestId("install-package-echo")).toHaveText(
			"npm · @jals1212/pi-spaces",
		);
		await expect(dialog.getByTestId("install-package-submit")).toContainText("@jals1212/pi-spaces");
		await dialog.getByTestId("install-package-source").fill(FIXTURE_PACKAGE);
		await expect(dialog.getByTestId("install-package-echo")).toContainText("local folder or file");
		await dialog.getByTestId("install-package-submit").click();
		await expect(dialog.getByTestId("install-package-done")).toBeVisible({ timeout: 60_000 });
		await expect(dialog.getByTestId("install-package-chips")).toContainText("fixture_hello");
		await expect(dialog.getByTestId("install-package-chips")).toContainText("/fixture-hello");
		await expect(dialog.getByTestId("install-package-chips")).toContainText("skill: triage");
		await expect(dialog).toContainText("@e2e/pi-fixture-tools is ready");
		await expect(dialog.getByTestId("install-package-applies")).toHaveText(
			"Works in all your projects.",
		);
		await dialog.getByTestId("install-package-done").click();
		await expect(dialog).toBeHidden();
		await openInstalledTab(page);

		const row = packageRows(page);
		await expect(row).toHaveCount(1);
		await expect(row).toContainText("@e2e/pi-fixture-tools");
		await expect(row.getByTestId("extension-badge")).toHaveText("pi package");
		await expect(row.getByTestId("extension-adds")).toHaveText(
			"Adds 1 agent tool · 1 command · 1 skill",
		);
		await expect(row.getByTestId("package-toggle")).toHaveAttribute("data-active", "true");
		expect(readSettings().packages).toEqual([expect.stringContaining("pi-package-fixture")]);
		await closeSettings(page);

		const project = (await wire.request("project.list", {}))[0];
		if (!project) throw new Error("Missing fixture project");
		const workspaces = await wire.request("workspace.list", { projectId: project.id });
		const workspace = workspaces.find((candidate) => candidate.kind === "default");
		if (!workspace) throw new Error("Missing default workspace");
		const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: "package lifecycle",
			messages: [{ role: "user", text: "hello", timestamp: Date.now() }],
		});
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "package lifecycle");
		await expect(page.getByTestId("chat-toolbar")).toBeVisible();
		const commandNames = async () =>
			(await wire.request("session.getCommands", { sessionId: session.id })).map((c) => c.name);
		await expect.poll(commandNames, { timeout: 30_000 }).toContain("fixture-hello");

		await openExtensionsSettings(page);
		await page.getByTestId("package-toggle").click();
		await expect(page.getByTestId("package-toggle")).toHaveAttribute("data-active", "false");
		await expect.poll(commandNames, { timeout: 30_000 }).not.toContain("fixture-hello");
		await page.getByTestId("package-toggle").click();
		await expect(page.getByTestId("package-toggle")).toHaveAttribute("data-active", "true");
		await expect.poll(commandNames, { timeout: 30_000 }).toContain("fixture-hello");

		const details = await openExtensionDetails(page, "@e2e/pi-fixture-tools");
		await expect(details.getByTestId("extension-add-fixture_hello")).toBeVisible();
		await expect(details.getByTestId("extension-add-/fixture-hello")).toBeVisible();
		const resources = page.getByTestId("package-resources");
		await expect(resources).toBeVisible();
		await expect(resources.getByTestId("package-resource-hello.ts")).toBeVisible();
		await expect(resources.getByTestId("package-resource-triage")).toBeVisible();
		await expect(resources.getByTestId("package-resource-toggle-hello.ts")).toHaveCount(0);

		await closeSettings(page);
		await openSettingsSection(page, "mcp");
		const engine = page.getByTestId("settings-mcp").getByTestId("settings-builtins");
		await expect(engine.getByTestId("builtin-toggle-mcp")).toHaveAttribute("data-active", "true");
		await engine.getByTestId("builtin-toggle-tool-search").click();
		await expect(engine.getByTestId("builtin-toggle-tool-search")).toHaveAttribute(
			"data-active",
			"false",
			{ timeout: 15_000 },
		);
		expect(JSON.stringify(readSettings().extensions)).toContain("-builtin:tool-search");
		await engine.getByRole("button", { name: "Reset Tool search to default" }).click();
		await expect(engine.getByTestId("builtin-toggle-tool-search")).toHaveAttribute(
			"data-active",
			"true",
		);
		await closeSettings(page);
		await openExtensionsSettings(page);

		await openExtensionDetails(page, "@e2e/pi-fixture-tools");
		await page.getByTestId("extension-action-remove").click();
		await page.getByTestId("package-remove-confirm").click();
		await expect(page.getByTestId("settings-extensions")).toBeVisible({ timeout: 30_000 });
		await expect(packageRows(page)).toHaveCount(0);
		expect(readSettings().packages ?? []).toEqual([]);
		await expect.poll(commandNames, { timeout: 30_000 }).not.toContain("fixture-hello");
	} finally {
		wire.close();
	}
});

test("a hand-dropped extension file is listed as a local file with its tools and switch", async ({
	page,
}) => {
	const loose = join(E2E_PI_AGENT_DIR, "extensions", "loose-e2e.ts");
	mkdirSync(join(E2E_PI_AGENT_DIR, "extensions"), { recursive: true });
	try {
		await openFixtureProject(page);
		await openExtensionsSettings(page);
		await expect(
			(await openAdvanced(page)).getByTestId("loose-extension-row").filter({
				hasText: "loose-e2e.ts",
			}),
		).toHaveCount(0);
		await closeSettings(page);
		writeFileSync(loose, piExtensionSource("loose_tool"));
		await openExtensionsSettings(page);
		const advanced = await openAdvanced(page);
		const row = advanced.getByTestId("loose-extension-row").filter({ hasText: "loose-e2e.ts" });
		await expect(row).toHaveCount(1);
		await expect(row.getByTestId("package-chip-loose_tool")).toHaveCount(0);
		await closeSettings(page);

		seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: "loose file",
			messages: [{ role: "user", text: "hello", timestamp: Date.now() }],
		});
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "loose file");
		await expect(page.getByTestId("chat-toolbar")).toBeVisible();
		await openExtensionsSettings(page);
		await openAdvanced(page);
		await expect(row.getByTestId("package-chip-loose_tool")).toBeVisible({ timeout: 30_000 });
		await row.getByTestId("loose-extension-toggle").click();
		await expect(row.getByTestId("loose-extension-toggle")).toHaveAttribute(
			"data-active",
			"false",
			{ timeout: 15_000 },
		);
		expect(JSON.stringify(readSettings().extensions)).toContain("-extensions/loose-e2e.ts");
	} finally {
		rmSync(loose, { force: true });
	}
});

test("a package declared in settings but missing on disk is listed as Not installed and can be removed", async ({
	page,
}) => {
	const settings = readSettings();
	settings.packages = ["npm:@e2e/never-published"];
	writeFileSync(SETTINGS_PATH, `${JSON.stringify(settings, null, 2)}\n`);
	await openFixtureProject(page);
	const section = await openExtensionsSettings(page);
	const row = packageRows(page);
	await expect(row).toHaveCount(1);
	await expect(row).toHaveAttribute("data-attention", "notInstalled");
	await expect(section.getByTestId("extensions-attention").locator(row)).toHaveCount(1);
	await expect(row.getByTestId("extension-attention")).toHaveText("Not installed");
	await expect(row.getByTestId("extension-fix")).toHaveText("Remove…");
	await expect(row.getByTestId("package-toggle")).toHaveCount(0);
	await row.focus();
	await expect(row).toBeFocused();
	await page.keyboard.press("Delete");
	await expect(
		page.getByRole("alertdialog", { name: /Remove @e2e\/never-published/ }),
	).toBeVisible();
	await page.getByTestId("package-remove-confirm").click();
	await expect(packageRows(page)).toHaveCount(0);
	await expect(section.getByTestId("extensions-attention")).toHaveCount(0);
	expect(readSettings().packages ?? []).toEqual([]);
});

test("a focused package row that an update check moves to Needs attention keeps the focus", async ({
	page,
}) => {
	declareFixturePackage();
	const hold = await holdRequests(page, ["packages.checkUpdates"]);
	await openFixtureProject(page);
	const section = await openExtensionsSettings(page);
	const row = extensionRow(page, FIXTURE_NAME);
	await expect(section.getByTestId("extensions-list").locator(row)).toHaveCount(1);
	const flagged = await flaggedFixture(page);
	await row.focus();
	await expect(row).toBeFocused();

	await hold.answer("packages.checkUpdates", flagged);
	await expect(section.getByTestId("extensions-attention-list").locator(row)).toHaveCount(1);
	await expect(row).toHaveAttribute("data-attention", "update");
	await expect(row).toBeFocused();
});

test("Update all waits for the package list it updates, and a narrow toolbar keeps the filter usable", async ({
	page,
}) => {
	declareFixturePackage();
	const hold = await holdRequests(page, ["packages.list", "packages.checkUpdates"]);
	await openFixtureProject(page);
	const section = await openExtensionsSettings(page);
	await hold.release("packages.list");
	const flagged = await flaggedFixture(page);
	await closeSettings(page);

	await openExtensionsSettings(page);
	await hold.answer("packages.checkUpdates", flagged);
	await expect(section.getByTestId("packages-check-updates")).toHaveText("Check for updates");
	await expect(section.getByTestId("packages-update-all")).toHaveCount(0);

	await hold.release("packages.list");
	await expect(extensionRow(page, FIXTURE_NAME)).toHaveAttribute("data-attention", "update");
	await expect(section.getByTestId("packages-update-all")).toBeVisible();

	await page.setViewportSize({ width: 320, height: 720 });
	const filter = await section.getByTestId("extensions-search").boundingBox();
	const check = await section.getByTestId("packages-check-updates").boundingBox();
	if (!filter || !check) throw new Error("the toolbar is not laid out");
	expect(filter.width).toBeGreaterThanOrEqual(160);
	const overlaps =
		filter.x < check.x + check.width &&
		check.x < filter.x + filter.width &&
		filter.y < check.y + check.height &&
		check.y < filter.y + filter.height;
	expect(overlaps, "Check for updates overlaps the filter").toBe(false);
});

test("a search jump to the extension files lands while the package list loads and follows it once it arrives", async ({
	page,
}) => {
	const hold = await holdRequests(page, ["packages.list"]);
	await openFixtureProject(page);
	await openExtensionsSettings(page);
	await page.getByTestId("settings-search").fill("Extension files added by hand");
	await page
		.locator('[data-testid="settings-search-result"][data-result-id="extension-files"]')
		.click();
	const loading = page.getByTestId("extension-files-loading");
	await expect(loading).toBeFocused();

	await hold.release("packages.list");
	await expect(loading).toHaveCount(0);
	await expect(
		page.locator(
			'[data-setting-id="extension-files"]:focus, [data-setting-id="extension-files"] :focus',
		),
	).toHaveCount(1);
});
