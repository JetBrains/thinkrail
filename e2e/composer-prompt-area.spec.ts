import { expect, type Locator, type Page, test } from "@playwright/test";
import { keepComposerFull, openWorkspaceChat, pressPlatformShortcut } from "./fixtures/app";
import {
	composerText,
	copyComposer,
	expectComposerText,
	pasteIntoComposer,
} from "./fixtures/composer";

function captureSentPrompts(page: Page): string[] {
	const prompts: string[] = [];
	page.on("websocket", (socket) => {
		socket.on("framesent", ({ payload }) => {
			try {
				const request = JSON.parse(typeof payload === "string" ? payload : payload.toString()) as {
					method?: unknown;
					params?: { text?: unknown };
				};
				if (request.method === "session.prompt" && typeof request.params?.text === "string") {
					prompts.push(request.params.text);
				}
			} catch {}
		});
	});
	return prompts;
}

async function openComposer(page: Page): Promise<{ input: Locator; prompts: string[] }> {
	const prompts = captureSentPrompts(page);
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.click();
	return { input, prompts };
}

test("a file mention shows the file name and sends and copies the full path", async ({ page }) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("Read @styles/CO");
	const option = page.getByRole("option", { name: "styles/COLOR.md" });
	await expect(option).toBeVisible();
	await page.keyboard.press("Enter");

	const chip = input.locator("[data-chip-trigger]");
	await expect(chip).toHaveText("@COLOR.md");
	await expectComposerText(input, "Read @styles/COLOR.md ");
	expect((await copyComposer(input))["text/plain"]).toBe("Read @styles/COLOR.md ");

	await page.keyboard.press("ArrowRight");
	await page.keyboard.type("please");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["Read @styles/COLOR.md please"]);
	await expectComposerText(input, "");
});

test("Markdown styling keeps every typed character and the toggle only changes the look", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);
	const source = "Make **this** bold, *that* italic; 5 * 4 * 3 stays";

	await page.keyboard.type(source);
	await expect(input.locator(".font-bold")).toHaveText("this");
	await expect(input.locator(".prompt-area-md-marker").first()).toBeVisible();
	await expectComposerText(input, source);

	const toggle = page.getByTestId("composer-formatting");
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-pressed", "false");
	await expect(input.locator("[data-md]")).toHaveCount(0);
	await expectComposerText(input, source);

	await input.press("Enter");
	await expect.poll(() => prompts).toEqual([source]);
});

test("pasting keeps LaTeX backslashes, list markers and indentation as typed", async ({ page }) => {
	const { input, prompts } = await openComposer(page);
	const plain = "Area \\(x^2\\) and $$\\frac{a}{b}$$\n- one\n  * two\n\tcode()";

	await pasteIntoComposer(input, {
		"text/markdown": "Area (x^2)",
		"text/html": "<p>Area <b>x</b></p>",
		"text/plain": plain.replaceAll("\n", "\r\n"),
	});
	await expectComposerText(input, plain);

	await input.press("Enter");
	await expect.poll(() => prompts).toEqual([plain]);
});

test("a multi-line paste right after a link or on a heading keeps its line breaks", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("See https://example.com/run/1");
	await expect(input.locator("a")).toHaveCount(1);
	await pasteIntoComposer(input, { "text/plain": "\nline 1\nline 2" });
	await expectComposerText(input, "See https://example.com/run/1\nline 1\nline 2");

	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("## Plan");
	await pasteIntoComposer(input, { "text/plain": " A\nB" });
	const sent = "See https://example.com/run/1\nline 1\nline 2\n## Plan A\nB";
	await expectComposerText(input, sent);
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual([sent]);
});

test("Enter before the @ results arrive sends the typed text instead of a stale pick", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("ping @READ");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["ping @READ"]);
	await expectComposerText(input, "");
	await expect(page.getByRole("listbox", { name: "@ suggestions" })).toHaveCount(0);
});

test("leading and trailing whitespace is sent verbatim", async ({ page }) => {
	const { input, prompts } = await openComposer(page);

	await pasteIntoComposer(input, { "text/plain": "    indented\n\tline  " });
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual(["    indented\n\tline  "]);
});

test("spaces typed into the idle one-line island stay ordinary spaces", async ({ page }) => {
	const prompts = captureSentPrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.click();
	await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "true");
	await page.keyboard.type("/skill:x  y ");
	await expectComposerText(input, "/skill:x  y ");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["/skill:x  y "]);
});

test("Shift+Enter continues a list and Enter sends from a list line", async ({ page }) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("- one");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("two");
	await expectComposerText(input, "- one\n- two");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["- one\n- two"]);
});

test("undo and redo step through typed bursts", async ({ page }) => {
	const { input } = await openComposer(page);

	await page.keyboard.type("alpha");
	await expect.poll(() => composerText(input)).toBe("alpha");
	await page.waitForTimeout(800);
	await page.keyboard.type(" beta");
	await expectComposerText(input, "alpha beta");
	await pressPlatformShortcut(page, "z");
	await expectComposerText(input, "alpha");
	await pressPlatformShortcut(page, "Shift+z");
	await expectComposerText(input, "alpha beta");
});

test("an IME-owned Enter neither sends nor inserts", async ({ page }) => {
	const { input, prompts } = await openComposer(page);
	await page.keyboard.type("ni hao");

	for (const state of [
		{ isComposing: true, keyCode: 13 },
		{ isComposing: false, keyCode: 229 },
	]) {
		const prevented = await input.evaluate((field, keyboard) => {
			const event = new KeyboardEvent("keydown", {
				bubbles: true,
				cancelable: true,
				key: "Enter",
				code: "Enter",
				isComposing: keyboard.isComposing,
			});
			Object.defineProperty(event, "keyCode", { value: keyboard.keyCode });
			field.dispatchEvent(event);
			return event.defaultPrevented;
		}, state);
		expect(prevented).toBe(false);
		await expectComposerText(input, "ni hao");
	}
	expect(prompts).toEqual([]);
});

test("↑ recalls a sent prompt into the empty field", async ({ page }) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("first prompt");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["first prompt"]);
	await expectComposerText(input, "");
	await page.keyboard.press("ArrowUp");
	await expectComposerText(input, "first prompt");
});

test("a draft with a file chip survives switching chats as the same text", async ({ page }) => {
	const { input } = await openComposer(page);
	await page.keyboard.type("Keep @styles/CO");
	await expect(page.getByRole("option", { name: "styles/COLOR.md" })).toBeVisible();
	await page.keyboard.press("Enter");
	await page.keyboard.type("in mind");
	await expectComposerText(input, "Keep @styles/COLOR.md in mind");

	const tabs = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await page.getByTestId("new-chat").first().click();
	await expect(tabs).toHaveCount(2);
	await expectComposerText(input, "");
	await tabs.first().click();
	await expectComposerText(input, "Keep @styles/COLOR.md in mind");
});
