import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { closeSettings, openFixtureProject, openSettingsSection } from "./fixtures/app";
import { withWire } from "./fixtures/installedExtensions";
import { E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";

async function clearStoredEnvironment(page: Page): Promise<void> {
	await withWire(page, (wire) => wire.request("environment.update", { environment: { vars: [] } }));
}

async function openEnvironmentSettings(page: Page) {
	await openSettingsSection(page, "environment");
	const section = page.getByTestId("settings-environment");
	await expect(section).toBeVisible();
	return section;
}

let agentDir: string;

test.beforeEach(() => {
	agentDir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-agent-personal-"));
});

test.afterEach(async ({ page }) => {
	if (!page.isClosed()) await clearStoredEnvironment(page);
	rmSync(agentDir, { recursive: true, force: true });
});

test("Settings → Environment validates, saves and asks for a restart", async ({ page }) => {
	await openFixtureProject(page);
	const section = await openEnvironmentSettings(page);
	await expect(section.getByTestId("settings-environment-agent-dir-effective")).toHaveText(
		E2E_PI_AGENT_DIR,
	);
	await expect(section.getByTestId("settings-environment-restart")).toHaveCount(0);
	await expect(section.getByTestId("settings-environment-save")).toBeDisabled();

	const folder = section.getByTestId("settings-environment-agent-dir");
	await folder.fill(join(agentDir, "draft"));
	await expect(section.getByTestId("settings-environment-save")).toBeEnabled();
	await folder.press("Escape");
	await expect(folder).toHaveValue("");
	await expect(folder).toBeFocused();
	await expect(section.getByTestId("settings-environment-save")).toBeDisabled();
	await expect(page.getByTestId("settings-dialog")).toBeVisible();

	await section.getByTestId("settings-environment-agent-dir").fill(join(agentDir, "missing"));
	await section.getByTestId("settings-environment-add-var").click();
	await section.getByTestId("settings-environment-var-name").fill("THINKRAIL_PORT");
	await section.getByTestId("settings-environment-var-value").fill("1");
	await section.getByTestId("settings-environment-save").click();
	await expect(section.getByTestId("settings-environment-agent-dir-issue")).toBeVisible();
	await expect(section.getByTestId("settings-environment-var-issue")).toBeVisible();
	await expect(section.getByTestId("settings-environment-restart")).toHaveCount(0);

	await section.getByTestId("settings-environment-agent-dir").fill(agentDir);
	await section.getByTestId("settings-environment-var-name").fill("TR_E2E_TOKEN");
	await section.getByTestId("settings-environment-var-value").fill("secret-value");
	await section.getByTestId("settings-environment-var-value").fill("secret-typo");
	await section.getByTestId("settings-environment-var-name").press("Escape");
	await expect(section.getByTestId("settings-environment-var-name")).toHaveValue("");
	await expect(section.getByTestId("settings-environment-var-value")).toHaveValue("secret-typo");
	await section.getByTestId("settings-environment-var-name").fill("TR_E2E_TOKEN");
	await section.getByTestId("settings-environment-var-value").fill("secret-value");
	await expect(section.getByTestId("settings-environment-var-value")).toHaveAttribute(
		"type",
		"password",
	);
	await section.getByTestId("settings-environment-save").click();

	await expect(section.getByTestId("settings-environment-restart")).toBeVisible();
	await expect(section.getByTestId("settings-environment-agent-dir-overridden")).toBeVisible();
	await expect(section.getByTestId("settings-environment-agent-dir-effective")).toHaveText(
		E2E_PI_AGENT_DIR,
	);
	await expect(section.getByTestId("settings-environment-save")).toBeDisabled();
	await shot(page.getByTestId("settings-dialog"), "environment-settings", "environment");

	await closeSettings(page);
	await page.reload();
	const reopened = await openEnvironmentSettings(page);
	await expect(reopened.getByTestId("settings-environment-agent-dir")).toHaveValue(agentDir);
	await expect(reopened.getByTestId("settings-environment-var-name")).toHaveValue("TR_E2E_TOKEN");
	await expect(reopened.getByTestId("settings-environment-restart")).toBeVisible();
});
