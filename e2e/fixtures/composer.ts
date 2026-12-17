import { expect, type Locator, type Page } from "@playwright/test";

export interface ComposerSelection {
	start: number;
	end: number;
}

export async function expectComposerText(
	input: Locator,
	expected: string | RegExp,
	options?: { timeout?: number },
): Promise<void> {
	if (typeof expected === "string")
		await expect.poll(() => composerText(input), options).toBe(expected);
	else await expect(input).toHaveText(expected, options);
}

export function composerText(input: Locator): Promise<string> {
	return input.evaluate((field) => {
		let text = "";
		let line = false;
		for (const child of field.childNodes) {
			const isLine = child instanceof Element && child.matches("[data-composer-line]");
			if (isLine && line) text += "\n";
			const shown = child.cloneNode(true);
			if (shown instanceof Element)
				for (const formula of shown.querySelectorAll("[data-composer-math]")) formula.remove();
			text += shown.textContent ?? "";
			line = isLine;
		}
		return text;
	});
}

export function composerSelection(input: Locator): Promise<ComposerSelection | null> {
	return input.evaluate((field) => {
		const selection = field.ownerDocument.getSelection();
		if (!selection?.rangeCount) return null;
		const range = selection.getRangeAt(0);
		if (!field.contains(range.startContainer) || !field.contains(range.endContainer)) return null;
		const isLine = (node: Node) => node instanceof Element && node.matches("[data-composer-line]");
		const breaks = (until: number) => {
			let count = 0;
			for (let index = 1; index < until; index++) {
				const previous = field.childNodes[index - 1];
				const current = field.childNodes[index];
				if (previous && current && isLine(previous) && isLine(current)) count++;
			}
			return count;
		};
		const offset = (node: Node, at: number) => {
			const prefix = field.ownerDocument.createRange();
			prefix.selectNodeContents(field);
			prefix.setEnd(node, at);
			const text = prefix.cloneContents();
			for (const chip of text.querySelectorAll('[contenteditable="false"]')) chip.remove();
			let block: Node = node;
			while (block.parentNode && block.parentNode !== field) block = block.parentNode;
			const index = node === field ? at : Array.prototype.indexOf.call(field.childNodes, block) + 1;
			return (text.textContent?.length ?? 0) + breaks(index);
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
			const isLine = (node: Node | undefined) =>
				node instanceof Element && node.matches("[data-composer-line]");
			const points: { node: Node; length: number }[] = [];
			field.childNodes.forEach((block, index) => {
				if (index > 0 && isLine(block) && isLine(field.childNodes[index - 1]))
					points.push({ node: block, length: -1 });
				const walker = field.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
				const before = points.length;
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					if (node instanceof Text && !node.parentElement?.closest('[contenteditable="false"]'))
						points.push({ node, length: node.length });
				}
				if (points.length === before && isLine(block)) points.push({ node: block, length: 0 });
			});
			const hidden = (node: Node) =>
				node instanceof Text && !!node.parentElement && !node.parentElement.getClientRects().length;
			const outside = (text: Node, after: boolean): [Node, number] => {
				const element = text.parentNode ?? field;
				const parent = element.parentNode ?? field;
				const index = Array.prototype.indexOf.call(parent.childNodes, element);
				return [parent, index + (after ? 1 : 0)];
			};
			const point = (offset: number): [Node, number] => {
				let rest = offset;
				for (const [index, { node, length }] of points.entries()) {
					if (length < 0) {
						rest--;
						continue;
					}
					if (rest > length) {
						rest -= length;
						continue;
					}
					if (!hidden(node) || (rest > 0 && rest < length)) return [node, rest];
					const next = points[index + 1];
					if (rest === length && next && next.length >= 0 && !hidden(next.node))
						return [next.node, 0];
					return outside(node, rest === length);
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

export async function settledComposer(page: Page, width: number): Promise<void> {
	await page.getByTestId("chat-composer").evaluate(async (root, viewport) => {
		const geometry = () =>
			[root, ...root.querySelectorAll("button, [data-testid=chat-input], [data-code-header]")]
				.map((element) => {
					const { x, y, width, height } = element.getBoundingClientRect();
					return `${x},${y},${width},${height}`;
				})
				.join(" ");
		let previous = "";
		let stableFrames = 0;
		for (let frame = 0; frame < 120; frame += 1) {
			await new Promise(requestAnimationFrame);
			const current = window.innerWidth === viewport ? geometry() : "";
			stableFrames = current && current === previous ? stableFrames + 1 : 0;
			if (stableFrames >= 4) return;
			previous = current;
		}
		throw new Error(`the composer did not settle at ${viewport}px`);
	}, width);
}
