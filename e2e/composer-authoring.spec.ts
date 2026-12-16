import { expect, type Locator, type Page, test } from "@playwright/test";
import { closeSettings, openSettingsSection, openWorkspaceChat } from "./fixtures/app";
import { composerText, copyComposerText as copy, setComposerSelection } from "./fixtures/composer";

const TABLE = [
	"| Method |  Path      | Note |",
	"| :----- | ---------: |:----:|",
	"|  GET   | /a \\| b   |      |",
	"| 😀 |x|",
].join("\n");
const FENCE = "```md\n| not | a |\n|-----|---|\n```";
const LOG = "  trace | line\n".repeat(11);

function observePrompts(page: Page): string[] {
	const sent: string[] = [];
	page.on("websocket", (socket) =>
		socket.on("framesent", ({ payload }) => {
			const frame = JSON.parse(payload.toString());
			if (frame.method === "session.prompt") sent.push(frame.params.text);
		}),
	);
	return sent;
}

async function paste(input: Locator, text: string): Promise<void> {
	await input.evaluate((el, value) => {
		const data = new DataTransfer();
		data.setData("text/plain", value);
		el.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
		);
	}, text);
}

function clipboard(input: Locator, kind: "copy" | "cut"): Promise<string> {
	return input.evaluate((el, type) => {
		const data = new DataTransfer();
		el.dispatchEvent(
			new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
		);
		return data.getData("text/plain");
	}, kind);
}

async function composeRichDraft(page: Page, input: Locator): Promise<string> {
	await input.fill("Check @README.m");
	await expect(page.getByTestId("mention-item").first()).toContainText("README.md");
	await input.press("Tab");
	await expect(input.locator('[data-composer-chip="file"]')).toHaveCount(1);
	await paste(input, `first:\n${TABLE}\n${FENCE}\n`);
	await paste(input, LOG);
	return `Check @README.md first:\n${TABLE}\n${FENCE}\n${LOG}`;
}

async function caretAtEnd(cell: Locator): Promise<void> {
	await cell.selectText();
	await cell.page().keyboard.press("ArrowRight");
}

const cellTexts = (input: Locator) =>
	input
		.locator("[data-composer-cell]")
		.evaluateAll((cells) => cells.map((cell) => cell.textContent ?? ""));

const cell = (input: Locator, index: number) => input.locator("[data-composer-cell]").nth(index);

function sourceOf(input: Locator): Promise<string> {
	return input.evaluate((root) => {
		const read = (element: Element): string =>
			element.matches("[data-composer-table]")
				? Array.from(element.children, read).join("\n")
				: element.matches("[data-composer-row]")
					? Array.from(element.children, (part) => part.textContent ?? "").join("")
					: (element.textContent ?? "");
		return Array.from(root.children)
			.filter((element) => !element.matches("[data-composer-gap]"))
			.map(read)
			.join("\n");
	});
}

async function pasteTable(page: Page, source: string): Promise<Locator> {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await paste(input, source);
	await expect(input.locator("[data-composer-table]")).toHaveCount(1);
	return input;
}

test("a table cell edits in place between a file chip, a fence and a folded paste; copy, undo, redo and send keep the literal source", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const source = await composeRichDraft(page, input);

	await expect(input.locator("[data-composer-table]")).toHaveCount(1);
	await expect(input.locator("[data-composer-chip]")).toHaveCount(2);
	await expect
		.poll(() => cellTexts(input))
		.toEqual(["Method", "Path", "Note", "GET", "/a \\| b", "", "😀", "x"]);
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeHidden();
	await expect(input.locator("[data-composer-syntax]").first()).toBeHidden();
	await expect(input.locator('[data-composer-cell="body"]').first()).toBeVisible();
	expect(await copy(input)).toBe(source);

	await input.locator("[data-composer-cell]").nth(3).selectText();
	await page.keyboard.type("POST");
	const edited = source.replace("|  GET   |", "|  POST   |");
	await expect.poll(() => cellTexts(input)).toContain("POST");
	await expect(input.locator("[data-composer-syntax]").first()).toBeHidden();
	expect(await copy(input)).toBe(edited);

	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(source);
	await input.press("ControlOrMeta+Shift+z");
	expect(await copy(input)).toBe(edited);

	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(edited);
	await expect(input).toHaveJSProperty("textContent", "");
});

test("typing a table keeps it as source while the caret is in its syntax and as cells otherwise, escaping a pipe typed in a cell", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("| a | b |");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("|---|---|");
	const table = input.locator("[data-composer-table]");
	await expect(table).toHaveCount(1);
	await expect(table).toHaveAttribute("data-composer-source", "true");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeVisible();
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("| 1 | 2 |");
	await expect.poll(() => cellTexts(input)).toEqual(["a", "b", "1", "2"]);

	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("after");
	await expect.poll(() => cellTexts(input)).toEqual(["a", "b", "1", "2", "after"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeHidden();

	await caretAtEnd(input.locator("[data-composer-cell]").nth(2));
	await page.keyboard.type("|3");
	await expect.poll(() => cellTexts(input)).toEqual(["a", "b", "1\\|3", "2", "after"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	const expected = "| a | b |\n|---|---|\n| 1\\|3 | 2 |\nafter";
	expect(await copy(input)).toBe(expected);
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(expected);
});

test("typing several words into a live cell keeps the grid and the exact source", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await paste(input, "| k | v |\n|---|---|\n| x | y |\n\nafter");
	await expect.poll(() => cellTexts(input)).toEqual(["k", "v", "x", "y"]);
	const table = input.locator("[data-composer-table]");
	await caretAtEnd(input.locator("[data-composer-cell]").nth(2));
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await page.keyboard.type(" ");
	await expect.poll(() => cellTexts(input)).toEqual(["k", "v", "x ", "y"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await page.keyboard.type("z");
	await expect.poll(() => cellTexts(input)).toEqual(["k", "v", "x z", "y"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeHidden();
	const expected = "| k | v |\n|---|---|\n| x z | y |\n\nafter";
	expect(await copy(input)).toBe(expected);
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(expected);
});

test("Shift+Enter over a selection from text into a cell replaces exactly that source", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "before\n| a | b |\n|---|---|\n|123|456|\n\nafter";
	await paste(input, source);
	await expect.poll(() => cellTexts(input)).toEqual(["a", "b", "123", "456"]);
	const rendered = await composerText(input);
	await setComposerSelection(input, rendered.indexOf("efo"), rendered.indexOf("5"));
	await page.keyboard.press("Shift+Enter");
	expect(await copy(input)).toBe("b\n56|\n\nafter");
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(source);
});

test("IME composition in a cell keeps its DOM until commit and restructures after it in one undo step", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP IME input is Chromium-only");
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await paste(input, "| k | v |\n|---|---|\n| x | y |");
	await expect.poll(() => cellTexts(input)).toEqual(["k", "v", "x", "y"]);
	const cell = input.locator("[data-composer-cell]").nth(2);
	await caretAtEnd(cell);
	const cdp = await page.context().newCDPSession(page);
	const node = await cell.evaluateHandle((el) => el.firstChild);
	for (const text of ["に", "にほ", "日本", "日本|"]) {
		await cdp.send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});
		await expect(cell).toHaveText(`x${text}`);
		expect(await cell.evaluate((el, first) => el.firstChild === first, node)).toBe(true);
	}
	await cdp.send("Input.insertText", { text: "日本|" });
	await expect.poll(() => cellTexts(input)).toEqual(["k", "v", "x日本", "", "y"]);
	const composed = "| k | v |\n|---|---|\n| x日本| | y |";
	expect(await copy(input)).toBe(composed);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => cellTexts(input)).toEqual(["k", "v", "x", "y"]);
	await input.press("ControlOrMeta+Shift+z");
	expect(await copy(input)).toBe(composed);
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(composed);
});

test("Live Markdown switches in Chat Settings without touching the draft or its undo history, persists per client and resets on", async ({
	page,
}) => {
	const input = await pasteTable(page, "| k | v |\n|---|---|\n| x | y |\n\nafter");
	await caretAtEnd(cell(input, 2));
	await page.keyboard.type("1");
	const source = "| k | v |\n|---|---|\n| x | y |\n\nafter";
	const edited = "| k | v |\n|---|---|\n| x1 | y |\n\nafter";
	await expect.poll(() => sourceOf(input)).toBe(edited);
	await expect(input).toHaveAttribute("data-live-markdown", "true");
	await expect(input.getByRole("table")).toHaveCount(1);
	await expect(input.getByRole("columnheader")).toHaveCount(2);
	await expect(input.getByRole("cell")).toHaveCount(2);

	await openSettingsSection(page, "chat");
	const toggle = page.getByTestId("composer-live-markdown-toggle");
	await expect(toggle).toBeChecked();
	await toggle.click();
	await expect(toggle).not.toBeChecked();
	await closeSettings(page);
	await expect(input).toHaveAttribute("data-live-markdown", "false");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeVisible();
	await expect(input.locator("[role]")).toHaveCount(0);
	expect(await sourceOf(input)).toBe(edited);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => sourceOf(input)).toBe(edited);

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	await expect(toggle).not.toBeChecked();
	await page.getByTestId("settings-reset-composer-live-markdown").click();
	await expect(toggle).toBeChecked();
	await closeSettings(page);
	await openWorkspaceChat(page);
	await expect(page.getByTestId("chat-input")).toHaveAttribute("data-live-markdown", "true");
});

test("Tab, Shift+Tab and Enter move between live cells, Enter on the last row adds one, and Tab past the last cell leaves the table untouched", async ({
	page,
}) => {
	const sent = observePrompts(page);
	const source = "| k | v |\n| :- | -: |\n|  x  |y|";
	const input = await pasteTable(page, source);
	const table = input.locator("[data-composer-table]");
	await expect.poll(() => cellTexts(input)).toEqual(["k", "v", "x", "y"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");

	await caretAtEnd(cell(input, 0));
	await page.keyboard.press("Tab");
	await page.keyboard.type("V");
	await page.keyboard.press("Tab");
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Y");
	await expect.poll(() => sourceOf(input)).toBe("| k | V |\n| :- | -: |\n|  x  |Y|");
	await page.keyboard.press("Enter");
	await page.keyboard.type("z");
	const grown = "| k | V |\n| :- | -: |\n|  x  |Y|\n|  | z |";
	await expect.poll(() => sourceOf(input)).toBe(grown);
	await expect.poll(() => cellTexts(input)).toEqual(["k", "V", "x", "Y", "", "z"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");

	await page.keyboard.press("Tab");
	await expect(input).toBeFocused();
	expect(await sourceOf(input)).toBe(grown);
	await page.keyboard.type("after");
	await expect.poll(() => sourceOf(input)).toBe(`${grown}\n\nafter`);
	await expect.poll(() => cellTexts(input)).toEqual(["k", "V", "x", "Y", "", "z"]);
	await page.keyboard.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(`${grown}\n\nafter`);
});

test("Escape lets Tab leave a live table, a second Escape leaves the field, and the queue keys still send from a cell", async ({
	page,
}) => {
	const sent = observePrompts(page);
	const source = "| k | v |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	await caretAtEnd(cell(input, 2));
	await page.keyboard.press("Escape");
	await expect(input).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(input).not.toBeFocused();
	expect(await sourceOf(input)).toBe(source);

	await caretAtEnd(cell(input, 2));
	await page.keyboard.press("Escape");
	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();

	await caretAtEnd(cell(input, 3));
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(source);
});

test("the table toolbar inserts and deletes rows and columns and aligns a column, editing only the needed source", async ({
	page,
}) => {
	const sent = observePrompts(page);
	const source =
		"| Method |  Path      |\n| :----- | ---------: |\n|  GET   | /a \\| b   |\n\nafter";
	const input = await pasteTable(page, source);
	const bar = page.getByTestId("composer-table-bar");
	await expect(bar).toHaveCount(0);
	await caretAtEnd(cell(input, 2));
	await expect(bar).toBeVisible();
	await expect(bar).toHaveAttribute("role", "toolbar");
	const act = (action: string) => bar.getByTestId(`composer-table-${action}`).click();

	await act("row-below");
	await expect(input).toBeFocused();
	await page.keyboard.type("PUT");
	const rows =
		"| Method |  Path      |\n| :----- | ---------: |\n|  GET   | /a \\| b   |\n| PUT |  |\n\nafter";
	await expect.poll(() => sourceOf(input)).toBe(rows);

	await act("column-right");
	await page.keyboard.type("ok");
	const columns =
		"| Method |  |  Path      |\n| :----- | ------ | ---------: |\n|  GET   |  | /a \\| b   |\n| PUT | ok |  |\n\nafter";
	await expect.poll(() => sourceOf(input)).toBe(columns);

	await act("align-center");
	const centered = columns.replace("| ------ |", "| :----: |");
	await expect.poll(() => sourceOf(input)).toBe(centered);
	await expect(cell(input, 1)).toHaveClass(/text-center/);

	await act("delete-column");
	const narrowed =
		"| Method |  Path      |\n| :----- | ---------: |\n|  GET   | /a \\| b   |\n| PUT |  |\n\nafter";
	await expect.poll(() => sourceOf(input)).toBe(narrowed);

	await act("delete-row");
	await expect.poll(() => sourceOf(input)).toBe(source);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(narrowed);
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(source);
});

test("clearing an unevenly padded cell keeps the grid, its padding and the caret", async ({
	page,
}) => {
	const input = await pasteTable(page, "|   x   | y |\n|---|---|\n| 1 | 2 |\n\nafter");
	const table = input.locator("[data-composer-table]");
	await caretAtEnd(cell(input, 0));
	await page.keyboard.press("Backspace");
	await expect.poll(() => cellTexts(input)).toEqual(["", "y", "1", "2"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await page.keyboard.type("z");
	await expect.poll(() => sourceOf(input)).toBe("|   z   | y |\n|---|---|\n| 1 | 2 |\n\nafter");

	await cell(input, 0).selectText();
	await page.keyboard.type(" ");
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await page.keyboard.type("w");
	await expect.poll(() => sourceOf(input)).toBe("|    w   | y |\n|---|---|\n| 1 | 2 |\n\nafter");
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
});

test("a selection across live cells clears only their content; select-all and Shift+Enter stay literal", async ({
	page,
}) => {
	const source = "| abc | def |\n|---|---|\n| 123 | 456 |\n\nafter";
	const input = await pasteTable(page, source);
	const rendered = await composerText(input);
	await setComposerSelection(input, rendered.indexOf("bc"), rendered.indexOf("3"));
	await page.keyboard.press("Backspace");
	await expect.poll(() => sourceOf(input)).toBe("| a |  |\n|---|---|\n| 3 | 456 |\n\nafter");
	await expect(input.locator("[data-composer-table]")).not.toHaveAttribute(
		"data-composer-source",
		"true",
	);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
	await setComposerSelection(input, rendered.indexOf("bc"), rendered.indexOf("3"));
	await page.keyboard.type("|");
	await expect.poll(() => sourceOf(input)).toBe("| a\\| |  |\n|---|---|\n| 3 | 456 |\n\nafter");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);

	await caretAtEnd(cell(input, 2));
	await page.keyboard.press("Shift+Enter");
	await expect
		.poll(() => sourceOf(input))
		.toBe("| abc | def |\n|---|---|\n| 123\n | 456 |\n\nafter");

	await input.press("ControlOrMeta+a");
	await page.keyboard.press("Backspace");
	await expect.poll(() => sourceOf(input)).toBe("");
});

test("a malformed table stays editable source: Tab leaves the field and Enter sends the literal text", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("| a | b |");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("|---|");
	await expect(input.locator("[data-composer-table]")).toHaveCount(0);
	await page.keyboard.press("Tab");
	await expect(input).not.toBeFocused();
	await input.focus();
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe("| a | b |\n|---|");
});

test("with Live Markdown off a table is literal source: no toolbar, Tab leaves and Enter sends", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await page.addInitScript(() => {
		localStorage.setItem(`thinkrail-composer-live-markdown:${location.origin}`, "false");
	});
	const source = "| k | v |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	await expect(input).toHaveAttribute("data-live-markdown", "false");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeVisible();
	await page.keyboard.type("!");
	await expect.poll(() => sourceOf(input)).toBe(`${source}!`);
	await caretAtEnd(cell(input, 2));
	await expect(page.getByTestId("composer-table-bar")).toHaveCount(0);
	await page.keyboard.type("|");
	await expect.poll(() => sourceOf(input)).toBe("| k | v |\n|---|---|\n| x| | y |!");
	await page.keyboard.press("Tab");
	await expect(input).not.toBeFocused();
	await input.focus();
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe("| k | v |\n|---|---|\n| x| | y |!");
});

test("a wide table scrolls inside the field on a narrow panel and its toolbar stays within the composer", async ({
	page,
}) => {
	const header = Array.from({ length: 8 }, (_, index) => `column_number_${index}`);
	const source = [
		`| ${header.join(" | ")} |`,
		`|${header.map(() => "---").join("|")}|`,
		`| ${header.map((_, index) => `value_${index}`).join(" | ")} |`,
	].join("\n");
	const input = await pasteTable(page, source);
	await page.setViewportSize({ width: 420, height: 860 });
	const table = input.locator("[data-composer-table]");
	await caretAtEnd(cell(input, 15));
	const metrics = await input.evaluate((field) => {
		const grid = field.querySelector("[data-composer-table]");
		return {
			field: field.scrollWidth - field.clientWidth,
			grid: grid ? grid.scrollWidth - grid.clientWidth : 0,
		};
	});
	expect(metrics.field).toBeLessThanOrEqual(1);
	expect(metrics.grid).toBeGreaterThan(0);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	const bar = page.getByTestId("composer-table-bar");
	await expect(bar).toBeVisible();
	const composer = await page.getByTestId("chat-composer").boundingBox();
	const toolbar = await bar.boundingBox();
	expect(composer && toolbar && toolbar.x + toolbar.width <= composer.x + composer.width + 1).toBe(
		true,
	);
});

test("an @ file picked with the mouse becomes a chip", async ({ page }) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("Check @README.m");
	const item = page.getByTestId("mention-item").first();
	await expect(item).toContainText("README.md");
	await item.click();
	await expect(input.locator('[data-composer-chip="file"]')).toHaveCount(1);
	await expect(input).toBeFocused();
});

test("in a live cell the @ menu keeps Enter and the send button names its key; a click below a final table rests after it", async ({
	page,
}) => {
	const source = "| file | note |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	await caretAtEnd(cell(input, 2));
	await expect(page.getByTestId("chat-send").locator("kbd")).toHaveText(/⌘|Ctrl/);
	await page.keyboard.type(" @README.m");
	await expect(page.getByTestId("mention-item").first()).toContainText("README.md");
	await page.keyboard.press("Enter");
	await expect(cell(input, 2).locator('[data-composer-chip="file"]')).toHaveCount(1);
	await expect(input.locator("[data-composer-cell]")).toHaveCount(4);
	await expect(input.locator('[data-composer-row="body"]')).toHaveCount(1);

	const field = await input.boundingBox();
	if (!field) throw new Error("no field box");
	await page.mouse.click(field.x + 24, field.y + field.height - 2);
	await expect(page.getByTestId("chat-send").locator("kbd")).not.toHaveText(/⌘|Ctrl/);
	await page.keyboard.type("after");
	await expect
		.poll(() => sourceOf(input))
		.toBe("| file | note |\n|---|---|\n| x README.md  | y |\n\nafter");
});

test("the gap below a final table survives modifier keys: a paste under a held modifier, Alt+Backspace and Escape", async ({
	page,
}) => {
	const source = "| k | v |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	const gap = input.locator("[data-composer-gap]");
	await expect(gap).toBeVisible();
	await page.keyboard.down("ControlOrMeta");
	await paste(input, "pasted\nmore");
	await page.keyboard.up("ControlOrMeta");
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\npasted\nmore`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
	await expect(gap).toBeVisible();

	await page.keyboard.press("Alt+Backspace");
	await expect(gap).toHaveCount(0);
	expect(await sourceOf(input)).toBe(source);
	await page.keyboard.press("Tab");
	await expect(gap).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();
	expect(await sourceOf(input)).toBe(source);
});

test("text dropped below a final table starts a paragraph instead of joining its last row, even one without outer pipes", async ({
	page,
}) => {
	const source = "k | v\n--|--\nx | y";
	const input = await pasteTable(page, source);
	const field = await input.boundingBox();
	if (!field) throw new Error("no field box");
	await input.evaluate(
		(el, point) => {
			const data = new DataTransfer();
			data.setData("text/plain", "dropped");
			el.dispatchEvent(
				new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, ...point }),
			);
		},
		{ clientX: field.x + 24, clientY: field.y + field.height - 2 },
	);
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\ndropped`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
});

test("multi-line text inserted at the gap below a final table starts a paragraph", async ({
	page,
}) => {
	const source = "| k | v |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	await expect(input.locator("[data-composer-gap]")).toBeVisible();
	await input.evaluate((el) =>
		el.dispatchEvent(
			new InputEvent("beforeinput", {
				bubbles: true,
				cancelable: true,
				inputType: "insertText",
				data: "a\nb",
			}),
		),
	);
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\na\nb`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
});

test("cut and copy of a range covering a first or final live table carry all of its source; paste and undo restore it", async ({
	page,
}) => {
	const final = "Expected:\n| a | b |\n|---|---|\n| c | d |";
	const input = await pasteTable(page, final);
	const rendered = await composerText(input);
	await setComposerSelection(input, rendered.lastIndexOf("d") + 1, 0);
	expect(await clipboard(input, "copy")).toBe(final);
	expect(await clipboard(input, "cut")).toBe(final);
	await expect.poll(() => sourceOf(input)).toBe("");
	await paste(input, final);
	await expect.poll(() => sourceOf(input)).toBe(final);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe("");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(final);

	const first = "| a | b |\n|---|---|\n| c | d |\n\nafter";
	const cut = first.slice(0, first.indexOf("after") + 1);
	await input.press("ControlOrMeta+a");
	await paste(input, first);
	await expect.poll(() => sourceOf(input)).toBe(first);
	const shown = await composerText(input);
	await setComposerSelection(input, shown.indexOf("a"), shown.indexOf("after") + 1);
	expect(await clipboard(input, "cut")).toBe(cut);
	await expect.poll(() => sourceOf(input)).toBe("fter");
	await paste(input, cut);
	await expect.poll(() => sourceOf(input)).toBe(first);
});

test("focus returning to the field keeps the gap below a final table; a click still places the caret", async ({
	page,
}) => {
	const source = "| k | v |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	const gap = input.locator("[data-composer-gap]");
	await expect(gap).toBeVisible();
	await page.keyboard.press("Tab");
	await expect(input).not.toBeFocused();
	await page.keyboard.press("Shift+Tab");
	await expect(input).toBeFocused();
	await page.keyboard.type("after");
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\nafter`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);

	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();
	await page.evaluate(() => document.getSelection()?.removeAllRanges());
	await input.focus();
	await page.keyboard.type("!");
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\n!`);
	await input.press("ControlOrMeta+z");

	await page.keyboard.press("Escape");
	await cell(input, 2).click();
	await expect(page.getByTestId("composer-table-bar")).toBeVisible();
	await expect(gap).toHaveCount(0);
});

test("IME at the gap below a final table: a cancelled composition leaves the draft and the gap, a committed one is one undo step", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP IME input is Chromium-only");
	const sent = observePrompts(page);
	const source = "| k | v |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	const gap = input.locator("[data-composer-gap]");
	await expect(gap).toBeVisible();
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
	await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
	await expect(gap).toBeVisible();
	expect(await sourceOf(input)).toBe(source);
	expect(sent).toEqual([]);

	await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
	await cdp.send("Input.insertText", { text: "日" });
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\n日`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
	await expect(gap).toBeVisible();
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\n日`);
	await input.press("Enter");
	await expect.poll(() => sent).toEqual([`${source}\n\n日`]);
});
