import { realpathSync, rmSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { NativeWindowControlsBridge, NativeWindowState } from "@thinkrail/contracts";
import {
	closeSettings,
	defaultWorkspaceRow,
	enterDefaultWorkspace,
	keepComposerFull,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	openWorkspaceChat,
	pressPlatformShortcut,
	useLinuxKeyboard,
} from "./fixtures/app";
import {
	composerSelection,
	composerText,
	copyComposerText as copy,
	setComposerSelection,
	settledComposer,
} from "./fixtures/composer";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { interceptAppWire, toolCallReplay } from "./fixtures/streamReplay";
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

async function pasteRich(input: Locator, text: string, html: string): Promise<void> {
	await input.evaluate(
		(el, value) => {
			const data = new DataTransfer();
			data.setData("text/plain", value.text);
			data.setData("text/html", value.html);
			el.dispatchEvent(
				new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
			);
		},
		{ text, html },
	);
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

const markdownMarks = (input: Locator, kind: string) =>
	input.locator(`[data-markdown-mark="${kind}"]`);

const markdownText = (input: Locator, kind: string) =>
	input
		.locator(`[data-markdown="${kind}"]`)
		.evaluateAll((parts) => parts.map((part) => part.textContent ?? "").join(""));

const markerLabels = (input: Locator) =>
	input
		.locator("[data-composer-marker]")
		.evaluateAll((all) => all.map((box) => box.getAttribute("data-composer-marker")));

async function expectMarks(input: Locator, kind: string, state: "hidden" | "visible") {
	const marks = markdownMarks(input, kind);
	await expect(marks.first()).toBeAttached();
	for (const mark of await marks.all()) {
		if (state === "hidden") await expect(mark).toBeHidden();
		else await expect(mark).toBeVisible();
	}
}

async function expectLiveGrid(input: Locator, cells: string[]): Promise<void> {
	const table = input.locator("[data-composer-table]");
	await expect(table).toHaveCount(1);
	await expect(table).toHaveAttribute("role", "table");
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeHidden();
	await expect.poll(() => cellTexts(input)).toEqual(cells);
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

test("typing a table shows an open row as source and a grid with the caret below once a closing pipe completes it; Shift+Enter adds rows and a pipe typed in a cell is escaped", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("| a | b |");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("|---|---");
	const table = input.locator("[data-composer-table]");
	const gap = input.locator("[data-composer-gap]");
	await expect(table).toHaveCount(1);
	await expect(table).toHaveAttribute("data-composer-source", "true");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeVisible();
	await page.keyboard.type("|");
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeHidden();
	await expect(gap).toBeVisible();
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("| 1 |");
	await expect(table).toHaveAttribute("data-composer-source", "true");
	await expect(gap).toHaveCount(0);
	await page.keyboard.type(" 2 |");
	await expect.poll(() => cellTexts(input)).toEqual(["a", "b", "1", "2"]);
	await expect(table).not.toHaveAttribute("data-composer-source", "true");
	await expect(gap).toBeVisible();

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

test("a toolbar control used from the keyboard returns focus to the field, even when its action disables it", async ({
	page,
}) => {
	const source = "| k | v |\n|---|---|\n| x | y |";
	const input = await pasteTable(page, source);
	const bar = page.getByTestId("composer-table-bar");
	await caretAtEnd(cell(input, 2));
	const deleteRow = bar.getByTestId("composer-table-delete-row");
	await deleteRow.focus();
	await page.keyboard.press("Enter");
	await expect.poll(() => sourceOf(input)).toBe("| k | v |\n|---|---|");
	await expect(input).toBeFocused();
	await expect(deleteRow).toBeDisabled();
	await page.keyboard.type("!");
	await expect.poll(() => sourceOf(input)).toBe("| k! | v |\n|---|---|");

	await input.press("ControlOrMeta+a");
	await page.keyboard.press("Backspace");
	await page.keyboard.type("wrap this please");
	await setComposerSelection(input, 5, 9);
	const format = page.getByTestId("composer-format-bar");
	await expect(format).toBeVisible();
	await format.getByTestId("composer-format-codeBlock").focus();
	await page.keyboard.press("Enter");
	await expect(input.locator("[data-composer-code]")).toHaveCount(1);
	await expect(format).toBeVisible();
	await expect(format.getByTestId("composer-format-codeBlock")).toBeDisabled();
	await expect(input).toBeFocused();
	expect(await clipboard(input, "copy")).toBe("this");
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

test("a header-only final table steps from its last header cell to the gap with Right and Down, past its hidden delimiter row", async ({
	page,
}) => {
	const source = "| x | y |\n|---|---|";
	const input = await pasteTable(page, source);
	const gap = input.locator("[data-composer-gap]");
	await expect(gap).toBeVisible();
	for (const key of ["ArrowRight", "ArrowDown"]) {
		await page.keyboard.press("ArrowLeft");
		await expect(gap).toHaveCount(0);
		await page.keyboard.press(key);
		await expect(gap).toBeVisible();
	}
	await page.keyboard.type("v");
	await expect.poll(() => sourceOf(input)).toBe(`${source}\n\nv`);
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
			return {
				left: rect.left,
				right: rect.right,
				top: rect.top,
				bottom: rect.bottom,
				y: rect.top + rect.height / 2,
			};
		}
		return null;
	}, text);
	if (!box) throw new Error(`no visible text ${text}`);
	return box;
}

async function dragAcross(page: Page, input: Locator, text: string): Promise<void> {
	await input.evaluate((root, wanted) => {
		const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.parentElement?.closest('[contenteditable="false"]')) continue;
			const at = node.textContent?.indexOf(wanted) ?? -1;
			if (at < 0) continue;
			const range = root.ownerDocument.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + wanted.length);
			const rect = range.getBoundingClientRect();
			const field = root.getBoundingClientRect();
			if (rect.top < field.top) root.scrollTop -= field.top - rect.top;
			else if (rect.bottom > field.bottom) root.scrollTop += rect.bottom - field.bottom;
			return;
		}
	}, text);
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
	await expect.poll(() => markdownText(input, "strong")).toBe("**bold**");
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

function holdTokenReplies() {
	const hold = { on: false, key: "", held: [] as (() => void)[] };
	Object.assign(window, { tokenHold: hold });
	const add = EventTarget.prototype.addEventListener;
	Worker.prototype.addEventListener = function (
		this: Worker,
		type: string,
		listener: EventListenerOrEventListenerObject | null,
		options?: boolean | AddEventListenerOptions,
	) {
		if (type !== "message" || typeof listener !== "function")
			return add.call(this, type, listener, options);
		const held = (event: Event) => {
			const data: unknown = (event as MessageEvent).data;
			if (hold.on && data && typeof data === "object" && "tokens" in data)
				hold.held.push(() => listener.call(this, event));
			else listener.call(this, event);
		};
		return add.call(this, type, held, options);
	};
	const caret = () => {
		const selection = document.getSelection();
		return selection
			? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset]
			: [];
	};
	let before: unknown[] | null = null;
	window.addEventListener(
		"keydown",
		(event) => {
			if (event.isTrusted && hold.key === event.key) before = caret();
		},
		true,
	);
	document.addEventListener("selectionchange", () => {
		const moved = caret();
		if (!before || moved.every((part, index) => part === before?.[index])) return;
		before = null;
		hold.on = false;
		for (const deliver of hold.held.splice(0)) deliver();
	});
}

async function pasteWithHeldTokens(
	input: Locator,
	source: string,
	key: string,
	replies = 1,
): Promise<void> {
	await input.evaluate((_field, value) => {
		Object.assign((window as unknown as { tokenHold: object }).tokenHold, { on: true, key: value });
	}, key);
	await paste(input, source);
	await expect
		.poll(() =>
			input.evaluate(
				() => (window as unknown as { tokenHold: { held: unknown[] } }).tokenHold.held.length,
			),
		)
		.toBe(replies);
	await expect(input.locator("[data-code-token]")).toHaveCount(0);
}

test("a token reply published between a native caret move and its selectionchange keeps the moved caret and the selection's direction", async ({
	page,
}) => {
	await page.addInitScript(holdTokenReplies);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const draft = "```ts\nconst a = 1;\n```\nnote";
	await pasteWithHeldTokens(input, draft, "ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await expect(input.locator("[data-code-token]").first()).toBeAttached();
	await page.keyboard.type("v");
	await expect.poll(() => copy(input)).toBe(draft.replace(/note$/, "notve"));

	const extended = "```ts\nconst b = 2;\n```\nnote";
	await clearDraft(page, input);
	await pasteWithHeldTokens(input, extended, "ArrowLeft");
	await page.keyboard.press("Shift+ArrowLeft");
	await expect(input.locator("[data-code-token]").first()).toBeAttached();
	await page.keyboard.press("Shift+ArrowLeft");
	await page.keyboard.type("v");
	await expect.poll(() => copy(input)).toBe(extended.replace(/note$/, "nov"));
});

function holdDeferredWork() {
	const hold = { on: false, key: "", held: [] as (() => void)[] };
	Object.assign(window, { deferredHold: hold });
	const schedule = window.setTimeout.bind(window);
	Object.assign(window, {
		setTimeout(run: TimerHandler, delay?: number, ...rest: unknown[]) {
			if (!hold.on || (delay ?? 0) > 0 || typeof run !== "function")
				return schedule(run, delay, ...rest);
			hold.held.push(() => run(...rest));
			return 0;
		},
	});
	const caret = () => {
		const selection = document.getSelection();
		return selection
			? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset]
			: [];
	};
	let before: unknown[] | null = null;
	window.addEventListener(
		"keydown",
		(event) => {
			if (event.isTrusted && hold.key === event.key) before = caret();
		},
		true,
	);
	document.addEventListener("selectionchange", () => {
		const moved = caret();
		if (!before || moved.every((part, index) => part === before?.[index])) return;
		before = null;
		hold.on = false;
		for (const deliver of hold.held.splice(0)) deliver();
	});
}

test("a deferred Markdown parse released between a native caret move and its selectionchange keeps the moved caret", async ({
	page,
}) => {
	await page.addInitScript(holdDeferredWork);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const line = `**bold** ${"long line ".repeat(120)}note`;
	await paste(input, line);
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	await input.evaluate(() => {
		Object.assign((window as unknown as { deferredHold: object }).deferredHold, {
			on: true,
			key: "ArrowLeft",
		});
	});
	await input.press("F2");
	await expect(input.locator("[data-composer-chip]")).toHaveCount(0);
	await expect
		.poll(() =>
			input.evaluate(
				() => (window as unknown as { deferredHold: { held: unknown[] } }).deferredHold.held.length,
			),
		)
		.toBeGreaterThan(0);
	await expect(input.locator('[data-markdown="strong"]')).toHaveCount(0);
	await page.keyboard.press("ArrowLeft");
	await expect.poll(() => markdownText(input, "strong")).toBe("**bold**");
	await page.keyboard.type("v");
	await expect.poll(() => copy(input)).toBe(line.replace(/note$/, "notve"));
});

test("a token reply published as the field regains focus keeps its caret, not one a redraw moved while it was blurred", async ({
	page,
}) => {
	await page.addInitScript(holdTokenReplies);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const draft = "```ts\nconst a = 1;\n```\n```py\nb = 2\n```\nnote";
	await pasteWithHeldTokens(input, draft, "", 2);
	const caret = draft.indexOf(" = 1");
	await setComposerSelection(input, caret);
	const moved = await input.evaluate(async (field) => {
		const { tokenHold } = window as unknown as { tokenHold: { on: boolean; held: (() => void)[] } };
		const selection = field.ownerDocument.getSelection();
		const before = [selection?.anchorNode, selection?.anchorOffset];
		if (!(field instanceof HTMLElement)) return false;
		field.blur();
		tokenHold.held.shift()?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		const after = [selection?.anchorNode, selection?.anchorOffset];
		field.focus();
		tokenHold.on = false;
		for (const deliver of tokenHold.held.splice(0)) deliver();
		return after.some((part, index) => part !== before[index]);
	});
	expect(moved).toBe(true);
	await page.keyboard.type("v");
	await expect.poll(() => copy(input)).toBe(`${draft.slice(0, caret)}v${draft.slice(caret)}`);
});

function holdFieldResizes() {
	const caret = () => {
		const selection = document.getSelection();
		return selection
			? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset]
			: [];
	};
	const hold = {
		on: false,
		held: [] as (() => void)[],
		before: null as unknown[] | null,
		arm: () => {
			hold.before = caret();
		},
	};
	Object.assign(window, { resizeHold: hold });
	const Native = window.ResizeObserver;
	window.ResizeObserver = class extends Native {
		constructor(callback: ResizeObserverCallback) {
			super((entries, observer) => {
				if (hold.on) hold.held.push(() => callback(entries, observer));
				else callback(entries, observer);
			});
		}
	};
	document.addEventListener("selectionchange", () => {
		const moved = caret();
		if (!hold.before || moved.every((part, index) => part === hold.before?.[index])) return;
		hold.before = null;
		hold.on = false;
		for (const deliver of hold.held.splice(0)) deliver();
	});
}

type ResizeHold = { resizeHold: { on: boolean; held: unknown[]; arm(): void } };

async function holdNextResizes(input: Locator): Promise<void> {
	await expect(input).toHaveAttribute("aria-placeholder", "Message…");
	await input.evaluate(() => {
		(window as unknown as ResizeHold).resizeHold.on = true;
	});
}

async function armHeldResizes(input: Locator): Promise<void> {
	await expect
		.poll(() => input.evaluate(() => (window as unknown as ResizeHold).resizeHold.held.length))
		.toBeGreaterThan(0);
	await expect(input).toHaveAttribute("aria-placeholder", "Message…");
	await input.evaluate(() => (window as unknown as ResizeHold).resizeHold.arm());
}

test("a field measurement landing between a set selection and its selectionchange keeps that selection", async ({
	page,
}) => {
	await page.addInitScript(holdFieldResizes);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("x");
	await clearDraft(page, input);
	await holdNextResizes(input);
	await paste(input, "Data:\nNext item");
	await armHeldResizes(input);
	await setComposerSelection(input, "Data:".length);
	await expect(input).toHaveAttribute("aria-placeholder", /^Message the agent/);
	await page.keyboard.type("!");
	await expect.poll(() => copy(input)).toBe("Data:!\nNext item");
});

test("a field measurement landing between a native selection extension and its selectionchange keeps the extension and lets a held token reply publish", async ({
	page,
}) => {
	await page.addInitScript(holdFieldResizes);
	await page.addInitScript(holdTokenReplies);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("x");
	await clearDraft(page, input);
	const draft = "```ts\nconst b = 2;\n```\nnote";
	await holdNextResizes(input);
	await pasteWithHeldTokens(input, draft, "ArrowLeft");
	await armHeldResizes(input);
	await page.keyboard.press("Shift+ArrowLeft");
	await expect(input.locator("[data-code-token]").first()).toBeAttached();
	await expect(input).toHaveAttribute("aria-placeholder", /^Message the agent/);
	await page.keyboard.press("Shift+ArrowLeft");
	await page.keyboard.type("v");
	await expect.poll(() => copy(input)).toBe(draft.replace(/note$/, "nov"));
});

test("focus returned from the search palette keeps the field's caret and selection, not the browser's placement at the start", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const search = page.getByTestId("search-input");
	await input.focus();
	await page.keyboard.type("hello world");
	for (let step = 0; step < 6; step++) await page.keyboard.press("ArrowLeft");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 5, end: 5 });
	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.type("abc");
	await expect(search).toHaveValue("abc");
	await page.keyboard.press("Escape");
	await expect(search).toHaveValue("");
	await page.keyboard.press("Escape");
	await expect(input).toBeFocused();
	await page.keyboard.type("!");
	await expect.poll(() => composerText(input)).toBe("hello! world");

	await page.keyboard.press("ArrowRight");
	for (let step = 0; step < 5; step++) await page.keyboard.press("Shift+ArrowRight");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 7, end: 12 });
	await page.keyboard.press("ControlOrMeta+k");
	await expect(search).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(input).toBeFocused();
	await expect.poll(() => composerSelection(input)).toEqual({ start: 7, end: 12 });
	await page.keyboard.type("X");
	await expect.poll(() => copy(input)).toBe("hello! X");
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
	await expect(input.locator("[data-code-token]").first()).toBeAttached();
	const trigger = header(input, 0).getByTestId("composer-code-language");
	for (const [width, at] of [
		[1280, source.indexOf("mbers")],
		[390, source.indexOf("title") + 7],
	] as const) {
		await page.setViewportSize({ width, height: 850 });
		await settledComposer(page, width);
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

test("live Markdown shows the syntax of only the construct holding the caret, never one the caret merely touches, and keeps the rest of its line rendered; copy and send stay exact", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = [
		"## Retry plan",
		"Check **bold**, *em*, ~~old~~, `code`, [docs](https://example.org) and a note[^1].",
		"> keep the API",
		"",
		"---",
		"",
		"[^1]: Footnote text",
		"",
		"end",
	].join("\n");
	await paste(input, source);
	const kinds = ["heading", "strong", "em", "strike", "code", "link", "footnote", "quote"];
	for (const kind of kinds) await expectMarks(input, kind, "hidden");
	await expect(input.locator('[data-markdown="rule"]')).toBeVisible();
	await expect(input.locator("strong, em, a, pre, h1, h2, blockquote, hr")).toHaveCount(0);
	expect(await copy(input)).toBe(source);

	await setComposerSelection(input, source.indexOf("bold"));
	await expectMarks(input, "strong", "visible");
	for (const kind of kinds.filter((kind) => kind !== "strong"))
		await expectMarks(input, kind, "hidden");
	for (const edge of [source.indexOf("**bold**"), source.indexOf("**,") + 2]) {
		await setComposerSelection(input, edge);
		for (const kind of kinds) await expectMarks(input, kind, "hidden");
	}
	await setComposerSelection(input, source.indexOf("Retry"));
	await expectMarks(input, "heading", "visible");
	await expectMarks(input, "strong", "hidden");
	await setComposerSelection(input, source.indexOf("bold"));
	await page.keyboard.type("very ");
	const edited = source.replace("**bold**", "**very bold**");
	expect(await copy(input)).toBe(edited);
	await setComposerSelection(input, edited.indexOf("very"));
	await page.keyboard.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(edited);
});

test("with Live Markdown off every syntax character shows, styled, with no widgets, and the docked toolbar still formats", async ({
	page,
}) => {
	await page.addInitScript(() => {
		localStorage.setItem(`thinkrail-composer-live-markdown:${location.origin}`, "false");
	});
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await expect(input).toHaveAttribute("data-live-markdown", "false");
	await input.focus();
	const source = "# Title\n- [ ] task with **bold**\nEnergy \\(E = mc^2\\)\n\nend";
	await paste(input, source);
	await expect(input.locator('[data-markdown="heading"]')).toHaveText("# Title");
	await expect(input.locator('[data-markdown="strong"]')).toHaveText("**bold**");
	await expect(input.locator('[data-markdown="task"]')).toHaveText("- [ ] ");
	await expect(input.locator('[data-markdown="math"]')).toHaveText("\\(E = mc^2\\)");
	await expect(input.locator("[data-markdown-mark]")).toHaveCount(0);
	await expect(input.locator("[data-composer-task], [data-composer-math]")).toHaveCount(0);
	await setComposerSelection(input, source.indexOf("task"), source.indexOf("task") + 4);
	await expect(page.getByTestId("composer-format-bar")).toBeVisible();
	await page.keyboard.press("ControlOrMeta+i");
	await expect(page.getByTestId("composer-format-em")).toHaveAttribute("aria-pressed", "true");
	expect(await copy(input)).toBe(source.replace("task", "*task*"));
	const wrapped = source.indexOf("task") + 1;
	await setComposerSelection(input, wrapped, wrapped + 4);
	await expect(page.getByTestId("composer-format-em")).toHaveAttribute("aria-pressed", "true");
	await page.getByTestId("composer-format-em").click();
	await expect(input).toBeFocused();
	await expect(page.getByTestId("composer-format-em")).toHaveAttribute("aria-pressed", "false");
	expect(await copy(input)).toBe(source);
	await expect(input.locator("[data-markdown-mark]")).toHaveCount(0);
});

test("a task box toggles its source with a click, keeping the caret, focus and one undo step, and shows its source only with the caret in its marker", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "- [ ] write tests\n- [x] ship\n\nend";
	await paste(input, source);
	const boxes = input.locator("[data-composer-task]");
	await expect(boxes).toHaveCount(2);
	await expect(boxes.first()).toHaveAttribute("aria-checked", "false");
	await expect(boxes.last()).toHaveAttribute("aria-checked", "true");
	await expectMarks(input, "task", "hidden");
	const before = await composerSelection(input);
	await boxes.first().click();
	await expect(input).toBeFocused();
	expect(await composerSelection(input)).toEqual(before);
	await expect(boxes.first()).toHaveAttribute("aria-checked", "true");
	expect(await copy(input)).toBe(source.replace("[ ]", "[x]"));
	await setComposerSelection(input, source.length);
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(source);
	await setComposerSelection(input, 8);
	await expect(boxes).toHaveCount(2);
	await expectMarks(input, "task", "hidden");
	await setComposerSelection(input, 3);
	await expect(boxes).toHaveCount(1);
	await expect(markdownMarks(input, "task").first()).toBeVisible();
	await expect(markdownMarks(input, "task").last()).toBeHidden();
});

test("a task box is named by the text its line shows, through edits, reordering and a locale switch, and stays out of the Tab order while the keyboard edits its source", async ({
	page,
	baseURL,
}) => {
	if (!baseURL) throw new Error("The locale switch needs the isolated host URL");
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const build = "- [ ] Build the `api`";
	const check = "- [x] Test [docs](https://x.dev)";
	await paste(input, `${build}\n${check}\n- [ ] `);
	await paste(input, LOG);
	await paste(input, "\n\nend");
	let shown = `${build}\n${check}\n- [ ] \n\nend`.length;
	const boxes = input.getByRole("checkbox");
	const names = () => boxes.evaluateAll((all) => all.map((box) => box.getAttribute("aria-label")));
	await setComposerSelection(input, shown);
	await expect.poll(names).toEqual(["Build the api", "Test docs", "Untitled task"]);
	await expect(
		input.getByRole("checkbox", { name: "Build the api", exact: true }),
	).not.toBeChecked();
	await expect(input.getByRole("checkbox", { name: "Test docs", exact: true })).toBeChecked();
	for (const box of await boxes.all()) {
		expect(await box.getAttribute("tabindex")).toBeNull();
		expect((await box.getAttribute("aria-label"))?.includes("trace")).toBe(false);
	}

	await setComposerSelection(input, "- [ ] Build".length);
	await expect(boxes).toHaveCount(3);
	await page.keyboard.type(" now");
	shown += " now".length;
	await setComposerSelection(input, "- [ ] ".length);
	await expect(boxes).toHaveCount(3);
	await page.keyboard.press("ArrowLeft");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 0, end: 0 });
	await expect(boxes).toHaveCount(2);
	for (let step = 0; step < "- [".length; step++) await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Delete");
	await page.keyboard.type("x");
	await setComposerSelection(input, shown);
	await expect.poll(names).toEqual(["Build now the api", "Test docs", "Untitled task"]);
	await expect(
		input.getByRole("checkbox", { name: "Build now the api", exact: true }),
	).toBeChecked();

	const line = "- [x] Build now the `api`";
	await setComposerSelection(input, "- [x] Bu".length);
	await setComposerSelection(input, 0, line.length + 1);
	expect(await clipboard(input, "cut")).toBe(`${line}\n`);
	await setComposerSelection(input, "- [x] Te".length);
	await setComposerSelection(input, check.length);
	await paste(input, `\n${line}`);
	await setComposerSelection(input, shown);
	await expect.poll(names).toEqual(["Test docs", "Build now the api", "Untitled task"]);

	const before = await composerSelection(input);
	await input.getByRole("checkbox", { name: "Test docs", exact: true }).uncheck();
	await expect(input).toBeFocused();
	expect(await composerSelection(input)).toEqual(before);
	await expect(input.getByRole("checkbox", { name: "Test docs", exact: true })).not.toBeChecked();

	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		await wire.request("settings.update", { config: { locale: "ru" } });
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		await expect.poll(names).toEqual(["Test docs", "Build now the api", "Задача без названия"]);
		await expect(input).toBeFocused();
	} finally {
		await wire.request("settings.update", { config: { locale: "system" } });
		wire.close();
	}
	await expect.poll(names).toEqual(["Test docs", "Build now the api", "Untitled task"]);
	await page.keyboard.press("Tab");
	await expect(input).not.toBeFocused();
	expect(await page.evaluate(() => !!document.activeElement?.closest("[data-composer-task]"))).toBe(
		false,
	);
	expect(await copy(input)).toBe(`- [ ] Test [docs](https://x.dev)\n${line}\n- [ ] ${LOG}\n\nend`);
});

test("an item whose text starts with inline syntax, nested, quoted or ordered too, is a task box named by its shown text that toggles in one click and undo step, stays a box while the caret edits its text and shows its source with the caret in its marker", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = [
		"- [ ] **Build** the project",
		"- [x] *Test* the results",
		"- [ ] `npm` update",
		"- [ ] [Read](docs) it",
		"- [x] ~~Clean~~",
		"  - [ ] **child** step",
		"",
		"> 1. [x] `q` quoted",
		"",
		"end",
	].join("\n");
	await paste(input, source);
	const boxes = input.getByRole("checkbox");
	const states = () =>
		boxes.evaluateAll((all) =>
			all.map((box) => [box.getAttribute("aria-label"), box.getAttribute("aria-checked")]),
		);
	await expect.poll(states).toEqual([
		["Build the project", "false"],
		["Test the results", "true"],
		["npm update", "false"],
		["Read it", "false"],
		["Clean", "true"],
		["child step", "false"],
		["q quoted", "true"],
	]);
	await expectMarks(input, "task", "hidden");
	await expectMarks(input, "strong", "hidden");

	const build = input.getByRole("checkbox", { name: "Build the project", exact: true });
	const before = await composerSelection(input);
	await build.click();
	await expect(input).toBeFocused();
	expect(await composerSelection(input)).toEqual(before);
	await expect(build).toBeChecked();
	expect(await composerText(input)).toBe(source.replace("- [ ] **Build**", "- [x] **Build**"));
	await input.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe(source);
	await expect(build).not.toBeChecked();

	await input.getByRole("checkbox", { name: "child step", exact: true }).click();
	await input.getByRole("checkbox", { name: "q quoted", exact: true }).click();
	const toggled = source
		.replace("  - [ ] **child**", "  - [x] **child**")
		.replace("> 1. [x] `q`", "> 1. [ ] `q`");
	await expect.poll(() => composerText(input)).toBe(toggled);
	await expect(input.getByRole("checkbox", { name: "child step", exact: true })).toBeChecked();
	await expect(input.getByRole("checkbox", { name: "q quoted", exact: true })).not.toBeChecked();

	await setComposerSelection(input, source.indexOf("Build") + 2);
	await expect(boxes).toHaveCount(7);
	await expect(build).toHaveCount(0);
	await expect(
		input.getByRole("checkbox", { name: "**Build** the project", exact: true }),
	).not.toBeChecked();
	await expect(markdownMarks(input, "task").first()).toBeHidden();
	await expect(markdownMarks(input, "strong").first()).toBeVisible();
	await expect(markdownMarks(input, "strong").nth(1)).toBeVisible();
	await expect(markdownMarks(input, "strong").nth(2)).toBeHidden();
	await setComposerSelection(input, 3);
	await expect(boxes).toHaveCount(6);
	await expect(markdownMarks(input, "task").first()).toBeVisible();
	expect(await copy(input)).toBe(toggled);
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(toggled);
});

test("Enter on an empty first task item under a paragraph line ends the checklist instead of sending, by key and as a bare paragraph input; an underline still sends", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const sendKey = page.getByTestId("chat-send").locator("kbd");
	for (const marker of ["- [ ] ", "* [ ] ", "1. [x] "]) {
		await clearDraft(page, input);
		await page.keyboard.type("Title");
		await page.keyboard.press("Shift+Enter");
		await page.keyboard.type(marker);
		await expect.poll(() => composerText(input)).toBe(`Title\n${marker}`);
		await expect(sendKey).toHaveText(/⌘|Ctrl/);
		await page.keyboard.press("Enter");
		await expect.poll(() => composerText(input)).toBe("Title\n");
		await expect(sendKey).not.toHaveText(/⌘|Ctrl/);
	}
	await replaceDraft(input, "Title\n* [ ] ", "Title\n* [ ] ".length);
	await bareInput(input, "insertParagraph");
	await expect.poll(() => composerText(input)).toBe("Title\n");
	expect(sent).toEqual([]);

	await clearDraft(page, input);
	await page.keyboard.type("Title");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("-");
	await expect(sendKey).not.toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await expect.poll(() => sent).toEqual(["Title\n-"]);
});

test.describe("on a touch screen", () => {
	test.use({ hasTouch: true });

	test("a tapped task box and toolbar button keep the field's focus and selection", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.focus();
		const source = "- [ ] write tests\n\nsay hello";
		await paste(input, source);
		await setComposerSelection(input, source.length);
		await input.locator("[data-composer-task]").tap();
		await expect(input).toBeFocused();
		expect(await copy(input)).toBe(source.replace("[ ]", "[x]"));
		const at = source.indexOf("hello");
		await setComposerSelection(input, at, at + 5);
		await page.getByTestId("composer-format-strong").tap();
		await expect(input).toBeFocused();
		expect(await clipboard(input, "copy")).toBe("hello");
		expect(await copy(input)).toBe("- [x] write tests\n\nsay **hello**");
	});

	test("a tap past an idle line's end puts text and a paste with no key after its hidden syntax", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.focus();
		const source = "run `npm test`\n\nsay [docs](https://x.dev)\n\nend";
		await paste(input, source);
		const tapPast = async (text: string) => {
			await setComposerSelection(input, source.length);
			await expectMarks(input, "code", "hidden");
			const box = await textBox(input, text);
			await page.touchscreen.tap(box.right + 60, box.y);
		};
		await tapPast("npm test");
		await page.keyboard.insertText(" now");
		await expect
			.poll(() => composerText(input))
			.toBe(source.replace("`npm test`", "`npm test` now"));
		await input.press("ControlOrMeta+z");
		await expect.poll(() => copy(input)).toBe(source);
		await tapPast("docs");
		await paste(input, " now");
		await expect.poll(() => composerText(input)).toBe(source.replace("x.dev)", "x.dev) now"));
	});
});

test("list keys: Enter continues and ends a list, Tab nests, Shift+Enter stays literal and the send key says Mod+Enter", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("Steps:");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("- first");
	await expect(page.getByTestId("chat-send").locator("kbd")).toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await page.keyboard.type("second");
	await page.keyboard.press("Tab");
	await expect.poll(() => composerText(input)).toBe("Steps:\n- first\n  - second");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("  more");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.type("third");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("chat-send").locator("kbd")).not.toHaveText(/⌘|Ctrl/);
	await page.keyboard.type("1. one");
	await page.keyboard.press("Enter");
	await page.keyboard.type("two");
	const expected = "Steps:\n- first\n  - second\n  more\n- third\n1. one\n2. two";
	await expect.poll(() => composerText(input)).toBe(expected);
	expect(sent).toEqual([]);
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(expected);
});

test("formulas render in place, also with the caret on their line or right after one; a click opens one's source with the caret before its closing delimiter; a single dollar stays text", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "Energy \\(E = mc^2\\) costs $5 and $10\n\n$$\n\\frac{a}{b}\n$$\n\nend";
	await paste(input, source);
	const formulas = input.locator("[data-composer-math]");
	await expect(formulas).toHaveCount(2);
	await expect(formulas.first().locator("math")).toBeVisible();
	await expect(formulas.last().locator("math")).toBeVisible();
	for (const part of await input.locator('[data-markdown="math"]').all())
		await expect(part).toBeHidden();
	expect(await markdownText(input, "math")).toBe("\\(E = mc^2\\)$$\n\\frac{a}{b}\n$$");
	expect(await copy(input)).toBe(source);
	for (const at of [2, source.indexOf(" costs"), source.indexOf("\n\nend")]) {
		await setComposerSelection(input, at);
		await expect(formulas).toHaveCount(2);
	}
	await formulas.first().click();
	await expect(formulas).toHaveCount(1);
	await expect(markdownMarks(input, "math").first()).toBeVisible();
	await expect(markdownMarks(input, "math").first()).toHaveText("\\(");
	expect(await composerSelection(input)).toEqual({
		start: source.indexOf("\\)"),
		end: source.indexOf("\\)"),
	});
	await page.keyboard.type("!");
	const edited = source.replace("mc^2\\)", "mc^2!\\)");
	await expect.poll(() => copy(input)).toBe(edited);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => copy(input)).toBe(source);
	await expect(input.getByText("$5 and $10", { exact: false })).toBeVisible();
});

test("a complete $$ formula typed at the end renders at once at a legible size, text typed next lands after it, and the keyboard opens its source without deleting it", async ({
	page,
}) => {
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("Share $$\\frac{n_{5xx}}{n}$$");
	const formulas = input.locator("[data-composer-math]");
	await expect(formulas).toHaveCount(1);
	await expect(formulas.first()).toHaveAttribute("data-composer-math", "inline");
	await expect(formulas.first().locator("mfrac")).toBeVisible();
	await expectMarks(input, "math", "hidden");
	const size = (node: Element) => Number.parseFloat(getComputedStyle(node).fontSize);
	const field = await input.evaluate(size);
	expect(await formulas.first().locator("mfrac > *").first().evaluate(size)).toBe(field);
	expect(await formulas.first().locator("mfrac > *").last().evaluate(size)).toBe(field);
	await page.keyboard.type(" of all");
	const typed = "Share $$\\frac{n_{5xx}}{n}$$ of all";
	await expect.poll(() => composerText(input)).toBe(typed);
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("$$r = \\frac{a}{b}$$");
	await expect(formulas).toHaveCount(2);
	const block = formulas.last();
	await expect(block).toHaveAttribute("data-composer-math", "block");
	expect(await block.locator("math").evaluate(size)).toBeGreaterThan(field);
	await expect
		.poll(() =>
			block.locator("math").evaluate((node) => {
				let box = node.parentElement;
				while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
				const shown = node.getBoundingClientRect();
				const view = (box ?? node).getBoundingClientRect();
				return shown.top >= view.top - 1 && shown.bottom <= view.bottom + 1;
			}),
		)
		.toBe(true);
	const full = `${typed}\n$$r = \\frac{a}{b}$$`;
	await page.keyboard.press("Backspace");
	await expect(formulas).toHaveCount(1);
	await expect
		.poll(() => composerSelection(input))
		.toEqual({ start: full.length - 2, end: full.length - 2 });
	expect(await copy(input)).toBe(full);
	await setComposerSelection(input, full.length);
	await expect(formulas).toHaveCount(2);
	await page.keyboard.press("ArrowLeft");
	await expect(formulas).toHaveCount(1);
	await page.keyboard.type("+c");
	await expect.poll(() => copy(input)).toBe(`${full.slice(0, -2)}+c$$`);
});

test("plus and minus lines inside a multi-line formula stay its source, never list items, with the caret inside or outside it", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "Loss:\n$$\nL = a\n  + b\n  - c\n$$\n\nend";
	await paste(input, source);
	const formulas = input.locator("[data-composer-math]");
	await expect(formulas).toHaveCount(1);
	await expect(formulas.first()).toHaveAttribute("data-composer-math", "block");
	const indents = () =>
		input
			.locator("[data-composer-line]")
			.evaluateAll((lines) => lines.map((line) => getComputedStyle(line).textIndent));
	const plain = async () => {
		await expect(input.locator("[data-composer-marker]")).toHaveCount(0);
		await expect(input.locator('[data-markdown="item"]')).toHaveCount(0);
		expect(await indents()).toEqual(["0px"]);
	};
	await plain();
	await formulas.first().click();
	await expect(formulas).toHaveCount(0);
	await expect(markdownMarks(input, "math").first()).toBeVisible();
	await plain();
	await expect.poll(() => composerText(input)).toBe(source);
	expect(await copy(input)).toBe(source);
});

test("Enter right after a typed or pasted formula continuing a list item starts the item's next one with its bullet or number instead of sending; with no item above the formula Enter still sends", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const sendKey = page.getByTestId("chat-send").locator("kbd");
	const formulas = input.locator("[data-composer-math]");
	await input.focus();
	await page.keyboard.type("- energy: $$E =");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("  mc^2$$");
	await expect(formulas).toHaveCount(1);
	await expect(sendKey).toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await page.keyboard.type("next");
	await expect.poll(() => composerText(input)).toBe("- energy: $$E =\n  mc^2$$\n- next");
	await expect.poll(() => markerLabels(input)).toEqual(["\u2022", "\u2022"]);
	const define = "1. Define\n   $$\n   f(x) = x^2\n   $$";
	await input.press("ControlOrMeta+a");
	await paste(input, define);
	await expect(formulas).toHaveCount(1);
	await expect(sendKey).toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await page.keyboard.type("Plot");
	await expect.poll(() => composerText(input)).toBe(`${define}\n2. Plot`);
	await expect.poll(() => markerLabels(input)).toEqual(["1.", "2."]);
	expect(await copy(input)).toBe(`${define}\n2. Plot`);
	expect(sent).toEqual([]);
	const prose = "Para $$a\n- b$$\nc";
	await input.press("ControlOrMeta+a");
	await paste(input, prose);
	await expect(formulas).toHaveCount(1);
	await expect(input.locator("[data-composer-marker]")).toHaveCount(0);
	await expect(sendKey).not.toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await expect.poll(() => sent).toEqual([prose]);
});

test("items beside inline code holding $$ keep their bullets or numbers at one depth, hang their wrapped lines at their own text and continue on Enter instead of sending, typed or pasted", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await page.setViewportSize({ width: 600, height: 800 });
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const sendKey = page.getByTestId("chat-send").locator("kbd");
	const blocks = () =>
		input.evaluate((field) => {
			const starts = (line: Element) => {
				const range = field.ownerDocument.createRange();
				range.selectNodeContents(line);
				const rows: { top: number; bottom: number; left: number }[] = [];
				const rects = [...range.getClientRects()].filter((rect) => rect.width);
				for (const rect of rects.sort((a, b) => a.top - b.top)) {
					const middle = (rect.top + rect.bottom) / 2;
					const row = rows.find(({ top, bottom }) => top <= middle && middle <= bottom);
					if (row) row.left = Math.min(row.left, rect.left);
					else rows.push({ top: rect.top, bottom: rect.bottom, left: rect.left });
				}
				return rows.map(({ left }) => Math.round(left));
			};
			return [...field.querySelectorAll("[data-composer-line]")].map((line) => ({
				lefts: starts(line),
				marker: Math.round(
					line.querySelector("[data-composer-marker]")?.getBoundingClientRect().right ?? 0,
				),
			}));
		});
	await input.focus();
	await page.keyboard.type("- run `echo $$`");
	await page.keyboard.press("Enter");
	await page.keyboard.type("then `kill $$`");
	await expect(sendKey).toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await page.keyboard.type("done");
	const typed = "- run `echo $$`\n- then `kill $$`\n- done";
	await expect.poll(() => composerText(input)).toBe(typed);
	await expect.poll(() => markerLabels(input)).toEqual(["\u2022", "\u2022", "\u2022"]);
	await expect(input.locator("[data-composer-math]")).toHaveCount(0);
	const items = await blocks();
	expect(items.length).toBe(3);
	expect(new Set(items.map((item) => item.marker)).size).toBe(1);
	expect(new Set(items.map((item) => item.lefts[0])).size).toBe(1);
	const long = "to print the shell's own process id, which wraps across this narrow field";
	const pid = `Use \`$$\` for the PID:\n1. run \`echo $$\` ${long}\n2. then \`kill $$\` ${long}`;
	await input.press("ControlOrMeta+a");
	await paste(input, pid);
	await expect.poll(() => markerLabels(input)).toEqual(["1.", "2."]);
	await expect(input.locator("[data-composer-math]")).toHaveCount(0);
	const laid = await blocks();
	expect(laid.length).toBe(3);
	const [intro, first, second] = laid;
	expect(first?.marker).toBe(second?.marker);
	for (const item of [first, second]) {
		expect(item?.lefts[0]).toBe(intro?.lefts[0]);
		expect(item?.lefts.length).toBeGreaterThan(1);
		for (const at of item?.lefts.slice(1) ?? []) expect(at).toBe(item?.marker);
	}
	await expect(sendKey).toHaveText(/⌘|Ctrl/);
	await page.keyboard.press("Enter");
	await page.keyboard.type("wait");
	await expect.poll(() => composerText(input)).toBe(`${pid}\n3. wait`);
	await expect.poll(() => markerLabels(input)).toEqual(["1.", "2.", "3."]);
	expect(await copy(input)).toBe(`${pid}\n3. wait`);
	expect(sent).toEqual([]);
});

test("the docked toolbar and formatting keys wrap and unwrap exact syntax while Mod+B and Mod+K stay the shell's", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("say hello world");
	const at = "say ".length;
	await setComposerSelection(input, at, at + 5);
	const bar = page.getByTestId("composer-format-bar");
	await expect(bar).toBeVisible();
	await page.getByTestId("composer-format-strong").click();
	await expect(input).toBeFocused();
	await expect.poll(() => composerText(input)).toBe("say **hello** world");
	await expect(page.getByTestId("composer-format-strong")).toHaveAttribute("aria-pressed", "true");
	await page.getByTestId("composer-format-strong").click();
	await expect.poll(() => composerText(input)).toBe("say hello world");
	await page.keyboard.press("ControlOrMeta+i");
	await expect.poll(() => composerText(input)).toBe("say *hello* world");
	await page.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe("say hello world");
	await page.keyboard.press("ControlOrMeta+Shift+x");
	await expect.poll(() => composerText(input)).toBe("say ~~hello~~ world");
	await page.keyboard.press("ControlOrMeta+Shift+x");
	await page.keyboard.press("ControlOrMeta+e");
	await expect.poll(() => composerText(input)).toBe("say `hello` world");
	await page.keyboard.press("ControlOrMeta+e");
	await page.keyboard.press("ControlOrMeta+Shift+k");
	await page.keyboard.type("https://x.dev");
	await expect.poll(() => composerText(input)).toBe("say [hello](https://x.dev) world");
	await setComposerSelection(input, 0, "say [hello](https://x.dev) world".length);
	await page.getByTestId("composer-format-codeBlock").click();
	await expect(input.locator("[data-composer-code]")).toHaveCount(1);
	expect(await copy(input)).toBe("```\nsay [hello](https://x.dev) world\n```");

	await page.keyboard.press("ControlOrMeta+b");
	await page.keyboard.press("ControlOrMeta+k");
	await expect(page.getByTestId("search-palette")).toBeVisible();
	await page.keyboard.press("Escape");
	await input.focus();
	expect(await copy(input)).toBe("```\nsay [hello](https://x.dev) world\n```");
});

test("the arrow keys step into hidden syntax as they meet it, revealing just that construct, and then move one character per press", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "first\n## Title **b** end\n\nlast";
	await paste(input, source);
	const caret = async (at: number) =>
		expect.poll(() => composerSelection(input)).toEqual({ start: at, end: at });
	await setComposerSelection(input, "first".length);
	await expectMarks(input, "heading", "hidden");
	await page.keyboard.press("ArrowRight");
	await expectMarks(input, "heading", "visible");
	await expectMarks(input, "strong", "hidden");
	const entered = (await composerSelection(input))?.start ?? -1;
	expect(entered).toBeGreaterThanOrEqual(6);
	expect(entered).toBeLessThanOrEqual(9);
	for (let step = 1; step <= 3; step++) {
		await page.keyboard.press("ArrowRight");
		await caret(entered + step);
	}
	const open = source.indexOf("**b**");
	await setComposerSelection(input, open);
	await expectMarks(input, "strong", "hidden");
	await page.keyboard.press("ArrowRight");
	await caret(open + 2);
	await expectMarks(input, "strong", "visible");
	for (let step = open + 3; step <= open + 5; step++) {
		await page.keyboard.press("ArrowRight");
		await caret(step);
	}
	await expectMarks(input, "strong", "hidden");
	await page.keyboard.press("ArrowLeft");
	await caret(open + 3);
	await expectMarks(input, "strong", "visible");
	await page.keyboard.press("ArrowLeft");
	await caret(open + 2);
	await setComposerSelection(input, open + 5);
	await expectMarks(input, "strong", "hidden");
	await page.keyboard.press("Backspace");
	await caret(open + 3);
	await expectMarks(input, "strong", "visible");
	expect(await copy(input)).toBe(source);
	await setComposerSelection(input, open + 5);
	await page.keyboard.type("!");
	await expectMarks(input, "strong", "hidden");
	expect(await copy(input)).toBe(source.replace("**b**", "**b**!"));
});

test("typed or pasted, a construct stays rendered with the caret right after its closing syntax and before its opening one; text lands outside it, a selection copies exact source, and undo and redo restore it", async ({
	page,
	browserName,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("**Bold** and `code`");
	await expectMarks(input, "strong", "hidden");
	await expectMarks(input, "code", "hidden");
	await page.keyboard.type(" end");
	const typed = "**Bold** and `code` end";
	await expect.poll(() => copy(input)).toBe(typed);
	await page.keyboard.press(
		browserName === "webkit" && process.platform === "darwin" ? "Meta+ArrowLeft" : "Home",
	);
	await expect.poll(() => composerSelection(input)).toEqual({ start: 0, end: 0 });
	await expectMarks(input, "strong", "hidden");
	await page.keyboard.type("> ");
	await expect.poll(() => copy(input)).toBe(`> ${typed}`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => copy(input)).toBe(typed);
	await setComposerSelection(input, "**Bold**".length);
	await expectMarks(input, "strong", "hidden");
	await paste(input, "!");
	const pasted = typed.replace("**Bold**", "**Bold**!");
	await expect.poll(() => sourceOf(input)).toBe(pasted);
	await expectMarks(input, "strong", "hidden");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(typed);
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => sourceOf(input)).toBe(pasted);
	await expectMarks(input, "strong", "hidden");
	expect(await copy(input)).toBe(pasted);
	await input.press("ControlOrMeta+z");
	await setComposerSelection(input, typed.indexOf(" and"));
	await page.keyboard.press("Shift+ArrowLeft");
	await expectMarks(input, "strong", "visible");
	expect(await clipboard(input, "copy")).toBe("**");
	await setComposerSelection(input, typed.length);
	await page.keyboard.press("Shift+Home");
	await expectMarks(input, "strong", "visible");
	expect(await clipboard(input, "copy")).toBe(typed);
	await page.keyboard.press("ArrowRight");
	await page.keyboard.type("?");
	await expect.poll(() => copy(input)).toBe(`${typed}?`);
});

test("a blur shows finished constructs while the draft stays open, focus brings the edited fragment back, and a press on the field's own controls moves nothing under the pointer", async ({
	page,
}) => {
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "Say **bold** and $$\\frac{1}{2}$$\n\nend";
	await paste(input, source);
	await setComposerSelection(input, source.indexOf("bold") + 1);
	await expectMarks(input, "strong", "visible");
	await page.getByTestId("chat-scroll").filter({ visible: true }).click();
	await expect(input).not.toBeFocused();
	await expectMarks(input, "strong", "hidden");
	await expect(input.locator("[data-composer-math]")).toHaveCount(1);
	await input.focus();
	await expectMarks(input, "strong", "visible");
	expect(await composerSelection(input)).toEqual({
		start: source.indexOf("bold") + 1,
		end: source.indexOf("bold") + 1,
	});
	const send = page.getByTestId("chat-send");
	const before = await send.boundingBox();
	await page.mouse.move((before?.x ?? 0) + 4, (before?.y ?? 0) + 4);
	await page.mouse.down();
	await expectMarks(input, "strong", "visible");
	expect(await send.boundingBox()).toEqual(before);
	await page.mouse.move(5, 5);
	await page.mouse.up();
	await expectMarks(input, "strong", "hidden");
	expect(await copy(input)).toBe(source);
});

test("bullet, ordered and task items show a bullet, their written number or a box, indent by depth and hang their wrapped and continuing lines at their text, without changing the source", async ({
	page,
}) => {
	await page.setViewportSize({ width: 600, height: 800 });
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const long = "wraps across several lines of this narrow field so the hanging indent shows";
	const source = [
		"Plan",
		`- first ${long}`,
		`  - nested ${long}`,
		"continued lazily",
		"7) seven",
		"- [ ] task",
		"",
		"end",
	].join("\n");
	await paste(input, source);
	const markers = input.locator("[data-composer-marker]");
	await expect
		.poll(() =>
			markers.evaluateAll((all) => all.map((box) => box.getAttribute("data-composer-marker"))),
		)
		.toEqual(["\u2022", "\u2022", "7)", ""]);
	await expect(input.locator("[data-composer-task]")).toHaveCount(1);
	await expectMarks(input, "item", "hidden");
	const geometry = await input.evaluate((field) => {
		const lines = [...field.querySelectorAll<HTMLElement>("[data-composer-line]")];
		const left = (line: HTMLElement | undefined) => {
			if (!line) return [];
			const range = field.ownerDocument.createRange();
			range.selectNodeContents(line);
			const starts = new Map<number, number>();
			for (const rect of range.getClientRects()) {
				if (!rect.width) continue;
				const top = Math.round(rect.top);
				starts.set(top, Math.min(starts.get(top) ?? rect.left, rect.left));
			}
			return [...starts.entries()].sort(([a], [b]) => a - b).map(([, at]) => Math.round(at));
		};
		const marker = (index: number) =>
			Math.round(
				field.querySelectorAll("[data-composer-marker]")[index]?.getBoundingClientRect().right ?? 0,
			);
		return {
			plan: left(lines[0])[0] ?? 0,
			first: left(lines[1]),
			nested: left(lines[2]),
			markers: [marker(0), marker(1)],
		};
	});
	const [firstStart, ...firstWrapped] = geometry.first;
	const [, ...nestedWrapped] = geometry.nested;
	expect(firstStart).toBe(geometry.plan);
	expect(firstWrapped.length).toBeGreaterThan(0);
	for (const at of firstWrapped) expect(at).toBe(geometry.markers[0]);
	expect(nestedWrapped.length).toBeGreaterThan(1);
	for (const at of nestedWrapped) expect(at).toBe(geometry.markers[1]);
	expect(geometry.markers[1]).toBeGreaterThan(geometry.markers[0] ?? 0);
	await setComposerSelection(input, source.indexOf("first"));
	await expect(markers).toHaveCount(4);
	await page.keyboard.press("ArrowLeft");
	await expect
		.poll(() => composerSelection(input))
		.toEqual({ start: source.indexOf("- first"), end: source.indexOf("- first") });
	await expect(markers).toHaveCount(3);
	await expect(markdownMarks(input, "item").first()).toBeVisible();
	await page.keyboard.press("ArrowRight");
	await expect(markers).toHaveCount(3);
	await page.keyboard.press("ArrowRight");
	await expect(markers).toHaveCount(4);
	await setComposerSelection(input, source.indexOf("task") + 4);
	await page.keyboard.press("Enter");
	await page.keyboard.type("next");
	await expect(input.locator("[data-composer-task]")).toHaveCount(2);
	await expect.poll(() => copy(input)).toBe(source.replace("- [ ] task", "- [ ] task\n- [ ] next"));
});

test("Backspace at a list item's text removes its marker in one undo step and keeps the text on its line; after Enter on an item two Backspaces return to the line above", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const markers = input.locator("[data-composer-marker]");
	await page.keyboard.type("- first");
	await page.keyboard.press("Enter");
	await expect.poll(() => composerText(input)).toBe("- first\n- ");
	await page.keyboard.press("Backspace");
	await expect.poll(() => composerText(input)).toBe("- first\n");
	await expect(markers).toHaveCount(1);
	await page.keyboard.press("Backspace");
	await expect.poll(() => composerText(input)).toBe("- first");
	await page.keyboard.press("Enter");
	await page.keyboard.type("second");
	const source = "- first\n- second";
	await expect.poll(() => composerText(input)).toBe(source);
	for (let step = 0; step < "second".length; step++) await page.keyboard.press("ArrowLeft");
	const start = source.indexOf("second");
	await expect.poll(() => composerSelection(input)).toEqual({ start, end: start });
	await expect(markers).toHaveCount(2);
	await page.keyboard.press("Backspace");
	const removed = "- first\nsecond";
	await expect.poll(() => composerText(input)).toBe(removed);
	await expect(markers).toHaveCount(1);
	await expect
		.poll(() => composerSelection(input))
		.toEqual({ start: removed.indexOf("second"), end: removed.indexOf("second") });
	await input.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe(source);
	await expect(markers).toHaveCount(2);
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => composerText(input)).toBe(removed);
	await page.keyboard.type("x");
	expect(await copy(input)).toBe("- first\nxsecond");
});

test("a table typed in one input ending at its last closing pipe becomes a styled grid with the caret below it, like a paste, and text typed next starts a paragraph", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const table = "| Case | Limit |\n| :--- | ---: |\n| ok | 0.5 |\n| alarm | 2 |";
	await input.fill(table);
	await expectLiveGrid(input, ["Case", "Limit", "ok", "0.5", "alarm", "2"]);
	await expect(input.locator("[data-composer-gap]")).toBeVisible();
	const styles = await input.locator("[data-composer-cell]").evaluateAll((cells) =>
		cells.slice(0, 4).map((cell) => {
			const style = getComputedStyle(cell);
			return {
				weight: Number(style.fontWeight),
				background: style.backgroundColor,
				align: style.textAlign,
				padding: Number.parseFloat(style.paddingLeft),
				numbers: style.fontVariantNumeric,
			};
		}),
	);
	expect(styles[0]?.weight ?? 0).toBeGreaterThan(styles[2]?.weight ?? 0);
	expect(styles[0]?.background).not.toBe(styles[2]?.background);
	expect(styles.map((style) => style.align)).toEqual(["left", "right", "left", "right"]);
	for (const style of styles) {
		expect(style.padding).toBe(12);
		expect(style.numbers).toBe("tabular-nums");
	}
	await page.keyboard.type("after");
	await expect.poll(() => copy(input)).toBe(`${table}\n\nafter`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => copy(input)).toBe(table);
});

test("text inserted without key events at the gap below a typed table lands once after the gap's blank line, also right after the closing pipe", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const gap = input.locator("[data-composer-gap]");
	const table = "Intro\n| a | b |\n|---|---|";
	await page.keyboard.type("Intro");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("| a | b |");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("|---|---|");
	await page.keyboard.insertText("Я");
	await expect.poll(() => sourceOf(input)).toBe(`${table}\n\nЯ`);
	await page.keyboard.insertText("ю");
	await page.keyboard.type("x");
	await expect.poll(() => sourceOf(input)).toBe(`${table}\n\nЯюx`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(table);
	await expect(gap).toBeVisible();
	await expectLiveGrid(input, ["a", "b"]);

	await caretAtEnd(cell(input, 1));
	await expect(gap).toHaveCount(0);
	await page.keyboard.press("ArrowRight");
	await expect(gap).toBeVisible();
	await page.keyboard.insertText("Итог");
	await expect.poll(() => sourceOf(input)).toBe(`${table}\n\nИтог`);
	await expect(gap).toHaveCount(0);
	expect(await copy(input)).toBe(`${table}\n\nИтог`);
});

test("a double-click and a drag on idle syntax select exactly the text under the pointer", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "alpha **beta** gamma\nsecond **line** here\n\nend";
	await paste(input, source);
	await expectMarks(input, "strong", "hidden");
	const beta = await textBox(input, "beta");
	await page.mouse.dblclick(beta.left + 2, beta.y);
	expect(await clipboard(input, "copy")).toBe("beta");
	await page.keyboard.type("X");
	const edited = source.replace("beta", "X");
	await expect.poll(() => composerText(input)).toBe(edited);
	await setComposerSelection(input, edited.length - 1);
	await expectMarks(input, "strong", "hidden");
	await dragAcross(page, input, "line");
	expect(await clipboard(input, "copy")).toBe("line");
	await page.keyboard.type("Y");
	await expect.poll(() => composerText(input)).toBe(edited.replace("line", "Y"));
});

test("IME composition in a live Markdown line keeps its text node until commit and is one undo step", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP IME input is Chromium-only");
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "**bold** start\n\nend";
	await paste(input, source);
	await setComposerSelection(input, "**bold** ".length);
	await expectMarks(input, "strong", "hidden");
	const cdp = await page.context().newCDPSession(page);
	const composing = () => page.evaluateHandle(() => document.getSelection()?.anchorNode ?? null);
	let node: Awaited<ReturnType<typeof composing>> | null = null;
	for (const text of ["*", "*に", "*日本"]) {
		await cdp.send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});
		await expect.poll(() => composerText(input)).toBe(`**bold** ${text}start\n\nend`);
		const current = await composing();
		if (node) expect(await page.evaluate(([a, b]) => a === b, [node, current] as const)).toBe(true);
		node = current;
		await expectMarks(input, "strong", "hidden");
	}
	await cdp.send("Input.insertText", { text: "*日本*" });
	const composed = "**bold** *日本*start\n\nend";
	await expect.poll(() => composerText(input)).toBe(composed);
	await expect.poll(() => markdownText(input, "em")).toBe("*日本*");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe(source);
});

test("at phone width the docked toolbar stays inside the composer, above the field", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("format these words");
	await setComposerSelection(input, 7, 12);
	const bar = page.getByTestId("composer-format-bar");
	await expect(bar).toBeVisible();
	const composer = await page.getByTestId("chat-composer-shell").boundingBox();
	const toolbar = await bar.boundingBox();
	const field = await input.boundingBox();
	expect(composer && toolbar && toolbar.x >= composer.x).toBe(true);
	expect(composer && toolbar && toolbar.x + toolbar.width <= composer.x + composer.width).toBe(
		true,
	);
	expect(composer && toolbar && toolbar.y >= composer.y).toBe(true);
	expect(field && toolbar && toolbar.y + toolbar.height <= field.y + 1).toBe(true);
	await page.getByTestId("composer-format-strong").click();
	await expect(input).toBeFocused();
	await expect.poll(() => composerText(input)).toBe("format **these** words");
});

test("a click past an idle line's end types after its hidden closing syntax, right away or after the delay", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "run `npm test`\n\nsee **bold** and [docs](https://x.dev)\n\nend";
	await paste(input, source);
	await setComposerSelection(input, source.length);
	await expectMarks(input, "code", "hidden");
	const code = await textBox(input, "npm test");
	await page.mouse.click(code.right + 60, code.y);
	await page.keyboard.type(" now");
	const typed = source.replace("`npm test`", "`npm test` now");
	await expect.poll(() => composerText(input)).toBe(typed);

	await setComposerSelection(input, typed.length);
	await expectMarks(input, "link", "hidden");
	const docs = await textBox(input, "docs");
	await page.mouse.click(docs.right + 60, docs.y);
	await expectMarks(input, "link", "hidden");
	await page.keyboard.type("!");
	await expectMarks(input, "link", "hidden");
	const later = typed.replace("(https://x.dev)", "(https://x.dev)!");
	await expect.poll(() => composerText(input)).toBe(later);

	const inside = await textBox(input, "npm test");
	await page.mouse.click(inside.left + (inside.right - inside.left) / 2, inside.y);
	await page.keyboard.type("X");
	await expect.poll(() => composerText(input)).not.toBe(later);
	const clicked = await composerText(input);
	expect(clicked.indexOf("X")).toBeGreaterThan("run `n".length);
	expect(clicked.indexOf("X")).toBeLessThan(clicked.indexOf("` now"));
	for (let undo = 0; undo < 3; undo++) await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(source);
	await setComposerSelection(input, source.length);
	await expectMarks(input, "link", "hidden");
	const link = await textBox(input, "docs");
	await page.mouse.dblclick(link.right + 60, link.y);
	expect(await clipboard(input, "copy")).toBe("docs");
});

async function bareParagraphAtCaret(input: Locator): Promise<void> {
	await input.evaluate((field) => {
		const selection = field.ownerDocument.getSelection();
		const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
		field.dispatchEvent(
			new InputEvent("beforeinput", {
				inputType: "insertParagraph",
				cancelable: true,
				bubbles: true,
				targetRanges: range ? [new StaticRange(range)] : [],
			}),
		);
	});
}

test("right after a click past an idle line's end, text, a paste and a bare paragraph with no key land after its hidden syntax", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "run `npm test`\n\nsee **bold _em_**\n\nend";
	await paste(input, source);
	const clickPast = async (text: string) => {
		await setComposerSelection(input, source.length);
		await expectMarks(input, "code", "hidden");
		await expectMarks(input, "em", "hidden");
		const box = await textBox(input, text);
		await page.mouse.click(box.right + 60, box.y);
	};

	await clickPast("npm test");
	await page.keyboard.insertText(" now");
	await expect.poll(() => composerText(input)).toBe(source.replace("`npm test`", "`npm test` now"));
	await input.press("ControlOrMeta+z");
	await expect.poll(() => copy(input)).toBe(source);

	await clickPast("em");
	await paste(input, " now");
	await expect.poll(() => composerText(input)).toBe(source.replace("_em_**", "_em_** now"));
	await input.press("ControlOrMeta+z");
	await expect.poll(() => copy(input)).toBe(source);

	await clickPast("npm test");
	await bareParagraphAtCaret(input);
	await expect.poll(() => composerText(input)).toBe(source.replace("`npm test`", "`npm test`\n"));
	await input.press("ControlOrMeta+z");
	await expect.poll(() => copy(input)).toBe(source);

	for (const past of [-1, 60]) {
		await setComposerSelection(input, source.length);
		await expectMarks(input, "code", "hidden");
		const code = await textBox(input, "npm test");
		await page.mouse.dblclick(code.right + past, code.y);
		expect(await clipboard(input, "copy")).toBe("test");
	}
	expect(sent).toEqual([]);
});

test("an IME composition right after a click past an idle line's end composes after its hidden syntax as one undo step", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP IME input is Chromium-only");
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "run `npm test`\n\nend";
	await paste(input, source);
	await setComposerSelection(input, source.length);
	await expectMarks(input, "code", "hidden");
	const code = await textBox(input, "npm test");
	await page.mouse.click(code.right + 60, code.y);
	const cdp = await page.context().newCDPSession(page);
	for (const text of ["に", "日本"])
		await cdp.send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});
	await cdp.send("Input.insertText", { text: "日本" });
	await expect.poll(() => composerText(input)).toBe("run `npm test`日本\n\nend");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => copy(input)).toBe(source);
});

test("a mention inside inline code opens no completion, while one beside it does", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "use `abc @READ` here @READ";
	await paste(input, source);
	const items = page.getByTestId("mention-item");
	await expect(items.first()).toContainText("README.md");
	await setComposerSelection(input, "use `abc @READ".length);
	await expect(items).toHaveCount(0);
	await input.press("Tab");
	await expect.poll(() => composerText(input)).toBe(source);
	await setComposerSelection(input, source.length);
	await expect(items.first()).toContainText("README.md");
});

test("Select All formats a simple draft by key and toolbar, one undo step each", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("hello");
	await input.press("ControlOrMeta+a");
	await expect(page.getByTestId("composer-format-bar")).toBeVisible();
	await input.press("ControlOrMeta+Shift+b");
	await expect.poll(() => composerText(input)).toBe("**hello**");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe("hello");
	await input.press("ControlOrMeta+a");
	await page.getByTestId("composer-format-em").click();
	await expect(input).toBeFocused();
	await expect.poll(() => composerText(input)).toBe("*hello*");
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => composerText(input)).toBe("*hello*");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe("hello");
});

test("on a Linux keyboard, redo with nothing to redo leaves the draft, and undo and redo still step", async ({
	page,
}) => {
	await useLinuxKeyboard(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("hello");
	await input.press("Control+a");
	await page.getByTestId("composer-format-em").click();
	await expect.poll(() => composerText(input)).toBe("*hello*");
	for (const redo of ["Control+Shift+z", "Control+Shift+Z", "Control+y"]) {
		await input.press(redo);
		await expect.poll(() => composerText(input)).toBe("*hello*");
	}
	await input.press("Control+z");
	await expect.poll(() => composerText(input)).toBe("hello");
	await input.press("Control+Shift+z");
	await expect.poll(() => composerText(input)).toBe("*hello*");
	await input.press("Control+Shift+z");
	await expect.poll(() => composerText(input)).toBe("*hello*");
	await input.press("Control+z");
	await expect.poll(() => composerText(input)).toBe("hello");
	await input.press("Control+y");
	await expect.poll(() => composerText(input)).toBe("*hello*");
});

test("a paste right after dismissing a template's slots still offers code, until the next real edit", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("/rename");
	await expect(page.getByTestId("slash-command").first()).toContainText("/rename");
	await input.press("Enter");
	const hint = page.getByTestId("slot-hint");
	await expect(hint).toBeVisible();
	await input.press("Escape");
	await expect(hint).toHaveCount(0);
	const draft = await copy(input);
	await setComposerSelection(input, draft.length);
	await paste(input, "first\nsecond");
	const bar = page.getByTestId("composer-paste-bar");
	await expect(bar.getByTestId("composer-paste-code")).toBeVisible();
	await page.keyboard.type("!");
	await expect(bar).toHaveCount(0);
	expect(await copy(input)).toBe(`${draft}first\nsecond!`);
});

test("cutting from a live cell into the next fenced block removes the code it carries", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "| a | b |\n|---|---|\n| c | d |\n```js\nlog(123)\n```\nafter";
	await paste(input, source);
	await expect(input.locator("[data-composer-cell]")).toHaveCount(4);
	const shown = await input.evaluate((root) => {
		const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let text = "";
		for (let node = walker.nextNode(); node; node = walker.nextNode())
			if (!node.parentElement?.closest('[contenteditable="false"]')) text += node.textContent;
		return text;
	});
	await setComposerSelection(input, shown.indexOf("c |"), shown.indexOf("log(123)") + 8);
	const from = source.indexOf("c |");
	const to = source.indexOf("log(123)") + "log(123)".length;
	expect(await clipboard(input, "cut")).toBe(source.slice(from, to));
	expect(await copy(input)).toBe("| a | b |\n|---|---|\n|  |  |\n\n```\nafter");
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(source);
});

test("Paste as Markdown takes the aligned tab-separated text over HTML whose row span it cannot place", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await pasteRich(
		input,
		"Team\tOwner\nTools\tAnn\n\tBob",
		'<table><tr><th>Team</th><th>Owner</th></tr><tr><td rowspan="2">Tools</td><td>Ann</td></tr><tr><td>Bob</td></tr></table>',
	);
	await page.getByTestId("composer-paste-bar").getByTestId("composer-paste-markdown").click();
	await expect(input).toBeFocused();
	expect(await copy(input)).toBe("| Team | Owner |\n| - | - |\n| Tools | Ann |\n| | Bob |");
});

test("Tab over a long selected code body indents every line in one undo step, keeping a folded paste and the selection's direction", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const lines = Array.from({ length: 300 }, (_, i) => `a(${i});`);
	const body = lines.join("\n");
	await paste(input, body);
	await page.getByTestId("composer-paste-bar").getByTestId("composer-paste-code").click();
	const source = `\`\`\`\n${body}\n\`\`\``;
	await expect.poll(() => copy(input)).toBe(source);
	await setComposerSelection(input, source.indexOf("a(150);"));
	await paste(input, LOG);
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	const draft = source.replace("a(150);", `${LOG}a(150);`);
	expect(await copy(input)).toBe(draft);
	const start = "```\n".length;
	await setComposerSelection(input, start + body.length, start);
	await input.press("Tab");
	const indented = `\`\`\`\n${lines.map((line, i) => `  ${i === 150 ? LOG : ""}${line}`).join("\n")}\n\`\`\``;
	await expect
		.poll(() => composerSelection(input))
		.toEqual({ start: start + 2, end: start + body.length + 2 * lines.length });
	expect(
		await input.evaluate(() => {
			const selection = document.getSelection();
			if (!selection?.anchorNode || !selection.focusNode) return null;
			const order = selection.anchorNode.compareDocumentPosition(selection.focusNode);
			return selection.anchorNode === selection.focusNode
				? selection.focusOffset < selection.anchorOffset
				: (order & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
		}),
	).toBe(true);
	expect(await copy(input)).toBe(indented);
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(draft);
	await input.press("ControlOrMeta+Shift+z");
	expect(await copy(input)).toBe(indented);
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
});

async function bareInput(input: Locator, inputType: string, init: Record<string, unknown> = {}) {
	await input.evaluate(
		(field, { type, extra }) =>
			field.dispatchEvent(
				new InputEvent("beforeinput", {
					inputType: type,
					cancelable: true,
					bubbles: true,
					...extra,
				}),
			),
		{ type: inputType, extra: init },
	);
}

async function replaceDraft(input: Locator, source: string, caret: number): Promise<void> {
	await input.press("ControlOrMeta+a");
	await paste(input, source);
	await setComposerSelection(input, caret);
}

test("a bare paragraph input (a virtual keyboard's Enter) acts in lists, code and tables and never sends", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await paste(input, "- [ ] one");
	await setComposerSelection(input, "- [ ] one".length);
	await bareInput(input, "insertParagraph");
	await expect.poll(() => composerText(input)).toBe("- [ ] one\n- [ ] ");
	await page.keyboard.type("two");
	await bareInput(input, "insertLineBreak");
	await expect.poll(() => composerText(input)).toBe("- [ ] one\n- [ ] two\n");
	await bareInput(input, "insertParagraph", { isComposing: true });
	await expect.poll(() => composerText(input)).toBe("- [ ] one\n- [ ] two\n");

	const code = "```ts\n  const a = 1;\n```";
	await input.press("ControlOrMeta+a");
	await paste(input, code);
	await expect(input.locator("[data-code-token]").first()).toBeAttached();
	await setComposerSelection(input, code.indexOf(";") + 1);
	await bareInput(input, "insertParagraph");
	await expect.poll(() => copy(input)).toBe("```ts\n  const a = 1;\n  \n```");

	await input.press("ControlOrMeta+a");
	await paste(input, "| a | b |\n|---|---|\n| c | d |");
	await caretAtEnd(cell(input, 0));
	await bareInput(input, "insertParagraph");
	await page.keyboard.type("X");
	await expect.poll(() => copy(input)).toBe("| a | b |\n|---|---|\n| X | d |");

	await replaceDraft(input, "- a @READ", "- a @READ".length);
	await expect(page.getByTestId("mention-item").first()).toBeVisible();
	await bareInput(input, "insertParagraph");
	await expect.poll(() => copy(input)).toBe("- a @READ\n");

	await replaceDraft(input, "hello", 5);
	await bareInput(input, "insertParagraph");
	await expect.poll(() => copy(input)).toBe("hello\n");
	expect(sent).toEqual([]);
});

test("with Live Markdown off a bare paragraph input stays a literal newline in a list", async ({
	page,
}) => {
	await page.addInitScript(() => {
		localStorage.setItem(`thinkrail-composer-live-markdown:${location.origin}`, "false");
	});
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await expect(input).toHaveAttribute("data-live-markdown", "false");
	await input.focus();
	await paste(input, "- one");
	await setComposerSelection(input, "- one".length);
	await bareInput(input, "insertParagraph");
	await expect.poll(() => composerText(input)).toBe("- one\n");
});

test("one multi-line text insertion into a typed draft lands literally and in order, typing continues after it, and undo and redo restore it", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await paste(input, "\\(b\\)\n\nend");
	await expect(input.locator("[data-composer-math]")).toHaveCount(1);
	for (const inserted of ["one\ntwo\nthree", "\ntwo", "世界\n続き", "\n\\(a^2\\) done"]) {
		await clearDraft(page, input);
		await page.keyboard.type("Hello");
		await page.keyboard.insertText(inserted);
		await expect.poll(() => composerText(input)).toBe(`Hello${inserted}`);
		await page.keyboard.type("!");
		await expect.poll(() => composerText(input)).toBe(`Hello${inserted}!`);
	}
	await setComposerSelection(input, 2);
	await expect(input.locator("[data-composer-math]")).toHaveCount(1);
	expect(await copy(input)).toBe("Hello\n\\(a^2\\) done!");

	await clearDraft(page, input);
	await paste(input, "Hello ");
	await page.keyboard.insertText("one\ntwo\nthree");
	await expect.poll(() => composerText(input)).toBe("Hello one\ntwo\nthree");
	await input.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe("Hello ");
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => composerText(input)).toBe("Hello one\ntwo\nthree");

	for (const [steps, expected] of [
		[["one\ntwo"], "one\ntwo"],
		[["Hello", "one", "\n", "two"], "Helloone\ntwo"],
		[["Hello", "Shift+Enter", "two"], "Hello\ntwo"],
		[["Hello", "paste:one\ntwo\nthree"], "Helloone\ntwo\nthree"],
	] as const) {
		await clearDraft(page, input);
		for (const step of steps) {
			if (step === "Shift+Enter") await page.keyboard.press(step);
			else if (step.startsWith("paste:")) await paste(input, step.slice("paste:".length));
			else if (step === "Hello") await page.keyboard.type(step);
			else await page.keyboard.insertText(step);
		}
		await expect.poll(() => copy(input)).toBe(expected);
	}
});

test("an IME composition right after a multi-line insertion composes in place and commits exactly", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP IME input is Chromium-only");
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("Hello");
	await page.keyboard.insertText("one\n");
	const cdp = await page.context().newCDPSession(page);
	for (const text of ["に", "日本"]) {
		await cdp.send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});
		await expect.poll(() => composerText(input)).toBe(`Helloone\n${text}`);
	}
	await cdp.send("Input.insertText", { text: "日本語" });
	await expect.poll(() => composerText(input)).toBe("Helloone\n日本語");
	await page.keyboard.insertText("\nend");
	await expect.poll(() => composerText(input)).toBe("Helloone\n日本語\nend");
});

async function layoutBox(locator: Locator) {
	const value = await locator.boundingBox();
	if (!value) throw new Error("no layout box");
	return value;
}

function toolbarDividers(bar: Locator): Promise<{ shown: number; leading: number }> {
	return bar.evaluate((element) => {
		const parts = Array.from(element.children).filter((part) => part.getClientRects().length > 0);
		const middle = (part: Element) => {
			const { top, bottom } = part.getBoundingClientRect();
			return (top + bottom) / 2;
		};
		const divided = parts.filter(
			(part) => Number.parseFloat(getComputedStyle(part).borderLeftWidth) > 0,
		);
		const leading = divided.filter(
			(part) =>
				!parts
					.slice(0, parts.indexOf(part))
					.some((before) => Math.abs(middle(before) - middle(part)) < 4),
		);
		return { shown: divided.length, leading: leading.length };
	});
}

test("the docked toolbar stays put above the field while the selection and scrolling move, and acts at a caret as well as on a selection", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-format-bar");
	const strong = page.getByTestId("composer-format-strong");
	await input.focus();
	await expect(bar).toHaveCount(0);
	const lines = Array.from({ length: 40 }, (_, i) => `line ${i} has some words`);
	for (let at = 0; at < lines.length; at += 5)
		await paste(input, `${at ? "\n" : ""}${lines.slice(at, at + 5).join("\n")}`);
	const source = lines.join("\n");
	await expect.poll(() => composerText(input)).toBe(source);
	await expect(bar).toBeVisible();
	await expect(bar).toHaveAttribute("role", "toolbar");
	const docked = await layoutBox(bar);
	expect(docked.y + docked.height).toBeLessThanOrEqual((await layoutBox(input)).y + 1);
	await expect(strong).toBeEnabled();
	await expect(page.getByTestId("composer-format-codeBlock")).toBeDisabled();

	await dragAcross(page, input, "38 has");
	expect(await layoutBox(bar)).toEqual(docked);
	await expect(page.getByTestId("composer-format-codeBlock")).toBeEnabled();
	await strong.click();
	await expect(input).toBeFocused();
	await expect.poll(() => composerText(input)).toBe(source.replace("38 has", "**38 has**"));
	expect(await clipboard(input, "copy")).toBe("38 has");
	await expect(strong).toHaveAttribute("aria-pressed", "true");

	await dragAcross(page, input, "36 has");
	await expect(strong).toHaveAttribute("aria-pressed", "false");
	expect(await layoutBox(bar)).toEqual(docked);
	const field = await layoutBox(input);
	await page.mouse.move(field.x + field.width / 2, field.y + field.height / 2);
	const before = await textBox(input, "36 has");
	await page.mouse.wheel(0, -40);
	await expect.poll(async () => (await textBox(input, "36 has")).top).not.toBe(before.top);
	expect(await layoutBox(bar)).toEqual(docked);

	await clearDraft(page, input);
	await page.keyboard.type("say  now");
	await setComposerSelection(input, "say ".length);
	await page.getByTestId("composer-format-em").click();
	await expect(input).toBeFocused();
	await page.keyboard.type("this");
	await expect.poll(() => composerText(input)).toBe("say *this* now");
	await expect(page.getByTestId("composer-format-em")).toHaveAttribute("aria-pressed", "true");
	await strong.click();
	await expect(input).toBeFocused();
	await expect.poll(() => composerText(input)).toBe("say *this***** now");
	await page.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe("say *this* now");

	await clearDraft(page, input);
	await page.keyboard.type("run `npm test` now");
	await setComposerSelection(input, "run `npm".length);
	for (const kind of ["strong", "em", "strike", "link", "codeBlock"])
		await expect(page.getByTestId(`composer-format-${kind}`)).toBeDisabled();
	await expect(page.getByTestId("composer-format-code")).toBeEnabled();
	await expect(page.getByTestId("composer-format-code")).toHaveAttribute("aria-pressed", "true");
});

test("Aa hides and returns the docked toolbar by mouse and keyboard, keeps the caret and the choice, and the field never runs under Aa and Expand", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-format-bar");
	const toggle = page.getByTestId("composer-toolbar-toggle");
	const expand = page.getByTestId("composer-expand");
	await input.focus();
	const source = Array.from(
		{ length: 4 },
		() => "a long line of words that wraps across the field",
	).join(" ");
	await paste(input, source);
	await setComposerSelection(input, 7, 11);
	await expect(bar).toBeVisible();
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	const shown = await layoutBox(input);

	await toggle.click();
	await expect(bar).toHaveCount(0);
	await expect(toggle).toHaveAttribute("aria-pressed", "false");
	await expect(input).toBeFocused();
	await expect.poll(() => composerSelection(input)).toEqual({ start: 7, end: 11 });
	const hidden = await layoutBox(input);
	expect(hidden.y).toBeLessThan(shown.y);
	for (const control of [toggle, expand]) expect(await apart(control, input)).toBe(true);
	const cluster = await layoutBox(toggle);
	expect(Math.abs(cluster.y - hidden.y)).toBeLessThanOrEqual(8);
	await page.keyboard.type("X");
	await expect.poll(() => composerText(input)).toBe(source.replace("line", "X"));

	await toggle.focus();
	await page.keyboard.press("Enter");
	await expect(bar).toBeVisible();
	await expect(toggle).toBeFocused();
	await page.keyboard.press("Space");
	await expect(bar).toHaveCount(0);
	await page.reload();
	await expect(page.getByTestId("chat-input")).toBeVisible();
	await expect(page.getByTestId("composer-toolbar-toggle")).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	await page.getByTestId("chat-input").click();
	await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "false");
	await expect(page.getByTestId("composer-format-bar")).toHaveCount(0);
	await page.getByTestId("composer-toolbar-toggle").click();
	await expect(page.getByTestId("composer-format-bar")).toBeVisible();
	await expect(page.getByTestId("chat-input")).toBeFocused();
});

test("the table's commands join the docked toolbar's area while a live cell holds the caret, never as a popup: beside the formatting when wide, on their own row when narrow", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 900 });
	const input = await pasteTable(page, "| key | value |\n|---|---:|\n| a | 1 |\n\nafter");
	const toolbar = page.getByTestId("composer-format-bar");
	const table = page.getByTestId("composer-table-bar");
	const shell = page.getByTestId("chat-composer-shell");
	await setComposerSelection(input, (await composerText(input)).length);
	await expect(toolbar).toBeVisible();
	await expect(table).toHaveCount(0);
	const alone = await layoutBox(toolbar);
	const field = await layoutBox(input);
	await caretAtEnd(cell(input, 3));
	await expect(table).toBeVisible();
	await expect(table).toHaveAttribute("role", "toolbar");
	expect(await layoutBox(toolbar)).toEqual(alone);
	expect((await layoutBox(input)).y).toBe(field.y);
	const inline = await layoutBox(table);
	expect(inline.x).toBeGreaterThanOrEqual(alone.x + alone.width);
	expect(Math.abs(inline.y + inline.height / 2 - (alone.y + alone.height / 2))).toBeLessThanOrEqual(
		2,
	);
	expect(await apart(table, page.getByTestId("composer-toolbar-toggle"))).toBe(true);
	await expect(page.getByTestId("composer-table-align-right")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(page.getByTestId("composer-format-strong")).toBeEnabled();
	const label = table.getByText("Table", { exact: true });
	await expect(label).toBeVisible();
	await expect(table).toHaveAccessibleName("Table");
	expect(await toolbarDividers(table)).toEqual({ shown: 2, leading: 0 });
	expect(await toolbarDividers(toolbar)).toEqual({ shown: 2, leading: 0 });

	for (const width of [390, 320]) {
		await page.setViewportSize({ width, height: 844 });
		await expect(table).toBeVisible();
		await settledComposer(page, width);
		await expect(label).toBeHidden();
		await expect(table).toHaveAccessibleName("Table");
		expect((await toolbarDividers(table)).leading).toBe(0);
		expect((await toolbarDividers(toolbar)).leading).toBe(0);
		const composer = await layoutBox(shell);
		const format = await layoutBox(toolbar);
		const row = await layoutBox(table);
		expect(row.y).toBeGreaterThanOrEqual(format.y + format.height);
		expect(row.y + row.height).toBeLessThanOrEqual((await layoutBox(input)).y + 1);
		expect(row.x + row.width).toBeGreaterThan(
			(await layoutBox(page.getByTestId("composer-expand"))).x,
		);
		for (const button of await table.getByRole("button").all()) {
			const control = await layoutBox(button);
			expect(control.x).toBeGreaterThanOrEqual(composer.x);
			expect(control.x + control.width).toBeLessThanOrEqual(composer.x + composer.width);
			expect(control.y).toBeGreaterThanOrEqual(row.y);
			expect(control.y + control.height).toBeLessThanOrEqual(row.y + row.height);
		}
		expect(await shell.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
	}
	await page.getByTestId("composer-table-row-below").click();
	await expect(input).toBeFocused();
	await page.keyboard.type("b");
	await expect
		.poll(() => sourceOf(input))
		.toBe("| key | value |\n|---|---:|\n| a | 1 |\n|  | b |\n\nafter");
});

test("previewing the agent text leaves only Aa and Expand above it, and dictation disables the docked commands", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-format-bar");
	await input.focus();
	await paste(input, "Explain **this** step");
	await expect(bar).toBeVisible();
	await page.getByTestId("composer-preview-toggle").click();
	await expect(page.getByTestId("composer-preview")).toBeFocused();
	await expect(bar).toHaveCount(0);
	await expect(page.getByTestId("composer-toolbar-toggle")).toBeVisible();
	await expect(page.getByTestId("composer-expand")).toBeVisible();
	expect(
		await apart(page.getByTestId("composer-toolbar-toggle"), page.getByTestId("composer-preview")),
	).toBe(true);
	await page.keyboard.press("Escape");
	await expect(bar).toBeVisible();
	await expect(input).toBeFocused();

	await input.evaluate((field) =>
		field.dispatchEvent(new CustomEvent("thinkrail:dictation", { detail: { listening: true } })),
	);
	await expect(page.getByTestId("composer-format-strong")).toBeDisabled();
	await input.evaluate((field) =>
		field.dispatchEvent(new CustomEvent("thinkrail:dictation", { detail: { listening: false } })),
	);
	await expect(page.getByTestId("composer-format-strong")).toBeEnabled();
});

const INSERT_ITEMS = [
	"Bulleted list",
	"Numbered list",
	"Checklist",
	"Table (2 × 2)",
	"Formula ($$ … $$)",
];

async function pickInsert(page: Page, kind: string): Promise<void> {
	const menu = page.getByTestId("composer-insert-menu");
	await page.getByTestId("composer-insert").click();
	await expect(menu).toBeVisible();
	await menu.getByTestId(`composer-insert-${kind}`).click();
	await expect(menu).toHaveCount(0);
	await expect(page.getByTestId("chat-input")).toBeFocused();
}

test("Insert follows the six formatting buttons and opens its menu only on an explicit click or key, never on a selection; Escape and a pick return focus to the field, and a menu or dictation disables it", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-format-bar");
	const insert = page.getByTestId("composer-insert");
	const menu = page.getByTestId("composer-insert-menu");
	await input.focus();
	await page.keyboard.type("say hello world");
	await setComposerSelection(input, 4, 9);
	await expect(insert).toBeVisible();
	await expect(menu).toHaveCount(0);
	await expect(insert).toHaveAccessibleName("Insert");
	await expect(insert).toHaveText("Insert");
	await expect(insert).toHaveAttribute("aria-haspopup", "menu");
	await expect(insert).toHaveAttribute("aria-expanded", "false");
	expect(
		await bar
			.getByRole("button")
			.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-testid"))),
	).toEqual([
		"composer-format-strong",
		"composer-format-em",
		"composer-format-strike",
		"composer-format-link",
		"composer-format-code",
		"composer-format-codeBlock",
		"composer-insert",
	]);
	const codeBlock = await layoutBox(page.getByTestId("composer-format-codeBlock"));
	const trigger = await layoutBox(insert);
	expect(trigger.x).toBeGreaterThanOrEqual(codeBlock.x + codeBlock.width);
	expect(Math.abs(trigger.y - codeBlock.y)).toBeLessThanOrEqual(1);
	expect(await toolbarDividers(bar)).toEqual({ shown: 2, leading: 0 });

	await insert.click();
	await expect(menu).toBeVisible();
	await expect(menu).toHaveAttribute("role", "menu");
	await expect(insert).toHaveAttribute("aria-expanded", "true");
	await expect(menu.getByRole("menuitem")).toHaveText(INSERT_ITEMS);
	expect(await apart(menu, insert)).toBe(true);
	expect(Math.abs((await layoutBox(menu)).x - trigger.x)).toBeLessThanOrEqual(1);
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect.poll(() => composerSelection(input)).toEqual({ start: 4, end: 9 });
	expect(await composerText(input)).toBe("say hello world");

	await page.getByTestId("composer-format-strong").focus();
	await page.keyboard.press("End");
	await expect(insert).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(menu.getByTestId("composer-insert-bulletList")).toBeFocused();
	await page.keyboard.press("End");
	await expect(menu.getByTestId("composer-insert-formula")).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(menu).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect.poll(() => composerText(input)).toBe("say $$hello$$ world");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 6, end: 11 });
	await page.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe("say hello world");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 4, end: 9 });

	await clearDraft(page, input);
	await page.keyboard.type("Check @READ");
	await expect(page.getByTestId("mention-menu")).toBeVisible();
	await expect(insert).toBeDisabled();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("mention-menu")).toHaveCount(0);
	await expect(insert).toBeEnabled();
	await input.evaluate((field) =>
		field.dispatchEvent(new CustomEvent("thinkrail:dictation", { detail: { listening: true } })),
	);
	await expect(insert).toBeDisabled();
	await input.evaluate((field) =>
		field.dispatchEvent(new CustomEvent("thinkrail:dictation", { detail: { listening: false } })),
	);
	await expect(insert).toBeEnabled();
});

test("on an empty open box the Insert menu keeps the box open, and Table fills the draft with the caret in its first header cell", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const composer = page.getByTestId("chat-composer");
	const menu = page.getByTestId("composer-insert-menu");
	await input.click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.getByTestId("composer-insert").click();
	await expect(menu).toBeVisible();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await pickInsert(page, "table");
	await expectLiveGrid(input, ["", "", "", ""]);
	await page.keyboard.type("a");
	await expect.poll(() => sourceOf(input)).toBe("| a |  |\n|---|---|\n|  |  |");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
});

test("the list commands turn the caret's line or every selected line into bulleted, numbered or checklist items, keep a mention and a folded paste whole, keep a reversed selection's direction and undo in one step", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("Check @README.m");
	await expect(page.getByTestId("mention-item").first()).toContainText("README.md");
	await input.press("Tab");
	await expect(input.locator('[data-composer-chip="file"]')).toHaveCount(1);
	await page.keyboard.type("first");
	await paste(input, "\nthen read ");
	await paste(input, LOG);
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	await page.keyboard.type("and reply");
	await paste(input, "\ndone");
	const source = `Check @README.md first\nthen read ${LOG}and reply\ndone`;
	expect(await copy(input)).toBe(source);
	const editable = "Check  first\nthen read and reply\ndone";
	await setComposerSelection(input, editable.indexOf("\ndone"), 0);
	await pickInsert(page, "bulletList");
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	await expect(input.locator('[data-composer-chip="file"]')).toHaveCount(1);
	await expect.poll(() => composerSelection(input)).toEqual({ start: 2, end: 36 });
	await page.keyboard.press("Shift+ArrowRight");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 3, end: 36 });
	await setComposerSelection(input, editable.length + 4);
	await expect.poll(() => markerLabels(input)).toEqual(["\u2022", "\u2022"]);
	expect(await copy(input)).toBe(`- Check @README.md first\n- then read ${LOG}and reply\ndone`);
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(source);

	await setComposerSelection(input, editable.length);
	await pickInsert(page, "orderedList");
	await expect.poll(() => markerLabels(input)).toEqual(["1."]);
	await pickInsert(page, "taskList");
	await expect(input.locator("[data-composer-task]")).toHaveCount(1);
	await page.keyboard.type("!");
	expect(await copy(input)).toBe(`Check @README.md first\nthen read ${LOG}and reply\n- [ ] done!`);
	await input.press("ControlOrMeta+z");
	await input.press("ControlOrMeta+z");
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(source);
});

test("the table command adds a live two-column grid after the selection's line without erasing it, with the caret in its first header cell; one undo removes it and Tab fills its cells", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("Compare these options");
	await setComposerSelection(input, 8, 21);
	await pickInsert(page, "table");
	await expectLiveGrid(input, ["", "", "", ""]);
	await expect
		.poll(() => sourceOf(input))
		.toBe(`Compare these options\n\n|  |  |\n|---|---|\n|  |  |`);
	await expect(page.getByTestId("composer-table-bar")).toBeVisible();
	await page.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe("Compare these options");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 8, end: 21 });

	await pickInsert(page, "table");
	await expectLiveGrid(input, ["", "", "", ""]);
	await page.keyboard.type("Option");
	await page.keyboard.press("Tab");
	await page.keyboard.type("Cost");
	await page.keyboard.press("Tab");
	await page.keyboard.type("A");
	await page.keyboard.press("Tab");
	await page.keyboard.type("1");
	await expectLiveGrid(input, ["Option", "Cost", "A", "1"]);
	const table = "Compare these options\n\n| Option | Cost |\n|---|---|\n| A | 1 |";
	await expect.poll(() => sourceOf(input)).toBe(table);
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(table);
});

test("with Live Markdown off the Insert menu writes the same literal Markdown: the table's caret is in its first cell's source and a list command edits the caret's line", async ({
	page,
}) => {
	await page.addInitScript(() => {
		localStorage.setItem(`thinkrail-composer-live-markdown:${location.origin}`, "false");
	});
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await expect(input).toHaveAttribute("data-live-markdown", "false");
	await page.keyboard.type("note");
	await pickInsert(page, "table");
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeVisible();
	await page.keyboard.type("Key");
	await expect.poll(() => sourceOf(input)).toBe("note\n\n| Key |  |\n|---|---|\n|  |  |");
	await setComposerSelection(input, 2);
	await pickInsert(page, "orderedList");
	await expect.poll(() => sourceOf(input)).toBe("1. note\n\n| Key |  |\n|---|---|\n|  |  |");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 5, end: 5 });
	await page.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe("note\n\n| Key |  |\n|---|---|\n|  |  |");
});

test("the formula command wraps the selected expression or leaves the caret between empty delimiters, draws it once the caret leaves and undoes in one step; inside code it is unavailable", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	await page.keyboard.type("area is a^2 here");
	await setComposerSelection(input, 8, 11);
	await pickInsert(page, "formula");
	await expect.poll(() => composerText(input)).toBe("area is $$a^2$$ here");
	await expect.poll(() => composerSelection(input)).toEqual({ start: 10, end: 13 });
	await setComposerSelection(input, "area is $$a^2$$ here".length);
	await expect(input.locator("[data-composer-math]")).toBeVisible();
	await page.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe("area is a^2 here");

	await clearDraft(page, input);
	await page.keyboard.type("Let  be");
	await setComposerSelection(input, 4);
	await pickInsert(page, "formula");
	await page.keyboard.type("x");
	await expect.poll(() => composerText(input)).toBe("Let $$x$$ be");

	await clearDraft(page, input);
	await page.keyboard.type("run `a^2` now");
	await setComposerSelection(input, 6);
	await page.getByTestId("composer-insert").click();
	const menu = page.getByTestId("composer-insert-menu");
	await expect(menu.getByTestId("composer-insert-formula")).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	await expect(menu.getByTestId("composer-insert-table")).not.toHaveAttribute(
		"aria-disabled",
		"true",
	);
	await page.keyboard.press("Escape");
	await expect(input).toBeFocused();
	expect(await composerText(input)).toBe("run `a^2` now");
});

test("from inside a multi-line formula's source the Insert menu's Table goes after the formula's closing line, keeping the formula whole", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const source = "intro\n$$\na\n$$\nend";
	await paste(input, source);
	const formulas = input.locator("[data-composer-math]");
	await expect(formulas).toHaveCount(1);
	await formulas.first().click();
	await expect(formulas).toHaveCount(0);
	const caret = source.indexOf("a");
	await setComposerSelection(input, caret);
	await pickInsert(page, "table");
	await expectLiveGrid(input, ["", "", "", ""]);
	await expect(formulas).toHaveCount(1);
	await expect(formulas.first()).toBeVisible();
	await page.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe(source);
	await expect.poll(() => composerSelection(input)).toEqual({ start: caret, end: caret });

	await pickInsert(page, "table");
	await page.keyboard.type("k");
	await expectLiveGrid(input, ["k", "", "", ""]);
	await input.press("ControlOrMeta+Enter");
	await expect
		.poll(() => sent.at(-1))
		.toBe("intro\n$$\na\n$$\n\n| k |  |\n|---|---|\n|  |  |\n\nend");
});

for (const live of [true, false])
	test(`the Insert menu's Formula is unavailable at a caret an earlier $$ would pair with, Live Markdown ${live ? "on" : "off"}`, async ({
		page,
	}) => {
		if (!live)
			await page.addInitScript(() => {
				localStorage.setItem(`thinkrail-composer-live-markdown:${location.origin}`, "false");
			});
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.focus();
		await expect(input).toHaveAttribute("data-live-markdown", String(live));
		const menu = page.getByTestId("composer-insert-menu");
		for (const source of ["see $$ here and ", "cost 5$"]) {
			await clearDraft(page, input);
			await page.keyboard.type(source);
			await expect.poll(() => composerText(input)).toBe(source);
			await page.getByTestId("composer-insert").click();
			await expect(menu.getByTestId("composer-insert-formula")).toHaveAttribute(
				"aria-disabled",
				"true",
			);
			await page.keyboard.press("Escape");
			await expect(input).toBeFocused();
			await expect
				.poll(() => composerSelection(input))
				.toEqual({ start: source.length, end: source.length });
			expect(await composerText(input)).toBe(source);
		}
	});

for (const order of ["oldest-first", "newest-first"] as const)
	test(`the Insert menu opens beside its trigger inside the window, labelled when wide and icon-only on a phone, and in the expanded field Escape closes only the menu, ${order}`, async ({
		page,
	}) => {
		if (order === "newest-first")
			await page.addInitScript(() => {
				localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
			});
		await page.setViewportSize({ width: 1100, height: 720 });
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		const insert = page.getByTestId("composer-insert");
		const menu = page.getByTestId("composer-insert-menu");
		const label = insert.getByText("Insert", { exact: true });
		const inWindow = async (target: Locator, width: number, height: number) => {
			const box = await layoutBox(target);
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(width);
			expect(box.y + box.height).toBeLessThanOrEqual(height);
		};
		await input.focus();
		await page.keyboard.type("x");
		await expect(label).toBeVisible();
		await insert.click();
		await expect(menu).toBeVisible();
		await inWindow(menu, 1100, 720);
		expect(await apart(menu, insert)).toBe(true);
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);

		await page.setViewportSize({ width: 360, height: 780 });
		await settledComposer(page, 360);
		await expect(label).toBeHidden();
		await expect(insert).toHaveAccessibleName("Insert");
		expect(Math.round((await layoutBox(insert)).width)).toBe(24);
		expect(await outsideBox(page, ["composer-insert", "composer-format-codeBlock"])).toEqual([]);
		const shell = page.getByTestId("chat-composer-shell");
		expect(await shell.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
		await insert.click();
		await expect(menu).toBeVisible();
		await inWindow(menu, 360, 780);
		expect(await apart(menu, insert)).toBe(true);
		await menu.getByTestId("composer-insert-bulletList").click();
		await expect(input).toBeFocused();
		await expect.poll(() => composerText(input)).toBe("- x");

		await page.getByTestId("composer-expand").click();
		const composer = page.getByTestId("chat-composer");
		await expect(composer).toHaveAttribute("data-maximized", "true");
		await insert.click();
		await expect(menu).toBeVisible();
		await inWindow(menu, 360, 780);
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect(input).toBeFocused();
		await expect(composer).toHaveAttribute("data-maximized", "true");
		expect(await composerText(input)).toBe("- x");
	});

test("an ordinary paste stays literal and folds; Code converts only that paste on request, shows it in full and one undo folds it again", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-paste-bar");
	await input.focus();
	await paste(input, "one plain line");
	await expect(input).toHaveJSProperty("textContent", "one plain line");
	await expect(bar).toHaveCount(0);
	await paste(input, "\nshort\npaste");
	await expect(bar).toBeVisible();
	await page.keyboard.type("!");
	await expect(bar).toHaveCount(0);
	await input.fill("Fix:\n");

	const code = Array.from({ length: 12 }, (_, i) => `  step(${i});`).join("\n");
	await paste(input, code);
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	await expect(bar).toBeVisible();
	await expect(bar.getByRole("button", { name: "Code" })).toBeVisible();
	await expect(bar.getByTestId("composer-paste-markdown")).toHaveCount(0);

	await bar.getByTestId("composer-paste-code").click();
	await expect(bar).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect(input.locator("[data-composer-chip]")).toHaveCount(0);
	await expect(input.locator("[data-composer-code]")).toHaveCount(1);
	const fenced = `Fix:\n\`\`\`\n${code}\n\`\`\``;
	await expect.poll(() => sourceOf(input)).toBe(fenced);

	await input.press("ControlOrMeta+z");
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	await expect(bar).toHaveCount(0);
	expect(await copy(input)).toBe(`Fix:\n${code}`);
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => sourceOf(input)).toBe(fenced);
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(fenced);
});

async function nativeEdit(input: Locator, text: string, at: number, key: string): Promise<string> {
	const style = await input.evaluate((field) => {
		const computed = getComputedStyle(field.firstElementChild ?? field);
		return ["font", "width", "line-height", "white-space", "overflow-wrap", "word-break"].map(
			(name) => [name, computed.getPropertyValue(name)] as const,
		);
	});
	const control = await input.page().context().newPage();
	try {
		await control.setContent("<div contenteditable></div>");
		const box = control.locator("div");
		await box.evaluate(
			(element, { text, at, style }) => {
				for (const [name, value] of style) element.style.setProperty(name, value);
				element.textContent = text;
				const node = element.firstChild;
				if (!(node instanceof Text) || node !== element.lastChild)
					throw new Error("not one text node");
				element.focus();
				element.ownerDocument.getSelection()?.collapse(node, at);
			},
			{ text, at, style },
		);
		await control.keyboard.press(key);
		return await box.evaluate((element) => element.textContent ?? "");
	} finally {
		await control.close();
	}
}

test("a very long revealed log edits exactly across its text runs: arrows, typing, Backspace, word deletion, Shift+Enter and undo", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const log = Array.from(
		{ length: 4_000 },
		(_, i) => `${i} | trace reading ./path-${i}/file.ts`,
	).join("\n");
	await paste(input, log);
	const chip = input.locator('[data-composer-chip="paste"]');
	await expect(chip).toHaveCount(1);
	await input.press("F2");
	await expect(chip).toHaveCount(0);
	const runs = await input.evaluate((field) =>
		Array.from(field.firstElementChild?.childNodes ?? [], (node) =>
			node instanceof Text ? node.length : -1,
		),
	);
	expect(runs.length).toBeGreaterThan(2);
	expect(runs.every((length) => length > 0)).toBe(true);
	const seam = runs[0] ?? 0;
	expect(log[seam - 1]).toBe("\n");
	const deleteWord = `${process.platform === "darwin" ? "Alt" : "Control"}+Backspace`;
	const native = await nativeEdit(input, log, seam, deleteWord);
	const kept = native.length - (log.length - seam);
	expect(kept).toBeLessThan(seam);
	expect(native).toBe(`${log.slice(0, kept)}${log.slice(seam)}`);

	await setComposerSelection(input, seam);
	for (const [key, at] of [
		["ArrowLeft", seam - 1],
		["ArrowRight", seam],
		["ArrowRight", seam + 1],
		["ArrowLeft", seam],
	] as const) {
		await page.keyboard.press(key);
		expect(await composerSelection(input)).toEqual({ start: at, end: at });
	}
	await page.keyboard.type("ab");
	await expect.poll(() => composerText(input)).toBe(`${log.slice(0, seam)}ab${log.slice(seam)}`);
	for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
	const joined = `${log.slice(0, seam - 1)}${log.slice(seam)}`;
	await expect.poll(() => composerText(input)).toBe(joined);
	expect(await composerSelection(input)).toEqual({ start: seam - 1, end: seam - 1 });
	await page.keyboard.press("Shift+Enter");
	await expect.poll(() => composerText(input)).toBe(log);
	await page.keyboard.press(deleteWord);
	await expect.poll(() => composerText(input)).toBe(native);
	for (let i = 0; i < 8 && (await composerText(input)) !== log; i++)
		await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(log);
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(log);
});

test("IME composition at a text run seam of a very long revealed log commits exactly and undoes in one step", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP IME input is Chromium-only");
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const log = Array.from(
		{ length: 4_000 },
		(_, i) => `${i} | trace reading ./path-${i}/file.ts`,
	).join("\n");
	await paste(input, log);
	await input.press("F2");
	await expect(input.locator("[data-composer-chip]")).toHaveCount(0);
	const seam = await input.evaluate(
		(field) => field.firstElementChild?.firstChild?.textContent?.length ?? 0,
	);
	expect(seam).toBeLessThan(log.length);
	await setComposerSelection(input, seam);
	const cdp = await page.context().newCDPSession(page);
	for (const text of ["に", "日本"]) {
		await cdp.send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});
		await expect
			.poll(() => composerText(input))
			.toBe(`${log.slice(0, seam)}${text}${log.slice(seam)}`);
	}
	await cdp.send("Input.insertText", { text: "日本" });
	const composed = `${log.slice(0, seam)}日本${log.slice(seam)}`;
	await expect.poll(() => composerText(input)).toBe(composed);
	await expect.poll(() => composerSelection(input)).toEqual({ start: seam + 2, end: seam + 2 });
	await input.press("ControlOrMeta+z");
	await expect.poll(() => composerText(input)).toBe(log);
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => composerText(input)).toBe(composed);
	await expect.poll(() => composerSelection(input)).toEqual({ start: seam + 2, end: seam + 2 });
	await page.keyboard.type("!");
	const typed = `${log.slice(0, seam)}日本!${log.slice(seam)}`;
	await expect.poll(() => composerText(input)).toBe(typed);
	expect(await copy(input)).toBe(typed);
});

test("a revealed text block over 64,000 positions shows its Markdown as literal source while its inline code still keeps a mention literal; an earlier block keeps its presentation and copy and send stay exact", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.focus();
	const head = "**short** tail\n```ts\nlet a = 1\n```\n";
	const body = "**x** `abc @READ` [d](u) here @READ\n- [ ] **task** one\n\n";
	const log = Array.from(
		{ length: 2_500 },
		(_, i) => `${i} | trace reading ./path-${i}/file.ts`,
	).join("\n");
	const source = `${head}${body}${log}`;
	await paste(input, head);
	await paste(input, `${body}${log}`);
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	await input.press("F2");
	await expect(input.locator("[data-composer-chip]")).toHaveCount(0);
	await expect(input.locator("[data-composer-code]")).toHaveCount(1);
	await expect.poll(() => markdownText(input, "strong")).toBe("**short**");
	await expectMarks(input, "strong", "hidden");
	await expect(input.locator('[data-markdown]:not([data-markdown="strong"])')).toHaveCount(0);
	await expect(
		input.locator('[data-markdown-mark]:not([data-markdown-mark="strong"])'),
	).toHaveCount(0);
	await expect(input.getByRole("checkbox")).toHaveCount(0);

	const items = page.getByTestId("mention-item");
	await caretAtSource(input, (head + body).indexOf("here @READ") + "here @READ".length);
	await expect(items.first()).toContainText("README.md");
	await caretAtSource(input, (head + body).indexOf("abc @READ") + "abc @READ".length);
	await expect(items).toHaveCount(0);
	await expect(input.locator('[data-markdown]:not([data-markdown="strong"])')).toHaveCount(0);
	expect(await copy(input)).toBe(source);
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(source);
});

test("Markdown converts copied HTML and, with Live Markdown off too, tabular text locally; nothing external loads and no markup reaches the field", async ({
	page,
}) => {
	const external: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("evil.test")) external.push(request.url());
	});
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-paste-bar");
	await input.focus();
	await pasteRich(
		input,
		"Release plan\nBold and gone ok",
		[
			"<style>p{background:url(https://evil.test/bg.png)}</style><script>window.__pasted = 1</script>",
			'<h1>Release plan</h1><p><b>Bold</b> and <s>gone</s> <img src="https://evil.test/x.png" onerror="window.__pasted = 2">',
			'<a href="https://ok.dev">ok</a></p><iframe src="https://evil.test/frame"></iframe>',
			'<link rel="stylesheet" href="https://evil.test/x.css">',
		].join(""),
	);
	await expect(input).toHaveJSProperty("textContent", "Release plan\nBold and gone ok");
	await bar.getByTestId("composer-paste-markdown").click();
	await expect(bar).toHaveCount(0);
	const converted = "# Release plan\n\n**Bold** and ~~gone~~ [ok](https://ok.dev)";
	await expect.poll(() => sourceOf(input)).toBe(converted);
	await expect(
		input.locator(
			"img:not(.ProseMirror-separator):not([data-composer-anchor]), script, style, link, iframe, h1, b",
		),
	).toHaveCount(0);
	expect(await page.evaluate(() => Reflect.get(window, "__pasted"))).toBeUndefined();
	expect(external).toEqual([]);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe("Release plan\nBold and gone ok");
	await input.press("ControlOrMeta+z");
	await expect(input).toHaveJSProperty("textContent", "");

	await openSettingsSection(page, "chat");
	await page.getByTestId("composer-live-markdown-toggle").click();
	await closeSettings(page);
	await expect(input).toHaveAttribute("data-live-markdown", "false");
	await input.focus();
	await paste(input, "Name\tNote\na|b\tx");
	await bar.getByTestId("composer-paste-markdown").click();
	const literal = "| Name | Note |\n| - | - |\n| a\\|b | x |";
	await expect.poll(() => sourceOf(input)).toBe(literal);
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeVisible();
	await expect(input.locator("[data-composer-gap]")).toHaveCount(0);
	const end = (await composerText(input)).length;
	await expect.poll(() => composerSelection(input)).toEqual({ start: end, end });
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe("Name\tNote\na|b\tx");
	expect(external).toEqual([]);
});

test("a late paste conversion never changes newer text, even text typed back to the same", async ({
	page,
}) => {
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const held: string[] = [];
	await page.route(/composerPaste\.worker[^/]*\.js(\?.*)?$/, async (route) => {
		held.push(route.request().url());
		await gate;
		await route.continue().catch(() => {});
	});
	const started: string[] = [];
	let closed = 0;
	page.on("worker", (worker) => {
		started.push(worker.url());
		worker.on("close", () => closed++);
	});
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-paste-bar");
	await input.focus();
	await pasteRich(input, "Title", "<h1>Title</h1>");
	await expect.poll(() => held.length).toBe(1);
	await page.keyboard.type("x");
	await page.keyboard.press("Backspace");
	await expect(input).toHaveJSProperty("textContent", "Title");
	release();

	await page.keyboard.press("Shift+Enter");
	await pasteRich(input, "Sub", "<h2>Sub</h2>");
	await expect.poll(() => held.length).toBe(2);
	await expect(bar.getByTestId("composer-paste-markdown")).toBeVisible();
	await expect.poll(() => closed).toBe(1);
	expect(started).toHaveLength(1);
	expect(await sourceOf(input)).toBe("Title\nSub");
	await bar.getByTestId("composer-paste-markdown").click();
	await expect.poll(() => sourceOf(input)).toBe("Title\n\n## Sub");
	await expect(bar).toHaveCount(0);
});

test("the agent preview shows exactly the text that is sent, chips expanded, without sending; closing returns the same field", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const source = await composeRichDraft(page, input);
	const element = await input.elementHandle();
	await setComposerSelection(input, 3);
	const toggle = page.getByTestId("composer-preview-toggle");
	const preview = page.getByTestId("composer-preview");
	await toggle.click();
	await expect(preview).toBeVisible();
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	await expect(input).toBeHidden();
	await expect(preview.locator("[contenteditable]")).toHaveCount(0);
	await expect(page.getByTestId("composer-preview-text")).toHaveJSProperty("textContent", source);
	expect(sent).toEqual([]);

	await toggle.click();
	await expect(preview).toHaveCount(0);
	await expect(input).toBeVisible();
	await expect(input).toBeFocused();
	expect(await input.evaluate((field, initial) => field === initial, element)).toBe(true);
	await expect.poll(async () => (await composerSelection(input))?.start).toBe(3);
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).not.toBe(source);
	await input.press("ControlOrMeta+Shift+z");
	expect(await copy(input)).toBe(source);

	await toggle.click();
	await preview.press("Escape");
	await expect(preview).toHaveCount(0);
	await expect(input).toBeFocused();
	await input.press("ControlOrMeta+Enter");
	await expect.poll(() => sent.at(-1)).toBe(source);
});

const FOOTER = [
	"model-selector",
	"composer-attach",
	"history-open",
	"composer-preview-toggle",
	"composer-toolbar-toggle",
	"composer-expand",
	"chat-send",
];
const STREAMING_FOOTER = [...FOOTER, "chat-abort", "send-menu"];

function missedControls(page: Page, ids: readonly string[]): Promise<string[]> {
	return page.evaluate(
		(testIds) =>
			testIds.filter((id) => {
				const element = document.querySelector(`[data-testid="${id}"]`);
				const box = element?.getBoundingClientRect();
				if (!element || !box?.width || !box.height) return true;
				const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
				return !(hit && element.contains(hit));
			}),
		ids,
	);
}

function outsideBox(page: Page, ids: readonly string[]): Promise<string[]> {
	return page.evaluate((testIds) => {
		const shell = document
			.querySelector('[data-testid="chat-composer-shell"]')
			?.getBoundingClientRect();
		if (!shell) return [...testIds];
		return testIds.filter((id) => {
			const box = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
			return (
				!box ||
				box.left < shell.left ||
				box.right > shell.right ||
				box.top < shell.top ||
				box.bottom > shell.bottom
			);
		});
	}, ids);
}

async function apart(a: Locator, b: Locator): Promise<boolean> {
	const [one, two] = await Promise.all([a.boundingBox(), b.boundingBox()]);
	if (!one || !two) return false;
	return (
		one.x + one.width <= two.x ||
		two.x + two.width <= one.x ||
		one.y + one.height <= two.y ||
		two.y + two.height <= one.y
	);
}

async function tabTo(page: Page, target: Locator): Promise<void> {
	for (let step = 0; step < 12; step++) {
		if (await target.evaluate((element) => element === document.activeElement)) return;
		await page.keyboard.press("Tab");
	}
	await expect(target).toBeFocused();
}

async function clearDraft(page: Page, input: Locator): Promise<void> {
	await input.focus();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.press("Delete");
	await expect(input).toHaveJSProperty("textContent", "");
}

async function openStreamingChat(page: Page, title: string) {
	await keepComposerFull(page);
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [{ role: "user", text: "Start the build", timestamp: Date.now() - 2_000 }],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	const stream = async () => {
		for (const frame of toolCallReplay(
			seeded.id,
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
			Date.now(),
		))
			wire().send(frame);
		await expect(page.getByTestId("chat-abort")).toBeVisible();
	};
	return { path: seeded.path, stream };
}

const LONG_LOG = Array.from({ length: 200 }, (_, i) => `log ${i}`).join("\n");

test("Markdown sets a table pasted mid-sentence apart as its own block, keeps the text around it exactly, and one undo restores the paste", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-paste-bar");
	await input.focus();
	await paste(input, "Please compare:  in appendix.");
	await setComposerSelection(input, 16);
	await paste(input, "Name\tCost\nGreen\t15\nPink\t20");
	await bar.getByTestId("composer-paste-markdown").click();
	const table = "| Name | Cost |\n| - | - |\n| Green | 15 |\n| Pink | 20 |";
	const converted = `Please compare: \n\n${table}\n\n in appendix.`;
	const cells = ["Name", "Cost", "Green", "15", "Pink", "20"];
	await expect.poll(() => sourceOf(input)).toBe(converted);
	await expectLiveGrid(input, cells);
	await expect(input).toBeFocused();
	await page.keyboard.type("Next");
	await expectLiveGrid(input, cells);
	expect(await copy(input)).toBe(`Please compare: \n\n${table}\n\nNext in appendix.`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(converted);
	await expectLiveGrid(input, cells);
	await input.press("ControlOrMeta+z");
	await expect
		.poll(() => sourceOf(input))
		.toBe("Please compare: Name\tCost\nGreen\t15\nPink\t20 in appendix.");
	await expect(input.locator("[data-composer-table]")).toHaveCount(0);

	await clearDraft(page, input);
	await paste(input, "Example: `a b` text. ");
	await setComposerSelection(input, 11);
	await pasteRich(input, "hello", "<strong>hello</strong>");
	await expect.poll(() => sourceOf(input)).toBe("Example: `ahello b` text. ");
	await expect(bar).toHaveCount(0);
	await setComposerSelection(input, "Example: `ahello b` text. ".length);
	await pasteRich(input, "more", "<strong>more</strong>");
	await bar.getByTestId("composer-paste-markdown").click();
	await expect.poll(() => sourceOf(input)).toBe("Example: `ahello b` text. **more**");
});

test("a converted table lands as a live grid with typing outside it: the gap below a final one, after text, past an indent, an HTML table, and before the next line", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const bar = page.getByTestId("composer-paste-bar");
	const gap = input.locator("[data-composer-gap]");
	const table = "| Name | Cost |\n| - | - |\n| Green | 15 |\n| Pink | 20 |";
	const cells = ["Name", "Cost", "Green", "15", "Pink", "20"];
	await input.focus();
	await paste(input, "Name\tCost\nGreen\t15\nPink\t20");
	await bar.getByTestId("composer-paste-markdown").click();
	await expect(input).toBeFocused();
	await expectLiveGrid(input, cells);
	await expect(gap).toBeVisible();
	await page.keyboard.type("Next");
	await expectLiveGrid(input, cells);
	expect(await copy(input)).toBe(`${table}\n\nNext`);
	await input.press("ControlOrMeta+z");
	await expect.poll(() => sourceOf(input)).toBe(table);
	await expect(gap).toBeVisible();
	await expectLiveGrid(input, cells);
	await input.press("ControlOrMeta+Shift+z");
	await expect.poll(() => sourceOf(input)).toBe(`${table}\n\nNext`);
	await clearDraft(page, input);

	await page.keyboard.type("Compare: ");
	await pasteRich(
		input,
		"Name Cost\nGreen 15",
		"<table><tr><th>Name</th><th>Cost</th></tr><tr><td>Green</td><td><b>15</b></td></tr></table>",
	);
	await bar.getByTestId("composer-paste-markdown").click();
	const html = "| Name | Cost |\n| - | - |\n| Green | **15** |";
	await expect.poll(() => sourceOf(input)).toBe(`Compare: \n\n${html}`);
	await expect(gap).toBeVisible();
	await expect(input.locator('[data-composer-row="delimiter"]')).toBeHidden();
	await page.keyboard.type("Next");
	expect(await copy(input)).toBe(`Compare: \n\n${html}\n\nNext`);
	await clearDraft(page, input);

	await page.keyboard.type("    ");
	await paste(input, "Name\tCost\nGreen\t15\nPink\t20");
	await bar.getByTestId("composer-paste-markdown").click();
	await expectLiveGrid(input, cells);
	await expect(gap).toBeVisible();
	await page.keyboard.type("Next");
	expect(await copy(input)).toBe(`    \n${table}\n\nNext`);
	await clearDraft(page, input);

	await paste(input, "Data:\nNext item");
	await setComposerSelection(input, "Data:".length);
	await paste(input, "Name\tCost\nGreen\t15\nPink\t20");
	await bar.getByTestId("composer-paste-markdown").click();
	await expect.poll(() => sourceOf(input)).toBe(`Data:\n\n${table}\n\n\nNext item`);
	await expectLiveGrid(input, cells);
	await expect(gap).toHaveCount(0);
	await page.keyboard.type("Next");
	await expectLiveGrid(input, cells);
	expect(await copy(input)).toBe(`Data:\n\n${table}\n\nNext\nNext item`);
});

for (const order of ["oldest-first", "newest-first"] as const)
	test(`the paste actions sit on the box's outer edge, cover no control or text at any width and answer the keyboard, ${order}`, async ({
		page,
	}) => {
		if (order === "newest-first")
			await page.addInitScript(() => {
				localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
			});
		await page.setViewportSize({ width: 1100, height: 820 });
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		const shell = page.getByTestId("chat-composer-shell");
		const bar = page.getByTestId("composer-paste-bar");
		await input.focus();
		await paste(input, LONG_LOG);
		await expect(bar.getByTestId("composer-paste-code")).toBeVisible();
		expect(
			await missedControls(page, [
				...FOOTER,
				"chat-input",
				"composer-paste-code",
				"composer-paste-dismiss",
			]),
		).toEqual([]);
		expect(await apart(bar, shell)).toBe(true);
		await tabTo(page, bar.getByTestId("composer-paste-code"));
		await page.keyboard.press("End");
		await expect(bar.getByTestId("composer-paste-dismiss")).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(bar).toHaveCount(0);
		await expect(input).toBeFocused();

		await clearDraft(page, input);
		await page.setViewportSize({ width: 390, height: 844 });
		await pasteRich(
			input,
			"Plan\nfirst\nsecond",
			"<h2>Plan</h2><ul><li>first</li><li>second</li></ul>",
		);
		await expect(bar.getByTestId("composer-paste-markdown")).toBeVisible();
		expect(
			await missedControls(page, [
				...FOOTER,
				"chat-input",
				"composer-paste-code",
				"composer-paste-markdown",
				"composer-paste-dismiss",
			]),
		).toEqual([]);
		expect(await apart(bar, shell)).toBe(true);
		await tabTo(page, bar.getByTestId("composer-paste-code"));
		await page.keyboard.press("ArrowRight");
		await expect(bar.getByTestId("composer-paste-markdown")).toBeFocused();
		await page.keyboard.press("Enter");
		await expect.poll(() => sourceOf(input)).toBe("## Plan\n\n- first\n- second");
		await expect(input).toBeFocused();
		await expect(bar).toHaveCount(0);
	});

test("an accepted send returns the expanded field to its normal height so the reply shows; a rejected one stays expanded with its draft", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const composer = page.getByTestId("chat-composer");
	await input.focus();
	const rejected = `/name ${"x".repeat(81)}`;
	await input.fill(rejected);
	await page.getByTestId("composer-expand").click();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await expect(input).toBeFocused();
	await input.press("Enter");
	await expect(page.getByTestId("composer-command-error")).toBeVisible();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	expect(await copy(input)).toBe(rejected);
	await input.fill("Explain the build");
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe("Explain the build");
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expect(page.getByRole("dialog", { name: "Message composer" })).toHaveCount(0);
	await expect(page.getByTestId("composer-expand")).toHaveAccessibleName("Expand field");
});

type MessageOrder = "oldest-first" | "newest-first";
const MESSAGE_ORDERS = ["oldest-first", "newest-first"] as const;

async function useMessageOrder(page: Page, order: MessageOrder): Promise<void> {
	if (order === "newest-first")
		await page.addInitScript(() => {
			localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
		});
}

function windowCoverage(page: Page): Promise<{ box: number[]; missed: string[] }> {
	return page.evaluate(() => {
		const layer = document.querySelector('[data-testid="chat-composer"]');
		const rect = layer?.getBoundingClientRect();
		const missed: string[] = [];
		const points: [number, number][] = [];
		for (const across of [0, 0.25, 0.5, 0.75, 1])
			for (const down of [0, 0.25, 0.5, 0.75, 1])
				points.push([
					Math.min(innerWidth - 1, Math.round(innerWidth * across)),
					Math.min(innerHeight - 1, Math.round(innerHeight * down)),
				]);
		for (const handle of document.querySelectorAll('[role="separator"], [role="tab"]')) {
			const box = handle.getBoundingClientRect();
			if (box.width && box.height && !layer?.contains(handle))
				points.push([Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)]);
		}
		for (const [x, y] of points) {
			const hit = document.elementFromPoint(x, y);
			if (hit && (layer?.contains(hit) || hit.closest("[data-radix-popper-content-wrapper]")))
				continue;
			missed.push(`${x},${y}:${hit?.closest("[data-testid]")?.getAttribute("data-testid")}`);
		}
		return {
			box: rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round) : [],
			missed,
		};
	});
}

function textRoom(input: Locator) {
	return input.evaluate((field) => {
		const area = field.parentElement?.getBoundingClientRect();
		const bar = document
			.querySelector('[data-testid="composer-format-bar"]')
			?.getBoundingClientRect();
		const send = document.querySelector('[data-testid="chat-send"]')?.getBoundingClientRect();
		if (!area || !bar || !send) throw new Error("no expanded editor geometry");
		return {
			height: Math.round(area.height),
			width: Math.round(area.width),
			belowToolbar: Math.round(area.top - bar.bottom),
			aboveFooter: Math.round(send.top - area.bottom),
			share: area.height / innerHeight,
			fieldFills: Math.abs(field.clientHeight - area.height) <= 1,
			scrolls: field.scrollHeight > field.clientHeight,
		};
	});
}

const LINES = (count: number) =>
	Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n");

for (const order of MESSAGE_ORDERS)
	test(`in ${order} order Expand lays the same editor over the whole window, side panels, terminal and top bar included, empty or holding a draft, at desktop and phone widths, with nearly all of the window for text`, async ({
		page,
	}) => {
		await useMessageOrder(page, order);
		await page.setViewportSize({ width: 1280, height: 800 });
		await openWorkspaceChat(page);
		for (const id of ["left-stack", "right-panel", "bottom-panel", "terminal-instance"])
			await expect(page.getByTestId(id).first()).toBeVisible();
		const composer = page.getByTestId("chat-composer");
		const input = page.getByTestId("chat-input");
		const expand = page.getByTestId("composer-expand");
		const initial = await input.elementHandle();
		await input.focus();
		await expect(composer).toHaveAttribute("data-collapsed", "true");
		await expect(expand).toHaveAccessibleName("Expand field");
		const island = await layoutBox(page.getByTestId("chat-composer-shell"));

		await expand.click();
		await expect(composer).toHaveAttribute("data-maximized", "true");
		const dialog = page.getByRole("dialog", { name: "Message composer" });
		await expect(dialog).toHaveAttribute("aria-modal", "true");
		await expect(dialog.getByTestId("chat-composer")).toHaveCount(1);
		await expect(composer).not.toHaveAttribute("role");
		await expect(expand).toHaveAccessibleName("Collapse field");
		await expect(expand).toHaveAttribute("aria-keyshortcuts", "Escape");
		await expect(expand).toContainText("Esc");
		await expect(input).toBeFocused();
		expect(await input.evaluate((field, first) => field === first, initial)).toBe(true);
		await page.mouse.move(640, 400);
		expect(await windowCoverage(page)).toEqual({ box: [0, 0, 1280, 800], missed: [] });
		const empty = await textRoom(input);
		expect(empty.belowToolbar).toBeLessThanOrEqual(8);
		expect(empty.aboveFooter).toBeLessThanOrEqual(12);
		expect(empty.share).toBeGreaterThan(0.85);

		await page.keyboard.press("Escape");
		await expect(composer).toHaveAttribute("data-maximized", "false");
		await expect(composer).toHaveAttribute("data-collapsed", "true");
		await expect(dialog).toHaveCount(0);
		await expect(page.locator("[aria-modal]")).toHaveCount(0);
		expect(await layoutBox(page.getByTestId("chat-composer-shell"))).toEqual(island);
		expect(await input.evaluate((field, first) => field === first, initial)).toBe(true);

		await input.click();
		await input.fill(LINES(120));
		await expand.click();
		await expect(composer).toHaveAttribute("data-maximized", "true");
		await page.mouse.move(640, 400);
		expect(await windowCoverage(page)).toEqual({ box: [0, 0, 1280, 800], missed: [] });
		const full = await textRoom(input);
		expect(full).toMatchObject({ height: empty.height, fieldFills: true, scrolls: true });
		expect(await copy(input)).toBe(LINES(120));

		await page.setViewportSize({ width: 390, height: 780 });
		await settledComposer(page, 390);
		await page.mouse.move(195, 400);
		expect(await windowCoverage(page)).toEqual({ box: [0, 0, 390, 780], missed: [] });
		const phone = await textRoom(input);
		expect(phone).toMatchObject({ fieldFills: true, scrolls: true });
		expect(phone.share).toBeGreaterThan(0.75);
		expect(phone.width).toBeGreaterThan(330);
		await expect(expand).toHaveAccessibleName("Collapse field");
		expect(
			await outsideBox(page, ["composer-expand", "composer-toolbar-toggle", "chat-send"]),
		).toEqual([]);

		await expand.click();
		await expect(composer).toHaveAttribute("data-maximized", "false");
		await expect(expand).toHaveAccessibleName("Expand field");
		await expect(input).toBeFocused();
		expect(await input.evaluate((field, first) => field === first, initial)).toBe(true);
		expect(await copy(input)).toBe(LINES(120));
	});

function fieldState(input: Locator) {
	return input.evaluate((field) => ({
		height: Math.round(field.getBoundingClientRect().height),
		scroll: field.scrollTop,
	}));
}

for (const order of MESSAGE_ORDERS)
	test(`in ${order} order Collapse and Escape give the box back as it was under each growth limit — its size, scroll and backward selection when nothing changed — and keep the latest edit with its one undo step`, async ({
		page,
	}) => {
		await keepComposerFull(page);
		await useMessageOrder(page, order);
		await openWorkspaceChat(page);
		const composer = page.getByTestId("chat-composer");
		const shell = page.getByTestId("chat-composer-shell");
		const input = page.getByTestId("chat-input");
		const expand = page.getByTestId("composer-expand");
		const draft = LINES(40);
		try {
			for (const limit of ["compact", "roomy", "half-chat"] as const) {
				await openSettingsSection(page, "chat");
				await page.getByTestId(`composer-growth-${limit}`).click();
				await expect(page.getByTestId(`composer-growth-${limit}`)).toHaveAttribute(
					"data-active",
					"true",
				);
				await closeSettings(page);
				await clearDraft(page, input);
				await input.fill(LINES(39));
				await paste(input, "\nline 40");
				expect(await copy(input)).toBe(draft);
				await setComposerSelection(input, 11, 7);
				const lines = limit === "compact" ? 6 : limit === "roomy" ? 10 : null;
				if (lines !== null)
					await expect
						.poll(() =>
							input.evaluate((field) => {
								const style = getComputedStyle(field);
								const padding =
									Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
								return Math.round(
									(field.clientHeight - padding) / Number.parseFloat(style.lineHeight),
								);
							}),
						)
						.toBe(lines);
				await input.evaluate((field) => {
					field.scrollTop = 37;
				});
				const before = { shell: await layoutBox(shell), field: await fieldState(input) };
				expect(before.field.scroll).toBe(37);

				for (const close of ["Collapse", "Escape"]) {
					await expand.click();
					await expect(composer).toHaveAttribute("data-maximized", "true");
					expect((await fieldState(input)).height).toBeGreaterThan(before.field.height);
					await input.evaluate((field) => {
						field.scrollTop = field.scrollHeight;
					});
					if (close === "Escape") await page.keyboard.press("Escape");
					else await expand.click();
					await expect(composer).toHaveAttribute("data-maximized", "false");
					await expect(input).toBeFocused();
					await expect.poll(() => composerSelection(input)).toEqual({ start: 7, end: 11 });
					expect(await selectionBackward(input)).toBe(true);
					expect(await fieldState(input)).toEqual(before.field);
					expect(await layoutBox(shell)).toEqual(before.shell);
				}

				await expand.click();
				await expect(composer).toHaveAttribute("data-maximized", "true");
				await expect.poll(() => composerSelection(input)).toEqual({ start: 7, end: 11 });
				await page.keyboard.type("X");
				await page.keyboard.press("Escape");
				await expect(composer).toHaveAttribute("data-maximized", "false");
				await expect(input).toBeFocused();
				await expect.poll(() => composerSelection(input)).toEqual({ start: 8, end: 8 });
				expect((await fieldState(input)).height).toBe(before.field.height);
				const edited = draft.replace("line 2", "X 2");
				expect(await copy(input)).toBe(edited);
				await input.press("ControlOrMeta+z");
				expect(await copy(input)).toBe(draft);
				await input.press("ControlOrMeta+Shift+z");
				expect(await copy(input)).toBe(edited);
			}
		} finally {
			await openSettingsSection(page, "chat");
			await page.getByTestId("composer-growth-half-chat").click();
			await closeSettings(page);
		}
	});

function selectionBackward(input: Locator): Promise<boolean> {
	return input.evaluate(() => {
		const selection = getSelection();
		const { anchorNode, focusNode } = selection ?? {};
		if (!selection || !anchorNode || !focusNode) return false;
		if (anchorNode === focusNode) return selection.focusOffset < selection.anchorOffset;
		return !!(anchorNode.compareDocumentPosition(focusNode) & Node.DOCUMENT_POSITION_PRECEDING);
	});
}

async function inFieldView(input: Locator, text: string): Promise<boolean> {
	const box = await textBox(input, text);
	const field = await layoutBox(input);
	return box.top >= field.y && box.bottom <= field.y + field.height;
}

for (const order of MESSAGE_ORDERS)
	test(`in ${order} order a selection or caret placed in the expanded editor without an edit stays after Collapse or Escape, scrolled into view, and typing lands there`, async ({
		page,
	}) => {
		await keepComposerFull(page);
		await useMessageOrder(page, order);
		await openWorkspaceChat(page);
		const composer = page.getByTestId("chat-composer");
		const input = page.getByTestId("chat-input");
		const expand = page.getByTestId("composer-expand");
		const draft = LINES(40);
		await input.fill(LINES(39));
		await paste(input, "\nline 40");
		expect(await copy(input)).toBe(draft);
		await setComposerSelection(input, 11, 7);
		await input.evaluate((field) => {
			field.scrollTop = 37;
		});
		expect(await inFieldView(input, "line 38")).toBe(false);

		const late = draft.indexOf("line 38") + "line ".length;
		await expand.click();
		await expect(composer).toHaveAttribute("data-maximized", "true");
		await setComposerSelection(input, late + 2, late);
		await expand.click();
		await expect(composer).toHaveAttribute("data-maximized", "false");
		await expect(input).toBeFocused();
		await expect.poll(() => composerSelection(input)).toEqual({ start: late, end: late + 2 });
		expect(await selectionBackward(input)).toBe(true);
		await expect.poll(() => inFieldView(input, "line 38")).toBe(true);
		await page.keyboard.type("XL");
		expect(await copy(input)).toBe(draft.replace("line 38", "line XL"));
		await input.press("ControlOrMeta+z");
		expect(await copy(input)).toBe(draft);

		await input.evaluate((field) => {
			field.scrollTop = field.scrollHeight;
		});
		expect(await inFieldView(input, "line 1")).toBe(false);
		await expand.click();
		await expect(composer).toHaveAttribute("data-maximized", "true");
		await setComposerSelection(input, 2);
		await page.keyboard.press("Escape");
		await expect(composer).toHaveAttribute("data-maximized", "false");
		await expect(input).toBeFocused();
		await expect.poll(() => composerSelection(input)).toEqual({ start: 2, end: 2 });
		await expect.poll(() => inFieldView(input, "line 1")).toBe(true);
		await page.keyboard.type("Y");
		expect(await copy(input)).toBe(draft.replace("line 1", "liYne 1"));
		await input.press("ControlOrMeta+z");
		expect(await copy(input)).toBe(draft);
	});

async function dispatchEscape(input: Locator, composing: boolean): Promise<boolean> {
	return input.evaluate((field, ime) => {
		const event = new KeyboardEvent("keydown", {
			bubbles: true,
			cancelable: true,
			code: "Escape",
			key: "Escape",
			isComposing: ime,
		});
		Object.defineProperty(event, "keyCode", { value: ime ? 229 : 27 });
		field.dispatchEvent(event);
		return event.defaultPrevented;
	}, composing);
}

const focusedInLayer = (page: Page) =>
	page.evaluate(() => {
		const active = document.activeElement;
		return {
			inside: active?.closest('[data-testid="chat-composer"]') !== null,
			name:
				active?.getAttribute("data-testid") ??
				active?.getAttribute("aria-label") ??
				active?.tagName ??
				"",
		};
	});

test("the expanded editor holds the keyboard and pointer like a dialog: Tab cycles inside it, shell chords, clicks and the wheel never reach the covered workbench while its own keys still act, and Escape closes the innermost layer first but never inside an IME composition", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const expand = page.getByTestId("composer-expand");
	const other = defaultWorkspaceRow(page);
	const otherBox = await layoutBox(other);
	await expect(other).not.toHaveAttribute("data-active", "true");
	await input.click();
	await page.keyboard.type("Plan the release");
	const draft = "Plan the release";
	await expand.click();
	await expect(composer).toHaveAttribute("data-maximized", "true");

	for (const backward of [false, true]) {
		await input.focus();
		const seen: { inside: boolean; name: string }[] = [];
		for (let step = 0; step < 24; step++) {
			await page.keyboard.press(backward ? "Shift+Tab" : "Tab");
			seen.push(await focusedInLayer(page));
		}
		expect(seen.filter((stop) => !stop.inside)).toEqual([]);
		expect(seen.filter((stop) => stop.name === "chat-input").length).toBeGreaterThanOrEqual(2);
	}

	await input.focus();
	const chat = page.getByTestId("chat-scroll");
	const transcriptTop = await chat.evaluate(
		(root) => root.querySelector("[data-virtuoso-scroller]")?.scrollTop ?? 0,
	);
	for (const chord of ["B", "Shift+J", "J", "K", "ArrowUp"])
		await pressPlatformShortcut(page, chord);
	await page.keyboard.press("F6");
	await page.keyboard.press("PageDown");
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	for (const id of ["left-stack", "right-panel", "bottom-panel"])
		await expect(page.getByTestId(id).first()).toBeAttached();
	await expect(page.getByTestId("search-palette")).toHaveCount(0);
	expect(await copy(input)).toBe(draft);
	await setComposerSelection(input, 9, 16);
	await pressPlatformShortcut(page, "Shift+B");
	expect(await copy(input)).toBe("Plan the **release**");
	await input.press("ControlOrMeta+z");
	expect(await copy(input)).toBe(draft);

	await page.mouse.click(otherBox.x + otherBox.width / 2, otherBox.y + otherBox.height / 2);
	await page.mouse.move(640, 400);
	await page.mouse.wheel(0, 400);
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	expect(
		await chat.evaluate((root) => root.querySelector("[data-virtuoso-scroller]")?.scrollTop ?? 0),
	).toBe(transcriptTop);

	const insert = page.getByTestId("composer-insert");
	await insert.click();
	await expect(page.getByTestId("composer-insert-menu")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("composer-insert-menu")).toHaveCount(0);
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await expect(input).toBeFocused();

	await page.getByTestId("model-selector").click();
	const picker = page.locator("[data-radix-popper-content-wrapper]").last();
	await expect(picker).toBeVisible();
	expect(await missedControls(page, ["model-selector"])).toEqual([]);
	await page.keyboard.press("Escape");
	await expect(picker).toHaveCount(0);
	await expect(composer).toHaveAttribute("data-maximized", "true");

	await page.getByTestId("history-open").click();
	const history = page.getByTestId("history-overlay");
	await expect(history).toBeVisible();
	expect(await missedControls(page, ["history-query"])).toEqual([]);
	const historyBox = await layoutBox(history);
	const sendBox = await layoutBox(page.getByTestId("chat-send"));
	expect(historyBox.y).toBeGreaterThanOrEqual(0);
	expect(historyBox.y + historyBox.height).toBeLessThanOrEqual(sendBox.y);
	await expect(page.getByTestId("history-query")).toBeFocused();
	await page.keyboard.press("Tab");
	expect((await focusedInLayer(page)).inside).toBe(true);
	await page.keyboard.press("Escape");
	await expect(history).toHaveCount(0);
	await expect(composer).toHaveAttribute("data-maximized", "true");

	await clearDraft(page, input);
	await page.keyboard.type("/rena");
	await expect(page.getByTestId("slash-menu")).toBeVisible();
	await expect(
		page.locator('[data-testid="slash-command"][data-source="prompt"]').first(),
	).toContainText("/rename");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("slash-menu")).toHaveCount(0);
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await clearDraft(page, input);
	await page.keyboard.type(draft);

	await page.getByTestId("composer-preview-toggle").click();
	await expect(page.getByTestId("composer-preview")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("composer-preview")).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-maximized", "true");

	expect(await dispatchEscape(input, true)).toBe(false);
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await expect(input).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expect(input).toBeFocused();
	await expect(other).not.toHaveAttribute("data-active", "true");
});

for (const order of MESSAGE_ORDERS)
	test(`in ${order} order a reading position in the conversation under the expanded editor is where it was after Collapse`, async ({
		page,
	}) => {
		await keepComposerFull(page);
		await useMessageOrder(page, order);
		await openFixtureProject(page);
		const name = `${order} reading under the editor`;
		seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name,
			messages: Array.from({ length: 30 }, (_, index) => [
				{
					role: "user" as const,
					text: `question ${index + 1}`,
					timestamp: Date.now() - 200_000 + index * 2_000,
				},
				{
					role: "assistant" as const,
					text: `answer ${index + 1}: ${"words to read ".repeat(12)}`,
					timestamp: Date.now() - 199_000 + index * 2_000,
				},
			]).flat(),
		});
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, name);
		const chat = page.getByTestId("chat-scroll");
		const scroller = chat.locator("[data-virtuoso-scroller]");
		await expect(chat).toHaveAttribute("data-follow-state", "following");
		const chatBox = await layoutBox(chat);
		await page.mouse.move(chatBox.x + chatBox.width / 2, chatBox.y + chatBox.height / 2);
		await page.mouse.wheel(0, order === "newest-first" ? 700 : -700);
		await expect(chat).not.toHaveAttribute("data-follow-state", "following");
		const reading = () =>
			scroller.evaluate((element) => {
				const top = element.getBoundingClientRect().top;
				const row = [...element.querySelectorAll<HTMLElement>("[data-chat-row-id]")].find(
					(candidate) => candidate.getBoundingClientRect().bottom > top + 1,
				);
				return {
					row: row?.dataset.chatRowId,
					offset: Math.round((row?.getBoundingClientRect().top ?? 0) - top),
				};
			});
		let settled = await reading();
		await expect
			.poll(async () => {
				const now = await reading();
				const same = now.row === settled.row && now.offset === settled.offset;
				settled = now;
				return same;
			})
			.toBe(true);
		const before = settled;
		const input = page.getByTestId("chat-input");
		await input.click();
		await page.getByTestId("composer-expand").click();
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-maximized", "true");
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-maximized", "false");
		await expect.poll(reading).toEqual(before);
	});

const OUTSIDE_THE_LAYER = [
	'[data-testid="open-settings"]',
	'[data-testid="tool-rail-projects"]',
	'[data-testid="center-tab-strip"] [role="tab"]',
	".xterm-helper-textarea",
];

test("the expanded editor is a modal dialog: nothing under it takes focus, even from code, while its file chooser, a toast over it and the keyboard right after an inner menu closes keep working", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const draft = "Plan the release";
	await input.click();
	await page.keyboard.type(draft);
	await page.getByTestId("composer-expand").click();
	const dialog = page.getByRole("dialog", { name: "Message composer" });
	await expect(dialog).toHaveAttribute("aria-modal", "true");
	await expect(input).toBeFocused();

	const focusFromCode = () =>
		page.evaluate(
			(selectors) =>
				selectors.map((selector) => {
					const target = document.querySelector<HTMLElement>(selector);
					target?.focus();
					const active = document.activeElement;
					return [
						selector,
						target !== null,
						active?.getAttribute("data-testid") ?? active?.tagName ?? null,
					];
				}),
			OUTSIDE_THE_LAYER,
		);
	expect(await focusFromCode()).toEqual(
		OUTSIDE_THE_LAYER.map((selector) => [selector, true, "chat-input"]),
	);

	const chooser = page.waitForEvent("filechooser");
	await dialog.getByTestId("composer-attach").click();
	expect((await chooser).isMultiple()).toBe(true);

	await input.evaluate((field) => {
		const data = new DataTransfer();
		data.setData("text/uri-list", "");
		field.dispatchEvent(
			new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
		);
	});
	const toast = page
		.getByTestId("toast")
		.filter({ hasText: "The dropped files didn't come through" });
	await expect(toast).toBeVisible();
	const dismiss = toast.getByRole("button", { name: "Dismiss" });
	expect(
		await dismiss.evaluate((button) => {
			const box = button.getBoundingClientRect();
			const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
			return hit !== null && button.contains(hit);
		}),
	).toBe(true);
	await dismiss.click();
	await expect(toast).toHaveCount(0);
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await page.keyboard.press("Tab");
	expect((await focusedInLayer(page)).inside).toBe(true);

	await input.focus();
	await page.getByTestId("composer-insert").click();
	await expect(page.getByTestId("composer-insert-menu")).toBeVisible();
	await page.keyboard.press("Escape");
	await page.keyboard.press("Tab");
	await expect(page.getByTestId("composer-insert-menu")).toHaveCount(0);
	expect((await focusedInLayer(page)).inside).toBe(true);

	await input.focus();
	const trigger = page.getByTestId("model-selector");
	await trigger.click();
	const picker = page.locator("[data-radix-popper-content-wrapper]").last();
	await expect(picker).toBeVisible();
	const handedBack = await trigger.evaluateHandle((button) => {
		const state = { focused: false };
		button.addEventListener("focus", () => {
			state.focused = true;
		});
		return state;
	});
	await page.keyboard.press("Escape");
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expect(dialog).toHaveCount(0);
	await expect(picker).toHaveCount(0);
	await expect.poll(() => handedBack.evaluate((state) => state.focused)).toBe(true);
	expect(await composer.evaluate((root) => root.contains(document.activeElement))).toBe(true);
	expect(await copy(input)).toBe(draft);
	const settings = page.getByTestId("open-settings");
	await settings.evaluate((button) => button.focus());
	await expect(settings).toBeFocused();
});

const PICKER_STOPS = ["thinking-slider", "model-set-default", "model-refresh"];

test("a popover the expanded editor opens over itself keeps its own Tab and Shift+Tab: the model picker's effort slider, default and refresh stay reachable as in the box", async ({
	page,
	browserName,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const picker = page.locator("[data-radix-popper-content-wrapper]");
	await input.click();
	await page.keyboard.type("Plan the release");
	const pickerTabs = async () => {
		await page.getByTestId("model-selector").click();
		await expect(picker).toHaveCount(1);
		const pressed: string[] = [];
		if (browserName === "chromium")
			for (const key of [...Array(5).fill("Tab"), ...Array(5).fill("Shift+Tab")]) {
				await page.keyboard.press(key);
				pressed.push(
					await page.evaluate(() => {
						const active = document.activeElement;
						const inPicker = active?.closest("[data-radix-popper-content-wrapper]") !== null;
						return `${inPicker ? "picker" : "outside"}:${active?.getAttribute("data-testid") ?? active?.tagName}`;
					}),
				);
			}
		await expect(picker).toHaveCount(1);
		const dispatched: string[] = [];
		for (const id of PICKER_STOPS)
			for (const shiftKey of [false, true])
				dispatched.push(
					await page.getByTestId(id).evaluate((stop, backward) => {
						stop.focus();
						const tab = new KeyboardEvent("keydown", {
							key: "Tab",
							code: "Tab",
							shiftKey: backward,
							bubbles: true,
							cancelable: true,
						});
						stop.dispatchEvent(tab);
						const active = document.activeElement;
						const inPicker = active?.closest("[data-radix-popper-content-wrapper]") !== null;
						return `${backward ? "Shift+Tab" : "Tab"} ${stop.dataset.testid} → ${tab.defaultPrevented ? "prevented" : "native"} ${inPicker ? "picker" : "outside"}:${active?.getAttribute("data-testid") ?? active?.tagName}`;
					}, shiftKey),
				);
		await expect(picker).toHaveCount(1);
		await page.keyboard.press("Escape");
		await expect(picker).toHaveCount(0);
		return { pressed, dispatched };
	};

	const inBox = await pickerTabs();
	expect(inBox.dispatched).toEqual([
		"Tab thinking-slider → native picker:thinking-slider",
		"Shift+Tab thinking-slider → native picker:thinking-slider",
		"Tab model-set-default → native picker:model-set-default",
		"Shift+Tab model-set-default → native picker:model-set-default",
		"Tab model-refresh → prevented picker:INPUT",
		"Shift+Tab model-refresh → native picker:model-refresh",
	]);
	if (browserName === "chromium") {
		expect(inBox.pressed.filter((stop) => !stop.startsWith("picker:"))).toEqual([]);
		for (const half of [inBox.pressed.slice(0, 5), inBox.pressed.slice(5)])
			expect(half).toEqual(
				expect.arrayContaining(["picker:thinking-slider", "picker:model-refresh"]),
			);
	}

	await input.focus();
	await page.getByTestId("composer-expand").click();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	expect(await pickerTabs()).toEqual(inBox);
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await input.focus();
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-maximized", "false");
	expect(await copy(input)).toBe("Plan the release");
});

async function ignoredByAccessibility(page: Page, testId: string): Promise<boolean> {
	const session = await page.context().newCDPSession(page);
	const { root } = await session.send("DOM.getDocument", { depth: 0 });
	const { nodeId } = await session.send("DOM.querySelector", {
		nodeId: root.nodeId,
		selector: `[data-testid="${testId}"]`,
	});
	const { nodes } = await session.send("Accessibility.getPartialAXTree", {
		nodeId,
		fetchRelatives: false,
	});
	await session.detach();
	return nodes[0]?.ignored === true;
}

test("in the desktop app's own title bar the expanded editor keeps the window's chrome row as a drag strip clear of every control and of the HTML caption buttons, which stay over it and take clicks while the covered top bar takes none", async ({
	page,
	browserName,
}) => {
	test.skip(
		browserName === "webkit",
		"app-region and the HTML caption buttons are Chromium (WebView2) only",
	);
	await page.addInitScript(() => {
		const actions: string[] = [];
		const listeners = new Set<(state: NativeWindowState) => void>();
		let state: NativeWindowState = { maximized: false, fullScreen: false };
		const bridge: NativeWindowControlsBridge = {
			getState: async () => state,
			minimize: async () => {
				actions.push("minimize");
			},
			toggleMaximize: async () => {
				actions.push("toggleMaximize");
				state = { ...state, maximized: !state.maximized };
				for (const listener of listeners) listener(state);
			},
			close: async () => {
				actions.push("close");
			},
			subscribe: (listener) => {
				listeners.add(listener);
				return () => {
					listeners.delete(listener);
				};
			},
		};
		Object.defineProperty(globalThis, "__THINKRAIL_NATIVE_WINDOW_CONTROLS__", { value: bridge });
		Object.defineProperty(globalThis, "__TEST_WINDOW_ACTIONS__", { value: actions });
	});
	await openWorkspaceChat(page);
	await page.evaluate(() => {
		document.documentElement.dataset.windowChromeDragRegion = "drag";
		document.documentElement.style.setProperty("--window-chrome-inset-left", "64px");
		document.documentElement.style.setProperty("--window-chrome-inset-right", "138px");
	});
	const controls = page.getByTestId("window-controls");
	const settings = page.getByTestId("open-settings");
	const actions = () => page.evaluate(() => Reflect.get(globalThis, "__TEST_WINDOW_ACTIONS__"));
	await expect(controls.locator("button")).toHaveCount(3);
	const input = page.getByTestId("chat-input");
	await input.click();
	await page.getByTestId("composer-expand").click();
	const composer = page.getByTestId("chat-composer");
	const dialog = page.getByRole("dialog", { name: "Message composer" });
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await page.mouse.move(640, 400);
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	const strip = page.getByTestId("composer-window-strip");
	await expect(strip).toHaveCount(1);
	const topbar = await layoutBox(page.getByTestId("topbar"));
	const stripBox = await layoutBox(strip);
	expect(stripBox).toEqual({ x: 0, y: 0, width: topbar.width - 138, height: topbar.height });
	expect(await layoutBox(controls)).toEqual({
		x: topbar.width - 138,
		y: 0,
		width: 138,
		height: topbar.height,
	});
	const region = (target: Locator) =>
		target.evaluate((element) => getComputedStyle(element).getPropertyValue("-webkit-app-region"));
	expect(await region(strip)).toBe("drag");
	expect(await region(dialog)).toBe("no-drag");
	expect(await region(controls)).toBe("no-drag");
	const lowest = await composer.evaluate((root) =>
		Math.min(
			...[...root.querySelectorAll("button, [contenteditable]")]
				.filter((element) => element.getClientRects().length > 0)
				.map((element) => element.getBoundingClientRect().top),
		),
	);
	expect(lowest).toBeGreaterThanOrEqual(stripBox.height);

	const topAt = (target: Locator) =>
		target.evaluate((element) => {
			const box = element.getBoundingClientRect();
			const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
			return hit?.closest("[data-testid]")?.getAttribute("data-testid") ?? null;
		});
	for (const id of ["window-minimize", "window-maximize", "window-close"])
		expect(await topAt(page.getByTestId(id))).toBe(id);
	expect(await topAt(settings)).toBe("composer-window-strip");
	expect(await ignoredByAccessibility(page, "open-settings")).toBe(true);
	expect(await ignoredByAccessibility(page, "window-close")).toBe(false);
	const settingsBox = await layoutBox(settings);
	await page.mouse.click(
		settingsBox.x + settingsBox.width / 2,
		settingsBox.y + settingsBox.height / 2,
	);
	await expect(page.getByTestId("settings-dialog")).toHaveCount(0);

	const maximize = page.getByTestId("window-maximize");
	await maximize.click();
	await expect.poll(actions).toEqual(["toggleMaximize"]);
	await expect(maximize).toHaveAttribute("aria-label", "Restore");
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await page.keyboard.press("Tab");
	expect((await focusedInLayer(page)).inside).toBe(true);
	await page.getByTestId("window-minimize").click();
	await expect.poll(actions).toEqual(["toggleMaximize", "minimize"]);
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expect(input).toBeFocused();
	expect(await topAt(settings)).toBe("open-settings");
	expect(await ignoredByAccessibility(page, "open-settings")).toBe(false);

	await page.getByTestId("composer-expand").click();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await page.evaluate(() => delete document.documentElement.dataset.windowChromeDragRegion);
	expect((await layoutBox(strip)).height).toBe(0);
});

async function expectClickableInWindow(page: Page, target: Locator): Promise<void> {
	await expect(target).toBeVisible();
	const frame = await page.getByTestId("chat-composer").boundingBox();
	const box = await target.boundingBox();
	const viewport = page.viewportSize();
	if (!frame || !box || !viewport) throw new Error("no layout box");
	expect(frame).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
	expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
	const hit = await target.evaluate((element) => {
		const rect = element.getBoundingClientRect();
		const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
		return top !== null && element.contains(top);
	});
	expect(hit).toBe(true);
}

function caretClearOf(overlay: Locator): Promise<boolean> {
	return overlay.evaluate((element) => {
		const caret = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
		const box = element.getBoundingClientRect();
		return !!caret && (caret.bottom <= box.top || caret.top >= box.bottom);
	});
}

for (const order of ["oldest first", "newest first"] as const)
	test(`in ${order} order the expanded editor opens its menus and bars inside itself over the whole window, where they take clicks at wide and narrow widths and leave the caret free`, async ({
		page,
	}) => {
		await keepComposerFull(page);
		if (order === "newest first")
			await page.addInitScript(() => {
				localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
			});
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.focus();
		await page.getByTestId("composer-expand").click();
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-maximized", "true");
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 720 });
			await clearDraft(page, input);
			await page.keyboard.type("/rena");
			const command = page.locator('[data-testid="slash-command"][data-source="prompt"]').first();
			await expectClickableInWindow(page, command);
			expect(await caretClearOf(page.getByTestId("slash-menu"))).toBe(true);
			await command.click();
			const hint = page.getByTestId("slot-hint");
			await expect(hint).toContainText("slot 1/2");
			await expectClickableInWindow(page, hint);
			await hint.click();
			await expect(hint).toContainText("slot 2/2");
			await input.press("Escape");
			await expect(hint).toHaveCount(0);

			await clearDraft(page, input);
			await page.keyboard.type("Check @READ");
			const mention = page.getByTestId("mention-item").first();
			await expect(mention).toContainText("README.md");
			await expectClickableInWindow(page, mention);
			expect(await caretClearOf(page.getByTestId("mention-menu"))).toBe(true);
			await mention.click();
			await page.keyboard.type("now");
			await expect.poll(() => copy(input)).toBe("Check @README.md now");

			await clearDraft(page, input);
			const table = "| a | b |\n|---|---|\n| 1 | 2 |";
			await paste(input, `${table}\n\nafter text`);
			await cell(input, 3).click();
			const below = page.getByTestId("composer-table-row-below");
			await expectClickableInWindow(page, below);
			expect(await caretClearOf(page.getByTestId("composer-table-bar"))).toBe(true);
			await below.click();
			await page.keyboard.type("x");
			await expect.poll(() => cellTexts(input)).toHaveLength(6);
			expect((await cellTexts(input)).at(-1)?.trim()).toBe("x");

			const source = await copy(input);
			const after = await input.evaluate((field) => {
				const walker = field.ownerDocument.createTreeWalker(field, NodeFilter.SHOW_TEXT);
				let text = "";
				for (let node = walker.nextNode(); node; node = walker.nextNode())
					if (!node.parentElement?.closest('[contenteditable="false"]')) text += node.textContent;
				return text.indexOf("after");
			});
			await setComposerSelection(input, after, after + 5);
			const bold = page.getByTestId("composer-format-strong");
			await expectClickableInWindow(page, bold);
			await bold.click();
			await expect.poll(() => copy(input)).toBe(source.replace("after", "**after**"));
			await expect(input).toBeFocused();
		}
	});

test("the agent preview takes focus, scrolls by keyboard, stays open when expanded, and Escape returns the exact selection", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const toggle = page.getByTestId("composer-preview-toggle");
	const preview = page.getByTestId("composer-preview");
	const expand = page.getByTestId("composer-expand");
	await input.focus();
	await paste(input, "Read this log: ");
	await paste(input, LONG_LOG);
	await setComposerSelection(input, 5, 9);
	const scrolled = () => preview.evaluate((element) => element.scrollTop);

	await toggle.focus();
	await page.keyboard.press("Enter");
	await expect(preview).toBeFocused();
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	expect(await preview.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
		true,
	);
	await page.keyboard.press("PageDown");
	await expect.poll(scrolled).toBeGreaterThan(0);
	await page.keyboard.press("Escape");
	await expect(preview).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect.poll(() => composerSelection(input)).toEqual({ start: 5, end: 9 });

	await toggle.click();
	await expect(preview).toBeFocused();
	await expand.click();
	await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-maximized", "true");
	await expect(preview).toBeVisible();
	await expect(preview).toBeFocused();
	await page.keyboard.press("End");
	await expect
		.poll(() =>
			preview.evaluate(
				(element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
			),
		)
		.toBe(true);
	await page.keyboard.press("Escape");
	await expect(preview).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect.poll(() => composerSelection(input)).toEqual({ start: 5, end: 9 });
	await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-maximized", "true");
});

test("the focused agent preview pages itself under its sticky header, keeps a line of overlap, reaches both ends, and leaves modified, composing and handled keys alone", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const preview = page.getByTestId("composer-preview");
	await input.focus();
	await paste(input, "Read this log: ");
	await paste(input, LONG_LOG);
	await page.getByTestId("composer-preview-toggle").click();
	await expect(preview).toBeFocused();
	await page.evaluate(() => {
		const seen: string[] = [];
		Reflect.set(window, "__previewKeys", seen);
		window.addEventListener("keydown", (event) =>
			seen.push(`${event.key}:${event.defaultPrevented ? "handled" : "native"}`),
		);
	});
	const view = () =>
		preview.evaluate((element) => {
			const header = element.firstElementChild;
			const text = element.querySelector("[data-testid=composer-preview-text]")?.firstChild;
			if (!(header instanceof HTMLElement) || !(text instanceof Text))
				throw new Error("no preview");
			const frame = element.getBoundingClientRect();
			const below = header.getBoundingClientRect().bottom;
			const bottom = frame.top + element.clientTop + element.clientHeight;
			const shown: number[] = [];
			const source = text.data;
			for (let start = 0, line = 0; start <= source.length; line += 1) {
				const end = source.indexOf("\n", start) < 0 ? source.length : source.indexOf("\n", start);
				const range = document.createRange();
				range.setStart(text, start);
				range.setEnd(text, end);
				const box = range.getBoundingClientRect();
				if (box.top >= below - 0.5 && box.bottom <= bottom + 0.5) shown.push(line);
				start = end + 1;
			}
			return {
				top: element.scrollTop,
				page: element.clientHeight - header.offsetHeight - 40,
				end: element.scrollHeight - element.clientHeight,
				pinned: header.getBoundingClientRect().top - frame.top - element.clientTop,
				first: shown[0] ?? -1,
				last: shown.at(-1) ?? -1,
			};
		});
	const top = async () => (await view()).top;

	const start = await view();
	expect(start.top).toBe(0);
	expect(start.end).toBeGreaterThan(2 * start.page);
	await page.keyboard.press("PageDown");
	await expect.poll(top).toBe(start.page);
	const paged = await view();
	expect(paged.pinned).toBe(0);
	expect(paged.first).toBeLessThanOrEqual(start.last);
	expect(paged.last).toBeGreaterThan(start.last);
	await page.keyboard.press("PageDown");
	await expect.poll(top).toBe(2 * start.page);
	await page.keyboard.press("PageUp");
	await expect.poll(top).toBe(start.page);
	await page.keyboard.press("End");
	await expect.poll(top).toBe(start.end);
	await page.keyboard.press("Home");
	await expect.poll(top).toBe(0);
	expect(await page.evaluate(() => Reflect.get(window, "__previewKeys"))).toEqual([
		"PageDown:handled",
		"PageDown:handled",
		"PageUp:handled",
		"End:handled",
		"Home:handled",
	]);

	type Press = Pick<
		KeyboardEventInit,
		"key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "isComposing" | "keyCode"
	>;
	const dispatch = (init: Press, claimed = false) =>
		preview.evaluate(
			(element, { init, claimed }) => {
				const before = element.scrollTop;
				const claim = (event: Event) => event.preventDefault();
				if (claimed) element.addEventListener("keydown", claim, { capture: true });
				const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
				element.dispatchEvent(event);
				element.removeEventListener("keydown", claim, { capture: true });
				return { prevented: event.defaultPrevented, moved: element.scrollTop - before };
			},
			{ init, claimed },
		);
	for (const init of [
		{ key: "PageDown", shiftKey: true },
		{ key: "PageDown", altKey: true },
		{ key: "End", ctrlKey: true },
		{ key: "End", metaKey: true },
		{ key: "PageDown", isComposing: true },
		{ key: "End", keyCode: 229 },
	])
		expect(await dispatch(init)).toEqual({ prevented: false, moved: 0 });
	expect(await dispatch({ key: "End" }, true)).toEqual({ prevented: true, moved: 0 });
	expect(await dispatch({ key: "PageDown" })).toEqual({ prevented: true, moved: start.page });
	expect(await dispatch({ key: "End" })).toEqual({
		prevented: true,
		moved: start.end - start.page,
	});
	expect(await dispatch({ key: "Home" })).toEqual({ prevented: true, moved: -start.end });
	await expect(preview).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(preview).toHaveCount(0);
	await expect(input).toBeFocused();
});

test("every way back to the field closes the agent preview first: Mod+L, then Stop by pointer and by keyboard while streaming", async ({
	page,
}) => {
	const chat = await openStreamingChat(page, "preview focus");
	try {
		const input = page.getByTestId("chat-input");
		const toggle = page.getByTestId("composer-preview-toggle");
		const preview = page.getByTestId("composer-preview");
		await input.focus();
		await paste(input, "Queue this after the build");
		await setComposerSelection(input, 6, 10);
		await toggle.click();
		await expect(preview).toBeVisible();
		await pressPlatformShortcut(page, "L");
		await expect(preview).toHaveCount(0);
		await expect(input).toBeFocused();

		await chat.stream();
		await toggle.click();
		await expect(preview).toBeVisible();
		await page.getByTestId("chat-abort").click();
		await expect(preview).toHaveCount(0);
		await expect(input).toBeFocused();

		await chat.stream();
		await toggle.click();
		await expect(preview).toBeVisible();
		await page.getByTestId("chat-abort").focus();
		await page.keyboard.press("Enter");
		await expect(preview).toHaveCount(0);
		await expect(input).toBeFocused();
		await expect(input).toHaveJSProperty("textContent", "Queue this after the build");
	} finally {
		rmSync(chat.path, { force: true });
	}
});

test("at 320px while streaming, in Russian too, the footer wraps and keeps every control, the preview and expansion inside the box and reachable", async ({
	page,
	baseURL,
}) => {
	if (!baseURL) throw new Error("The locale switch needs the isolated host URL");
	const chat = await openStreamingChat(page, "narrow footer");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		const input = page.getByTestId("chat-input");
		const toggle = page.getByTestId("composer-preview-toggle");
		const preview = page.getByTestId("composer-preview");
		const shell = page.getByTestId("chat-composer-shell");
		await page.setViewportSize({ width: 390, height: 720 });
		await input.focus();
		await paste(input, "And run the tests after that");
		await toggle.click();
		await expect(preview).toBeVisible();
		await chat.stream();
		await page.setViewportSize({ width: 320, height: 720 });
		const previewing = [
			"composer-attach",
			"history-open",
			"composer-preview-toggle",
			"composer-toolbar-toggle",
			"composer-expand",
			"chat-abort",
		];
		await expect.poll(() => missedControls(page, previewing)).toEqual([]);
		expect(await outsideBox(page, previewing)).toEqual([]);
		await toggle.click();
		await expect(input).toBeFocused();
		await expect.poll(() => missedControls(page, STREAMING_FOOTER)).toEqual([]);
		expect(await outsideBox(page, STREAMING_FOOTER)).toEqual([]);
		expect(await shell.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
		const send = await page.getByTestId("chat-send").boundingBox();
		const stop = await page.getByTestId("chat-abort").boundingBox();
		const attach = await page.getByTestId("composer-attach").boundingBox();
		expect(
			send && stop && Math.abs(send.y + send.height / 2 - (stop.y + stop.height / 2)),
		).toBeLessThan(2);
		expect(send && attach && attach.y + attach.height).toBeLessThanOrEqual(send?.y ?? 0);

		await wire.request("settings.update", { config: { locale: "ru" } });
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		await expect.poll(() => missedControls(page, STREAMING_FOOTER)).toEqual([]);
		expect(await outsideBox(page, STREAMING_FOOTER)).toEqual([]);
		await page.getByTestId("composer-expand").click();
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-maximized", "true");
		await expect.poll(() => missedControls(page, STREAMING_FOOTER)).toEqual([]);
		await toggle.click();
		await expect(preview).toBeFocused();
		await expect.poll(() => missedControls(page, previewing)).toEqual([]);
	} finally {
		await wire.request("settings.update", { config: { locale: "system" } });
		wire.close();
		rmSync(chat.path, { force: true });
	}
});
