export const COMPOSER_HIGHLIGHTS = [
	"composer-slot-unfilled",
	"composer-slot-active",
	"composer-slot-filled",
	"composer-command",
	"composer-argument",
	"composer-code",
	"composer-link",
] as const;

export type ComposerHighlight = (typeof COMPOSER_HIGHLIGHTS)[number];

export interface HighlightSpan {
	name: ComposerHighlight;
	start: number;
	end: number;
}

const owners = new Map<object, Map<ComposerHighlight, Range[]>>();

function supported(): boolean {
	return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

function publish(): void {
	for (const name of COMPOSER_HIGHLIGHTS) {
		const ranges = [...owners.values()].flatMap((byName) => byName.get(name) ?? []);
		if (ranges.length > 0) CSS.highlights.set(name, new Highlight(...ranges));
		else CSS.highlights.delete(name);
	}
}

function chipLength(chip: Element): number {
	return (
		(chip.getAttribute("data-chip-trigger") ?? "").length +
		(chip.getAttribute("data-chip-display") ?? "").length
	);
}

function nodeLength(node: Node): number {
	if (node instanceof Text) return node.length;
	if (!(node instanceof Element)) return 0;
	if (node.hasAttribute("data-chip-trigger")) return chipLength(node);
	if (node.tagName === "BR") return node.hasAttribute("data-sentinel") ? 0 : 1;
	let length = 0;
	for (const child of node.childNodes) length += nodeLength(child);
	return length;
}

export function editorOffsetAt(editor: Node, node: Node, offset: number): number | null {
	if (!editor.contains(node)) return null;
	let total = 0;
	let current: Node = node;
	if (current instanceof Text) total += offset;
	else for (const child of [...current.childNodes].slice(0, offset)) total += nodeLength(child);
	while (current !== editor && current.parentNode) {
		const parent: Node = current.parentNode;
		for (const sibling of parent.childNodes) {
			if (sibling === current) break;
			total += nodeLength(sibling);
		}
		current = parent;
	}
	return total;
}

function domPoint(editor: Node, offset: number): [Node, number] {
	let remaining = offset;
	const walk = (parent: Node): [Node, number] | null => {
		const children = parent.childNodes;
		for (let index = 0; index < children.length; index += 1) {
			const node = children[index];
			if (!node) continue;
			if (node instanceof Text) {
				if (remaining <= node.length) return [node, remaining];
				remaining -= node.length;
			} else if (node instanceof Element) {
				if (node.hasAttribute("data-chip-trigger")) {
					if (remaining === 0) return [parent, index];
					const length = chipLength(node);
					if (remaining <= length) return [parent, index + 1];
					remaining -= length;
				} else if (node.tagName === "BR") {
					if (node.hasAttribute("data-sentinel")) continue;
					if (remaining === 0) return [parent, index];
					remaining -= 1;
				} else {
					const found = walk(node);
					if (found) return found;
				}
			}
		}
		return null;
	};
	return walk(editor) ?? [editor, editor.childNodes.length];
}

export function setComposerHighlights(
	owner: object,
	editor: HTMLElement,
	spans: readonly HighlightSpan[],
): void {
	if (!supported()) return;
	const byName = new Map<ComposerHighlight, Range[]>();
	for (const { name, start, end } of spans) {
		if (end <= start) continue;
		const range = editor.ownerDocument.createRange();
		range.setStart(...domPoint(editor, start));
		range.setEnd(...domPoint(editor, end));
		byName.set(name, [...(byName.get(name) ?? []), range]);
	}
	if (byName.size === 0 && !owners.has(owner)) return;
	if (byName.size === 0) owners.delete(owner);
	else owners.set(owner, byName);
	publish();
}

export function clearComposerHighlights(owner: object): void {
	if (!supported() || !owners.delete(owner)) return;
	publish();
}
