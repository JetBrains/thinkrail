import { expect, type Locator } from "@playwright/test";

export interface ComposerSelection {
	start: number;
	end: number;
}

export async function expectComposerText(
	input: Locator,
	expected: string | RegExp,
	options?: { timeout?: number },
): Promise<void> {
	if (typeof expected === "string") {
		await expect(input).toHaveJSProperty("textContent", expected, options);
	} else {
		await expect(input).toHaveText(expected, options);
	}
}

export function composerText(input: Locator): Promise<string> {
	return input.evaluate((field) => field.textContent ?? "");
}

export function composerSelection(input: Locator): Promise<ComposerSelection | null> {
	return input.evaluate((field) => {
		const selection = field.ownerDocument.getSelection();
		if (!selection?.rangeCount) return null;
		const range = selection.getRangeAt(0);
		if (!field.contains(range.startContainer) || !field.contains(range.endContainer)) return null;
		const offset = (node: Node, at: number) => {
			const prefix = field.ownerDocument.createRange();
			prefix.selectNodeContents(field);
			prefix.setEnd(node, at);
			const text = prefix.cloneContents();
			for (const chip of text.querySelectorAll('[contenteditable="false"]')) chip.remove();
			return text.textContent?.length ?? 0;
		};
		return {
			start: offset(range.startContainer, range.startOffset),
			end: offset(range.endContainer, range.endOffset),
		};
	});
}

export async function setComposerSelection(
	input: Locator,
	start: number,
	end = start,
): Promise<void> {
	await input.evaluate(
		async (field, { start, end }) => {
			const walker = field.ownerDocument.createTreeWalker(field, NodeFilter.SHOW_TEXT);
			const texts: Text[] = [];
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				if (node instanceof Text && !node.parentElement?.closest('[contenteditable="false"]')) {
					texts.push(node);
				}
			}
			const point = (offset: number): [Node, number] => {
				let rest = offset;
				for (const text of texts) {
					if (rest <= text.length) return [text, rest];
					rest -= text.length;
				}
				if (offset > 0) throw new Error(`offset ${offset} is outside the draft`);
				return [field.firstElementChild ?? field, 0];
			};
			const [anchor, anchorOffset] = point(start);
			const [focus, focusOffset] = point(end);
			if (field instanceof HTMLElement) field.focus();
			field.ownerDocument
				.getSelection()
				?.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
			await new Promise((resolve) => setTimeout(resolve, 0));
		},
		{ start, end },
	);
	await expect
		.poll(() => composerSelection(input))
		.toEqual({ start: Math.min(start, end), end: Math.max(start, end) });
}

export async function copyComposerText(input: Locator): Promise<string> {
	await input.press("ControlOrMeta+a");
	return input.evaluate((field) => {
		const data = new DataTransfer();
		field.dispatchEvent(
			new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
		);
		return data.getData("text/plain");
	});
}
