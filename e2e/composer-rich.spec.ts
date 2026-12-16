import { expect, type Locator, test } from "@playwright/test";
import { openWorkspaceChat } from "./fixtures/app";
import {
	composerSelection,
	copyComposerText as copy,
	setComposerSelection,
} from "./fixtures/composer";
import { shot } from "./fixtures/screenshots";

async function paste(input: Locator, text: string) {
	await input.evaluate((el, value) => {
		const data = new DataTransfer();
		data.setData("text/plain", value);
		data.setData("text/html", "<strong>not the prompt</strong>");
		el.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
		);
	}, text);
}

function liveMarkdownOff(page: import("@playwright/test").Page) {
	return page.addInitScript(() => {
		localStorage.setItem(`thinkrail-composer-live-markdown:${location.origin}`, "false");
	});
}

const markdownText = (input: Locator, kind: string) =>
	input
		.locator(`[data-markdown="${kind}"]`)
		.evaluateAll((parts) => parts.map((part) => part.textContent ?? "").join(""));

function observePrompts(page: import("@playwright/test").Page) {
	const sent: string[] = [];
	page.on("websocket", (socket) =>
		socket.on("framesent", ({ payload }) => {
			const frame = JSON.parse(payload.toString());
			if (frame.method === "session.prompt") sent.push(frame.params.text);
		}),
	);
	return sent;
}

test("with Live Markdown off, Markdown keeps its syntax during editing, copy and send, and never renders pasted HTML", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await liveMarkdownOff(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const source =
		"# Check\n**один** and _two_ with `**literal**` [docs](https://example.org)\n```ts\n**code**\n```";
	await input.focus();
	await paste(input, source);
	await expect(input.locator('[data-markdown="strong"]')).toHaveJSProperty(
		"textContent",
		"**один**",
	);
	await expect(input.locator('[data-markdown="em"]')).toHaveJSProperty("textContent", "_two_");
	await expect(input.locator('[data-markdown="heading"]')).toContainText("# Check");
	await expect(input.locator('[data-markdown="link"]')).toHaveJSProperty(
		"textContent",
		"[docs](https://example.org)",
	);
	await expect(input.locator('[data-markdown="code"]').first()).toHaveJSProperty(
		"textContent",
		"`**literal**`",
	);
	await expect(input.locator("a, strong, em, pre")).toHaveCount(0);
	await expect(input.locator("[data-composer-code] [data-code-content]")).toHaveJSProperty(
		"textContent",
		"```ts\n**code**\n```",
	);
	expect(await copy(input)).toBe(source);
	const at = source.indexOf("один");
	await setComposerSelection(input, at, at + 4);
	await page.keyboard.insertText("one");
	await expect(input.locator('[data-markdown="strong"]')).toHaveJSProperty(
		"textContent",
		"**one**",
	);
	const edited = source.replace("один", "one");
	expect(await copy(input)).toBe(edited);
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(edited);
});

test("with Live Markdown off, multiline input immediately after selecting decorated text replaces only that range", async ({
	page,
}) => {
	await liveMarkdownOff(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("KEEP **old** END");
	const strong = input.locator('[data-markdown="strong"]');
	await strong.evaluate((el) => {
		const text = el.firstChild;
		if (!text) throw new Error("missing decorated text");
		document.getSelection()?.setBaseAndExtent(text, 2, text, 5);
		const range = new StaticRange({
			startContainer: text,
			startOffset: 2,
			endContainer: text,
			endOffset: 5,
		});
		el.dispatchEvent(
			new InputEvent("beforeinput", {
				bubbles: true,
				cancelable: true,
				inputType: "insertText",
				data: "one\ntwo",
				targetRanges: [range],
			}),
		);
	});
	await expect(input).toHaveJSProperty("textContent", "KEEP **one\ntwo** END");
});

test("Markdown surrounds picked files and folded text without highlighting hidden contents", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const intro = "Check **installation** in ";
	await input.fill(`${intro}@RE`);
	await page.getByTestId("mention-item").filter({ hasText: "README.md" }).first().click();
	await page.keyboard.insertText("against this build log: ");
	const log = `${"**warning**\n".repeat(11)}build stopped`;
	await paste(input, log);
	const instruction = "\nExplain why `bun install` fails and suggest the smallest fix.";
	await page.keyboard.insertText(instruction);
	await expect.poll(() => markdownText(input, "strong")).toBe("**installation**");
	await expect.poll(() => markdownText(input, "code")).toBe("`bun install`");
	const marks = input.locator('[data-markdown-mark="strong"]');
	await expect(marks).toHaveCount(2);
	for (const mark of await marks.all()) await expect(mark).toBeHidden();
	await expect(input.locator("[data-composer-chip]")).toHaveCount(2);
	await shot(page.getByTestId("chat-composer"), "composer", "rich-draft");
	expect(await copy(input)).toBe(`${intro}@README.md against this build log: ${log}${instruction}`);
});

test("a file clipboard that also offers plain text creates just one attachment", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("unchanged");
	await input.evaluate((field) => {
		const data = new DataTransfer();
		data.items.add(new File(["log"], "sample.log", { type: "text/plain" }));
		data.setData("text/plain", "file:///sample.log");
		field.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
		);
	});
	await expect(page.getByTestId("composer-file")).toHaveCount(1);
	await expect(page.getByTestId("composer-file")).toContainText("sample.log");
	await expect(input).toHaveJSProperty("textContent", "unchanged");
});

test("template mirroring keeps folded pastes and sends their original whitespace", async ({
	page,
}) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("/rena");
	await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
	await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
	const log = "    line  with  spaces\n".repeat(11);
	await paste(input, log);
	const chips = input.locator('[data-composer-chip="paste"]');
	await expect(chips).toHaveCount(1);
	await input.press("Tab");
	await expect(chips).toHaveCount(2);
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(`Rename ${log} and update every ${log} reference.`);
});

test("clipboard folds stay in place and the complete prompt reaches pi", async ({ page }) => {
	const sent = observePrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await expect(input).toHaveAttribute("contenteditable", "true");
	const log = "  leading spaces\n".repeat(10);
	const long = "я".repeat(1001);
	await input.focus();
	await paste(input, log);
	await page.keyboard.insertText("between");
	await paste(input, long);
	const chips = input.locator('[contenteditable="false"]');
	await expect(chips).toHaveCount(2);
	await input.press("Backspace");
	await expect(chips).toHaveCount(1);
	await input.press("ControlOrMeta+z");
	await expect(chips).toHaveCount(2);
	await chips.last().click();
	await expect(chips).toHaveCount(1);
	await expect(input).toContainText(long);
	await input.press("ControlOrMeta+z");
	await expect(chips).toHaveCount(2);
	const expected = `${log}between${long}`;
	expect(await copy(input)).toBe(expected);
	await input.press("Enter");
	await expect.poll(() => sent.at(-1)).toBe(expected);
	await expect(input).toHaveText("");
	await input.press("ControlOrMeta+z");
	await expect(input).toHaveText("");
});

test("long clipboard text replaces only the selection, survives a tab switch and expands via F2", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("before x after");
	await setComposerSelection(input, 7, 8);
	const log = "   🚂 ошибка\n".repeat(20_000);
	await paste(input, log);
	const chip = input.locator('[data-composer-chip="paste"]');
	await expect(chip).toHaveCount(1);
	await page.getByTestId("new-chat").first().click();
	const tabs = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await expect(tabs).toHaveCount(2);
	await expect(input).toHaveText("");
	await tabs.first().getByRole("tab").click();
	await expect(chip).toBeVisible();
	const expected = `before ${log} after`;
	expect(await copy(input)).toBe(expected);
	await chip.evaluate((el) => {
		const range = new Range();
		range.setStartAfter(el);
		range.collapse(true);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
	});
	await input.press("F2");
	await expect(chip).toHaveCount(0);
	expect(await input.textContent()).toBe(expected);
});

for (const text of [
	"   /review SPEC.md repository ",
	"    /model extra\n".repeat(12),
	"    /compact extra\n".repeat(12),
]) {
	test(`submission recognizes ${text.trim().split(" ")[0]} without opening the slash menu or promoting folded indentation`, async ({
		page,
	}) => {
		const sent = observePrompts(page);
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.focus();
		await paste(input, text);
		await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(
			text.includes("\n") ? 1 : 0,
		);
		await input.press("Enter");
		await expect.poll(() => sent.at(-1)).toBe(text.includes("\n") ? text : text.trim());
	});
}

for (const template of [false, true]) {
	test(`a refused frame restores its folded ${template ? "mirrored template" : "draft"} before any new input`, async ({
		page,
	}) => {
		let refuse: (() => void) | undefined;
		await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
			const server = browser.connectToServer();
			browser.onMessage((message) => {
				const frame = JSON.parse(String(message));
				if (frame.method !== "session.prompt") return server.send(message);
				refuse = () =>
					browser.send(
						JSON.stringify({
							id: frame.id,
							ok: false,
							error: "Too big",
							errorCode: "FRAME_TOO_LARGE",
						}),
					);
			});
		});
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		const log = "    trace\n".repeat(12);
		await input.focus();
		if (template) {
			await input.fill("/rena");
			await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
			await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
		}
		await paste(input, log);
		await input.press("Enter");
		await expect(input).toHaveJSProperty("textContent", "");
		await input.fill("new draft");
		await expect.poll(() => !!refuse).toBe(true);
		refuse?.();
		await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(template ? 2 : 1);
		const restored = template ? `Rename ${log} and update every ${log} reference.` : log;
		expect(await copy(input)).toBe(`${restored}\n\nnew draft`);
	});
}

test("cut copies the complete selection as plain text and undo restores the folded draft", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("details: ");
	const log = "  record\n".repeat(12);
	await paste(input, log);
	await input.press("ControlOrMeta+a");
	const copied = await input.evaluate((field) => {
		const data = new DataTransfer();
		field.dispatchEvent(
			new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }),
		);
		return { types: data.types, text: data.getData("text/plain") };
	});
	expect(copied).toEqual({ types: ["text/plain"], text: `details: ${log}` });
	await expect(input).toHaveJSProperty("textContent", "");
	await input.press("ControlOrMeta+z");
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	expect(await copy(input)).toBe(copied.text);
});

test("only picking a file creates a chip, undo restores it after editing", async ({ page }) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("compare @RE");
	await page.getByTestId("mention-item").filter({ hasText: "README.md" }).first().click();
	const chip = input.locator('[contenteditable="false"]');
	await expect(chip).toHaveText("README.md");
	await paste(input, "@README.md");
	await expect(chip).toHaveCount(1);
	expect(await copy(input)).toBe("compare @README.md @README.md");
	await chip.click();
	await expect(chip).toHaveCount(0);
	await expect(input).toHaveText("compare @README.md @README.md");
	await input.press("ControlOrMeta+z");
	await expect(chip).toHaveCount(1);
});

const wordDelete = process.platform === "darwin" ? "Alt" : "Control";

test("word deletion stops at a folded paste and removes an adjacent chip alone, both ways", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const chips = input.locator('[data-composer-chip="paste"]');
	const log = "  error: build failed\n".repeat(11);
	await input.focus();
	await page.keyboard.type("word");
	await paste(input, log);
	await page.keyboard.type("hello");
	await expect(chips).toHaveCount(1);

	await page.keyboard.press(`${wordDelete}+Backspace`);
	await expect(chips).toHaveCount(1);
	await expect.poll(() => composerSelection(input)).toEqual({ start: 4, end: 4 });
	await page.keyboard.press(`${wordDelete}+Backspace`);
	await expect(chips).toHaveCount(0);
	await expect(input).toHaveJSProperty("textContent", "word");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(chips).toHaveCount(1);
	expect(await copy(input)).toBe(`word${log}`);

	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press(`${wordDelete}+Delete`);
	await expect(chips).toHaveCount(1);
	await expect.poll(() => composerSelection(input)).toEqual({ start: 0, end: 0 });
	await page.keyboard.press(`${wordDelete}+Delete`);
	await expect(chips).toHaveCount(0);
	await expect(input).toHaveJSProperty("textContent", "");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(chips).toHaveCount(1);
	expect(await copy(input)).toBe(log);
});

test("word deletion away from a folded paste keeps native word boundaries both ways", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	const chips = input.locator('[data-composer-chip="paste"]');
	const log = "    trace line\n".repeat(12);
	await input.focus();
	await page.keyboard.type("lead ");
	await paste(input, log);
	await page.keyboard.type(" beta gamma");
	await expect(chips).toHaveCount(1);

	await page.keyboard.press(`${wordDelete}+Backspace`);
	await page.keyboard.press(`${wordDelete}+Backspace`);
	await expect.poll(() => composerSelection(input)).toEqual({ start: 6, end: 6 });
	expect(await copy(input)).toBe(`lead ${log} `);
	await setComposerSelection(input, 6);
	await page.keyboard.press(`${wordDelete}+Backspace`);
	await expect(chips).toHaveCount(1);
	expect(await copy(input)).toBe(`lead ${log}`);

	await setComposerSelection(input, 5);
	await page.keyboard.press("ArrowRight");
	await page.keyboard.type(" next");
	await setComposerSelection(input, 6);
	await page.keyboard.press(`${wordDelete}+Delete`);
	await expect(chips).toHaveCount(1);
	expect(await copy(input)).toBe(`lead ${log} `);

	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press(`${wordDelete}+Delete`);
	await expect(chips).toHaveCount(1);
	// Windows ends a forward word after its trailing space; the chip still bounds it.
	expect([` ${log} `, `${log} `]).toContain(await copy(input));
});
