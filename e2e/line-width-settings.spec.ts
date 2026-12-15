import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { LINE_WIDTH_COLUMNS, type LineWidthKind } from "@thinkrail/contracts";
import {
	closeSettings,
	createWorkspaceViaDialog,
	hideAuxiliaryWorkbench,
	openFixtureProject,
	openSettingsSection,
	openWorkspaceChat,
	PHONE_VIEWPORT,
	revealWorkbenchTool,
} from "./fixtures/app";
import { installChannelHold } from "./fixtures/channelHold";
import { pierreDeletionsSide } from "./fixtures/pierre";
import { LONG_LINE } from "./fixtures/repo";

interface WidthControls {
	kind: LineWidthKind;
	input: Locator;
	bounded: Locator;
	reset: Locator;
}

// Both widths live side by side in Text & fonts › Line width, each card with its own Reset.
function widthControls(page: Page, kind: LineWidthKind): WidthControls {
	return {
		kind,
		input: page.getByTestId(`${kind}-line-width-input`),
		bounded: page.getByTestId(`${kind}-line-width-bounded`),
		reset: page.getByTestId(`settings-reset-${kind}-line-width`),
	};
}

async function openLineWidthSettings(page: Page, kind: LineWidthKind) {
	await openSettingsSection(page, "text");
	await expect(page.getByTestId(`${kind}-line-width-control`)).toBeVisible();
	return widthControls(page, kind);
}

/**
 * Widths auto-save on Enter. The row's Reset follows the stored width, so it shows (or hides) only
 * once the host's settings broadcast has reached this page's store.
 */
async function saveWidth(controls: WidthControls, value: number): Promise<void> {
	await controls.input.fill(String(value));
	await controls.input.press("Enter");
	await expect(controls.input).toHaveValue(String(value));
	if (value === LINE_WIDTH_COLUMNS.default[controls.kind])
		await expect(controls.reset).toHaveCount(0);
	else await expect(controls.reset).toBeVisible();
}

async function restoreLineWidthDefaults(page: Page): Promise<void> {
	if (page.isClosed()) return;
	if (await page.getByTestId("settings-dialog").isVisible()) await closeSettings(page);
	for (const kind of ["chat", "file"] as const) {
		const controls = await openLineWidthSettings(page, kind);
		const width = LINE_WIDTH_COLUMNS.default[kind];
		if ((await controls.input.inputValue()) !== String(width)) await saveWidth(controls, width);
		if ((await controls.bounded.getAttribute("data-active")) !== "true") {
			await controls.bounded.click();
			await expect(controls.bounded).toHaveAttribute("data-active", "true");
		}
	}
	await closeSettings(page);
}

async function expectWrapped(viewLines: Locator): Promise<void> {
	await expect(viewLines).toBeVisible();
	await expect.poll(() => viewLines.locator(":scope > .view-line").count()).toBeGreaterThan(1);
}

test("line-width controls validate drafts, converge on broadcasts, and persist", async ({
	page,
}) => {
	const channelHold = await installChannelHold(page);
	let release = () => {};
	try {
		await page.goto("/");
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		const chat = await openLineWidthSettings(page, "chat");
		await expect(chat.input).toHaveValue("80");
		await expect(chat.bounded).toHaveAttribute("data-active", "true");
		const file = await openLineWidthSettings(page, "file");
		await expect(file.input).toHaveValue("120");
		await expect(file.bounded).toHaveAttribute("data-active", "true");

		await openLineWidthSettings(page, "chat");
		await chat.input.fill("90");
		await chat.input.press("Escape");
		await expect(chat.input).toHaveValue("80");

		await chat.input.fill("39");
		await expect(chat.input).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText("Use 40–240")).toBeVisible();
		// An invalid draft is never committed: Enter keeps the draft and its error.
		await chat.input.press("Enter");
		await expect(chat.input).toHaveValue("39");
		await expect(chat.input).toHaveAttribute("aria-invalid", "true");

		await saveWidth(chat, 100);
		await expect(chat.input).not.toHaveAttribute("aria-invalid", "true");
		await expect(file.reset).toHaveCount(0);
		await saveWidth(file, 160);
		await chat.reset.click();
		await expect(chat.input).toHaveValue("80");
		await expect(file.input).toHaveValue("160");
		await saveWidth(chat, 100);

		await openLineWidthSettings(page, "chat");
		const held = channelHold.arm("settings.changed");
		release = held.release;
		await chat.bounded.click();
		await held.held;
		await expect(chat.bounded).toHaveAttribute("data-active", "true");
		release();
		release = () => {};
		await expect(chat.bounded).toHaveAttribute("data-active", "false");
		await openLineWidthSettings(page, "file");
		await expect(file.bounded).toHaveAttribute("data-active", "true");

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openLineWidthSettings(page, "chat");
		await expect(chat.input).toHaveValue("100");
		await expect(chat.bounded).toHaveAttribute("data-active", "false");
		await openLineWidthSettings(page, "file");
		await expect(file.input).toHaveValue("160");
		await expect(file.bounded).toHaveAttribute("data-active", "true");
	} finally {
		release();
		await restoreLineWidthDefaults(page).catch(() => {});
	}
});

test("the file width wraps source and updates an already-mounted editor", async ({ page }) => {
	try {
		await openFixtureProject(page);
		await createWorkspaceViaDialog(page);
		await revealWorkbenchTool(page, "files");
		await page.getByTestId("file-node").filter({ hasText: "LONG_LINE.txt" }).dblclick();

		const viewLines = page.locator('[data-testid="editor-pane"]:visible .view-lines');
		await expectWrapped(viewLines);
		const defaultVisualLines = await viewLines.locator(":scope > .view-line").count();

		const file = await openLineWidthSettings(page, "file");
		await saveWidth(file, 40);
		await closeSettings(page);
		await expect
			.poll(() => viewLines.locator(":scope > .view-line").count())
			.toBeGreaterThan(defaultVisualLines);
	} finally {
		await restoreLineWidthDefaults(page).catch(() => {});
	}
});

test("the Markdown preview uses the selected file measure", async ({ page }) => {
	try {
		await openFixtureProject(page);
		await createWorkspaceViaDialog(page);
		await revealWorkbenchTool(page, "files");
		await page.getByTestId("file-node").filter({ hasText: "SPEC.md" }).dblclick();
		const article = page.getByTestId("markdown-preview").locator("article");
		await expect(article).toBeVisible();

		const measure = () =>
			article.evaluate((element) => element.style.getPropertyValue("--markdown-measure"));
		await expect.poll(measure).toBe("120ch");

		const file = await openLineWidthSettings(page, "file");
		await saveWidth(file, 40);
		await closeSettings(page);
		await expect.poll(measure).toBe("40ch");
		await expect
			.poll(() =>
				article.evaluate((element) => {
					const probe = document.createElement("div");
					probe.style.position = "fixed";
					probe.style.width = "40ch";
					document.body.append(probe);
					const expected = probe.getBoundingClientRect().width;
					probe.remove();
					return Math.abs(element.getBoundingClientRect().width - expected);
				}),
			)
			.toBeLessThanOrEqual(2);

		await openLineWidthSettings(page, "file");
		await saveWidth(file, 240);
		await closeSettings(page);
		await expect.poll(measure).toBe("240ch");
	} finally {
		await restoreLineWidthDefaults(page).catch(() => {});
	}
});

test("a heading jump reveals its inline start in an unbounded Markdown preview", async ({
	page,
}) => {
	try {
		await openFixtureProject(page);
		const workspace = await createWorkspaceViaDialog(page);
		const pad = Array.from(
			{ length: 16 },
			() => "A paragraph of filler so the next heading sits below the fold.",
		).join("\n\n");
		writeFileSync(
			join(workspace.worktreePath, "WIDE.md"),
			`# Alpha\n\n${pad}\n\n## Beta\n\n${pad}\n`,
		);
		await hideAuxiliaryWorkbench(page);
		await revealWorkbenchTool(page, "files");
		await page.getByTestId("file-node").filter({ hasText: "WIDE.md" }).dblclick();
		const preview = page.getByTestId("markdown-preview");
		await expect(preview.getByRole("heading", { name: "Alpha" })).toBeVisible();

		const file = await openLineWidthSettings(page, "file");
		await saveWidth(file, 240);
		await file.bounded.click();
		await expect(file.bounded).toHaveAttribute("data-active", "false");
		await closeSettings(page);

		await expect
			.poll(() => preview.evaluate((element) => element.scrollWidth - element.clientWidth))
			.toBeGreaterThan(100);
		await preview.evaluate((element) => {
			element.scrollLeft = element.scrollWidth;
		});
		await expect.poll(() => preview.evaluate((element) => element.scrollLeft)).toBeGreaterThan(100);

		const entry = page
			.getByTestId("markdown-outline")
			.getByTestId("markdown-outline-entry")
			.filter({ hasText: "Beta" });
		await expect(entry).toBeVisible();
		await entry.click();
		const heading = preview.getByRole("heading", { name: "Beta" });
		await expect
			.poll(() =>
				heading.evaluate((element) => {
					const box = element.getBoundingClientRect();
					const view = element
						.closest<HTMLElement>("[data-testid=markdown-preview]")
						?.getBoundingClientRect();
					return view ? Math.round(box.left - view.left) : -1_000;
				}),
			)
			.toBeGreaterThanOrEqual(0);
	} finally {
		await restoreLineWidthDefaults(page).catch(() => {});
	}
});

test("narrowing the Markdown preview re-measures the outline's current section", async ({
	page,
}) => {
	try {
		await openFixtureProject(page);
		const workspace = await createWorkspaceViaDialog(page);
		const sentence =
			"A long paragraph of filler words that wraps much taller once the column narrows. ";
		writeFileSync(
			join(workspace.worktreePath, "OUTLINE.md"),
			`# Alpha\n\n${sentence.repeat(12)}\n\n## Beta\n\n${sentence.repeat(60)}\n`,
		);
		await hideAuxiliaryWorkbench(page);
		await revealWorkbenchTool(page, "files");
		await page.getByTestId("file-node").filter({ hasText: "OUTLINE.md" }).dblclick();
		const preview = page.getByTestId("markdown-preview");
		await expect(preview.getByRole("heading", { name: "Alpha" })).toBeVisible();
		const entries = page.getByTestId("markdown-outline").getByTestId("markdown-outline-entry");
		const alpha = entries.filter({ hasText: "Alpha" });
		const beta = entries.filter({ hasText: "Beta" });
		await beta.click();
		await expect(beta).toHaveAttribute("aria-current", "location");

		const file = await openLineWidthSettings(page, "file");
		await saveWidth(file, 40);
		await closeSettings(page);

		await expect(alpha).toHaveAttribute("aria-current", "location");
	} finally {
		await restoreLineWidthDefaults(page).catch(() => {});
	}
});

test("narrowing the Markdown preview re-grows a saved review draft", async ({ page }) => {
	try {
		await openFixtureProject(page);
		const workspace = await createWorkspaceViaDialog(page);
		writeFileSync(
			join(workspace.worktreePath, "DRAFT.md"),
			`# Draft\n\nThe paragraph to comment on sits here.\n\n${Array.from(
				{ length: 10 },
				() => "Filler paragraph.",
			).join("\n\n")}\n`,
		);
		await hideAuxiliaryWorkbench(page);
		await revealWorkbenchTool(page, "files");
		await page.getByTestId("file-node").filter({ hasText: "DRAFT.md" }).dblclick();
		const preview = page.getByTestId("markdown-preview");
		await preview.getByText("The paragraph to comment on sits here.").click({ clickCount: 3 });
		await page.locator('[data-testid="review-add-icon"]:visible').click();
		await page
			.getByTestId("review-composer-input")
			.fill(
				"A draft comment long enough to wrap onto several lines once the column narrows to forty characters.",
			);
		await page.getByTestId("review-composer-save").click();
		const edit = preview.getByTestId("review-thread-edit");
		await expect(edit).toBeVisible();
		const heightOf = () => edit.evaluate((element: HTMLTextAreaElement) => element.clientHeight);
		const overflow = () =>
			edit.evaluate((element: HTMLTextAreaElement) => element.scrollHeight - element.clientHeight);
		const before = await heightOf();

		const file = await openLineWidthSettings(page, "file");
		await saveWidth(file, 40);
		await closeSettings(page);

		await expect.poll(overflow).toBeLessThanOrEqual(2);
		await expect.poll(heightOf).toBeGreaterThan(before);
	} finally {
		await restoreLineWidthDefaults(page).catch(() => {});
	}
});

test("Pierre renders both sides of a long-line diff", async ({ page }) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(join(workspace.worktreePath, "LONG_LINE.txt"), `changed ${LONG_LINE}`);

	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "LONG_LINE.txt" }).dblclick();
	await page.getByTestId("diff-toggle-split").click();
	const diff = page.getByTestId("diff-view");
	await expect(
		pierreDeletionsSide(diff).getByText(LONG_LINE.trim(), { exact: false }).last(),
	).toBeVisible();
	await expect(
		diff
			.locator("[data-additions]")
			.getByText(`changed ${LONG_LINE}`.trim(), { exact: false })
			.last(),
	).toBeVisible();
});

test("chat uses the selected measure and optionally exceeds a narrow pane", async ({ page }) => {
	try {
		await openWorkspaceChat(page);
		const chat = await openLineWidthSettings(page, "chat");
		await saveWidth(chat, 40);
		await closeSettings(page);

		const input = page.getByTestId("chat-input");
		await input.fill(LONG_LINE);
		await input.press("Enter");
		const userMessage = page.locator('[data-testid="chat-message"][data-role="user"]').last();
		await expect(userMessage).toBeVisible();
		const row = userMessage.locator('xpath=ancestor::*[@data-testid="chat-row"][1]');
		// Poll the measure: the `--chat-transcript-width` custom property is applied via a ref callback and a
		// native webview can flush its layout a frame later, so a single synchronous read is racy.
		await expect
			.poll(() =>
				row.evaluate((element) => {
					const probe = document.createElement("div");
					probe.style.position = "fixed";
					probe.style.width = "40ch";
					document.body.append(probe);
					const expectedTextWidth = probe.getBoundingClientRect().width;
					probe.remove();
					const gutter = Number.parseFloat(
						getComputedStyle(document.documentElement).getPropertyValue("--chat-gutter"),
					);
					return Math.abs(element.getBoundingClientRect().width - (expectedTextWidth + 2 * gutter));
				}),
			)
			.toBeLessThanOrEqual(2);

		await openLineWidthSettings(page, "chat");
		await saveWidth(chat, 240);
		await closeSettings(page);
		await hideAuxiliaryWorkbench(page);
		await page.setViewportSize(PHONE_VIEWPORT);
		const transcriptScroll = page.getByTestId("chat-transcript-scroll");
		await expect
			.poll(async () => {
				const rowBox = await row.boundingBox();
				const scrollBox = await transcriptScroll.boundingBox();
				return rowBox !== null && scrollBox !== null && rowBox.width <= scrollBox.width + 1;
			})
			.toBe(true);

		await openLineWidthSettings(page, "chat");
		await chat.bounded.click();
		await expect(chat.bounded).toHaveAttribute("data-active", "false");
		await closeSettings(page);
		await expect
			.poll(() => transcriptScroll.evaluate((element) => element.scrollWidth > element.clientWidth))
			.toBe(true);
		const overflow = await transcriptScroll.evaluate((element) => ({
			clientWidth: element.clientWidth,
			scrollLeft: element.scrollLeft,
			scrollWidth: element.scrollWidth,
		}));
		expect(overflow.scrollWidth).toBeGreaterThan(overflow.clientWidth);
		expect(overflow.scrollLeft).toBe(0);
	} finally {
		await restoreLineWidthDefaults(page).catch(() => {});
	}
});
