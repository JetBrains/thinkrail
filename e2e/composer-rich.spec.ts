import { expect, type Locator, test } from "@playwright/test";
import { openWorkspaceChat } from "./fixtures/app";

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

async function copy(input: Locator) {
	await input.press("ControlOrMeta+a");
	return input.evaluate((el) => {
		const data = new DataTransfer();
		el.dispatchEvent(
			new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
		);
		return data.getData("text/plain");
	});
}

test("clipboard folds stay in place and the complete prompt reaches pi", async ({ page }) => {
	const sent: string[] = [];
	page.on("websocket", (socket) =>
		socket.on("framesent", ({ payload }) => {
			const frame = JSON.parse(payload.toString());
			if (frame.method === "session.prompt") sent.push(frame.params.text);
		}),
	);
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
	await input.evaluate((field) => {
		const text = field.firstChild?.firstChild;
		if (!text) throw new Error("missing prompt");
		window.getSelection()?.setBaseAndExtent(text, 7, text, 8);
	});
	await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("x");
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
