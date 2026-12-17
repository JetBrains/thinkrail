import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openWorkspaceChat } from "./fixtures/app";
import {
	composerSelection,
	composerText,
	expectComposerText,
	setComposerSelection,
} from "./fixtures/composer";
import { E2E_PI_AGENT_DIR } from "./fixtures/paths";

async function readSelection(
	input: Locator,
): Promise<{ start: number; end: number; value: string }> {
	await expect.poll(() => composerSelection(input)).not.toBeNull();
	const selection = await composerSelection(input);
	if (!selection) throw new Error("the selection left the composer");
	return { ...selection, value: await composerText(input) };
}

const FENCED_TEMPLATE = `---\ndescription: Slots around a fenced block\nargument-hint: "[name]"\n---\nCheck $1 here\n\`\`\`js\nlog(123)\n\`\`\`\n- [ ] keep\nPlease review $1.\n`;

async function pickFencedTemplate(page: Page, command: string): Promise<Locator> {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill(`/${command}`);
	await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
	await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
	return input;
}

async function caretAfter(input: Locator, text: string): Promise<number> {
	const offset = await input.evaluate((field, wanted) => {
		const walker = field.ownerDocument.createTreeWalker(field, NodeFilter.SHOW_TEXT);
		let before = 0;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.parentElement?.closest('[contenteditable="false"]')) continue;
			const at = node.textContent?.indexOf(wanted) ?? -1;
			if (at >= 0) return before + at + wanted.length;
			before += node.textContent?.length ?? 0;
		}
		throw new Error(`the draft has no ${wanted}`);
	}, text);
	await setComposerSelection(input, offset);
	return offset;
}

async function withBlockTemplate(
	page: Page,
	name: string,
	body: string,
	run: (input: Locator) => Promise<void>,
): Promise<void> {
	const file = join(E2E_PI_AGENT_DIR, "prompts", `${name}.md`);
	writeFileSync(
		file,
		`---\ndescription: Slots beside Markdown blocks\nargument-hint: "[a] [b]"\n---\n${body}\n`,
	);
	try {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill(`/${name}`);
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
		expect(await readSelection(input)).toMatchObject({ start: body.indexOf("$1") });
		await run(input);
	} finally {
		rmSync(file, { force: true });
	}
}

async function withDefaultsTemplate(
	page: Page,
	body: string,
	run: (input: Locator) => Promise<void>,
): Promise<void> {
	const file = join(E2E_PI_AGENT_DIR, "prompts", "blankdefaults.md");
	writeFileSync(file, `---\ndescription: Empty per-occurrence defaults\n---\n${body}\n`);
	try {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill("/blankdefaults");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
		await run(input);
	} finally {
		rmSync(file, { force: true });
	}
}

async function pasteText(input: Locator, text: string): Promise<void> {
	await input.evaluate((field, value) => {
		const data = new DataTransfer();
		data.setData("text/plain", value);
		field.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
		);
	}, text);
}

async function domOffset(input: Locator, text: string): Promise<number> {
	return input.evaluate((field, wanted) => {
		const walker = field.ownerDocument.createTreeWalker(field, NodeFilter.SHOW_TEXT);
		let content = "";
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (!node.parentElement?.closest('[contenteditable="false"]')) content += node.textContent;
		}
		const at = content.indexOf(wanted);
		if (at < 0) throw new Error(`the draft has no ${wanted}`);
		return at;
	}, text);
}

async function selectTexts(input: Locator, from: string, to: string): Promise<void> {
	await input.evaluate(
		async (field, { from, to }) => {
			const find = (wanted: string): [Node, number] => {
				const walker = field.ownerDocument.createTreeWalker(field, NodeFilter.SHOW_TEXT);
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					const at = node.textContent?.indexOf(wanted) ?? -1;
					if (at >= 0 && !node.parentElement?.closest('[contenteditable="false"]'))
						return [node, at];
				}
				throw new Error(`the draft has no ${wanted}`);
			};
			const [anchor, anchorOffset] = find(from);
			const [focus, focusOffset] = find(to);
			if (field instanceof HTMLElement) field.focus();
			field.ownerDocument
				.getSelection()
				?.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
			await new Promise((resolve) => setTimeout(resolve, 0));
		},
		{ from, to },
	);
	const [start, end] = [await domOffset(input, from), await domOffset(input, to)];
	await expect.poll(() => composerSelection(input)).toEqual({ start, end });
}

const sentPromptTexts = new WeakMap<Page, string[]>();

function readPromptText(payload: string | Buffer): string | null {
	try {
		const frame = JSON.parse(typeof payload === "string" ? payload : payload.toString()) as {
			method?: unknown;
			params?: { text?: unknown };
		};
		return frame.method === "session.prompt" && typeof frame.params?.text === "string"
			? frame.params.text
			: null;
	} catch {
		return null;
	}
}

async function expectPromptSent(page: Page, expected: string): Promise<void> {
	const prompts = sentPromptTexts.get(page);
	if (!prompts) throw new Error("prompt frame capture was not initialized");
	await expect.poll(() => prompts.at(-1)).toBe(expected);
}

test.beforeEach(({ page }) => {
	const prompts: string[] = [];
	sentPromptTexts.set(page, prompts);
	page.on("websocket", (socket) => {
		socket.on("framesent", ({ payload }) => {
			const text = readPromptText(payload);
			if (text !== null) prompts.push(text);
		});
	});
});

test.describe("prompt templates in the composer", () => {
	test("full lifecycle: filter, pick, fill, tab to the default, and send strips no markers", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rev");
		const rows = page.locator('[data-testid="slash-command"][data-source="prompt"]');
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText("/review");
		await expect(page.getByTestId("slash-templates-empty")).toHaveCount(0);

		await rows.first().click();
		await expectComposerText(input, /^Review ⟨file⟩ for issues, focusing on src\/\.\s*$/);

		const hint = page.getByTestId("slot-hint");
		await expect(hint).toBeVisible();
		await expect(hint).toContainText("slot 1/2");

		const sel1 = await readSelection(input);
		expect(sel1.value.slice(sel1.start, sel1.end)).toBe("⟨file⟩");

		await page.keyboard.type("watcher.ts");
		await expectComposerText(input, /^Review watcher\.ts for issues, focusing on src\/\.\s*$/);

		await input.press("Tab");
		await expect(hint).toContainText("slot 2/2");
		const sel2 = await readSelection(input);
		expect(sel2.value.slice(sel2.start, sel2.end)).toBe("src/");

		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Review watcher.ts for issues, focusing on src/.");
		await expect(hint).not.toBeVisible();
	});

	test("the docked toolbar keeps inline formatting in a slot session but disables Code block, whose whole-draft rewrite would collapse the slots; the preview and the send carry the value", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill("/rev");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		const hint = page.getByTestId("slot-hint");
		await expect(hint).toContainText("slot 1/2");
		const codeBlock = page.getByTestId("composer-format-codeBlock");
		const bold = page.getByTestId("composer-format-strong");
		await expect(page.getByTestId("composer-format-bar")).toBeVisible();
		await expect(codeBlock).toBeDisabled();
		await expect(bold).toBeEnabled();

		await bold.click();
		await expect(input).toBeFocused();
		await expect(hint).toContainText("slot 1/2");
		await page.keyboard.type("watcher.ts");
		await expectComposerText(
			input,
			/^Review \*\*watcher\.ts\*\* for issues, focusing on src\/\.\s*$/,
		);
		await selectTexts(input, "Review", " for");
		await expect(codeBlock).toBeDisabled();
		await input.press("Tab");
		await expect(hint).toContainText("slot 2/2");
		await expect(codeBlock).toBeDisabled();

		await page.getByTestId("composer-preview-toggle").click();
		await expect(page.getByTestId("composer-preview-text")).toHaveText(
			"Review **watcher.ts** for issues, focusing on src/.",
		);
		await page.keyboard.press("Escape");
		await expect(input).toBeFocused();
		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Review **watcher.ts** for issues, focusing on src/.");
		await expect(hint).not.toBeVisible();

		await input.fill("first\nsecond");
		await setComposerSelection(input, 0, "first\nsecond".length);
		await expect(codeBlock).toBeEnabled();
	});

	test("in a slot session the Insert menu offers only the formula, whose delimiters stay outside the slot; the lists and the table return when the session ends", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill("/rev");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		const hint = page.getByTestId("slot-hint");
		await expect(hint).toContainText("slot 1/2");
		const menu = page.getByTestId("composer-insert-menu");
		const structural = ["bulletList", "orderedList", "taskList", "table"];
		await page.getByTestId("composer-insert").click();
		for (const kind of structural)
			await expect(menu.getByTestId(`composer-insert-${kind}`)).toHaveAttribute(
				"aria-disabled",
				"true",
			);
		await expect(menu.getByTestId("composer-insert-formula")).not.toHaveAttribute(
			"aria-disabled",
			"true",
		);
		await menu.getByTestId("composer-insert-formula").click();
		await expect(menu).toHaveCount(0);
		await expect(input).toBeFocused();
		await expect(hint).toContainText("slot 1/2");
		await page.keyboard.type("x^2");
		await expectComposerText(input, /^Review \$\$x\^2\$\$ for issues, focusing on src\/\.\s*$/);
		await input.press("Tab");
		await expect(hint).toContainText("slot 2/2");
		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Review $$x^2$$ for issues, focusing on src/.");
		await expect(hint).not.toBeVisible();

		await input.fill("plain");
		await page.getByTestId("composer-insert").click();
		for (const kind of structural)
			await expect(menu.getByTestId(`composer-insert-${kind}`)).not.toHaveAttribute(
				"aria-disabled",
				"true",
			);
		await page.keyboard.press("Escape");
		await expect(input).toBeFocused();
	});

	test("a template file added outside the app appears on the next menu open", async ({ page }) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		const rows = page.locator('[data-testid="slash-command"][data-source="prompt"]');
		const freshFile = join(E2E_PI_AGENT_DIR, "prompts", "freshly-added.md");

		try {
			await input.fill("/rev");
			await expect(rows.filter({ hasText: "/review" })).toBeVisible();
			await input.fill("/freshly");
			await expect(rows).toHaveCount(0);

			writeFileSync(freshFile, "---\ndescription: Added outside the app\n---\nFresh body $1\n");

			await input.fill("");
			await input.fill("/freshly");
			await expect(rows.filter({ hasText: "/freshly-added" })).toBeVisible();
		} finally {
			rmSync(freshFile, { force: true });
		}
	});

	test("slots inside a live table cell keep Tab for the slots, fill the cells exactly and send the literal table", async ({
		page,
	}) => {
		const file = join(E2E_PI_AGENT_DIR, "prompts", "tabled.md");
		writeFileSync(
			file,
			`---\ndescription: A table with slots\nargument-hint: "[case] [status]"\n---\n| Case | Expected |\n|---|---|\n| $1 | \${2:-ok} |\n`,
		);
		try {
			await openWorkspaceChat(page);
			const input = page.getByTestId("chat-input");
			await input.fill("/tabled");
			await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
			const hint = page.getByTestId("slot-hint");
			await expect(hint).toContainText("slot 1/2");
			await expect(input.locator("[data-composer-table]")).toHaveAttribute("role", "table");
			const tableActions = page.getByTestId("composer-table-bar").getByRole("button");
			await expect(tableActions).toHaveCount(9);
			for (const action of await tableActions.all()) await expect(action).toBeDisabled();
			const first = await readSelection(input);
			expect(first.value.slice(first.start, first.end)).toBe("⟨case⟩");
			await page.keyboard.type("login");
			await input.press("Tab");
			await expect(hint).toContainText("slot 2/2");
			const second = await readSelection(input);
			expect(second.value.slice(second.start, second.end)).toBe("ok");
			await page.keyboard.type("200");
			await input.press("Shift+Tab");
			await expect(hint).toContainText("slot 1/2");
			await input.press("ControlOrMeta+Enter");
			await expectPromptSent(page, "| Case | Expected |\n|---|---|\n| login | 200 |");
		} finally {
			rmSync(file, { force: true });
		}
	});

	test("a code language changed while the first slot is selected keeps both slots exact, so send strips their markers", async ({
		page,
	}) => {
		const file = join(E2E_PI_AGENT_DIR, "prompts", "fenced.md");
		writeFileSync(file, FENCED_TEMPLATE);
		try {
			await openWorkspaceChat(page);
			const input = page.getByTestId("chat-input");
			await input.fill("/fenced");
			await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
			const hint = page.getByTestId("slot-hint");
			await expect(hint).toContainText("slot 1/2");
			const picked = await readSelection(input);
			expect(picked).toMatchObject({ start: 6, end: 12 });
			await input.getByTestId("composer-code-language").click();
			await page.getByRole("menuitemradio", { name: "Plain text" }).click();
			await expect(input).toBeFocused();
			await expect(input.getByTestId("composer-code-language")).toHaveText("text");
			await expect(hint).toContainText("slot 1/2");
			await page.getByTestId("chat-send").click();
			await expectPromptSent(
				page,
				"Check here\n```text\nlog(123)\n```\n- [ ] keep\nPlease review .",
			);
		} finally {
			rmSync(file, { force: true });
		}
	});

	test("a value typed after picking a code language with the pointer while the first slot is selected fills that slot, through undo and redo, and the send carries it in both slots", async ({
		page,
	}) => {
		const file = join(E2E_PI_AGENT_DIR, "prompts", "fencedvalue.md");
		writeFileSync(file, FENCED_TEMPLATE);
		try {
			const input = await pickFencedTemplate(page, "fencedvalue");
			const first = input.locator("> *").first();
			expect(await readSelection(input)).toMatchObject({ start: 6, end: 12 });
			await input.getByTestId("composer-code-language").click();
			await page.getByRole("menuitemradio", { name: "Plain text" }).click();
			await expect(input).toBeFocused();
			await expect(input.getByTestId("composer-code-language")).toHaveText("text");
			await expect.poll(() => composerSelection(input)).toEqual({ start: 6, end: 12 });
			await page.keyboard.type("Widget");
			await expect(first).toHaveText("Check Widget here");
			await expect.poll(() => composerSelection(input)).toEqual({ start: 12, end: 12 });
			await input.press("ControlOrMeta+z");
			await expect(first).toHaveText("Check ⟨name⟩ here");
			await expect.poll(() => composerSelection(input)).toEqual({ start: 6, end: 12 });
			await expect(input.getByTestId("composer-code-language")).toHaveText("text");
			await input.press("ControlOrMeta+Shift+z");
			await expect(first).toHaveText("Check Widget here");
			await page.getByTestId("chat-send").click();
			await expectPromptSent(
				page,
				"Check Widget here\n```text\nlog(123)\n```\n- [ ] keep\nPlease review Widget.",
			);
		} finally {
			rmSync(file, { force: true });
		}
	});

	test("a caret outside the slots keeps its place, moved by the longer tag, when the picker closes with Escape or picks by keyboard, so typing lands there", async ({
		page,
	}) => {
		const file = join(E2E_PI_AGENT_DIR, "prompts", "fencedcaret.md");
		writeFileSync(file, FENCED_TEMPLATE);
		try {
			const input = await pickFencedTemplate(page, "fencedcaret");
			const tail = input.locator("> *").nth(2);
			const language = input.getByTestId("composer-code-language");
			await expect(tail).toHaveJSProperty("textContent", "- [ ] keep\nPlease review ⟨name⟩.");
			const caret = await caretAfter(input, "keep");

			await language.click();
			await expect(page.getByRole("menu")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByRole("menu")).toHaveCount(0);
			await expect(input).toBeFocused();
			await expect
				.poll(() => composerSelection(input))
				.toEqual({
					start: caret,
					end: caret,
				});

			await language.click();
			await page.keyboard.press("ArrowDown");
			await expect(page.getByRole("menuitemradio", { name: "Plain text" })).toBeFocused();
			await page.keyboard.press("Enter");
			await expect(language).toHaveText("text");
			await expect(input).toBeFocused();
			await expect
				.poll(() => composerSelection(input))
				.toEqual({
					start: caret + 2,
					end: caret + 2,
				});
			await page.keyboard.type(" it");
			await expect(tail).toHaveJSProperty("textContent", "- [ ] keep it\nPlease review ⟨name⟩.");
			await page.getByTestId("chat-send").click();
			await expectPromptSent(
				page,
				"Check here\n```text\nlog(123)\n```\n- [ ] keep it\nPlease review .",
			);
		} finally {
			rmSync(file, { force: true });
		}
	});

	test("a table pasted into a line-start slot, which lazily takes in the next line, still strips the later marker on send", async ({
		page,
	}) => {
		await withBlockTemplate(page, "tablepaste", "Data:\n$1\nOwner: $2.", async (input) => {
			await pasteText(input, "| a | b |\n|---|---|\n| 1 | 2 |");
			await expect(input.locator("[data-composer-table]")).toHaveCount(1);
			await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
			await page.getByTestId("chat-send").click();
			await expectPromptSent(page, "Data:\n| a | b |\n|---|---|\n| 1 | 2 |\nOwner: .");
		});
	});

	test("an unclosed fence pasted into a slot, which swallows the next line, still strips the later marker on send", async ({
		page,
	}) => {
		await withBlockTemplate(page, "fencepaste", "Review:\n$1\nFocus on $2.", async (input) => {
			await pasteText(input, "```js\nlog(1)");
			await expect(input.getByTestId("composer-code-language")).toHaveCount(1);
			await page.getByTestId("chat-send").click();
			await expectPromptSent(page, "Review:\n```js\nlog(1)\nFocus on .");
		});
	});

	for (const [name, body, sent] of [
		["fencetyped", "Review:\n$1\nFocus on $2.", "Review:\n```\nFocus on ."],
		["leadfence", "$1\nFocus on $2.", "```\nFocus on ."],
	] as const) {
		test(`a fence opener typed into ${name === "leadfence" ? "the first-line" : "a later-line"} slot keeps the session and strips the swallowed marker on send`, async ({
			page,
		}) => {
			await withBlockTemplate(page, name, body, async (input) => {
				await page.keyboard.type("```");
				await expect(input.getByTestId("composer-code-language")).toHaveCount(1);
				await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
				await page.getByTestId("chat-send").click();
				await expectPromptSent(page, sent);
			});
		});
	}

	test("a delete from after one slot into a fenced block keeps both slots, so send strips both markers", async ({
		page,
	}) => {
		await withBlockTemplate(
			page,
			"crossdelete",
			"Check $1 here\n```js\nlog(1)\n```\nPlease review $2.",
			async (input) => {
				const from = await domOffset(input, " here");
				await setComposerSelection(input, from, await domOffset(input, "log(1)"));
				await input.press("Backspace");
				await expect(input.locator("> *").first()).toHaveText("Check ⟨a⟩log(1)");
				await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
				await page.getByTestId("chat-send").click();
				await expectPromptSent(page, "Check log(1)\n```\nPlease review .");
			},
		);
	});

	test("a delete across a fenced block from one marker up to the next, whose edges match, strips the surviving marker on send", async ({
		page,
	}) => {
		await withBlockTemplate(
			page,
			"markerdelete",
			"Check $1 here\n```js\nlog(1)\n```\n$2 done.",
			async (input) => {
				await selectTexts(input, "⟨a⟩", "⟨b⟩");
				await input.press("Backspace");
				await expect(input).toHaveJSProperty("textContent", "Check ⟨b⟩ done.");
				await page.getByTestId("chat-send").click();
				await expectPromptSent(page, "Check done.");
			},
		);
	});

	test("typing after ArrowRight-collapsing the marker selection is never deleted by the send", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rev");
		const rows = page.locator('[data-testid="slash-command"][data-source="prompt"]');
		await rows.first().click();
		await expectComposerText(input, /^Review ⟨file⟩ for issues, focusing on src\/\.\s*$/);
		await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");

		await input.press("ArrowRight");
		const sel = await readSelection(input);
		expect(sel.start).toBe(sel.end);
		expect(sel.value.slice(0, sel.start).endsWith("⟨file⟩")).toBe(true);

		await page.keyboard.type("server.ts");
		await page.getByTestId("chat-send").click();

		await expectPromptSent(page, "Review ⟨file⟩server.ts for issues, focusing on src/.");
	});

	test("tabbing out of a filled slot mirrors its text into a sibling sharing its group", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rena");
		const rows = page.locator('[data-testid="slash-command"][data-source="prompt"]');
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText("/rename");

		await rows.first().click();
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);

		const hint = page.getByTestId("slot-hint");
		await expect(hint).toContainText("slot 1/2");
		const sel1 = await readSelection(input);
		expect(sel1.value.slice(sel1.start, sel1.end)).toBe("⟨name⟩");

		await page.keyboard.type("Widget");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);

		await input.press("Tab");
		await expect(hint).toContainText("slot 2/2");
		await expectComposerText(input, /^Rename Widget and update every Widget reference\.\s*$/);
		const sel2 = await readSelection(input);
		expect(sel2.value.slice(sel2.start, sel2.end)).toBe("Widget");

		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Rename Widget and update every Widget reference.");
	});

	async function pickRename(page: Page, input: Locator): Promise<void> {
		await input.fill("/rena");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);
	}

	test("undo and redo across a mirroring Tab restore the slot ranges, active slot and fill state", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);
		const hint = page.getByTestId("slot-hint");
		const highlights = input.getByTestId("slot-highlight");

		await page.keyboard.type("Widget");
		await input.press("Tab");
		await expectComposerText(input, /^Rename Widget and update every Widget reference\.\s*$/);

		await input.press("ControlOrMeta+z");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);
		await expect(hint).toContainText("slot 1/2");
		await expect(highlights.nth(0)).toHaveText("Widget");
		await expect(highlights.nth(0)).toHaveAttribute("data-slot-state", "active");
		await expect(highlights.nth(1)).toHaveText("⟨name⟩");
		await expect(highlights.nth(1)).toHaveAttribute("data-slot-state", "unfilled");

		await input.press("ControlOrMeta+Shift+z");
		await expectComposerText(input, /^Rename Widget and update every Widget reference\.\s*$/);
		await expect(hint).toContainText("slot 2/2");
		await expect(highlights.nth(0)).toHaveAttribute("data-slot-state", "filled");
		await expect(highlights.nth(1)).toHaveText("Widget");
		await expect(highlights.nth(1)).toHaveAttribute("data-slot-state", "active");

		await input.press("ControlOrMeta+z");
		await expect(hint).toContainText("slot 1/2");
		await input.press("Enter");
		await expectPromptSent(page, "Rename Widget and update every Widget reference.");
	});

	test("undoing grouped slot typing restores the untouched markers the send strips", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);

		await page.keyboard.type("Widget");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);
		await input.press("ControlOrMeta+z");
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);
		await expect(input.getByTestId("slot-highlight").nth(0)).toHaveAttribute(
			"data-slot-state",
			"active",
		);

		await input.press("Enter");
		await expectPromptSent(page, "Rename and update every reference.");
	});

	test("a slot dismissed after undo stays dismissed through redo and undo, so the send keeps its markers", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		const hint = page.getByTestId("slot-hint");
		await pickRename(page, input);

		await page.keyboard.type("Widget");
		await input.press("ControlOrMeta+z");
		await expect(hint).toContainText("slot 1/2");
		await input.press("Escape");
		await expect(hint).not.toBeVisible();
		await input.press("ControlOrMeta+Shift+z");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);
		await input.press("ControlOrMeta+z");
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);
		await expect(hint).not.toBeVisible();
		await expect(input.getByTestId("slot-highlight")).toHaveCount(0);

		await input.press("Enter");
		const prompts = sentPromptTexts.get(page) ?? [];
		await expect
			.poll(() => prompts.at(-1)?.trimEnd())
			.toBe("Rename ⟨name⟩ and update every ⟨name⟩ reference.");
	});

	test("re-picking a template over a dismissed copy keeps the new slot session through undo", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		const hint = page.getByTestId("slot-hint");
		await pickRename(page, input);
		await input.press("Escape");
		await expect(hint).not.toBeVisible();

		await input.press("ControlOrMeta+a");
		await page.keyboard.type("/rena");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);
		await expect(hint).toContainText("slot 1/2");
		await page.keyboard.type("Widget");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);
		await input.press("ControlOrMeta+z");
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);
		await expect(hint).toContainText("slot 1/2");

		await input.press("Enter");
		await expectPromptSent(page, "Rename and update every reference.");
	});

	test("undoing the mirror of a folded paste keeps one copy per slot in the send", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);
		const log = Array.from({ length: 12 }, (_, i) => `log line ${i + 1}`).join("\n");

		await input.evaluate((field, text) => {
			const data = new DataTransfer();
			data.setData("text/plain", text);
			field.dispatchEvent(
				new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
			);
		}, log);
		await expect(input.locator("[data-composer-chip]")).toHaveCount(1);
		await input.press("Tab");
		await expect(input.locator("[data-composer-chip]")).toHaveCount(2);

		await input.press("ControlOrMeta+z");
		await expect(input.locator("[data-composer-chip]")).toHaveCount(1);
		await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
		await input.press("Enter");
		await expectPromptSent(page, `Rename ${log} and update every ${log} reference.`);
	});

	test("an untouched marker removed at send keeps the indentation of a folded paste right after it", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);
		const log = Array.from({ length: 12 }, (_, i) => `  log line ${i + 1}`).join("\n");
		await setComposerSelection(input, "Rename ⟨name⟩ and update every ⟨name⟩".length);
		await input.evaluate((field, text) => {
			const data = new DataTransfer();
			data.setData("text/plain", text);
			field.dispatchEvent(
				new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
			);
		}, log);
		await expect(input.locator('[data-composer-chip="paste"]')).toHaveCount(1);
		await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
		await input.press("Enter");
		await expectPromptSent(page, `Rename and update every ${log} reference.`);
	});

	test("the slot highlights tint each gap and track the active slot as Tab steps through", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rena");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);

		const highlights = input.getByTestId("slot-highlight");
		await expect(highlights).toHaveCount(2);
		await expect(highlights.nth(0)).toHaveText("⟨name⟩");
		await expect(highlights.nth(1)).toHaveText("⟨name⟩");
		await expect(highlights.nth(0)).toHaveAttribute("data-slot-state", "active");
		await expect(highlights.nth(1)).toHaveAttribute("data-slot-state", "unfilled");

		await page.keyboard.type("Widget");
		await input.press("Tab");
		await expect(highlights.nth(0)).toHaveAttribute("data-slot-state", "filled");
		await expect(highlights.nth(1)).toHaveAttribute("data-slot-state", "active");

		await page.getByTestId("chat-send").click();
		await expect(highlights).toHaveCount(0);
	});

	test("slot highlights stay on their decorated text through dynamic geometry and capped scrolling", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rena");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);
		await page.keyboard.insertText("Widget ".repeat(300));
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-expanded", "true");

		const highlights = input.getByTestId("slot-highlight");
		await expect(highlights).toHaveCount(2);
		await expect(highlights.nth(0)).toHaveText("Widget ".repeat(300));
		const slot = highlights.nth(1);
		await expect(slot).toHaveText("⟨name⟩");
		const geometry = await input.evaluate((element) => {
			const inputRect = element.getBoundingClientRect();
			return {
				input: { x: inputRect.x, y: inputRect.y, width: inputRect.width, height: inputRect.height },
				scrollHeight: element.scrollHeight,
				clientHeight: element.clientHeight,
			};
		});
		expect(geometry.input.height).toBeGreaterThan(108);
		expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight);
		await input.evaluate((element) => {
			element.scrollTop = 0;
			element.dispatchEvent(new Event("scroll"));
		});
		await expect.poll(() => input.evaluate((element) => element.scrollTop)).toBe(0);
		const before = await slot.boundingBox();
		if (!before) throw new Error("slot highlight has no layout box");

		await input.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
			element.dispatchEvent(new Event("scroll"));
		});
		await expect.poll(() => input.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
		const scrolled = await input.evaluate((element) => element.scrollTop);
		const after = await slot.boundingBox();
		if (!after) throw new Error("slot highlight has no layout box");
		expect(Math.abs(before.y - after.y - scrolled)).toBeLessThanOrEqual(1);
		expect(Math.abs(before.x - after.x)).toBeLessThanOrEqual(1);
		expect(after.x).toBeGreaterThanOrEqual(geometry.input.x);
		expect(after.x + after.width).toBeLessThanOrEqual(geometry.input.x + geometry.input.width);
		expect(after.y).toBeGreaterThanOrEqual(geometry.input.y);
		expect(after.y + after.height).toBeLessThanOrEqual(geometry.input.y + geometry.input.height);
	});

	test("sending directly (no Tab) still mirrors a filled slot's text into its same-group sibling", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rena");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);

		await page.keyboard.type("Widget");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);

		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Rename Widget and update every Widget reference.");
	});

	test("bolding a selection that ends with a filled slot keeps the slot enclosed, so the send mirrors exactly its value", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);
		await page.keyboard.type("Widget");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);
		await setComposerSelection(input, 0, "Rename Widget".length);
		await input.press("ControlOrMeta+Shift+b");
		await expectComposerText(
			input,
			/^\*\*Rename Widget\*\* and update every ⟨name⟩ reference\.\s*$/,
		);
		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "**Rename Widget** and update every Widget reference.");
	});

	test("a bold pair toggled on a caret at a filled slot's end joins the slot with the text typed between its delimiters, so the send mirrors both", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);
		await page.keyboard.type("Widget");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);
		await input.press("ControlOrMeta+Shift+b");
		await page.keyboard.type("b");
		await expectComposerText(
			input,
			/^Rename Widget\*\*b\*\* and update every ⟨name⟩ reference\.\s*$/,
		);
		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Rename Widget**b** and update every Widget**b** reference.");
	});

	test("typing into a marker cleared with Backspace fills the slot from its first character, so the send mirrors the whole value", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);
		await input.press("Backspace");
		await expectComposerText(input, /^Rename {2}and update every ⟨name⟩ reference\.\s*$/);
		await page.keyboard.type("Widget");
		await expectComposerText(input, /^Rename Widget and update every ⟨name⟩ reference\.\s*$/);
		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Rename Widget and update every Widget reference.");
	});

	test("typing into an empty default fills it from its first character, so the send mirrors the value into its group-mate", async ({
		page,
	}) => {
		await withDefaultsTemplate(page, `Name \${1:-} then \${1:-} again.`, async (input) => {
			await expectComposerText(input, /^Name {2}then {2}again\.\s*$/);
			await page.keyboard.type("Widget");
			await expectComposerText(input, /^Name Widget then {2}again\.\s*$/);
			await page.getByTestId("chat-send").click();
			await expectPromptSent(page, "Name Widget then Widget again.");
		});
	});

	for (const [order, keys] of [
		["first", ["x", "Tab", "y"]],
		["second", ["Tab", "y", "Shift+Tab", "x"]],
	] as const) {
		test(`zero-gap empty defaults keep each typed value in template order when the ${order} slot is filled first`, async ({
			page,
		}) => {
			await withDefaultsTemplate(page, `Make \${1:-}\${2:-} now.`, async (input) => {
				for (const key of keys) {
					if (key.length === 1) await page.keyboard.type(key);
					else await input.press(key);
				}
				await expectComposerText(input, /^Make xy now\.\s*$/);
				await page.getByTestId("chat-send").click();
				await expectPromptSent(page, "Make xy now.");
			});
		});
	}

	for (const [name, keys, shown, text, selected, sent] of [
		[
			"Tab copies it exactly into the empty group-mate",
			[],
			"slot 2/2",
			/^Name Widget then Widget again\.\s*$/,
			{ start: 17, end: 23 },
			"Name Widget then Widget again.",
		],
		[
			"a second Tab keeps both copies exact",
			["Tab"],
			"slot 1/2",
			/^Name Widget then Widget again\.\s*$/,
			{ start: 5, end: 11 },
			"Name Widget then Widget again.",
		],
		[
			"a value typed over the selected copy replaces both",
			["Gadget"],
			"slot 2/2",
			/^Name Widget then Gadget again\.\s*$/,
			{ start: 23, end: 23 },
			"Name Gadget then Gadget again.",
		],
	] as const) {
		test(`after a value is typed into an empty default, ${name} in the send`, async ({ page }) => {
			await withDefaultsTemplate(page, `Name \${1:-} then \${1:-} again.`, async (input) => {
				await page.keyboard.type("Widget");
				await input.press("Tab");
				await expectComposerText(input, /^Name Widget then Widget again\.\s*$/);
				expect(await readSelection(input)).toMatchObject({ start: 17, end: 23 });
				for (const key of keys) {
					if (key === "Tab") await input.press(key);
					else await page.keyboard.type(key);
				}
				await expect(page.getByTestId("slot-hint")).toContainText(shown);
				await expectComposerText(input, text);
				expect(await readSelection(input)).toMatchObject(selected);
				await page.getByTestId("chat-send").click();
				await expectPromptSent(page, sent);
			});
		});
	}

	test("a cleared marker mirrored empty on Tab, refilled after Shift+Tab, is copied exactly on the next Tab", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await pickRename(page, input);
		await input.press("Backspace");
		await input.press("Tab");
		await expectComposerText(input, /^Rename {2}and update every {2}reference\.\s*$/);
		await input.press("Shift+Tab");
		await expect(page.getByTestId("slot-hint")).toContainText("slot 1/2");
		await page.keyboard.type("Widget");
		await input.press("Tab");
		await expectComposerText(input, /^Rename Widget and update every Widget reference\.\s*$/);
		const copy = await readSelection(input);
		expect(copy.value.slice(copy.start, copy.end)).toBe("Widget");
		expect(copy.start).toBe("Rename Widget and update every ".length);
		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Rename Widget and update every Widget reference.");
	});

	test("differing per-occurrence defaults stay independent through Tab and a direct Send (no edit)", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/def");
		const rows = page.locator('[data-testid="slash-command"][data-source="prompt"]');
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText("/defaults");

		await rows.first().click();
		await expectComposerText(input, /^foo versus bar\s*$/);
		const hint = page.getByTestId("slot-hint");
		await expect(hint).toContainText("slot 1/2");

		await input.press("Tab");
		await expect(hint).toContainText("slot 2/2");
		await expectComposerText(input, /^foo versus bar\s*$/);

		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "foo versus bar");
	});

	test("editing one default occurrence provides the argument and mirrors it into the group-mate on Tab", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/def");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expectComposerText(input, /^foo versus bar\s*$/);

		const sel = await readSelection(input);
		expect(sel.value.slice(sel.start, sel.end)).toBe("foo");
		await page.keyboard.type("cats");
		await expectComposerText(input, /^cats versus bar\s*$/);

		await input.press("Tab");
		await expectComposerText(input, /^cats versus cats\s*$/);

		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "cats versus cats");
	});

	test("Escape ends the session and leaves the text as-is", async ({ page }) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill("/rev");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();

		const hint = page.getByTestId("slot-hint");
		await expect(hint).toBeVisible();
		const before = await composerText(input);

		await input.press("Escape");
		await expect(hint).not.toBeVisible();
		expect(await composerText(input)).toBe(before);
	});

	test("a wholesale replacement of the draft ends the session instead of tracking a meaningless range", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill("/rev");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expect(page.getByTestId("slot-hint")).toBeVisible();

		await input.fill("something completely different");
		await expect(page.getByTestId("slot-hint")).not.toBeVisible();
		await expectComposerText(input, "something completely different");
	});

	test("picking a template replaces whatever draft was already there", async ({ page }) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill("leftover draft text");
		await input.fill("/rev");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();

		await expectComposerText(input, /^Review/);
		expect(await composerText(input)).not.toContain("leftover draft text");
	});

	test("the merged menu still shows non-template commands", async ({ page }) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");
		await input.fill("/skill:spec-graph");
		const row = page.locator('[data-testid="slash-command"][data-source="skill"]');
		await expect(row).toHaveCount(1);
		await expect(row).toContainText("skill:spec-graph");
	});

	test("filling an unfilled slot across several keystrokes never steals characters from a zero-gap sibling", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/adj");
		const rows = page.locator('[data-testid="slash-command"][data-source="prompt"]');
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText("/adjacent");

		await rows.first().click();
		await expectComposerText(input, /^⟨arg1⟩⟨arg2⟩\s*$/);

		const hint = page.getByTestId("slot-hint");
		await expect(hint).toContainText("slot 1/2");
		const sel1 = await readSelection(input);
		expect(sel1.value.slice(sel1.start, sel1.end)).toBe("⟨arg1⟩");

		await page.keyboard.type("hello");
		await expectComposerText(input, /^hello⟨arg2⟩\s*$/);

		await input.press("Tab");
		await expect(hint).toContainText("slot 2/2");
		const sel2 = await readSelection(input);
		expect(sel2.value.slice(sel2.start, sel2.end)).toBe("⟨arg2⟩");

		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "hello");
	});

	test("sending with a live unfilled marker strips it and collapses the doubled space to exactly one", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rev");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		await expectComposerText(input, /^Review ⟨file⟩ for issues, focusing on src\/\.\s*$/);

		await page.getByTestId("chat-send").click();
		await expectPromptSent(page, "Review for issues, focusing on src/.");
	});

	test("Escape closes the history overlay without ending an active slot session", async ({
		page,
	}) => {
		await openWorkspaceChat(page);
		const input = page.getByTestId("chat-input");

		await input.fill("/rev");
		await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
		const hint = page.getByTestId("slot-hint");
		await expect(hint).toContainText("slot 1/2");
		const draft = await composerText(input);

		await page.keyboard.press("Control+r");
		const overlay = page.getByTestId("history-overlay");
		await expect(overlay).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(overlay).toBeHidden();

		await expectComposerText(input, draft);
		await expect(hint).toContainText("slot 1/2");
		await expect(input).toBeFocused();
		const restored = await readSelection(input);
		expect(restored.value.slice(restored.start, restored.end)).toBe("⟨file⟩");
		await page.keyboard.type("watcher.ts");
		await expectComposerText(input, /^Review watcher\.ts for issues, focusing on src\/\.\s*$/);

		await input.press("Tab");
		await expect(hint).toContainText("slot 2/2");

		await input.press("Escape");
		await expect(hint).toHaveCount(0);
		await input.fill("");
	});
});
