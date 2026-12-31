import { rmSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { enterDefaultWorkspace, openFixtureProject, openSettingsSection } from "./fixtures/app";
import { resolveBunExecutable } from "./fixtures/executables";
import {
	backToExtensions,
	openAdvanced,
	openDiscover,
	openExtensionDetails,
	openExtensionsSettings,
} from "./fixtures/extensionsPage";
import { MCP_STDIO_SERVER, USER_MCP_CONFIG, writeUserMcpServers } from "./fixtures/mcp";
import { unreachedInSection } from "./fixtures/settingsTree";

test("every button, link and field in every section is reachable with the arrows and Enter", async ({
	page,
}) => {
	test.setTimeout(600_000);
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await openSettingsSection(page, "appearance");
	const sections = await page
		.locator('[data-testid^="settings-nav-"][role="tab"]')
		.evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-testid")?.slice(13) ?? ""));
	expect(sections.length).toBeGreaterThan(10);
	const report: Record<string, string[]> = {};
	for (const section of sections) {
		const missing = await unreachedInSection(page, section);
		if (missing.length > 0) report[section] = missing;
	}
	expect(report).toEqual({});
});

test("a section's list rows and their buttons are reachable too: MCP with servers, without a workspace", async ({
	page,
}) => {
	const entry = { command: resolveBunExecutable(), args: [MCP_STDIO_SERVER], enabled: false };
	writeUserMcpServers({ "tree-alpha": entry, "tree-beta": entry });
	try {
		await openFixtureProject(page);
		await openSettingsSection(page, "mcp");
		await expect(page.getByTestId("mcp-server-row")).toHaveCount(2);
		expect(await unreachedInSection(page, "mcp")).toEqual([]);
		expect(await unreachedInSection(page, "templates")).toEqual([]);
	} finally {
		rmSync(USER_MCP_CONFIG, { force: true });
	}
});

test("the Extensions page's Discover tab, a details view and Advanced are reachable with the arrows and Enter too", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await openExtensionsSettings(page);
	await openDiscover(page);
	expect(await unreachedInSection(page, "extensions")).toEqual([]);
	await openExtensionsSettings(page);
	await openExtensionDetails(page, "ask-user-question");
	expect(await unreachedInSection(page, "extensions")).toEqual([]);
	await backToExtensions(page);
	await openAdvanced(page);
	expect(await unreachedInSection(page, "extensions")).toEqual([]);
});
