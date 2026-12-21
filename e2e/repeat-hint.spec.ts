import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { defaultSessionDirFor, writeFixtureSession } from "@thinkrail/server/history-test-fixtures";
import {
	closeSettings,
	openFixtureProject,
	openSettingsSection,
	openWorkspaceChat,
	settingsDialog,
} from "./fixtures/app";
import { expectComposerText } from "./fixtures/composer";
import { E2E_DATA_DIR, E2E_HOME_DIR, E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { E2eWire } from "./fixtures/wire";

const DAY = 86_400_000;
const PR_REVIEW =
	"We need to review carefully PR. Check it, name workspace/chat related to the PR title.";
const RULE =
	"Always run bun run lint and typecheck before saying you are done with any change in this repository.";
const URL_624 = "https://github.com/acme/app/pull/624";
const SHOTS = "repeat-hint";

let seeded = 0;

function seedRepeats(text: (at: number) => string, count = 3): void {
	const now = Date.now();
	seeded += 1;
	for (let at = 0; at < count; at++) {
		const cwd = `/tmp/thinkrail-e2e-repeat-${at}`;
		writeFixtureSession(defaultSessionDirFor(E2E_PI_AGENT_DIR, cwd), {
			id: `e2e-repeat-${seeded}-${at}-${now}`,
			cwd,
			messages: [
				{ role: "user", text: text(at), timestamp: now - (count - at) * DAY },
				{ role: "assistant", text: "Done.", timestamp: now - (count - at) * DAY + 1_000 },
			],
		});
	}
}

async function setRepeatHints(page: Page, repeatHints: boolean): Promise<void> {
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await wire.request("settings.update", { config: { repeatHints } });
	} finally {
		wire.close();
	}
}

const createdSkills = ["reviewing-a-pr", "review-pr-check"];
const createdTemplates = ["review-pr-check", "review-pr"];

test.afterEach(async ({ page }) => {
	await setRepeatHints(page, false).catch(() => {});
	rmSync(join(E2E_DATA_DIR, "repeat-hints.json"), { force: true });
	for (const name of createdSkills)
		rmSync(join(E2E_HOME_DIR, ".agents", "skills", name), { recursive: true, force: true });
	for (const name of createdTemplates)
		rmSync(join(E2E_PI_AGENT_DIR, "prompts", `${name}.md`), { force: true });
	rmSync(join(E2E_PI_AGENT_DIR, "AGENTS.md"), { force: true });
});

test("the hint stays off by default, and the Settings switch turns it on", async ({ page }) => {
	await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	const input = page.getByTestId("chat-input");
	await input.fill(`${PR_REVIEW} ${URL_624}`);
	await page.waitForTimeout(1_200);
	await expect(page.getByTestId("repeat-hint")).toHaveCount(0);
	await shot(page, SHOTS, "0-hint-off");

	await openSettingsSection(page, "chat");
	await shot(settingsDialog(page), SHOTS, "9-settings-switch");
	const toggle = page.getByTestId("repeat-hints-toggle");
	await expect(toggle).toHaveAttribute("data-active", "false");
	await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", "true");
	await closeSettings(page);

	await input.fill(`${PR_REVIEW} https://github.com/acme/app/pull/625`);
	await expect(page.getByTestId("repeat-hint")).toBeVisible();
});

test("a repeated PR-review prompt becomes a skill and the composer gets its command", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	const input = page.getByTestId("chat-input");

	await input.fill(URL_624);
	await page.waitForTimeout(1_000);
	await expect(page.getByTestId("repeat-hint")).toHaveCount(0);

	await input.fill(`${PR_REVIEW} ${URL_624}`);
	const hint = page.getByTestId("repeat-hint");
	await expect(hint).toBeVisible();
	await expect(hint).toHaveAttribute("data-pick", "skill");
	await expect(hint).toContainText("You've sent this in 3 other sessions since");
	await expect(hint.locator("button").first()).toHaveText("Make it a skill");
	await shot(page, SHOTS, "1-hint-while-drafting");

	await page.getByTestId("repeat-hint-skill").click();
	const dialog = page.getByTestId("skill-editor-dialog");
	await expect(dialog).toBeVisible();
	await expect(page.getByTestId("skill-name-input")).toHaveValue("review-pr-check");
	await expect(page.getByTestId("skill-description-input")).toHaveValue(
		"We need to review carefully PR.",
	);
	await expect(page.getByTestId("skill-body-input")).toHaveValue(
		`${PR_REVIEW}\n\nApply this to the <url> given after the command.`,
	);
	await expect(page.getByTestId("skill-target-path")).toHaveText(
		join(E2E_HOME_DIR, ".agents", "skills", "review-pr-check", "SKILL.md"),
	);
	await page.getByTestId("skill-name-input").fill("reviewing-a-pr");
	await expect(page.getByTestId("skill-target-path")).toHaveText(
		join(E2E_HOME_DIR, ".agents", "skills", "reviewing-a-pr", "SKILL.md"),
	);
	await shot(dialog, SHOTS, "2-skill-editor");
	await page.getByTestId("skill-save").click();
	await expect(dialog).toBeHidden();

	const file = join(E2E_HOME_DIR, ".agents", "skills", "reviewing-a-pr", "SKILL.md");
	expect(readFileSync(file, "utf8")).toBe(
		`---\nname: "reviewing-a-pr"\ndescription: "We need to review carefully PR."\n---\n\n${PR_REVIEW}\n\nApply this to the <url> given after the command.\n`,
	);
	const saved = page.getByTestId("repeat-hint-saved");
	await expect(saved).toBeVisible();
	await expectComposerText(input, `/skill:reviewing-a-pr ${URL_624}`);
	await expect(saved).toContainText("/skill:reviewing-a-pr is in the message box");
	await shot(page, SHOTS, "3-skill-saved");

	await input.fill(`${PR_REVIEW} https://github.com/acme/app/pull/700`);
	await page.waitForTimeout(1_200);
	await expect(page.getByTestId("repeat-hint")).toHaveCount(0);
});

test("the same prompt can be saved as a template with the URL as its slot", async ({ page }) => {
	await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	const input = page.getByTestId("chat-input");
	await input.fill(`${PR_REVIEW} ${URL_624}`);
	await page.getByTestId("repeat-hint-template").click();

	const dialog = page.getByTestId("template-editor-dialog");
	await expect(dialog).toBeVisible();
	await expect(page.getByTestId("template-name-input")).toHaveValue("review-pr-check");
	await expect(page.getByTestId("template-body-input")).toHaveValue(`${PR_REVIEW} $1`);
	await expect(page.getByTestId("template-argument-hint-input")).toHaveValue("<url>");
	await expect(page.getByTestId("template-target-path")).toHaveText(
		join(E2E_PI_AGENT_DIR, "prompts", "review-pr-check.md"),
	);
	for (const unrunnable of ["review pr", "compact"]) {
		await page.getByTestId("template-name-input").fill(unrunnable);
		await page.getByTestId("template-save").click();
		await expect(page.getByTestId("template-error")).toContainText("needs a name without spaces");
	}
	await expect(dialog).toBeVisible();
	await page.getByTestId("template-name-input").fill("review-pr");
	await shot(dialog, SHOTS, "4-template-editor");
	await page.getByTestId("template-save").click();
	await expect(dialog).toBeHidden();

	expect(readFileSync(join(E2E_PI_AGENT_DIR, "prompts", "review-pr.md"), "utf8")).toBe(
		`---\ndescription: "We need to review carefully PR."\nargument-hint: "<url>"\n---\n\n${PR_REVIEW} $1`,
	);
	const saved = page.getByTestId("repeat-hint-saved");
	await expect(saved).toBeVisible();
	await expectComposerText(input, `/review-pr ${URL_624}`);
	await expect(saved).toContainText("/review-pr is in the message box");
	await shot(page, SHOTS, "5-template-saved");
});

test("a standing preference becomes an AGENTS.md rule; 'Don't suggest' silences a text for good", async ({
	page,
}) => {
	const workspace = await openWorkspaceChat(page);
	seedRepeats(() => RULE);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	const input = page.getByTestId("chat-input");
	await input.fill(RULE);
	const hint = page.getByTestId("repeat-hint");
	await expect(hint).toHaveAttribute("data-pick", "rule");
	await expect(hint.locator("button").first()).toHaveText("Add to AGENTS.md");

	await page.getByTestId("repeat-hint-rule").click();
	const dialog = page.getByTestId("rule-editor-dialog");
	await expect(dialog).toBeVisible();
	await expect(page.getByTestId("rule-scope-project")).toHaveAttribute("data-active", "true");
	const target = join(workspace.worktreePath, "AGENTS.md");
	await expect(page.getByTestId("rule-target-path")).toHaveText(target);
	await expect(page.getByTestId("rule-preview")).toContainText(`+ - ${RULE}`);
	await page.getByTestId("rule-scope-personal").click();
	await expect(page.getByTestId("rule-target-path")).toHaveText(
		join(E2E_PI_AGENT_DIR, "AGENTS.md"),
	);
	await shot(dialog, SHOTS, "6-rule-editor");
	await page.getByTestId("rule-save").click();
	await expect(dialog).toBeHidden();
	expect(readFileSync(join(E2E_PI_AGENT_DIR, "AGENTS.md"), "utf8")).toBe(`- ${RULE}\n`);
	await expect(page.getByTestId("repeat-hint-saved")).toContainText("Added to AGENTS.md");
	await expectComposerText(input, RULE);

	await input.fill(`${PR_REVIEW} ${URL_624}`);
	await expect(page.getByTestId("repeat-hint")).toBeVisible();
	await page.getByTestId("repeat-hint-never").click();
	await expect(page.getByTestId("repeat-hint")).toHaveCount(0);
	await input.fill(`${PR_REVIEW} https://github.com/acme/app/pull/999`);
	await page.waitForTimeout(1_200);
	await expect(page.getByTestId("repeat-hint")).toHaveCount(0);
	const muted = readFileSync(join(E2E_DATA_DIR, "repeat-hints.json"), "utf8");
	expect(muted).not.toMatch(/review|github/i);
	expect(existsSync(target)).toBe(false);
});

test("a prompt sent before the pause still gets the hint for the sent text", async ({ page }) => {
	await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	const input = page.getByTestId("chat-input");
	await input.fill(`${PR_REVIEW} ${URL_624}`);
	await input.press("Enter");
	const hint = page.getByTestId("repeat-hint");
	await expect(hint).toHaveAttribute("data-sent", "true");
	await expect(hint).toContainText("You just sent a prompt you've used in 3 other sessions");
	await shot(page, SHOTS, "7-hint-after-send");
	await page.getByTestId("repeat-hint-dismiss").click();
	await expect(hint).toHaveCount(0);
});

test("the New workspace dialog offers the hint under its prompt and saves a personal skill", async ({
	page,
}) => {
	await openFixtureProject(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	await page.getByTestId("add-workspace").first().click();
	const dialog = page.getByTestId("new-workspace-dialog");
	await expect(dialog).toBeVisible();
	await page.getByTestId("ws-prompt").fill(`${PR_REVIEW} ${URL_624}`);
	const hint = dialog.getByTestId("repeat-hint");
	await expect(hint).toBeVisible();
	await shot(dialog, SHOTS, "8-new-workspace-hint");

	await hint.getByTestId("repeat-hint-skill").click();
	const editor = page.getByTestId("skill-editor-dialog");
	await expect(editor).toBeVisible();
	await expect(page.getByTestId("skill-scope-project")).toBeDisabled();
	await page.getByTestId("skill-save").click();
	await expect(editor).toBeHidden();
	await expect(page.getByTestId("ws-prompt")).toHaveValue(`/skill:review-pr-check ${URL_624}`);
	expect(existsSync(join(E2E_HOME_DIR, ".agents", "skills", "review-pr-check", "SKILL.md"))).toBe(
		true,
	);
	await expect(dialog.getByTestId("repeat-hint-saved")).toBeVisible();
});

test("a failed target read shows in the skill and rule editors instead of a silently disabled Save", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		route.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
			if (frame.method === "authoring.targets" && frame.id) {
				route.send(JSON.stringify({ id: frame.id, ok: false, error: "targets unavailable" }));
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => route.send(message));
	});
	await openFixtureProject(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	await page.getByTestId("add-workspace").first().click();
	const dialog = page.getByTestId("new-workspace-dialog");
	await page.getByTestId("ws-prompt").fill(`${PR_REVIEW} ${URL_624}`);
	await dialog.getByTestId("repeat-hint-skill").click();
	await expect(page.getByTestId("skill-error")).toContainText("targets unavailable");
	await expect(page.getByTestId("skill-save")).toBeDisabled();
	await page.getByTestId("skill-cancel").click();
	await dialog.getByTestId("repeat-hint-rule").click();
	await expect(page.getByTestId("rule-error")).toContainText("targets unavailable");
	await expect(page.getByTestId("rule-save")).toBeDisabled();
});

test("a project skill the untrusted project would not load keeps the draft and says why", async ({
	page,
}) => {
	const workspace = await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	const input = page.getByTestId("chat-input");
	const draft = `${PR_REVIEW} ${URL_624}`;
	await input.fill(draft);
	await page.getByTestId("repeat-hint-skill").click();
	await page.getByTestId("skill-scope-project").click();
	await expect(page.getByTestId("skill-target-path")).toHaveText(
		join(workspace.worktreePath, ".agents", "skills", "review-pr-check", "SKILL.md"),
	);
	await page.getByTestId("skill-save").click();
	await expect(page.getByTestId("skill-editor-dialog")).toBeHidden();
	await expect(page.getByTestId("repeat-hint-saved")).toContainText(
		"doesn't run the new file here",
	);
	await expectComposerText(input, draft);
});

test("a save that answers after the user moved on, even into another editor, never replaces the newer draft", async ({
	page,
}) => {
	let release: (() => void) | null = null;
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		const held = new Set<string>();
		route.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
			if (frame.method === "skill.create" && frame.id) held.add(frame.id);
			server.send(message);
		});
		server.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string };
			if (frame.id && held.has(frame.id)) {
				release = () => route.send(message);
				return;
			}
			route.send(message);
		});
	});
	await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	const input = page.getByTestId("chat-input");
	await input.fill(`${PR_REVIEW} ${URL_624}`);
	await page.getByTestId("repeat-hint-skill").click();
	await page.getByTestId("skill-save").click();
	await expect.poll(() => release !== null).toBe(true);
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("skill-editor-dialog")).toBeHidden();
	const newer = `${PR_REVIEW} https://github.com/acme/app/pull/700`;
	await input.press("ControlOrMeta+a");
	await page.keyboard.insertText(newer);
	await expectComposerText(input, newer);
	await page.getByTestId("repeat-hint-skill").click();
	await expect(page.getByTestId("skill-editor-dialog")).toBeVisible();
	(release as (() => void) | null)?.();
	await expect(page.getByTestId("repeat-hint-saved")).toContainText(
		"Use /skill:review-pr-check next time",
	);
	await page.getByTestId("skill-cancel").click();
	await expectComposerText(input, newer);
});

test("rule edits made before the targets arrive survive their arrival", async ({ page }) => {
	let release: (() => void) | null = null;
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		const held = new Set<string>();
		route.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
			if (frame.method === "authoring.targets" && frame.id) held.add(frame.id);
			server.send(message);
		});
		server.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string };
			if (frame.id && held.has(frame.id)) {
				release = () => route.send(message);
				return;
			}
			route.send(message);
		});
	});
	await openWorkspaceChat(page);
	seedRepeats(() => RULE);
	await setRepeatHints(page, true);
	await page.getByTestId("chat-input").fill(RULE);
	await page.getByTestId("repeat-hint-rule").click();
	await expect.poll(() => release !== null).toBe(true);
	await page.getByTestId("rule-text-input").fill("Always run the full test suite before a push.");
	(release as (() => void) | null)?.();
	await expect(page.getByTestId("rule-target-path")).toBeVisible();
	await expect(page.getByTestId("rule-scope-project")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("rule-text-input")).toHaveValue(
		"Always run the full test suite before a push.",
	);
	await page.getByTestId("rule-cancel").click();
});

test("a save from a match the re-check has not caught up with keeps the edited draft", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	const input = page.getByTestId("chat-input");
	await input.fill(`${PR_REVIEW} https://github.com/acme/app/pull/1`);
	await expect(page.getByTestId("repeat-hint")).toBeVisible();
	const edited = `${PR_REVIEW} https://github.com/acme/app/pull/2`;
	await input.fill(edited);
	await page.getByTestId("repeat-hint-skill").click();
	await page.getByTestId("skill-save").click();
	await expect(page.getByTestId("skill-editor-dialog")).toBeHidden();
	await expect(page.getByTestId("repeat-hint-saved")).toContainText("next time");
	await expectComposerText(input, edited);
});

test("a chat without a project offers no project targets and refuses a project save", async ({
	page,
}) => {
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const { workspace } = await wire.request("chat.create", {});
		const targets = await wire.request("authoring.targets", { workspaceId: workspace.id });
		expect(targets.skills.project).toBeUndefined();
		expect(targets.rules.project).toBeUndefined();
		expect(targets.templates.project).toBeUndefined();
		await expect(
			wire.request("rule.append", {
				workspaceId: workspace.id,
				scope: "project",
				text: "Always test.",
			}),
		).rejects.toThrow();
		expect(existsSync(join(workspace.worktreePath, "AGENTS.md"))).toBe(false);
	} finally {
		wire.close();
	}
});

test("a late save leaves a different editor opened meanwhile alone", async ({ page }) => {
	let release: (() => void) | null = null;
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		const held = new Set<string>();
		route.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
			if (frame.method === "skill.create" && frame.id) held.add(frame.id);
			server.send(message);
		});
		server.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string };
			if (frame.id && held.has(frame.id)) {
				release = () => route.send(message);
				return;
			}
			route.send(message);
		});
	});
	await openWorkspaceChat(page);
	seedRepeats((at) => `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`);
	await setRepeatHints(page, true);
	await page.getByTestId("chat-input").fill(`${PR_REVIEW} ${URL_624}`);
	await page.getByTestId("repeat-hint-skill").click();
	await page.getByTestId("skill-save").click();
	await expect.poll(() => release !== null).toBe(true);
	await page.keyboard.press("Escape");
	await page.getByTestId("repeat-hint-rule").click();
	const rule = page.getByTestId("rule-editor-dialog");
	await expect(rule).toBeVisible();
	await page.getByTestId("rule-text-input").fill("Always review the change before merging it.");
	(release as (() => void) | null)?.();
	await expect(page.getByTestId("repeat-hint-saved")).toBeVisible();
	await expect(rule).toBeVisible();
	await expect(page.getByTestId("rule-text-input")).toHaveValue(
		"Always review the change before merging it.",
	);
	await page.getByTestId("rule-cancel").click();
});
