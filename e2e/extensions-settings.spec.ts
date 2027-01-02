import { realpathSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { WS_CHANNELS } from "@thinkrail/contracts";
import type {
	AskUserQuestionArgs,
	AskUserQuestionResult,
} from "@thinkrail/pi-ask-user-question/core";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
} from "./fixtures/app";
import {
	backToExtensions,
	extensionRow,
	openExtensionDetails,
	openExtensionsSettings,
} from "./fixtures/extensionsPage";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_700_930_000_000;

const EXTENSIONS = [
	{ name: "visualize", title: "Visualize", tool: "visualize" },
	{ name: "ask-user-question", title: "Ask user question", tool: "ask_user_question" },
	{ name: "web-access", title: "Web access", tool: "web_search" },
	{ name: "next-steps", title: "Next-step suggestions", tool: "suggest_next_steps" },
	{ name: "outputs", title: "Outputs", tool: "present_files" },
] as const;

async function setExtension(page: Page, name: string, enabled: boolean): Promise<void> {
	await closeSettings(page);
	await openExtensionsSettings(page);
	const toggle = page.getByTestId(`extension-toggle-${name}`);
	if ((await toggle.getAttribute("data-active")) !== String(enabled)) await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", String(enabled));
	await closeSettings(page);
}

const RICH_PREVIEWS = "extension-setting-toggle-ask-user-question-richPreviews";

const WEB_ONLY = "hint-mode";

test.afterEach(async ({ page }) => {
	if (page.isClosed()) return;
	for (const name of [...EXTENSIONS.map((extension) => extension.name), WEB_ONLY]) {
		await setExtension(page, name, true);
	}
	await openExtensionsSettings(page);
	await openExtensionDetails(page, "ask-user-question");
	const richPreviews = page.getByTestId(RICH_PREVIEWS);
	if ((await richPreviews.getAttribute("data-active")) !== "true") await richPreviews.click();
	await expect(richPreviews).toHaveAttribute("data-active", "true");
	await closeSettings(page);
});

test("the questionnaire's rich-preview switch sits in its extension's details, survives a reload and follows the extension", async ({
	page,
}) => {
	await openFixtureProject(page);
	await openExtensionsSettings(page);
	const details = await openExtensionDetails(page, "ask-user-question");
	const row = details.getByTestId("extension-setting-ask-user-question-richPreviews");
	await expect(row).toContainText("Rich previews in questions");
	const toggle = row.getByTestId(RICH_PREVIEWS);
	await expect(toggle).toHaveAttribute("data-active", "true");
	await expect(toggle).toBeEnabled();

	await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", "false");
	await closeSettings(page);
	await page.reload();
	await openExtensionsSettings(page);
	await openExtensionDetails(page, "ask-user-question");
	await expect(page.getByTestId(RICH_PREVIEWS)).toHaveAttribute("data-active", "false");

	await page.getByTestId("extension-toggle-ask-user-question").click();
	await expect(page.getByTestId(RICH_PREVIEWS)).toBeDisabled();
	await page.getByTestId("extension-toggle-ask-user-question").click();
	await expect(page.getByTestId(RICH_PREVIEWS)).toBeEnabled();
	await closeSettings(page);
});

for (const { name, title, tool } of EXTENSIONS) {
	test(`Settings → Extensions lists ${name} and its switch survives a reload`, async ({ page }) => {
		await openFixtureProject(page);
		await openExtensionsSettings(page);
		const row = extensionRow(page, name);
		await expect(row).toContainText(title);
		await expect(row.getByTestId("extension-badge")).toHaveText("Built in");
		await expect(row.getByTestId("extension-adds")).toContainText("agent tool");
		const details = await openExtensionDetails(page, name);
		await expect(details.getByTestId(`extension-add-${tool}`)).toHaveText(tool);
		await backToExtensions(page);
		const toggle = row.getByTestId(`extension-toggle-${name}`);
		await expect(toggle).toHaveAttribute("aria-checked", "true");

		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-checked", "false");
		await closeSettings(page);

		await page.reload();
		await openExtensionsSettings(page);
		await expect(page.getByTestId(`extension-toggle-${name}`)).toHaveAttribute(
			"aria-checked",
			"false",
		);
	});
}

test("Settings → Extensions lists the web-only Hint mode after the host's extensions, for you rather than the agent, and its switch survives a reload", async ({
	page,
}) => {
	await openFixtureProject(page);
	const section = await openExtensionsSettings(page);
	const builtins = section.locator('[data-testid="extension-list-row"][data-kind="builtin"]');
	await expect(builtins.last()).toHaveAttribute("data-name", WEB_ONLY);
	const row = extensionRow(page, WEB_ONLY);
	await expect(row).toContainText("Hint mode");
	await expect(row).toContainText("Applies right away.");
	await expect(row.getByTestId("extension-adds")).toHaveText("For you, not the agent");
	const details = await openExtensionDetails(page, WEB_ONLY);
	await expect(details.locator('[data-testid^="extension-add-"]')).toHaveCount(0);
	await expect(details.getByTestId("extension-details-builtin")).toBeVisible();
	await expect(details.getByTestId("extension-details-reads")).toHaveCount(0);
	await backToExtensions(page);
	const insights = await openExtensionDetails(page, "session-insights");
	await expect(insights.getByTestId("extension-details-reads")).toContainText(
		"Your past chats in every project on this machine",
	);
	await backToExtensions(page);
	const toggle = row.getByTestId(`extension-toggle-${WEB_ONLY}`);
	await expect(toggle).toHaveAttribute("aria-checked", "true");

	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-checked", "false");
	await closeSettings(page);
	await page.reload();
	await openExtensionsSettings(page);
	await expect(page.getByTestId(`extension-toggle-${WEB_ONLY}`)).toHaveAttribute(
		"aria-checked",
		"false",
	);
	for (const { name } of EXTENSIONS) {
		await expect(page.getByTestId(`extension-toggle-${name}`)).toHaveAttribute(
			"aria-checked",
			"true",
		);
	}
});

test("two extension switches persist when the first settings broadcast is delayed", async ({
	page,
}) => {
	let hold = false;
	let heldCount = 0;
	let release = () => {};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		const held: string[] = [];
		release = () => {
			hold = false;
			for (const frame of held.splice(0)) browser.send(frame);
		};
		server.onMessage((frame) => {
			if (
				hold &&
				typeof frame === "string" &&
				JSON.parse(frame).channel === WS_CHANNELS.settingsChanged
			) {
				held.push(frame);
				heldCount += 1;
			} else {
				browser.send(frame);
			}
		});
	});
	await openFixtureProject(page);
	await openExtensionsSettings(page);
	const visualize = page.getByTestId("extension-toggle-visualize");
	const questions = page.getByTestId("extension-toggle-ask-user-question");
	await expect(visualize).toHaveAttribute("aria-checked", "true");
	await expect(questions).toHaveAttribute("aria-checked", "true");
	hold = true;
	try {
		await visualize.click();
		await expect.poll(() => heldCount).toBe(1);
		await questions.click();
		await expect.poll(() => heldCount).toBe(2);
	} finally {
		release();
	}
	await expect(visualize).toHaveAttribute("aria-checked", "false");
	await expect(questions).toHaveAttribute("aria-checked", "false");
	await page.reload();
	await openExtensionsSettings(page);
	await expect(visualize).toHaveAttribute("aria-checked", "false");
	await expect(questions).toHaveAttribute("aria-checked", "false");
});

test("a historical questionnaire still renders its answers while the extension is off", async ({
	page,
}) => {
	await openFixtureProject(page);
	await setExtension(page, "ask-user-question", false);
	const args = {
		questions: [
			{
				question: "Which runtime?",
				header: "Runtime",
				options: [
					{ label: "Bun", description: "fast" },
					{ label: "Node", description: "compatible" },
				],
			},
		],
	} satisfies AskUserQuestionArgs;
	const result: AskUserQuestionResult = {
		cancelled: false,
		answers: [{ questionIndex: 0, question: "Which runtime?", kind: "option", answer: "Bun" }],
	};
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "historical questionnaire",
		messages: [
			{ role: "user", text: "Ask me.", timestamp: BASE_TS },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "ask-old", name: "ask_user_question", arguments: args }],
				stopReason: "toolUse",
				timestamp: BASE_TS + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "ask-old",
				toolName: "ask_user_question",
				content: [
					{ type: "text", text: 'User has answered your questions: "Which runtime?"="Bun".' },
				],
				details: result,
				isError: false,
				timestamp: BASE_TS + 2_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "historical questionnaire");
	const card = page.locator('[data-testid="ask-user-question"][data-tone="answered"]');
	await expect(card).toBeVisible();
	await expect(card).toContainText("Which runtime?");
	await expect(card).toContainText("Bun");
});

test("a historical visualize call still renders its diagram while the extension is off", async ({
	page,
}) => {
	await openFixtureProject(page);
	await setExtension(page, "visualize", false);
	const args = {
		type: "diagram",
		title: "Historical path",
		mermaid: "flowchart LR; Before --> After",
	};
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "historical visualize",
		messages: [
			{ role: "user", text: "Draw it.", timestamp: BASE_TS },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "visualize-old", name: "visualize", arguments: args }],
				stopReason: "toolUse",
				timestamp: BASE_TS + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "visualize-old",
				toolName: "visualize",
				content: [{ type: "text", text: "Visualization complete." }],
				details: args,
				isError: false,
				timestamp: BASE_TS + 2_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "historical visualize");
	const card = page.locator('[data-testid="tool-card"][data-tool="visualize"]');
	await expect(card).toHaveCount(1);
	const diagram = card.getByTestId("tool-visualize-diagram");
	await expect(diagram).toBeVisible();
	await expect(diagram.getByTestId("mermaid-svg").locator("svg")).toBeVisible({
		timeout: 20_000,
	});
});

test("a Settings search jump to the extension list clears a filter that hides every row, and lands on a row", async ({
	page,
}) => {
	await openFixtureProject(page);
	for (const [label, id] of [
		["Built into ThinkRail", "bundled-extensions"],
		["Installed", "installed-packages"],
	] as const) {
		await openExtensionsSettings(page);
		const filter = page.getByTestId("extensions-search");
		await filter.fill("no extension is called this");
		await expect(page.getByTestId("extensions-no-match")).toBeVisible();
		await page.getByTestId("settings-search").fill(label);
		await page.locator(`[data-testid="settings-search-result"][data-result-id="${id}"]`).click();
		await expect(filter).toHaveValue("");
		await expect(page.getByTestId("extensions-no-match")).toHaveCount(0);
		await expect(
			page.locator(`[data-setting-id="${id}"] [data-testid="extension-list-row"]:focus`),
		).toHaveCount(1);
		await page.getByTestId("settings-search").fill("");
	}
});
