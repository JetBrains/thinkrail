import { expect, type Locator, type Page, test } from "@playwright/test";
import { openWorkspaceChat } from "./fixtures/app";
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

test("typing a table keeps it as source while the caret is in its syntax and as cells otherwise", async ({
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
	await expect.poll(() => cellTexts(input)).toEqual(["a", "b", "1", "3", "2", "after"]);
	await expect(table).toHaveAttribute("data-composer-source", "true");
	const expected = "| a | b |\n|---|---|\n| 1|3 | 2 |\nafter";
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
