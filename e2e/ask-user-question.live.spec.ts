import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
	activeWorktreeRow,
	keysPattern,
	openWorkspaceChat,
	pressPlatformShortcut,
} from "./fixtures/app";

async function ask(page: Page, prompt: string): Promise<void> {
	await openWorkspaceChat(page);
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

function activeCard(page: Page): Locator {
	return page.locator('[data-testid="ask-user-question"][data-tone="active"]').first();
}

async function expectSkipShortcut(page: Page, card: Locator) {
	const skip = await keysPattern(page, ["⇧Esc skip"], ["Shift\\+Esc skip"]);
	await expect(card.getByTestId("ask-shortcuts")).toContainText(skip);
}

function answeredRecord(page: Page): Locator {
	return page.locator('[data-testid="ask-user-question"][data-tone="answered"]').first();
}

const ONLY_TOOL = "Call no other tool, and do nothing else besides asking.";

test("single-select: focus, roving keys, and Enter resolve the tool", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(150_000);
	await ask(
		page,
		`Call the ask_user_question tool with EXACTLY ONE single-select question (multiSelect false) offering 3 short options with descriptions and no previews. ${ONLY_TOOL} After I answer, reply with one short sentence.`,
	);

	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });
	const workspaceRow = activeWorktreeRow(page);
	await expect(workspaceRow).toHaveAttribute("data-attention", "true");
	await expect(workspaceRow.getByTestId("attention-dot")).toHaveAttribute(
		"aria-label",
		"Needs attention",
	);
	await expect(workspaceRow).toHaveAttribute("data-running", "true");
	await expect(workspaceRow.getByTestId("running-icon")).toHaveAttribute(
		"aria-label",
		"Agent working",
	);

	const options = card.getByTestId("ask-option");
	await expect(options.first()).toBeFocused();
	await expect(card.getByTestId("ask-shortcuts")).toContainText("↑↓ move");
	await expect(card.getByTestId("ask-shortcuts")).toContainText("Enter select");
	await expect(card.getByTestId("ask-shortcuts")).toContainText("Space note");

	await expect(card.getByTestId("ask-submit")).toBeDisabled();
	await expect(card.getByTestId("ask-skip")).toBeEnabled();

	await page.keyboard.press("ArrowDown");
	await expect(options.nth(1)).toBeFocused();
	await expect(options.nth(1)).toHaveAttribute("data-selected", "false");
	await page.keyboard.press("Enter");
	await expect(options.nth(1)).toHaveAttribute("data-selected", "true");
	await expect(card.getByTestId("ask-submit")).toBeEnabled();

	await page.keyboard.press("End");
	await expect(card.getByTestId("ask-custom")).toBeFocused();
	await expect(card.getByTestId("ask-custom-row")).toHaveAttribute("data-selected", "false");
	await page.keyboard.press("ArrowUp");
	await expect(options.last()).toBeFocused();
	await expect(options.nth(1)).toHaveAttribute("data-selected", "true");
	await expect(card.getByTestId("ask-custom-row")).toHaveAttribute("data-selected", "false");

	await page.keyboard.press("Home");
	await expect(options.first()).toBeFocused();
	await expect(options.nth(1)).toHaveAttribute("data-selected", "true");
	await page.keyboard.press("ArrowDown");
	await expect(options.nth(1)).toBeFocused();
	await pressPlatformShortcut(page, "Enter");

	await expect(page.getByTestId("chat-input")).toBeFocused();

	const record = answeredRecord(page);
	await expect(record).toBeVisible({ timeout: 60_000 });
	await record.getByTestId("ask-receipt-options-toggle").first().click();
	const chosen = record.locator('[data-testid="ask-record-option"][data-selected="true"]');
	await expect(chosen).toHaveCount(1);
	await expect(record.locator('[data-testid="ask-record-option"]').nth(1)).toHaveAttribute(
		"data-selected",
		"true",
	);

	await expect(
		page.locator('[data-testid="turn-divider-status"][data-outcome="done"]').first(),
	).toBeVisible({ timeout: 60_000 });
});

test("recommended option: its rationale is shown inline (no interaction needed)", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(150_000);
	await ask(
		page,
		`Call the ask_user_question tool with EXACTLY ONE single-select question (multiSelect false) offering 3 short options with descriptions and no previews. RECOMMEND one option: make it FIRST, append "(Recommended)" to its label, and set its recommendedReason to a short sentence explaining why. ${ONLY_TOOL}`,
	);

	const draft = page.getByTestId("chat-input");
	await draft.fill("keep this in-progress draft");
	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });
	await expect(draft).toBeFocused();
	await expect(draft).toHaveValue("keep this in-progress draft");

	const reason = card.getByTestId("ask-recommended-reason").first();
	await expect(reason).toBeVisible();
	await expect(reason).toContainText("Why:");
	await expect(reason).not.toBeEmpty();

	await expect(card.locator('[data-testid="ask-option"][data-selected="true"]')).toHaveCount(0);
});

test("multi-select: several options can be checked and submitted", { tag: "@agent" }, async ({
	page,
}) => {
	test.setTimeout(150_000);
	await ask(
		page,
		`Call the ask_user_question tool with EXACTLY ONE question with multiSelect set to true and 4 short options. ${ONLY_TOOL}`,
	);

	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });

	const options = card.getByTestId("ask-option");
	await expect(options.first()).toBeFocused();

	await pressPlatformShortcut(page, "Enter");
	await expect(card.getByTestId("ask-needs-choice")).toBeVisible();
	await expect(card.locator('[data-testid="ask-option"][data-selected="true"]')).toHaveCount(0);
	await expect(card).toBeVisible();

	await expect(card.getByTestId("ask-note-toggle")).toHaveCount(0);

	await page.keyboard.press("Enter");
	await expect(card.getByTestId("ask-note-toggle")).toHaveCount(1);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(card.locator('[data-testid="ask-option"][data-selected="true"]')).toHaveCount(2);
	await expect(card.getByTestId("ask-needs-choice")).toHaveCount(0);

	const labels = (await card.getByTestId("ask-option-label").allTextContents()).map((label) =>
		label.trim(),
	);
	const noteToggles = card.getByTestId("ask-note-toggle");
	await expect(noteToggles).toHaveCount(2);
	await expect(noteToggles.nth(0)).toHaveAccessibleName(`Add note for ${labels[0]}`);
	await expect(noteToggles.nth(1)).toHaveAccessibleName(`Add note for ${labels[1]}`);

	await noteToggles.nth(0).click();
	const note = card.getByTestId("ask-note");
	await expect(note).toBeFocused();
	await page.keyboard.type("e2e-note-alpha");
	await page.keyboard.press("Enter");
	await expect(note).toHaveCount(0);
	await expect(noteToggles.nth(0)).toContainText("e2e-note-alpha");
	await expect(noteToggles.nth(0)).toHaveAccessibleName(`Edit note for ${labels[0]}`);

	await noteToggles.nth(1).click();
	await expect(card.getByTestId("ask-note")).toBeFocused();
	await page.keyboard.type("e2e-note-beta");
	await page.keyboard.press("Enter");
	await expect(noteToggles.nth(1)).toBeFocused();

	await pressPlatformShortcut(page, "Enter");
	const record = answeredRecord(page);
	await expect(record).toBeVisible({ timeout: 60_000 });
	await record.getByTestId("ask-receipt-options-toggle").first().click();
	await expect(
		record.locator('[data-testid="ask-record-option"][data-selected="true"]'),
	).toHaveCount(2);
	await expect(record).toContainText(`${labels[0]}: e2e-note-alpha`);
	await expect(record).toContainText(`${labels[1]}: e2e-note-beta`);
});

test("multi-select: the free-text row is mandatory and additive — checks + typed text round-trip", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(150_000);
	await ask(
		page,
		`Call the ask_user_question tool with EXACTLY ONE question with multiSelect set to true and 3 short options. ${ONLY_TOOL}`,
	);

	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });

	const custom = card.getByTestId("ask-custom");
	const customRow = card.getByTestId("ask-custom-row");
	await expect(custom).toBeVisible();
	await expect(customRow).toHaveAttribute("data-selected", "false");

	await customRow.getByText("Other — your own answer").click();
	await expect(custom).toBeFocused();
	await expect(customRow).toHaveAttribute("data-selected", "false");

	const options = card.getByTestId("ask-option");
	await options.nth(0).click();
	await options.nth(1).click();
	await page.keyboard.press("End");
	await expect(custom).toBeFocused();
	await page.keyboard.type("my-extra-e2e-answer");
	await expect(card.getByTestId("ask-custom-row")).toHaveAttribute("data-selected", "true");
	await expect(card.locator('[data-testid="ask-option"][data-selected="true"]')).toHaveCount(2);

	await card.getByTestId("ask-submit").click();
	const record = answeredRecord(page);
	await expect(record).toBeVisible({ timeout: 60_000 });
	await expect(record.getByTestId("ask-receipt-answer")).toContainText("my-extra-e2e-answer");
	await record.getByTestId("ask-receipt-options-toggle").first().click();
	await expect(
		record.locator('[data-testid="ask-record-option"][data-selected="true"]'),
	).toHaveCount(2);
	await expect(record).toContainText("my-extra-e2e-answer");
	await expect(
		record.getByTestId("ask-record-custom").getByTestId("ask-selection-status"),
	).toHaveText("Selected custom answer:");
});

test("freeform: a typed answer via 'Type your own answer' resolves the tool", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(150_000);
	await ask(
		page,
		`Call the ask_user_question tool with EXACTLY ONE single-select question with 2 short options and no previews. ${ONLY_TOOL}`,
	);

	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });

	const custom = card.getByTestId("ask-custom");
	await expect(custom).toBeVisible();
	await expect(card.getByTestId("ask-option").first()).toBeFocused();
	await page.keyboard.press("ArrowUp");
	await expect(card.getByTestId("ask-skip")).toBeFocused();
	await page.keyboard.press("ArrowUp");
	await expect(custom).toBeFocused();
	await expect(card.getByTestId("ask-custom-row")).toHaveAttribute("data-selected", "false");
	await page.keyboard.type("my-own-e2e-answer");
	await expect(card.getByTestId("ask-custom-row")).toHaveAttribute("data-selected", "true");
	await expect(card.getByTestId("ask-submit")).toBeEnabled();
	await page.keyboard.press("Enter");
	await expect(card.getByTestId("ask-custom-row")).toBeFocused();
	await pressPlatformShortcut(page, "Enter");

	const record = answeredRecord(page);
	await expect(record).toBeVisible({ timeout: 60_000 });
	await expect(record).toContainText("my-own-e2e-answer");
});

test("skip: declining resolves the tool as a skipped record", { tag: "@agent" }, async ({
	page,
}) => {
	test.setTimeout(120_000);
	await ask(page, `Call the ask_user_question tool with one short question. ${ONLY_TOOL}`);

	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });
	await expect(card.getByTestId("ask-option").first()).toBeFocused();
	await expectSkipShortcut(page, card);

	await page.keyboard.press("Shift+Escape");

	await expect(page.getByTestId("chat-input")).toBeFocused();

	const skipped = page.locator('[data-testid="ask-user-question"][data-tone="skipped"]').first();
	await expect(skipped).toBeVisible({ timeout: 30_000 });
	await expect(skipped).toContainText("skipped");
});

test("multi-question: page arrows, Space-to-note, Enter picks and the platform chord submits", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(180_000);
	await ask(
		page,
		`Call the ask_user_question tool ONCE with EXACTLY TWO questions, both single-select with 2 short options each and no previews. ${ONLY_TOOL}`,
	);

	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });

	const tabs = card.getByTestId("ask-tab");
	await expect(tabs).toHaveCount(2);

	const panel = card.getByRole("tabpanel");
	await expect(tabs.nth(0)).toHaveAttribute(
		"aria-controls",
		(await panel.getAttribute("id")) ?? "",
	);
	await expect(panel).toHaveAttribute(
		"aria-labelledby",
		(await tabs.nth(0).getAttribute("id")) ?? "",
	);

	await expect(tabs.nth(0)).toHaveAttribute("data-active", "true");
	const firstChoice = card.getByTestId("ask-option").first();
	const noteToggle = card.getByTestId("ask-note-toggle");
	await expect(firstChoice).toBeFocused();
	await page.keyboard.press("Space");
	let note = card.getByTestId("ask-note");
	await expect(note).toBeFocused();
	await expect(firstChoice).toHaveAttribute("data-selected", "true");
	await page.keyboard.type("first line");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("second line");

	await page.keyboard.press("Shift+Escape");
	await expect(note).toHaveCount(0);
	await expect(card).toBeVisible();
	await expect(noteToggle).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(note).toHaveValue("first line\nsecond line");

	await page.keyboard.press("Escape");
	await expect(noteToggle).toBeFocused();
	await expect(note).toHaveCount(0);
	await page.keyboard.press("ArrowUp");
	await expect(firstChoice).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(noteToggle).toBeFocused();
	await page.keyboard.press("Enter");
	note = card.getByTestId("ask-note");
	await expect(note).toHaveValue("first line\nsecond line");
	await page.keyboard.press("Enter");
	await expect(noteToggle).toBeFocused();
	await expect(card.getByTestId("ask-shortcuts")).toContainText("Space note");
	await expectSkipShortcut(page, card);
	await expect(card.getByTestId("ask-shortcuts")).toContainText("←→ questions");

	await expect(card.getByTestId("ask-submit")).toHaveCount(0);
	await card.getByTestId("ask-continue").click();
	await expect(tabs.nth(1)).toHaveAttribute("data-active", "true");
	await expect(card.getByTestId("ask-option").first()).toBeFocused();
	await expect(card.getByTestId("ask-continue")).toHaveCount(0);
	await expect(card.getByTestId("ask-submit")).toBeEnabled();

	await page.keyboard.press("ArrowLeft");
	await expect(tabs.nth(0)).toHaveAttribute("data-active", "true");
	await expect(card.getByTestId("ask-option").first()).toBeFocused();
	await page.keyboard.press("ArrowRight");
	await expect(tabs.nth(1)).toHaveAttribute("data-active", "true");
	await expect(card.getByTestId("ask-option").first()).toBeFocused();

	await page.keyboard.press("Enter");
	await expect(tabs.nth(1)).toHaveAttribute("data-active", "true");
	await pressPlatformShortcut(page, "Enter");
	const record = answeredRecord(page);
	await expect(record).toBeVisible({ timeout: 60_000 });
	for (const toggle of await record.getByTestId("ask-receipt-options-toggle").all()) {
		await toggle.click();
	}
	await expect(
		record.locator('[data-testid="ask-record-option"][data-selected="true"]'),
	).toHaveCount(2);
	await expect(record).toContainText("first line");
	await expect(record).toContainText("second line");
});

test("typing while a live question waits supersedes it and delivers the text as the next user message", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(150_000);
	await ask(
		page,
		`Call the ask_user_question tool with one single-select question and 2 options. ${ONLY_TOOL} If I reply in chat instead of answering, reply with one short sentence that repeats my message.`,
	);
	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });

	await page.getByTestId("chat-input").fill("Never mind the question, just say hello.");
	await page.getByTestId("chat-send").click();

	const superseded = page
		.locator('[data-testid="ask-user-question"][data-tone="superseded"]')
		.first();
	await expect(superseded).toBeVisible({ timeout: 60_000 });
	await expect(superseded).toContainText("Superseded");
	await expect(activeCard(page)).toHaveCount(0);
	await expect(page.getByTestId("queue-item")).toHaveCount(0, { timeout: 60_000 });
	await expect(page.getByTestId("user-message-body").last()).toContainText(
		"Never mind the question, just say hello.",
	);
});

test("the awaiting card survives closing and reopening the chat", { tag: "@agent" }, async ({
	page,
}) => {
	test.setTimeout(150_000);
	await ask(
		page,
		`Call the ask_user_question tool with one single-select question and 2 options. ${ONLY_TOOL}`,
	);

	const before = activeCard(page);
	await expect(before).toBeVisible({ timeout: 90_000 });
	await before.getByTestId("ask-option").first().click();
	await expect(before.getByTestId("ask-submit")).toBeEnabled({ timeout: 30_000 });

	const chatTabs = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await chatTabs.first().getByTestId("editor-tab-close").click();
	await expect(chatTabs).toHaveCount(0);

	await page.getByTestId("chat-history").first().click();
	await page.getByTestId("closed-chat-item").first().click();
	await expect(chatTabs).toHaveCount(1);
	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 30_000 });
	await expect(card.getByTestId("ask-option").first()).toBeFocused();
	await expect(card.getByTestId("ask-option").first()).toHaveAttribute("data-selected", "true");
	await pressPlatformShortcut(page, "Enter");
	await expect(answeredRecord(page)).toBeVisible({ timeout: 60_000 });
});

test("discuss: a question marked to discuss reaches the agent as a discussion, not an answer", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(180_000);
	await ask(
		page,
		`Call the ask_user_question tool with EXACTLY ONE single-select question offering 2 short options and no previews. ${ONLY_TOOL} After I respond, reply in one or two short sentences.`,
	);
	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 90_000 });

	await card.getByTestId("ask-discuss").click();
	await expect(card.getByTestId("ask-discuss-text")).toBeFocused();
	await page.keyboard.type("I do not understand what this decides.");
	await card.locator('[data-testid="ask-discuss-reason"][data-reason="unclear"]').click();
	await card.getByTestId("ask-submit").click();

	const record = answeredRecord(page);
	await expect(record).toBeVisible({ timeout: 60_000 });
	await expect(record.getByTestId("ask-receipt-answer")).toContainText("Let’s discuss first");
	await expect(record).toContainText("I do not understand what this decides.");
	await expect(
		page.locator('[data-testid="turn-divider-status"][data-outcome="done"]').first(),
	).toBeVisible({ timeout: 90_000 });
});

test("file preview: a mockup the agent writes renders inside its question", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(240_000);
	await ask(
		page,
		"First write the file .thinkrail/context/mockups/e2e-preview.html with exactly this content: <h1>Sidebar preview</h1>. Then call the ask_user_question tool with EXACTLY ONE single-select question offering 2 short options; set previewFile of the FIRST option to .thinkrail/context/mockups/e2e-preview.html and give the second option no preview. Do nothing else.",
	);
	const card = activeCard(page);
	await expect(card).toBeVisible({ timeout: 150_000 });
	const pane = card.getByTestId("ask-preview");
	await expect(pane).toHaveAttribute("data-preview", "file");
	await expect(pane.getByTestId("html-frame-box")).toBeVisible({ timeout: 30_000 });
	await card.getByTestId("ask-option").nth(1).click();
	await expect(pane.getByTestId("ask-preview-none")).toBeVisible();
	await card.getByTestId("ask-skip").click();
	await expect(
		page.locator('[data-testid="ask-user-question"][data-tone="skipped"]').first(),
	).toBeVisible({ timeout: 30_000 });
});
