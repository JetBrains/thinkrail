import { expect, type Locator, test } from "@playwright/test";
import { openWorkspaceChat } from "./fixtures/app";
import { copyComposerText as copy, setComposerSelection } from "./fixtures/composer";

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

test("a refused frame restores its folded draft before any new input", async ({ page }) => {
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
	await paste(input, log);
	await input.press("Enter");
	await expect(input).toHaveJSProperty("textContent", "");
	await input.fill("new draft");
	await expect.poll(() => !!refuse).toBe(true);
	refuse?.();
	await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
	expect(await copy(input)).toBe(`${log}\n\nnew draft`);
});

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
