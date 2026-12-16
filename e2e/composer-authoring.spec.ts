import { expect, type Locator, type Page, test } from "@playwright/test";
import { closeSettings, openSettingsSection, openWorkspaceChat } from "./fixtures/app";
import { composerText, copyComposerText as copy, setComposerSelection } from "./fixtures/composer";
import { E2eWire } from "./fixtures/wire";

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
					: ((element.querySelector("[data-code-content]") ?? element).textContent ?? "");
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

function codeTokens(input: Locator): Promise<[string, string][]> {
	return input
		.locator("[data-composer-code] [data-code-token]")
		.evaluateAll((spans) =>
			spans.map((span) => [
				span.textContent?.trim() ?? "",
				span.getAttribute("data-code-token") ?? "",
			]),
		);
}

function codeToken(input: Locator, word: string) {
	return input.evaluate((root, text) => {
		const span = Array.from(
			root.querySelectorAll<HTMLElement>("[data-composer-code] [data-code-token]"),
		).find((element) => element.textContent?.trim() === text);
		if (!span) return null;
		const token = span.dataset.codeToken ?? "";
		const probe = root.ownerDocument.createElement("span");
		probe.style.color = `var(--code-${token})`;
		root.ownerDocument.body.append(probe);
		const expected = getComputedStyle(probe).color;
		probe.remove();
		const color = getComputedStyle(span).color;
		return { token, themed: color === expected && color !== getComputedStyle(root).color };
	}, word);
}

function codeSlabs(input: Locator) {
	return input.evaluate((root) => {
		const probe = root.ownerDocument.createElement("div");
		probe.className = "tr-code-block";
		probe.style.background = "var(--container-elevated-bg)";
		root.ownerDocument.body.append(probe);
		const expected = getComputedStyle(probe);
		const code = { font: expected.fontFamily, background: expected.backgroundColor };
		probe.remove();
		const line = Array.from(root.children).find((child) => !child.matches("[data-composer-code]"));
		return {
			prose: line ? getComputedStyle(line).fontFamily !== code.font : null,
			blocks: Array.from(root.querySelectorAll<HTMLElement>("[data-composer-code]"), (block) => {
				const content = block.querySelector("[data-code-content]") ?? block;
				return {
					slab: getComputedStyle(block).backgroundColor === code.background,
					code: getComputedStyle(content).fontFamily === code.font,
					text: content.textContent,
				};
			}),
		};
	});
}

async function caretAtSource(input: Locator, offset: number): Promise<void> {
	const joins = await input.evaluate((root, at) => {
		const visible = (block: Element) => {
			const walker = root.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
			let length = 0;
			for (let node = walker.nextNode(); node; node = walker.nextNode())
				if (!node.parentElement?.closest('[contenteditable="false"]'))
					length += node.textContent?.length ?? 0;
			return length;
		};
		let source = 0;
		const blocks = Array.from(root.children);
		for (const [index, block] of blocks.entries()) {
			source += visible(block);
			if (at <= source) return index;
			source += 1;
		}
		return blocks.length - 1;
	}, offset);
	await setComposerSelection(input, offset - joins);
}

async function recordCopies(page: Page): Promise<void> {
	await page.evaluate(() => {
		const copied: string[] = [];
		Reflect.set(window, "__copied", copied);
		navigator.clipboard.writeText = async (text: string) => {
			copied.push(text);
		};
	});
}

const copied = (page: Page) => page.evaluate(() => Reflect.get(window, "__copied"));

async function textBox(input: Locator, text: string) {
	const box = await input.evaluate((root, wanted) => {
		const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.parentElement?.closest('[contenteditable="false"]')) continue;
			const at = node.textContent?.indexOf(wanted) ?? -1;
			if (at < 0) continue;
			const range = root.ownerDocument.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + wanted.length);
			const rect = range.getBoundingClientRect();
			return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
		}
		return null;
	}, text);
	if (!box) throw new Error(`no visible text ${text}`);
	return box;
}

async function dragAcross(page: Page, input: Locator, text: string): Promise<void> {
	const box = await textBox(input, text);
	await page.mouse.move(box.left + 1, box.y);
	await page.mouse.down();
	await page.mouse.move(box.right - 1, box.y, { steps: 6 });
	await page.mouse.up();
}

const header = (input: Locator, index: number) => input.locator("[data-code-header]").nth(index);

function coveredSource(input: Locator) {
	return input.evaluate((root) => {
		const doc = root.ownerDocument;
		const inContent = (x: number, y: number) =>
			!!doc.elementFromPoint(x, y)?.closest("[data-code-content]");
		const fence = root.querySelector("[data-code=active] [data-code-fence]");
		const content = fence?.closest("[data-code-content]");
		if (!fence || !content) return null;
		const clip = content.getBoundingClientRect();
		const covered: number[] = [];
		const walker = doc.createTreeWalker(fence, NodeFilter.SHOW_TEXT);
		let offset = 0;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (let at = 0; at < (node.textContent?.length ?? 0); at++, offset++) {
				const range = doc.createRange();
				range.setStart(node, at);
				range.setEnd(node, at + 1);
				const rect = range.getBoundingClientRect();
				const x = rect.left + rect.width / 2;
				const y = rect.top + rect.height / 2;
				if (!rect.width || x < clip.left || x > clip.right) continue;
				if (!inContent(x, y)) covered.push(offset);
			}
		}
		const caret = doc.getSelection()?.getRangeAt(0).getBoundingClientRect();
		const hidden = !caret?.height || !inContent(caret.left, caret.top + caret.height / 2);
		return { covered, caret: hidden ? "covered" : "visible" };
	});
}

test("a fence is one code block with real token colors across a blank line; Markdown and mentions stay literal inside; copy and send are exact", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const fence = "```ts\nif (status === 429) {\n\n  return retry(req); // **x** [a](b)\n}\n```";
	const source = `# Retry\n${fence}\nthen **bold**`;
	await paste(input, source);
	const block = input.locator("[data-composer-code]");
	await expect(block).toHaveCount(1);
	await expect.poll(() => codeToken(input, "return")).toEqual({ token: "keyword", themed: true });
	await expect.poll(() => codeToken(input, "retry")).toEqual({ token: "function", themed: true });
	await expect(block.locator("[data-markdown]")).toHaveCount(0);
	await expect(input.locator('[data-markdown="strong"]')).toHaveJSProperty(
		"textContent",
		"**bold**",
	);
	await expect(input.locator("pre, code, strong, a")).toHaveCount(0);
	expect(await sourceOf(input)).toBe(source);

	const comment = source.indexOf("// **x**");
	await caretAtSource(input, comment);
	await page.keyboard.type("@REA");
	await page.keyboard.press("Tab");
	const edited = `${source.slice(0, comment)}@REA  ${source.slice(comment)}`;
	await expect.poll(() => sourceOf(input)).toBe(edited);
	await expect(input.locator("[data-composer-chip]")).toHaveCount(0);
	expect(await copy(input)).toBe(edited);
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(edited);
});

test("an idle block's header names its language where the opening fence was; an unknown tag shows raw, an untagged one invites a pick, and a long line scrolls inside the block", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	await page.setViewportSize({ width: 420, height: 860 });
	const input = page.getByTestId("chat-input");
	await input.focus();
	const long = `const a = "${"x".repeat(160)}";`;
	const source = `\`\`\`ts\n${long}\n\`\`\`\n\`\`\`foo\nconst b = 2;\n\`\`\`\n\`\`\`\nconst c = 3;\n\`\`\`\nend`;
	await paste(input, source);
	const blocks = input.locator("[data-composer-code]");
	await expect(blocks).toHaveCount(3);
	await expect.poll(() => codeToken(input, "const")).toEqual({ token: "keyword", themed: true });
	await expect(blocks.nth(1).locator("[data-code-token]")).toHaveCount(0);
	await expect(blocks.nth(2).locator("[data-code-token]")).toHaveCount(0);
	const triggers = input.getByTestId("composer-code-language");
	await expect(triggers).toHaveText(["TypeScript", "foo", "Language"]);
	const fences = blocks.nth(0).locator("[data-code-fence]");
	await expect(fences).toHaveCount(2);
	for (const fence of await fences.all()) await expect(fence).toBeHidden();
	const content = blocks.nth(0).locator("[data-code-content]");
	expect(await content.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
	expect(await input.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
	const trigger = await triggers.nth(0).boundingBox();
	const body = await textBox(input, "const");
	expect(trigger && trigger.y + trigger.height / 2 < body.y).toBe(true);

	await setComposerSelection(input, source.indexOf("const a"));
	for (const fence of await fences.all()) await expect(fence).toBeVisible();
	expect(await sourceOf(input)).toBe(source);
	expect(await copy(input)).toBe(source);
});

test("a drag next to a revealed code block selects exactly the text under the pointer, and typing replaces it", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source =
		"first words here\nalpha beta gamma\n```ts\nconst c = 3;\n```\nafter the block\nsecond line here";
	await paste(input, source);
	const fence = input.locator("[data-code-fence]").first();
	let current = source;
	for (const [word, typed] of [
		["beta", "X"],
		["the", "Y"],
	] as const) {
		await caretAtSource(input, current.indexOf("c = 3"));
		await expect(fence).toBeVisible();
		await dragAcross(page, input, word);
		expect(await clipboard(input, "copy")).toBe(word);
		await page.keyboard.type(typed);
		current = current.replace(word, typed);
		await expect.poll(() => sourceOf(input)).toBe(current);
		await expect(fence).toBeHidden();
	}
});

test("a drag that starts with focus on a code block's header selects exactly the text under the pointer, and a window blur ends a press", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "first words here\nalpha beta gamma\n```ts\nconst c = 3;\n```\nafter the block";
	await paste(input, source);
	const fence = input.locator("[data-code-fence]").first();
	await caretAtSource(input, source.indexOf("c = 3"));
	await expect(fence).toBeVisible();
	await page.keyboard.press("Escape");
	await page.keyboard.press("Tab");
	await expect(header(input, 0).getByTestId("composer-code-language")).toBeFocused();
	await dragAcross(page, input, "beta");
	await expect(input).toBeFocused();
	expect(await clipboard(input, "copy")).toBe("beta");
	await page.keyboard.type("X");
	const edited = source.replace("beta", "X");
	await expect.poll(() => sourceOf(input)).toBe(edited);
	await expect(fence).toBeHidden();

	await caretAtSource(input, edited.indexOf("c = 3"));
	await expect(fence).toBeVisible();
	const words = await textBox(input, "words");
	await page.mouse.move(words.left + 1, words.y);
	await page.mouse.down();
	await expect(fence).toBeVisible();
	await page.evaluate(() => window.dispatchEvent(new FocusEvent("blur")));
	await expect(fence).toBeHidden();
	await page.mouse.up();
	expect(await sourceOf(input)).toBe(edited);
});

test("a drag inside an idle untagged code block selects exactly the text under the pointer, and typing replaces it", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "before\n```\nconst c = 3;\nconst d = 4;\n```\nafter";
	await paste(input, source);
	await setComposerSelection(input, 1);
	await expect(input.locator("[data-code-fence]").first()).toBeHidden();
	await dragAcross(page, input, "d = 4");
	expect(await clipboard(input, "copy")).toBe("d = 4");
	await expect(input.locator("[data-code-fence]").first()).toBeVisible();
	await page.keyboard.type("X");
	await expect.poll(() => sourceOf(input)).toBe(source.replace("d = 4", "X"));
});

test("live code keys: a typed fence closes on Enter, Enter keeps indentation, Shift+Enter is literal, Tab and Shift+Tab indent, Escape releases Tab to the block's header", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("Run:");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("```ts");
	await page.keyboard.press("Enter");
	await expect.poll(() => sourceOf(input)).toBe("Run:\n```ts\n\n```");
	await expect(page.getByTestId("chat-send").locator("kbd")).toHaveText(/⌘|Ctrl/);
	await page.keyboard.type("if (a) {");
	await page.keyboard.press("Enter");
	await page.keyboard.type("go();");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("}");
	const typed = "Run:\n```ts\nif (a) {\n  go();\n}\n```";
	await expect.poll(() => sourceOf(input)).toBe(typed);
	await expect.poll(() => codeToken(input, "if")).toEqual({ token: "keyword", themed: true });

	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("Shift+Tab");
	await expect.poll(() => sourceOf(input)).toBe("Run:\n```ts\nif (a) {\ngo();\n}\n```");
	await page.keyboard.press("Home");
	await page.keyboard.press("Tab");
	await expect.poll(() => sourceOf(input)).toBe(typed);
	await expect(input).toBeFocused();

	await page.keyboard.press("Escape");
	await expect(input).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(header(input, 0).getByTestId("composer-code-language")).toBeFocused();
	expect(await sourceOf(input)).toBe(typed);
	await page.keyboard.press("Shift+Tab");
	await expect(input).toBeFocused();

	await caretAtSource(input, typed.indexOf("go"));
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(typed);
});

test("past the 32nd code block Enter still adds an indented line instead of sending, Shift+Tab outdents and the send key says so", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "```ts\nif (a) {\n```\n".repeat(33);
	await paste(input, source);
	await input.locator('[data-composer-chip="paste"]').click();
	const blocks = input.locator("[data-composer-code]");
	await expect(blocks).toHaveCount(33);
	await expect(input.getByTestId("composer-code-language")).toHaveCount(32);
	await expect(blocks.nth(31).locator("[data-code-token]").first()).toBeAttached();
	await expect(blocks.nth(32).locator("[data-code-token]")).toHaveCount(0);
	const at = source.lastIndexOf("{") + 1;
	await caretAtSource(input, at);
	await expect(page.getByTestId("chat-send").locator("kbd")).toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await expect.poll(() => sourceOf(input)).toBe(`${source.slice(0, at)}\n  ${source.slice(at)}`);
	await page.keyboard.press("Shift+Tab");
	await expect.poll(() => sourceOf(input)).toBe(`${source.slice(0, at)}\n${source.slice(at)}`);
	await expect(input).toBeFocused();
	expect(sent).toEqual([]);
});

test("editing mid-block recolors only from the new text, and undo restores both", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "```ts\nconst a = 1;\nlet b = 2;\n```";
	await paste(input, source);
	await expect.poll(() => codeTokens(input)).toEqual(expect.arrayContaining([["let", "keyword"]]));
	const at = source.indexOf("let");
	await setComposerSelection(input, at, at + 3);
	await page.keyboard.type("var x");
	const edited = source.replace("let", "var x");
	await expect.poll(() => sourceOf(input)).toBe(edited);
	await expect.poll(() => codeTokens(input)).toEqual(expect.arrayContaining([["var", "keyword"]]));
	expect((await codeTokens(input)).map(([text]) => text)).not.toContain("let");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(source);
	await expect.poll(() => codeTokens(input)).toEqual(expect.arrayContaining([["let", "keyword"]]));
});

test("each block's header copies, collapses or retags that block with the caret elsewhere, and suggests a language only on confirmation", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	await recordCopies(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source =
		"```ts\nconst a = 1;\nconst b = 2;\n```\nmid\n```\ninterface A { b: string }\n```\nend";
	await paste(input, source);
	const mid = source.indexOf("mid") + 1;
	await caretAtSource(input, mid);
	const blocks = input.locator("[data-composer-code]");
	const second = header(input, 1);
	const tools = (index: number) => header(input, index).getByTestId("composer-code-tools");
	await page.mouse.move(0, 0);
	await expect(tools(1)).toHaveCSS("opacity", "0");
	await blocks.nth(1).hover();
	await expect(tools(1)).toHaveCSS("opacity", "1");
	await second.getByRole("button", { name: "Copy" }).click();
	await expect.poll(() => copied(page)).toEqual(["interface A { b: string }"]);

	const first = header(input, 0);
	await blocks.nth(0).hover();
	await first.getByRole("button", { name: "Collapse" }).click();
	await expect(blocks.nth(0)).toHaveAttribute("data-code-folded", "2 lines");
	await page.mouse.move(0, 0);
	await expect(tools(0)).toHaveCSS("opacity", "1");
	await expect(tools(1)).toHaveCSS("opacity", "0");
	for (const part of await blocks.nth(0).locator("[data-code-hidden]").all())
		await expect(part).toBeHidden();
	expect(await sourceOf(input)).toBe(source);
	await page.keyboard.type("Z");
	const typed = `${source.slice(0, mid)}Z${source.slice(mid)}`;
	await expect.poll(() => sourceOf(input)).toBe(typed);
	await first.getByRole("button", { name: "Expand" }).click();
	await expect(blocks.nth(0)).not.toHaveAttribute("data-code-folded");

	await second.getByTestId("composer-code-language").click();
	await page.getByRole("menuitemradio", { name: "Python" }).click();
	const python = typed.replace("```\ninterface", "```python\ninterface");
	await expect.poll(() => sourceOf(input)).toBe(python);
	await expect(input).toBeFocused();
	await expect(second.getByTestId("composer-code-language")).toHaveText("Python");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(typed);

	await caretAtSource(input, typed.indexOf("b: string"));
	await page.mouse.move(0, 0);
	const suggestion = second.getByTestId("composer-code-suggest");
	await expect(suggestion).toContainText("TypeScript");
	expect(await sourceOf(input)).toBe(typed);
	await suggestion.click();
	const suggested = typed.replace("```\ninterface", "```typescript\ninterface");
	await expect.poll(() => sourceOf(input)).toBe(suggested);
	await expect(second.getByTestId("composer-code-suggest")).toHaveCount(0);
	expect(await copy(input)).toBe(suggested);
});

test("a revealed block's header covers none of its source: long fence metadata and the caret stay visible, and a narrow single-block draft picks its language by pointer and keyboard", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "```typescript title=example-file.ts showLineNumbers\nhello world\n```";
	await paste(input, source);
	const trigger = header(input, 0).getByTestId("composer-code-language");
	for (const [width, at] of [
		[1280, source.indexOf("mbers")],
		[390, source.indexOf("title") + 7],
	] as const) {
		await page.setViewportSize({ width, height: 850 });
		await caretAtSource(input, at);
		await expect(input.locator("[data-code=active]")).toHaveCount(1);
		expect(await coveredSource(input)).toEqual({ covered: [], caret: "visible" });
		await expect(trigger).toBeVisible();
		await expect(trigger).toHaveText("TypeScript");
		const row = await header(input, 0).boundingBox();
		const pick = await trigger.boundingBox();
		const opening = await input
			.locator("[data-code=active] [data-code-fence]")
			.first()
			.boundingBox();
		if (!row || !pick || !opening) throw new Error("no header geometry");
		expect({
			inRow: pick.y >= row.y && pick.y + pick.height <= row.y + row.height,
			aboveSource: row.y + row.height <= opening.y,
		}).toEqual({ inRow: true, aboveSource: true });
		expect(await input.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
	}
	await trigger.click();
	await page.getByRole("menuitemradio", { name: "Python" }).click();
	const python = source.replace("```typescript", "```python");
	await expect.poll(() => sourceOf(input)).toBe(python);
	await expect(input).toBeFocused();
	await page.keyboard.press("Escape");
	await page.keyboard.press("Tab");
	await expect(trigger).toBeFocused();
	await page.keyboard.press("z");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("menuitemradio", { name: "Plain text" })).toBeFocused();
	await page.keyboard.type("Rust");
	await expect(page.getByRole("menuitemradio", { name: "Rust" })).toBeFocused();
	expect(await sourceOf(input)).toBe(python);
	await page.keyboard.press("Enter");
	await expect.poll(() => sourceOf(input)).toBe(source.replace("```typescript", "```rust"));
	await expect(input).toBeFocused();
	await expect(trigger).toHaveText("Rust");
});

test("at phone width in Russian a block's header keeps its picker, suggestion and actions inside the block", async ({
	page,
	baseURL,
}) => {
	if (!baseURL) throw new Error("The locale switch needs the isolated host URL");
	await openWorkspaceChat(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		await wire.request("settings.update", { config: { locale: "ru" } });
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		const input = page.getByTestId("chat-input");
		await input.focus();
		const source = "```\ninterface A { b: string }\n```";
		await paste(input, source);
		await caretAtSource(input, source.indexOf("b:"));
		const bar = header(input, 0);
		const suggestion = bar.getByRole("button", { name: "Указать TypeScript" });
		const controls = [
			bar.getByTestId("composer-code-language"),
			suggestion,
			bar.getByRole("button", { name: "Копировать" }),
			bar.getByRole("button", { name: "Свернуть" }),
		];
		const slab = await input.locator("[data-composer-code]").boundingBox();
		if (!slab) throw new Error("no slab");
		for (const control of controls) {
			await expect(control).toBeVisible();
			const box = await control.boundingBox();
			expect(box && box.x >= slab.x && box.x + box.width <= slab.x + slab.width).toBe(true);
		}
		expect(await coveredSource(input)).toEqual({ covered: [], caret: "visible" });
		expect(await input.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
		await suggestion.click();
		await expect.poll(() => sourceOf(input)).toBe(source.replace("```\n", "```typescript\n"));
	} finally {
		await wire.request("settings.update", { config: { locale: "system" } });
		wire.close();
	}
});

test("a folded paste inside a fence stays one chip that neither closes the block nor stops its colors, and Copy expands it", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	await recordCopies(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "```ts\nconst a = 1;\n\nlet b = 2;\n```";
	await paste(input, source);
	await caretAtSource(input, source.indexOf("\n\nlet") + 1);
	const log = `\`\`\`\n${"x\n".repeat(11)}\`\`\``;
	await paste(input, log);
	await expect(input.locator("[data-composer-chip]")).toHaveCount(1);
	await expect(input.locator("[data-composer-code]")).toHaveCount(1);
	const edited = source.replace("\n\nlet", `\n${log}\nlet`);
	expect(await copy(input)).toBe(edited);
	await expect
		.poll(() => codeTokens(input))
		.toEqual(
			expect.arrayContaining([
				["const", "keyword"],
				["let", "keyword"],
			]),
		);
	await setComposerSelection(input, edited.indexOf("let") - log.length);
	await header(input, 0).getByRole("button", { name: "Copy" }).click();
	await expect.poll(() => copied(page)).toEqual([`const a = 1;\n${log}\nlet b = 2;`]);
});

test("the code slab and font hold in both modes; off, every block is colored source with no header, Enter sends and Tab leaves", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "```ts\nconst a = 1;\n```\n```foo\nb\n```\n```\nc\n```\nplain";
	await paste(input, source);
	await expect.poll(() => codeToken(input, "const")).toEqual({ token: "keyword", themed: true });
	const slab = { slab: true, code: true };
	const live = await codeSlabs(input);
	expect(live).toEqual({
		prose: true,
		blocks: [
			{ ...slab, text: "```ts\nconst a = 1;\n```" },
			{ ...slab, text: "```foo\nb\n```" },
			{ ...slab, text: "```\nc\n```" },
		],
	});
	await input.press("ControlOrMeta+a");
	await page.keyboard.press("Delete");
	await expect.poll(() => sourceOf(input)).toBe("");

	await openSettingsSection(page, "chat");
	await page.getByTestId("composer-live-markdown-toggle").click();
	await closeSettings(page);
	await expect(input).toHaveAttribute("data-live-markdown", "false");
	await input.focus();
	await paste(input, source);
	await expect.poll(() => codeToken(input, "const")).toEqual({ token: "keyword", themed: true });
	expect(await codeSlabs(input)).toEqual(live);
	await expect(input.locator("[data-code-fence]")).toHaveCount(0);
	await expect(input.getByTestId("composer-code-language")).toHaveCount(0);
	await setComposerSelection(input, source.indexOf("a ="));
	await page.keyboard.press("Tab");
	await expect(input).not.toBeFocused();
	expect(await sourceOf(input)).toBe(source);
	await setComposerSelection(input, source.indexOf("a ="));
	await page.keyboard.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(source);
});
