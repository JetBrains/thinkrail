import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openSettingsSection,
	settingsDialog,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO, E2E_HOME_DIR, E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";

const PERSONAL = join(E2E_PI_AGENT_DIR, "agents");
const projectAgents = () => join(realpathSync(E2E_FIXTURE_REPO), ".pi", "agents");

function uniqueName(prefix: string): string {
	return `${prefix}-${Date.now().toString(36)}`;
}

async function openAgents(page: Page): Promise<void> {
	await openSettingsSection(page, "agents");
	await expect(page.getByTestId("settings-agents")).toBeVisible();
	await expect(page.getByTestId("agents-group-builtin")).toBeVisible();
}

async function newAgentMenu(page: Page) {
	await page.getByTestId("agents-new").click();
	const menu = page.getByTestId("agents-new-menu");
	await expect(menu).toBeVisible();
	return menu;
}

async function backToList(page: Page): Promise<void> {
	await page.getByTestId("settings-back").click();
	await expect(page.getByTestId("settings-agents")).toBeVisible();
}

function removeFiles(...paths: string[]): void {
	for (const path of paths) rmSync(path, { force: true });
}

test("create from a template, edit, see the effective capabilities and delete", async ({
	page,
}) => {
	const name = uniqueName("e2e-debugger");
	const file = join(PERSONAL, `${name}.md`);
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openAgents(page);
		await shot(settingsDialog(page), "agents-editor", "list");
		await newAgentMenu(page);
		await expect(page.getByTestId("agents-template-security-auditor")).toBeVisible();
		await shot(page, "agents-editor", "new-agent-menu");
		await page.getByTestId("agents-template-debugger").click();

		await expect(page.getByTestId("agent-name")).toHaveValue("debugger");
		await expect(page.getByTestId("agent-access-edit")).toHaveAttribute("aria-selected", "true");
		await expect(page.getByTestId("agent-max_turns")).toHaveValue("60");
		await expect(page.getByTestId("agent-effective-access")).toContainText("Edit");
		await page.getByTestId("agent-name").fill(name);
		await page.getByTestId("agent-save").click();

		await expect(page.getByTestId("agent-path")).toHaveText(file);
		expect(readFileSync(file, "utf8")).toContain(`name: ${name}`);
		expect(readFileSync(file, "utf8")).toContain("background_commands: true");
		await shot(settingsDialog(page), "agents-editor", "detail");

		await page.getByTestId("agent-description").fill("Finds the root cause of a failing check");
		await page.getByTestId("agent-access-read-only").click();
		await expect(page.getByTestId("agent-effective-background")).toContainText(
			"No background commands",
		);
		await page.getByTestId("agent-save").click();
		await expect(page.getByTestId("agent-save")).toBeDisabled();
		await expect
			.poll(() => readFileSync(file, "utf8"))
			.toContain("description: Finds the root cause of a failing check");
		expect(readFileSync(file, "utf8")).toContain("access: read-only");

		await backToList(page);
		const row = page.getByTestId("agents-group-personal").getByTestId(`agent-row-${name}`);
		await expect(row).toContainText("Finds the root cause of a failing check");
		await page.getByTestId(`agent-open-${name}`).click();
		await page.getByTestId("agent-delete").click();
		await page.getByTestId("agent-delete-confirm").click();
		await expect(page.getByTestId("settings-agents")).toBeVisible();
		await expect(row).toHaveCount(0);
		expect(existsSync(file)).toBe(false);
	} finally {
		removeFiles(file);
	}
});

test("a value the Subagents settings lower carries a badge that opens that setting", async ({
	page,
}) => {
	const name = uniqueName("e2e-lowered");
	const file = join(PERSONAL, `${name}.md`);
	mkdirSync(PERSONAL, { recursive: true });
	writeFileSync(
		file,
		`---\nname: ${name}\ndescription: Edits files\naccess: edit\nbackground_commands: true\n---\n\nEdit things.\n`,
	);
	const resetAccess = page.getByTestId("settings-reset-subagents-access");
	try {
		await openFixtureProject(page);
		await openSettingsSection(page, "subagents");
		await page.getByTestId("subagents-access-global-read-only").click();
		await expect(resetAccess).toBeVisible();
		await openAgents(page);
		await page.getByTestId(`agent-open-${name}`).click();
		const lowered = page.getByTestId("agent-lowered-access");
		await expect(lowered).toBeVisible();
		await expect(page.getByTestId("agent-effective-access")).toContainText("Read only");
		await expect(page.getByTestId("agent-effective-background")).toContainText(
			"No background commands",
		);
		await expect(page.getByTestId("agent-lowered-background")).toHaveCount(0);
		await page.getByTestId("agent-effective").scrollIntoViewIfNeeded();
		await shot(settingsDialog(page), "agents-editor", "effective-capabilities");
		await lowered.click();
		await expect(page.getByTestId("settings-nav-subagents")).toHaveAttribute("data-active", "true");
		await expect(resetAccess).toBeInViewport();
	} finally {
		if (!page.isClosed()) {
			await openSettingsSection(page, "subagents");
			if ((await resetAccess.count()) > 0) await resetAccess.click();
			await expect(resetAccess).toHaveCount(0);
		}
		removeFiles(file);
	}
});

test("an edit made on disk meanwhile is caught: reload shows it, overwrite replaces it", async ({
	page,
}) => {
	const name = uniqueName("e2e-conflict");
	const file = join(PERSONAL, `${name}.md`);
	mkdirSync(PERSONAL, { recursive: true });
	writeFileSync(
		file,
		`---\nname: ${name}\ndescription: Original\ncolor: teal\n---\n\nOriginal prompt.\n`,
	);
	try {
		await openFixtureProject(page);
		await openAgents(page);
		await page.getByTestId(`agent-open-${name}`).click();
		await expect(page.getByTestId("agent-description")).toHaveValue("Original");

		writeFileSync(
			file,
			`---\nname: ${name}\ndescription: Changed on disk\ncolor: teal\n---\n\nOriginal prompt.\n`,
		);
		await page.getByTestId("agent-description").fill("Mine");
		await page.getByTestId("agent-save").click();
		await expect(page.getByTestId("agent-changed-notice")).toBeVisible();
		expect(readFileSync(file, "utf8")).toContain("Changed on disk");

		await page.getByTestId("agent-reload").click();
		await expect(page.getByTestId("agent-description")).toHaveValue("Changed on disk");

		writeFileSync(
			file,
			`---\nname: ${name}\ndescription: Again on disk\ncolor: teal\n---\n\nOriginal prompt.\n`,
		);
		await page.getByTestId("agent-description").fill("Mine after all");
		await page.getByTestId("agent-save").click();
		await page.getByTestId("agent-overwrite").click();
		await expect.poll(() => readFileSync(file, "utf8")).toContain("description: Mine after all");
		expect(readFileSync(file, "utf8")).toContain("color: teal");
	} finally {
		removeFiles(file);
	}
});

test("a built-in is read-only and duplicating it makes a personal copy; the built-in can be switched off", async ({
	page,
}) => {
	const copy = join(PERSONAL, "scout-copy.md");
	removeFiles(copy);
	try {
		await openFixtureProject(page);
		await openAgents(page);
		await page.getByTestId("agent-open-scout").click();
		await expect(page.getByTestId("agent-builtin-notice")).toBeVisible();
		await expect(page.getByTestId("agent-save")).toHaveCount(0);
		await expect(page.getByTestId("agent-name")).toHaveAttribute("readonly", "");
		await page.getByTestId("agent-duplicate").click();
		await expect(page.getByTestId("agent-name")).toHaveValue("scout-copy");
		await page.getByTestId("agent-save").click();
		await expect(page.getByTestId("agent-path")).toHaveText(copy);
		const text = readFileSync(copy, "utf8");
		expect(text).toContain("model_tier: fast");
		expect(text).toContain("access: read-only");

		await backToList(page);
		const toggle = page.getByTestId("agent-toggle-scout");
		await toggle.click();
		await expect(toggle).toHaveAttribute("data-active", "false");
		await toggle.click();
		await expect(toggle).toHaveAttribute("data-active", "true");
	} finally {
		removeFiles(copy);
	}
});

test("Claude Code agents import with a preview of what is left out", async ({ page }) => {
	const name = uniqueName("e2e-claude");
	const claudeDir = join(E2E_HOME_DIR, ".claude", "agents");
	const source = join(claudeDir, `${name}.md`);
	const imported = join(PERSONAL, `${name}.md`);
	mkdirSync(claudeDir, { recursive: true });
	writeFileSync(
		source,
		`---\nname: ${name}\ndescription: Reviews pull requests\ntools: Read, Grep, Glob, mcp__github__get_pr\nmodel: haiku\npermissionMode: plan\ncolor: purple\n---\n\nYou review pull requests.\n`,
	);
	try {
		await openFixtureProject(page);
		await openAgents(page);
		await newAgentMenu(page);
		await page.getByTestId("agents-new-import").click();
		const candidate = page.getByTestId(`agent-import-${name}`);
		await expect(candidate).toContainText("Your Claude Code agents");
		await expect(page.getByTestId(`agent-import-dropped-${name}`)).toContainText(
			"mcp__github__get_pr",
		);
		await expect(page.getByTestId(`agent-import-dropped-${name}`)).toContainText("color: purple");
		await shot(settingsDialog(page), "agents-editor", "import-preview");
		await page.getByTestId(`agent-import-open-${name}`).click();
		await expect(page.getByTestId("agent-dropped-notice")).toContainText("mcp__github__get_pr");
		await expect(page.getByTestId("agent-access-read-only")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.getByTestId("agent-model-fast")).toHaveAttribute("aria-selected", "true");
		await page.getByTestId("agent-save").click();
		await expect(page.getByTestId("agent-path")).toHaveText(imported);
		const text = readFileSync(imported, "utf8");
		expect(text).toContain("tools: read, grep, find");
		expect(text).not.toContain("mcp__");
		expect(text).toContain("model_tier: fast");
	} finally {
		removeFiles(source, imported);
	}
});

test("a project agent saves into an untrusted project with a notice and lists as not trusted", async ({
	page,
}) => {
	const name = uniqueName("e2e-team");
	const file = join(projectAgents(), `${name}.md`);
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openAgents(page);
		await expect(page.getByTestId("agents-project-untrusted")).toBeVisible();
		await newAgentMenu(page);
		await page.getByTestId("agents-new-blank").click();
		await page.getByTestId("agent-scope-project").click();
		await expect(page.getByTestId("agent-untrusted-notice")).toBeVisible();
		await page.getByTestId("agent-name").fill(name);
		await page.getByTestId("agent-description").fill("Team helper");
		await page.getByTestId("agent-prompt").fill("Help the team.");
		await page.getByTestId("agent-save").click();
		await expect(page.getByTestId("agent-path")).toHaveText(file);
		await expect(page.getByTestId("agent-open-file")).toHaveText("Open file");
		await backToList(page);
		await expect(page.getByTestId(`agent-status-${name}`)).toHaveText("Project not trusted");

		await page.getByTestId(`agent-open-${name}`).click();
		await page.getByTestId("agent-open-file").click();
		await expect(settingsDialog(page)).toBeHidden();
		await expect(page.getByTestId("center-tabs")).toContainText(`${name}.md`);
	} finally {
		await closeSettings(page);
		removeFiles(file);
	}
});
