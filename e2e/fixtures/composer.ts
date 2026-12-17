import { expect, type Locator, type Page } from "@playwright/test";

export interface ComposerSelection {
	start: number;
	end: number;
}

/**
 * The draft as the chat sends it: text verbatim (in the Rich view a line- or chip-leading `•` as `-`), a
 * `<br>` as a newline, a file or command chip as its trigger and value, a pull request or paste chip as its
 * value alone.
 */
export function composerText(input: Locator): Promise<string> {
	return input.evaluate((field) => {
		const chips: string[] = [];
		const visit = (node: Node): string => {
			if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
			if (!(node instanceof HTMLElement)) return "";
			const trigger = node.getAttribute("data-chip-trigger");
			if (trigger !== null) {
				const value = node.getAttribute("data-chip-value") ?? "";
				chips.push(trigger === "#" || trigger === "¶" ? value : `${trigger}${value}`);
				return "\uFFFC";
			}
			if (node.tagName === "BR") return node.hasAttribute("data-sentinel") ? "" : "\n";
			return [...node.childNodes].map(visit).join("");
		};
		const shown = [...field.childNodes].map(visit).join("");
		const rich = field.closest("[data-view]")?.getAttribute("data-view") !== "raw";
		let chip = 0;
		return (rich ? shown.replace(/(^|\n|\uFFFC)([ \t]*)•(?= )/g, "$1$2-") : shown).replace(
			/\uFFFC/g,
			() => chips[chip++] ?? "",
		);
	});
}

export async function expectComposerText(
	input: Locator,
	expected: string | RegExp,
	options?: { timeout?: number },
): Promise<void> {
	const text = expect.poll(() => composerText(input), options);
	if (typeof expected === "string") await text.toBe(expected);
	else await text.toMatch(expected);
}

/** The selection in source offsets, or null when it is not inside the field. */
export function composerSelection(input: Locator): Promise<ComposerSelection | null> {
	return input.evaluate((field) => {
		const selection = field.ownerDocument.getSelection();
		if (!selection?.rangeCount) return null;
		const range = selection.getRangeAt(0);
		if (!field.contains(range.startContainer) || !field.contains(range.endContainer)) return null;
		const length = (node: Node): number => {
			if (node.nodeType === Node.TEXT_NODE) return node.textContent?.length ?? 0;
			if (!(node instanceof HTMLElement)) return 0;
			const trigger = node.getAttribute("data-chip-trigger");
			if (trigger !== null) {
				const value = node.getAttribute("data-chip-value") ?? "";
				return (trigger === "#" || trigger === "¶" ? 0 : trigger.length) + value.length;
			}
			if (node.tagName === "BR") return node.hasAttribute("data-sentinel") ? 0 : 1;
			return [...node.childNodes].reduce((sum, child) => sum + length(child), 0);
		};
		const offset = (container: Node, at: number): number => {
			let total = 0;
			let node: Node = container;
			if (node.nodeType === Node.TEXT_NODE) total += at;
			else for (const child of [...node.childNodes].slice(0, at)) total += length(child);
			while (node !== field && node.parentNode) {
				for (const sibling of node.parentNode.childNodes) {
					if (sibling === node) break;
					total += length(sibling);
				}
				node = node.parentNode;
			}
			return total;
		};
		return {
			start: offset(range.startContainer, range.startOffset),
			end: offset(range.endContainer, range.endOffset),
		};
	});
}

/** Places the selection at source offsets inside a chip-free draft. */
export async function setComposerSelection(
	input: Locator,
	start: number,
	end = start,
): Promise<void> {
	await input.evaluate(
		(field, { start, end }) => {
			const stops: [Node, number][] = [];
			let total = 0;
			const walk = (node: Node) => {
				if (node.nodeType === Node.TEXT_NODE) {
					const text = node.textContent ?? "";
					for (let i = 0; i <= text.length; i += 1) stops[total + i] ??= [node, i];
					total += text.length;
				} else if (node instanceof HTMLElement && node.tagName === "BR") {
					if (node.hasAttribute("data-sentinel")) return;
					const parent = node.parentNode ?? field;
					const index = [...parent.childNodes].indexOf(node as ChildNode);
					stops[total] ??= [parent, index];
					total += 1;
					stops[total] ??= [parent, index + 1];
				} else node.childNodes.forEach(walk);
			};
			field.childNodes.forEach(walk);
			stops[0] ??= [field, 0];
			const point = (offset: number): [Node, number] => {
				const stop = stops[offset];
				if (!stop) throw new Error(`offset ${offset} is outside the draft`);
				return stop;
			};
			if (field instanceof HTMLElement) field.focus();
			const [anchor, anchorOffset] = point(start);
			const [focus, focusOffset] = point(end);
			field.ownerDocument
				.getSelection()
				?.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
		},
		{ start, end },
	);
	await expect
		.poll(() => composerSelection(input))
		.toEqual({ start: Math.min(start, end), end: Math.max(start, end) });
}

/** Dispatches a paste carrying the given clipboard flavours, as a browser would. */
export async function pasteIntoComposer(
	input: Locator,
	flavours: Record<string, string>,
): Promise<void> {
	await input.evaluate((field, data) => {
		const transfer = new DataTransfer();
		for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
		field.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
		);
	}, flavours);
}

/** Selects the whole draft and returns what a copy puts on the clipboard. */
export async function copyComposer(input: Locator): Promise<Record<string, string>> {
	await input.press("ControlOrMeta+a");
	return input.evaluate((field) => {
		const transfer = new DataTransfer();
		field.dispatchEvent(
			new ClipboardEvent("copy", { clipboardData: transfer, bubbles: true, cancelable: true }),
		);
		return Object.fromEntries(transfer.types.map((type) => [type, transfer.getData(type)]));
	});
}

/** The text under each composer highlight (slot states, command and argument tint), by highlight name. */
export function composerHighlights(page: Page): Promise<Record<string, string[]>> {
	return page.evaluate(() => {
		const found: Record<string, string[]> = {};
		if (!("highlights" in CSS)) return found;
		CSS.highlights.forEach((highlight, name) => {
			found[name] = [...highlight].map((range) => (range instanceof Range ? range.toString() : ""));
		});
		return found;
	});
}
