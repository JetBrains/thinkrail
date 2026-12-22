import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { type AppConfigUpdate, DEFAULT_CONFIG, normalizeFontSettings } from "@thinkrail/contracts";
import {
	closeSettings,
	createWorkspaceViaDialog,
	enterDefaultWorkspace,
	hideAuxiliaryWorkbench,
	openFixtureProject,
	openSettingsSection,
	PHONE_VIEWPORT,
	revealWorkbenchTool,
	visibleTerminalScreen,
	waitTerminalReady,
} from "./fixtures/app";
import { fixtureFont } from "./fixtures/fonts";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO, E2E_INSTALLED_FONTS } from "./fixtures/paths";
import { pierreLines, selectPierreLine } from "./fixtures/pierre";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { CODE_FACE } from "./fixtures/typography";
import { E2eWire } from "./fixtures/wire";

const FONTS_DIR = join(E2E_DATA_DIR, "fonts");
const FIXTURE_FAMILY = "ThinkRail Fixture Sans";
const FIXTURE_FILE = {
	name: "ThinkRailFixture-Regular.ttf",
	mimeType: "font/ttf",
	buffer: fixtureFont(FIXTURE_FAMILY),
};
const ABSENT_FAMILY = "ThinkRail Absent Mono";
const FONT_TOKENS = [
	"--tr-font-family-interface",
	"--tr-font-family-code",
	"--tr-font-size-content",
	"--tr-font-size-chat",
	"--tr-font-size-writing",
	"--tr-font-size-document",
	"--tr-font-size-code",
	"--tr-font-size-terminal",
	"--tr-font-weight-offset",
	"--tr-font-ligatures-code",
];

const rootToken = (page: Page, token: string) =>
	page.evaluate((name) => document.documentElement.style.getPropertyValue(name), token);

async function openFonts(page: Page): Promise<Locator> {
	const dialog = await openSettingsSection(page, "text");
	await expect(dialog.getByTestId("font-interface-trigger")).toBeVisible();
	return dialog;
}

const terminalFontSize = (page: Page) =>
	visibleTerminalScreen(page).evaluate((rows) => getComputedStyle(rows).fontSize);
const terminalGrid = (page: Page) =>
	visibleTerminalScreen(page).evaluate((rows) => {
		const rowHeight = rows.firstElementChild?.getBoundingClientRect().height ?? 0;
		const pane = rows.closest(".xterm")?.parentElement?.clientHeight ?? 0;
		return { rowHeight, fits: rowHeight > 0 && rows.childElementCount * rowHeight <= pane + 1 };
	});

async function openWorkspaceTerminal(page: Page): Promise<void> {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
}

async function connect(page: Page): Promise<void> {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
}

async function updateHostSettings(baseURL: string | undefined, config: AppConfigUpdate) {
	if (!baseURL) throw new Error("Font settings fixtures require the isolated host URL");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		await wire.request("settings.update", { config });
	} finally {
		wire.close();
	}
}

test.afterEach(async ({ baseURL }) => {
	try {
		await updateHostSettings(baseURL, normalizeFontSettings(DEFAULT_CONFIG));
	} finally {
		writeFileSync(E2E_INSTALLED_FONTS, "[]");
		rmSync(FONTS_DIR, { recursive: true, force: true });
	}
});

test("chat and writing sizes persist independently without enlarging controls", async ({
	page,
}) => {
	await openFixtureProject(page);
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Prose sizes",
		messages: [
			{ role: "user", text: "Read this", timestamp: 1_700_700_000_000 },
			{
				role: "assistant",
				text: "## Result\n\nA reply with `code`.\n\n```\nblock\n```",
				timestamp: 1_700_700_001_000,
			},
		],
	});
	try {
		await enterDefaultWorkspace(page);
		const sent = page.getByTestId("user-message-body").filter({ hasText: "Read this" });
		const reply = page.locator(".tr-prose-chat").filter({ hasText: "A reply" });
		const input = page.getByTestId("chat-input");
		await expect(sent).toHaveCSS("font-size", "14px");
		await expect(input).toHaveCSS("font-size", "14px");
		const dialog = await openFonts(page);
		const chat = dialog.getByTestId("chat-font-size-input");
		const writing = dialog.getByTestId("writing-font-size-input");
		const content = dialog.getByTestId("content-font-size-input");
		await expect(content).toHaveValue("14");
		await content.fill("20");
		await content.press("Enter");
		await expect(chat).toHaveAttribute("placeholder", "20");
		await expect(writing).toHaveAttribute("placeholder", "20");
		await expect(sent).toHaveCSS("font-size", "20px");
		await expect(input).toHaveCSS("font-size", "20px");
		await chat.fill("49");
		await expect(chat).toHaveAttribute("aria-invalid", "true");
		await chat.fill("23");
		await chat.press("Enter");
		await expect.poll(() => rootToken(page, "--tr-font-size-chat")).toBe("23px");
		await writing.fill("48");
		await writing.press("Enter");
		await expect.poll(() => rootToken(page, "--tr-font-size-writing")).toBe("48px");
		await closeSettings(page);
		await page.reload();
		await expect(sent).toHaveCSS("font-size", "23px");
		await expect(reply.locator("h2")).toHaveCSS("font-size", "23px");
		expect(
			await reply.locator("p code").evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
		).toBeCloseTo((23 * 13) / 14);
		await expect(reply.locator("pre code")).toHaveCSS("font-size", "20px");
		await expect(input).toHaveCSS("font-size", "48px");
		await expect(page.getByTestId("chat-input-sizer")).toHaveCSS("font-size", "48px");
		expect(
			await input.evaluate(
				(el) => el.clientHeight >= Math.floor(parseFloat(getComputedStyle(el).lineHeight)),
			),
		).toBe(true);
		await input.fill("Large draft");
		await expect(input).toHaveCSS("font-size", "48px");
		await page.getByTestId("add-workspace").first().click();
		const prompt = page.getByTestId("ws-prompt");
		await expect(prompt).toHaveCSS("font-size", "48px");
		await prompt.fill("Large prompt");
		await expect(page.getByTestId("create-workspace")).toHaveCSS("font-size", "14px");
		await page.keyboard.press("Escape");
		await expect(prompt).toBeHidden();
		const reopened = await openFonts(page);
		await reopened.getByTestId("settings-reset-chat-font-size").click();
		await expect(chat).toHaveValue("");
		await expect(chat).toHaveAttribute("placeholder", "20");
		await expect(writing).toHaveValue("48");
		await reopened.getByTestId("settings-reset-writing-font-size").click();
		await expect(writing).toHaveValue("");
		await expect(input).toHaveCSS("font-size", "20px");
		await expect(sent).toHaveCSS("font-size", "20px");
		await reopened.getByTestId("settings-reset-content-font-size").click();
		await expect(content).toHaveValue("14");
		await closeSettings(page);
		await expect(input).toHaveCSS("font-size", "14px");
		await expect(sent).toHaveCSS("font-size", "14px");
	} finally {
		rmSync(session.path, { force: true });
	}
});

test("large drafts scroll inside the chat in every growth mode and placement", async ({
	page,
	baseURL,
}) => {
	await page.setViewportSize({ width: 1280, height: 650 });
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	const chat = page.getByTestId("chat-view");
	const input = page.getByTestId("chat-input");
	const shell = page.getByTestId("chat-composer-shell");
	const send = page.getByTestId("chat-send");
	await updateHostSettings(baseURL, { writingFontSize: 48 });
	await expect(input).toHaveCSS("font-size", "48px");
	const draft = "A long draft\n".repeat(14);
	try {
		for (const order of ["oldest-first", "newest-first"]) {
			for (const mode of ["roomy", "compact", "half-chat"]) {
				await openSettingsSection(page, "chat");
				await page.getByTestId(`chat-order-${order}`).click();
				const growth = page.getByTestId(`composer-growth-${mode}`);
				await growth.click();
				await expect(growth).toHaveAttribute("data-active", "true");
				await closeSettings(page);
				await expect(chat).toHaveAttribute("data-message-order", order);
				await input.fill(draft);
				await page.setViewportSize({ width: 1280, height: 450 });
				await expect(input).toBeInViewport({ ratio: 0.99 });
				await expect(send).toBeInViewport({ ratio: 0.99 });
				await expect(shell).toBeInViewport({ ratio: 0.99 });
				const lines = () =>
					input.evaluate((el) => {
						const style = getComputedStyle(el);
						return (
							(el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) /
							parseFloat(style.lineHeight)
						);
					});
				await expect.poll(lines).toBeGreaterThanOrEqual(0.99);
				expect(await input.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
				await page.setViewportSize({ width: 1280, height: 650 });
				await expect(shell).toBeInViewport({ ratio: 0.99 });
				if (mode !== "half-chat") {
					await updateHostSettings(baseURL, { writingFontSize: 14 });
					await expect.poll(lines).toBeCloseTo(mode === "compact" ? 6 : 10, 1);
					await updateHostSettings(baseURL, { writingFontSize: 48 });
					await expect(input).toHaveCSS("font-size", "48px");
				}
			}
		}
	} finally {
		await updateHostSettings(baseURL, { composerGrowthLimit: DEFAULT_CONFIG.composerGrowthLimit });
	}
});

test("Document size scales Markdown and notebook prose independently of notebook code and output", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "DIAGRAM.md" }).dblclick();
	const preview = page.getByTestId("markdown-preview");
	const heading = preview.getByRole("heading", { name: "Diagram demo" });
	await expect(heading).toHaveCSS("font-size", "24px");
	const dialog = await openFonts(page);
	const size = dialog.getByTestId("document-font-size-input");
	await expect(size).toHaveValue("");
	const content = dialog.getByTestId("content-font-size-input");
	await content.fill("21");
	await content.press("Enter");
	await expect(size).toHaveAttribute("placeholder", "21");
	await closeSettings(page);
	await expect(heading).toHaveCSS("font-size", "36px");
	await openFonts(page);
	await size.fill("28");
	await size.press("Enter");
	await expect.poll(() => rootToken(page, "--tr-font-size-document")).toBe("28px");
	const code = dialog.getByTestId("font-code-size-input");
	await code.fill("18");
	await code.press("Enter");
	await expect.poll(() => rootToken(page, "--tr-font-size-code")).toBe("18px");
	await expect(dialog.getByTestId("font-preview").locator(".tr-prose-chat")).toHaveCSS(
		"font-size",
		"21px",
	);
	await closeSettings(page);
	await expect(heading).toHaveCSS("font-size", "48px");
	await expect(preview.locator("pre code").filter({ hasText: "plain-fence-stays-code" })).toHaveCSS(
		"font-size",
		"18px",
	);
	await page.getByTestId("file-node").filter({ hasText: "sample.ipynb" }).dblclick();
	const notebook = page.getByTestId("notebook-view");
	const prose = notebook.locator("p").filter({ hasText: "Rendered markdown cell" });
	const source = notebook.locator("pre code").filter({ hasText: "print" });
	const output = notebook.locator("pre").filter({ hasText: /^notebook-output\s*$/ });
	await expect(prose).toHaveCSS("font-size", "28px");
	await expect(notebook.getByRole("heading", { name: "Notebook fixture" })).toHaveCSS(
		"font-size",
		"48px",
	);
	await expect(source).toHaveCSS("font-size", "18px");
	await expect(output).toHaveCSS("font-size", "18px");
	await page.reload();
	await expect(prose).toHaveCSS("font-size", "28px");
	const reopened = await openFonts(page);
	await reopened.getByTestId("settings-reset-document-font-size").click();
	await expect(size).toHaveValue("");
	await closeSettings(page);
	await expect(prose).toHaveCSS("font-size", "21px");
	await expect(source).toHaveCSS("font-size", "18px");
	await expect(output).toHaveCSS("font-size", "18px");
});

test("long CSV and TSV headers leave data visible at maximum Code size", async ({
	page,
	baseURL,
}) => {
	await page.setViewportSize({ width: 1280, height: 600 });
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	const heading = "Total amount paid in local currency before discounts and taxes";
	for (const [file, separator] of [
		["sample.csv", ","],
		["sample.tsv", "\t"],
	] as const) {
		writeFileSync(
			join(workspace.worktreePath, file),
			`${heading}${separator}id\n42${separator}1\n`,
		);
	}
	await revealWorkbenchTool(page, "files");
	await updateHostSettings(baseURL, { codeFontSize: 48 });
	const table = page.getByTestId("csv-view");
	for (const file of ["sample.csv", "sample.tsv"]) {
		await page.getByTestId("file-node").filter({ hasText: file }).dblclick();
		const header = table.getByRole("button", { name: heading });
		await expect(header).toHaveCSS("font-size", "48px");
		await expect(table.getByRole("button", { name: "42" })).toBeInViewport({ ratio: 0.99 });
	}
});

test("CSV and TSV data follow Code size while row numbers stay compact", async ({
	page,
	baseURL,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(join(workspace.worktreePath, "sample.tsv"), "name\tkind\nTabbed\trenderer\n");
	await revealWorkbenchTool(page, "files");
	const table = page.getByTestId("csv-view");
	const header = table.getByRole("button", { name: "name", exact: true });
	const number = table.locator("tbody tr td:first-child").first();
	for (const [file, name] of [
		["sample.csv", "Table"],
		["sample.tsv", "Tabbed"],
	] as const) {
		await page.getByTestId("file-node").filter({ hasText: file }).dblclick();
		const cell = table.getByRole("button", { name, exact: true });
		await expect(cell).toHaveCSS("font-size", "14px");
		await updateHostSettings(baseURL, { codeFontSize: 24 });
		await expect(header).toHaveCSS("font-size", "24px");
		await expect(cell).toHaveCSS("font-size", "24px");
		await expect(number).toHaveCSS("font-size", "13px");
		await updateHostSettings(baseURL, { codeFontSize: DEFAULT_CONFIG.codeFontSize });
		await expect(cell).toHaveCSS("font-size", "14px");
	}
});

async function expectWrappedJson(row: Locator) {
	await expect(row).toBeVisible();
	const metrics = await row.evaluate((el) => ({
		width: el.clientWidth,
		contentWidth: el.scrollWidth,
		height: el.clientHeight,
		line: Number.parseFloat(getComputedStyle(el).lineHeight),
	}));
	expect(metrics.contentWidth).toBeLessThanOrEqual(metrics.width + 1);
	expect(metrics.height).toBeGreaterThan(metrics.line * 1.5);
}

test("long JSON values expand independently of review selection and stay short in summaries", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(
		join(workspace.worktreePath, "sample.json"),
		JSON.stringify({ blob: "A".repeat(200_000), after: 1 }),
	);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "sample.json" }).dblclick();
	const tree = page.getByTestId("json-view");
	const blob = tree.locator('[data-json-pointer="/blob"]');
	await expect(tree.locator('[data-json-pointer="/after"]')).toBeInViewport();
	await blob.getByRole("button", { name: "Show more" }).click();
	expect(await blob.evaluate((e) => e.clientHeight)).toBeGreaterThan(1000);
	await blob.getByRole("button", { name: "Show less" }).click();
	await expect(tree.locator('[data-json-pointer="/after"]')).toBeInViewport();
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "sample.json" }).dblclick();
	await page.getByTestId("view-toggle-json").click();
	const diff = page.getByTestId("json-diff");
	await expect(diff.getByRole("button", { name: "Show more" })).toBeVisible();
	await diff.locator('[data-json-pointer=""] > [data-json-nested-changes]').hover();
	const tooltip = page.getByTestId("json-change-tooltip");
	await expect(tooltip).toContainText("AAAA");
	expect(await tooltip.evaluate((e) => e.scrollHeight)).toBeLessThan(1000);
});

test("JSON tree data follow Code size without resizing disclosure controls", async ({
	page,
	baseURL,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "sample.json" }).dblclick();
	const tree = page.getByTestId("json-view");
	const value = tree.getByRole("button").filter({ hasText: "sample-project" });
	const toggle = tree.locator('[data-json-pointer="/features"] button[aria-expanded]');
	await expect(value).toHaveCSS("font-size", "14px");
	const before = await toggle.evaluate((el) => [el.clientWidth, el.clientHeight]);
	await updateHostSettings(baseURL, { codeFontSize: 24 });
	await expect(value).toHaveCSS("font-size", "24px");
	await expect(value.getByText('"project":')).toHaveCSS("font-size", "24px");
	expect(await toggle.evaluate((el) => [el.clientWidth, el.clientHeight])).toEqual(before);
	await toggle.click();
	const nested = tree.getByRole("button").filter({ hasText: '"anchors"' });
	await expect(nested).toHaveCSS("font-size", "24px");
	await page.setViewportSize({ width: 1280, height: 650 });
	await updateHostSettings(baseURL, { codeFontSize: 48 });
	await expect(value).toHaveCSS("font-size", "48px");
	await expectWrappedJson(value);
	await updateHostSettings(baseURL, { codeFontSize: DEFAULT_CONFIG.codeFontSize });
	await expect(nested).toHaveCSS("font-size", "14px");
});

test("rendered table and JSON diffs use the full Code size for old and new values", async ({
	page,
	baseURL,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(
		join(workspace.worktreePath, "sample.csv"),
		"name,kind,enabled\nTree,renderer,true\nGrid,renderer,true\n",
	);
	writeFileSync(
		join(workspace.worktreePath, "sample.json"),
		'{"project":"renamed-with-a-long-unbroken-project-name","features":["tree","anchors"]}\n',
	);
	await updateHostSettings(baseURL, { codeFontSize: 20 });
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "sample.csv" }).dblclick();
	await page.getByTestId("view-toggle-csv").click();
	const table = page.getByTestId("csv-diff");
	await expect(table.getByRole("button", { name: "name", exact: true })).toHaveCSS(
		"font-size",
		"20px",
	);
	for (const label of ["Table", "Grid"]) {
		await expect(table.getByText(label, { exact: true })).toHaveCSS("font-size", "20px");
	}
	await expect(table.locator("td:first-child").first()).toHaveCSS("font-size", "13px");
	await page.getByTestId("change-item").filter({ hasText: "sample.json" }).dblclick();
	await page.getByTestId("view-toggle-json").click();
	const project = page.getByTestId("json-diff").locator('[data-json-pointer="/project"]');
	for (const label of ['"sample-project"', '"renamed-with-a-long-unbroken-project-name"']) {
		await expect(project.getByText(label, { exact: true })).toHaveCSS("font-size", "20px");
	}
	await updateHostSettings(baseURL, { codeFontSize: 48 });
	const row = project.getByRole("button").filter({ hasText: "sample-project" });
	await expect(row).toHaveCSS("font-size", "48px");
	await expectWrappedJson(row);
	await page
		.getByTestId("json-diff")
		.locator('[data-json-pointer=""] > [data-json-nested-changes]')
		.hover();
	const tooltip = page.getByTestId("json-change-tooltip");
	await expect(tooltip).toContainText("renamed-with-a-long-unbroken-project-name");
	await expectWrappedJson(tooltip.locator(":scope > div").first());
	await expect(tooltip).toBeInViewport({ ratio: 0.99 });
});

test("font settings write the typography tokens, reach every window, and survive a reload", async ({
	page,
}) => {
	await connect(page);
	const other = await page.context().newPage();
	await connect(other);
	const dialog = await openFonts(page);
	const preview = dialog.getByTestId("font-preview");
	expect(await rootToken(page, "--tr-font-size-code")).toBe("");

	const size = dialog.getByTestId("font-code-size-input");
	await size.fill("49");
	await expect(size).toHaveAttribute("aria-invalid", "true");
	await expect(dialog.getByText("Use 10–48")).toBeVisible();
	await size.fill("15");
	await size.press("Enter");
	await expect(size).toHaveValue("15");
	await expect.poll(() => rootToken(page, "--tr-font-size-code")).toBe("15px");
	await expect(preview.locator("pre").first()).toHaveCSS("font-size", "15px");
	await expect.poll(() => rootToken(other, "--tr-font-size-code")).toBe("15px");

	await dialog.getByTestId("font-ligatures").click();
	await expect.poll(() => rootToken(page, "--tr-font-ligatures-code")).toBe("normal");
	await expect(preview.locator("pre").first()).toHaveCSS("font-variant-ligatures", "normal");

	const slider = dialog.getByTestId("font-weight-input");
	await slider.focus();
	await slider.press("ArrowRight");
	await expect(dialog.getByTestId("font-weight-value")).toHaveText("+10");
	await slider.press("ArrowRight");
	await expect(dialog.getByTestId("font-weight-value")).toHaveText("+20");
	await expect.poll(() => rootToken(page, "--tr-font-weight-offset")).toBe("20");
	await expect.poll(() => rootToken(other, "--tr-font-weight-offset")).toBe("20");

	await dialog.getByTestId("font-interface-trigger").click();
	await expect(
		page.getByRole("combobox", { name: "Search, or type any font name", exact: true }),
	).toBeVisible();
	await page
		.locator(`[data-testid="font-interface-option"][data-font-family="${CODE_FACE}"]`)
		.click();
	await expect
		.poll(() => rootToken(page, "--tr-font-family-interface"))
		.toBe(`"${CODE_FACE}", var(--tr-font-family-interface-default)`);

	await dialog.getByTestId("font-code-trigger").click();
	await page.getByTestId("font-code-search").fill(ABSENT_FAMILY);
	await page.getByTestId("font-code-typed").click();
	await expect(dialog.getByTestId("font-code-unavailable")).toContainText(
		`${ABSENT_FAMILY} isn't available on this device`,
	);
	await expect(dialog.getByTestId("font-code-trigger")).toHaveAttribute(
		"data-font-family",
		ABSENT_FAMILY,
	);

	await other.close();
	await page.reload();
	await expect.poll(() => rootToken(page, "--tr-font-size-code")).toBe("15px");
	await expect
		.poll(() => rootToken(page, "--tr-font-family-code"))
		.toBe(`"${ABSENT_FAMILY}", var(--tr-font-family-code-default)`);
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	const reopened = await openFonts(page);
	await expect(reopened.getByTestId("font-code-size-input")).toHaveValue("15");
	await expect(reopened.getByTestId("font-ligatures")).toHaveAttribute("data-active", "true");

	const resets = reopened
		.getByTestId("settings-text")
		.getByRole("button", { name: /^Reset .+ to default$/ });
	await expect(resets).toHaveCount(5);
	while ((await resets.count()) > 0) {
		const before = await resets.count();
		await resets.first().click();
		await expect(resets).toHaveCount(before - 1);
	}
	for (const token of FONT_TOKENS) await expect.poll(() => rootToken(page, token)).toBe("");
});

test("a font file added in Settings lands in the fonts folder, joins the lists, and applies", async ({
	page,
}) => {
	await connect(page);
	const dialog = await openFonts(page);
	await dialog
		.getByTestId("custom-fonts-input")
		.setInputFiles([
			FIXTURE_FILE,
			{ name: "Collection.ttc", mimeType: "font/collection", buffer: Buffer.from("ttcf") },
			{ name: "Broken.otf", mimeType: "font/otf", buffer: Buffer.from("not a font") },
		]);
	await expect(dialog.getByTestId("custom-fonts-added")).toContainText(FIXTURE_FAMILY);
	await expect(dialog.getByTestId("custom-font-issue-Collection.ttc")).toContainText(
		"Font collections (.ttc) aren't supported",
	);
	await expect(dialog.getByTestId("custom-font-issue-Broken.otf")).toContainText(
		"This file isn't a valid font",
	);
	const family = dialog.locator(
		`[data-testid="custom-font-family"][data-font-family="${FIXTURE_FAMILY}"]`,
	);
	await expect(family).toBeVisible();
	expect(existsSync(join(FONTS_DIR, FIXTURE_FILE.name))).toBe(true);
	expect(existsSync(join(FONTS_DIR, "Collection.ttc"))).toBe(false);
	expect(existsSync(join(FONTS_DIR, "Broken.otf"))).toBe(false);

	await dialog.getByTestId("font-interface-trigger").click();
	await page
		.locator(`[data-testid="font-interface-option"][data-font-family="${FIXTURE_FAMILY}"]`)
		.click();
	await expect
		.poll(() => rootToken(page, "--tr-font-family-interface"))
		.toBe(`"${FIXTURE_FAMILY}", var(--tr-font-family-interface-default)`);
	await expect
		.poll(() => page.evaluate((name) => document.fonts.check(`16px "${name}"`), FIXTURE_FAMILY))
		.toBe(true);
	await expect(family).toContainText("In use");

	rmSync(join(FONTS_DIR, FIXTURE_FILE.name));
	await expect(family).toHaveCount(0);
	await expect(dialog.getByTestId("font-interface-unavailable")).toBeVisible();
});

test("the installed list comes from the host's font service, scrolls inside the dialog, and a failed read offers retry", async ({
	page,
}) => {
	writeFileSync(E2E_INSTALLED_FONTS, JSON.stringify({ error: "fc-list is not installed" }));
	await connect(page);
	const dialog = await openFonts(page);
	await dialog.getByTestId("font-code-fallbacks-add").click();
	await expect(page.getByTestId("font-installed-failed")).toBeVisible();

	const fillers = Array.from({ length: 40 }, (_, index) => ({
		name: `Fixture Filler ${String(index).padStart(2, "0")}`,
		monospaceHint: false,
	}));
	writeFileSync(
		E2E_INSTALLED_FONTS,
		JSON.stringify([{ name: "Fixture Symbols", monospaceHint: true }, ...fillers]),
	);
	await page.getByTestId("font-installed-failed").getByRole("button", { name: "Retry" }).click();
	const list = page.getByTestId("font-code-fallbacks-list");
	await expect(list.getByText("Fixture Filler 39")).toBeAttached();
	await list.hover();
	await page.mouse.wheel(0, 600);
	await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
	await page
		.locator('[data-testid="font-code-fallbacks-option"][data-font-family="Fixture Symbols"]')
		.click();
	await expect(
		dialog.locator('[data-testid="font-code-fallbacks-chip"][data-font-family="Fixture Symbols"]'),
	).toBeVisible();
	await expect
		.poll(() => rootToken(page, "--tr-font-family-code"))
		.toBe(`"${CODE_FACE}", "Fixture Symbols", var(--tr-font-family-code-default)`);

	await dialog.getByRole("button", { name: "Remove Fixture Symbols" }).click();
	await expect.poll(() => rootToken(page, "--tr-font-family-code")).toBe("");
});

test("in a short window the code font picker keeps its search and a result reachable under the status and notice", async ({
	page,
}) => {
	writeFileSync(E2E_INSTALLED_FONTS, JSON.stringify({ error: "fc-list is not installed" }));
	await page.setViewportSize({ width: 1200, height: 420 });
	await connect(page);
	const dialog = await openFonts(page);
	await dialog.getByTestId("font-code-trigger").scrollIntoViewIfNeeded();
	await dialog.getByTestId("font-code-trigger").click();
	await expect(page.getByTestId("font-installed-failed")).toBeAttached();
	await expect(page.getByTestId("font-code-search")).toBeInViewport();
	const option = page.getByTestId("font-code-option").first();
	await expect(option).toBeInViewport({ ratio: 1 });
	const list = await page
		.getByTestId("font-code-list")
		.evaluate((element) => element.getBoundingClientRect().height);
	const row = await option.evaluate((element) => element.getBoundingClientRect().height);
	expect(list).toBeGreaterThanOrEqual(row);
	await option.click();
	await expect(page.getByTestId("font-code-search")).toHaveCount(0);
});

test("the weight slider says so when the chosen font has no weights to move between", async ({
	page,
}) => {
	await connect(page);
	const dialog = await openFonts(page);
	await expect(dialog.getByTestId("font-weight-hint")).toHaveCount(0);
	await dialog.getByTestId("custom-fonts-input").setInputFiles([FIXTURE_FILE]);
	await expect(dialog.getByTestId("custom-fonts-added")).toContainText(FIXTURE_FAMILY);
	await dialog.getByTestId("font-interface-trigger").click();
	await page
		.locator(`[data-testid="font-interface-option"][data-font-family="${FIXTURE_FAMILY}"]`)
		.click();
	await expect(dialog.getByTestId("font-weight-hint")).toContainText(
		`${FIXTURE_FAMILY} has no weights between regular and bold`,
	);

	await dialog.getByRole("button", { name: "Reset interface font to default" }).click();
	await expect(dialog.getByTestId("font-weight-hint")).toHaveCount(0);
});

test("a code size change re-measures an open Pierre file and keeps the comment being written", async ({
	page,
	baseURL,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "notes.txt" }).dblclick();
	await page.setViewportSize(PHONE_VIEWPORT);
	await hideAuxiliaryWorkbench(page);
	const fileView = page.getByTestId("file-view");
	const line = pierreLines(fileView, "plain-text-fixture");
	await expect(line).toHaveCount(1);
	const rowHeight = () => line.evaluate((element) => element.getBoundingClientRect().height);
	const before = await rowHeight();

	await selectPierreLine(fileView, "plain-text-fixture");
	const input = page.getByTestId("review-composer-input");
	await input.fill("Kept across a font change.");
	await updateHostSettings(baseURL, { codeFontSize: 18, writingFontSize: 24 });
	await expect(input).toHaveCSS("font-size", "24px");
	await expect.poll(rowHeight).toBeGreaterThan(before);
	await expect(input).toHaveValue("Kept across a font change.");
});

test("the terminal follows the code size by default and takes a size of its own that survives a reload", async ({
	page,
}) => {
	await openWorkspaceTerminal(page);
	await expect.poll(() => terminalFontSize(page)).toBe("14px");
	expect(await rootToken(page, "--tr-font-size-terminal")).toBe("");
	const atCodeSize = await terminalGrid(page);
	expect(atCodeSize.fits).toBe(true);

	const dialog = await openFonts(page);
	const preview = dialog.getByTestId("font-preview");
	const size = dialog.getByTestId("font-terminal-size-input");
	await expect(size).toHaveValue("");
	await expect(size).toHaveAttribute("placeholder", "14");
	await expect(dialog.getByTestId("settings-reset-terminal-font-size")).toHaveCount(0);
	await size.fill("49");
	await expect(size).toHaveAttribute("aria-invalid", "true");
	await size.fill("18");
	await size.press("Enter");
	await expect.poll(() => rootToken(page, "--tr-font-size-terminal")).toBe("18px");
	await expect(preview.locator("pre.tr-code-terminal")).toHaveCSS("font-size", "18px");
	await expect(preview.getByText("Terminal · 18 px")).toBeVisible();
	await expect(preview.locator("pre.tr-code-block")).toHaveCSS("font-size", "14px");
	await expect(preview.locator("pre.tr-code-editor")).toHaveCSS("font-size", "12px");
	expect(await rootToken(page, "--tr-font-size-code")).toBe("");
	await closeSettings(page);

	await expect.poll(() => terminalFontSize(page)).toBe("18px");
	await expect
		.poll(async () => {
			const grid = await terminalGrid(page);
			return grid.fits && grid.rowHeight > atCodeSize.rowHeight;
		})
		.toBe(true);

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await waitTerminalReady(page);
	await expect.poll(() => rootToken(page, "--tr-font-size-terminal")).toBe("18px");
	await expect.poll(() => terminalFontSize(page)).toBe("18px");
	const reopened = await openFonts(page);
	await expect(reopened.getByTestId("font-terminal-size-input")).toHaveValue("18");
	await expect(reopened.getByTestId("font-code-size-input")).toHaveValue("");
	await expect(reopened.getByTestId("settings-reset-terminal-font-size")).toBeVisible();
});

test("clearing the terminal size makes the terminal follow the code size again", async ({
	page,
	baseURL,
}) => {
	await openWorkspaceTerminal(page);
	await updateHostSettings(baseURL, { terminalFontSize: 18 });
	await expect.poll(() => terminalFontSize(page)).toBe("18px");

	const dialog = await openFonts(page);
	const size = dialog.getByTestId("font-terminal-size-input");
	await expect(size).toHaveValue("18");
	await size.fill("");
	await size.press("Enter");
	await expect.poll(() => rootToken(page, "--tr-font-size-terminal")).toBe("");
	await expect(size).toHaveValue("");
	await expect.poll(() => terminalFontSize(page)).toBe("14px");

	const code = dialog.getByTestId("font-code-size-input");
	await code.fill("16");
	await code.press("Enter");
	await expect.poll(() => rootToken(page, "--tr-font-size-code")).toBe("16px");
	await expect(size).toHaveAttribute("placeholder", "16");
	await expect(dialog.getByTestId("font-preview").getByText("Terminal · 16 px")).toBeVisible();
	await expect.poll(() => terminalFontSize(page)).toBe("16px");
	expect(await rootToken(page, "--tr-font-size-terminal")).toBe("");
	const content = dialog.getByTestId("content-font-size-input");
	await content.fill("48");
	await content.press("Enter");
	await expect(code).toHaveAttribute("placeholder", "48");
	await expect.poll(() => terminalFontSize(page)).toBe("16px");
	await code.clear();
	await code.press("Enter");
	await expect(size).toHaveAttribute("placeholder", "48");
	await expect.poll(() => terminalFontSize(page)).toBe("48px");
	await expect(dialog.locator("pre.tr-code-editor")).toHaveCSS("font-size", "46px");
	await code.fill("48");
	await code.press("Enter");
	await expect(dialog.getByTestId("settings-reset-code-size")).toBeVisible();
	await page.reload();
	await waitTerminalReady(page);
	await openFonts(page);
	await expect(code).toHaveValue("48");
	await dialog.getByTestId("settings-reset-content-font-size").click();
	await expect(content).toHaveValue("14");
	await expect.poll(() => terminalFontSize(page)).toBe("48px");
	await dialog.getByTestId("settings-reset-code-size").click();
	await expect.poll(() => terminalFontSize(page)).toBe("14px");
});
