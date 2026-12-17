import type { Node as PMNode } from "@tiptap/pm/model";
import {
	AllSelection,
	type EditorState,
	type Selection,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { CHIP_PLACEHOLDER } from "./composerFence";
import { indentColumns, LIST_BREAK, LIST_ITEM, LIST_QUOTE, LIST_RULE } from "./composerItems";
import { composerFormulas, FORMULA_LIMIT, insideFormula } from "./composerMath";
import {
	COMPOSER_LINE,
	editLines,
	type LineEdit,
	replaceComposerSource,
	selectionWithinTextblock,
	toTextOffset,
} from "./composerSource";
import { isLiveMarkdown } from "./composerStructure";

interface ListItem {
	start: number;
	end: number;
	prefix: string;
	indent: string;
	marker: string;
	number: number | null;
	spacing: string;
	box: boolean;
	content: number;
}

interface LineRun {
	text: string;
	from: number;
	to: number;
	toPos(offset: number): number;
	toOffset(pos: number): number;
}

interface ListContext {
	text: string;
	run: LineRun;
	start: number;
	end: number;
	item: ListItem;
	own: boolean;
}

const SCAN_LINES = 200;
const texts = new WeakMap<PMNode, string>();

function blockText(node: PMNode): string {
	const known = texts.get(node);
	if (known !== undefined) return known;
	const text = node.textBetween(0, node.content.size, undefined, CHIP_PLACEHOLDER);
	texts.set(node, text);
	return text;
}

function lineStart(text: string, at: number): number {
	return text.lastIndexOf("\n", at - 1) + 1;
}

function lineEnd(text: string, at: number): number {
	const end = text.indexOf("\n", at);
	return end < 0 ? text.length : end;
}

function itemAt(text: string, start: number, end: number): ListItem | null {
	const line = text.slice(start, end);
	const prefix = LIST_QUOTE.exec(line)?.[0] ?? "";
	const rest = line.slice(prefix.length);
	if (LIST_RULE.test(rest)) return null;
	const match = LIST_ITEM.exec(rest);
	if (!match) return null;
	const [whole, indent = "", bullet, digits, delimiter = ".", spacing = "", box] = match;
	return {
		start,
		end,
		prefix,
		indent,
		marker: bullet ?? `${digits}${delimiter}`,
		number: digits === undefined ? null : Number(digits),
		spacing,
		box: box !== undefined,
		content: start + prefix.length + whole.length,
	};
}

function prefixOf(text: string, start: number, end: number): string {
	return LIST_QUOTE.exec(text.slice(start, end))?.[0] ?? "";
}

function* previousLines(text: string, start: number) {
	let at = start;
	for (let count = 0; at > 0 && count < SCAN_LINES; count++) {
		const end = at - 1;
		const from = lineStart(text, end);
		yield [from, end] as const;
		at = from;
	}
}

function continuedItem(text: string, start: number, end: number, checked = true): ListItem | null {
	const prefix = prefixOf(text, start, end);
	const rest = text.slice(start + prefix.length, end);
	if (!rest.trim() || LIST_BREAK.test(rest) || LIST_RULE.test(rest)) return null;
	for (const [from, to] of previousLines(text, start)) {
		if (prefixOf(text, from, to) !== prefix) return null;
		const body = text.slice(from + prefix.length, to);
		if (!body.trim() || LIST_BREAK.test(body)) return null;
		const owner = itemAt(text, from, to);
		if (owner && (!checked || startsItem(text, owner))) return owner;
	}
	return null;
}

function interruptsParagraph(text: string, item: ListItem): boolean {
	if (item.start === 0) return false;
	const to = item.start - 1;
	const from = lineStart(text, to);
	if (prefixOf(text, from, to) !== item.prefix) return false;
	const body = text.slice(from + item.prefix.length, to);
	if (!body.trim() || LIST_BREAK.test(body) || LIST_RULE.test(body)) return false;
	return !itemAt(text, from, to) && !continuedItem(text, from, to, false);
}

function markerEnd(item: ListItem): number {
	return (
		item.start + item.prefix.length + item.indent.length + item.marker.length + item.spacing.length
	);
}

function startsItem(text: string, item: ListItem): boolean {
	const parent = (other: ListItem) => other.indent.length < item.indent.length;
	if (indentColumns(item.indent) >= 4 && !nearestItem(text, item, parent)) return false;
	if (!interruptsParagraph(text, item)) return true;
	return /\S/.test(text.slice(markerEnd(item), item.end)) && (item.number ?? 1) === 1;
}

function lineRun(doc: PMNode, selection: Selection): LineRun | null {
	const { $head } = selection;
	if ($head.depth !== 1 || $head.parent.type.name !== COMPOSER_LINE) return null;
	let first = $head.index(0);
	let last = first;
	while (first > 0 && doc.child(first - 1).type.name === COMPOSER_LINE) first--;
	while (last + 1 < doc.childCount && doc.child(last + 1).type.name === COMPOSER_LINE) last++;
	let pos = 0;
	for (let index = 0; index < first; index++) pos += doc.child(index).nodeSize;
	const blocks: { pos: number; offset: number; size: number }[] = [];
	const parts: string[] = [];
	let offset = 0;
	for (let index = first; index <= last; index++) {
		const block = doc.child(index);
		const text = blockText(block);
		blocks.push({ pos: pos + 1, offset, size: text.length });
		parts.push(text);
		offset += text.length + 1;
		pos += block.nodeSize;
	}
	const at = (offset: number) => blocks.findLast((block) => block.offset <= offset) ?? blocks[0];
	const from = blocks[0]?.pos ?? 0;
	return {
		text: parts.join("\n"),
		from,
		to: pos - 1,
		toPos(offset) {
			const block = at(offset);
			return block ? block.pos + Math.min(offset - block.offset, block.size) : from;
		},
		toOffset(target) {
			const block = blocks.findLast((candidate) => candidate.pos <= target) ?? blocks[0];
			return block ? block.offset + Math.min(target - block.pos, block.size) : 0;
		},
	};
}

function formulaLines(text: string, first: number, last: number): (start: number) => boolean {
	let from = first;
	for (const [start, end] of previousLines(text, first)) {
		if (!text.slice(start, end).trim()) break;
		from = start;
	}
	const window = text.slice(from, Math.min(text.length, last + FORMULA_LIMIT + 4));
	const formulas = composerFormulas(window);
	return (start) => insideFormula(formulas, start - from);
}

function listContext(state: EditorState): ListContext | null {
	const { selection } = state;
	if (!isLiveMarkdown(state) || selection instanceof AllSelection) return null;
	const run = lineRun(state.doc, selection);
	if (!run) return null;
	const text = run.text;
	const caret = run.toOffset(selection.head);
	const start = lineStart(text, caret);
	const end = lineEnd(text, caret);
	if (formulaLines(text, start, start)(start)) return null;
	const own = itemAt(text, start, end);
	if (own && startsItem(text, own)) return { text, run, start, end, item: own, own: true };
	const owner = continuedItem(text, start, end);
	return owner ? { text, run, start, end, item: owner, own: false } : null;
}

export function inLiveList(state: EditorState): boolean {
	return listContext(state) !== null;
}

function nextItem({ prefix, indent, marker, number, spacing, box }: ListItem): string {
	const next = number === null ? marker : `${number + 1}${marker.slice(-1)}`;
	return `${prefix}${indent}${next}${spacing || " "}${box ? "[ ] " : ""}`;
}

function replaceSelection(state: EditorState, text: string): Transaction {
	const { selection, doc } = state;
	if (selectionWithinTextblock(selection)) {
		const tr = state.tr.insertText(text, selection.from, selection.to);
		return tr.setSelection(TextSelection.create(tr.doc, selection.from + text.length));
	}
	const from = toTextOffset(doc, selection.from);
	return replaceComposerSource(state, from, toTextOffset(doc, selection.to), text);
}

export function listNewline(state: EditorState): Transaction | null {
	const context = listContext(state);
	if (!context) return null;
	const { text, run, start, end, item, own } = context;
	const { selection } = state;
	const at = run.toOffset(selection.from);
	if (own && selection.empty) {
		if (!text.slice(item.content, end).trim()) {
			const from = run.toPos(start + item.prefix.length);
			const tr = state.tr.delete(from, run.toPos(end));
			return tr.setSelection(TextSelection.create(tr.doc, from)).scrollIntoView();
		}
		if (at < item.content) {
			const tr = state.tr.insertText(`${item.prefix.trimEnd()}\n`, run.toPos(start));
			return tr.scrollIntoView();
		}
	}
	return replaceSelection(state, `\n${nextItem(item)}`).scrollIntoView();
}

function itemsTouched(state: EditorState, context: ListContext): ListItem[] {
	const { selection } = state;
	const { text, run } = context;
	if (selection.from < run.from || selection.to > run.to) return [];
	const items: ListItem[] = [];
	const to = run.toOffset(selection.to);
	const first = lineStart(text, run.toOffset(selection.from));
	const inFormula = formulaLines(text, first, lineStart(text, to));
	for (let from = first; from <= to; ) {
		const end = lineEnd(text, from);
		const item = inFormula(from) ? null : itemAt(text, from, end);
		if (item) items.push(item);
		if (end >= text.length) break;
		from = end + 1;
	}
	return items;
}

function nearestItem(text: string, item: ListItem, accept: (other: ListItem) => boolean) {
	for (const [from, to] of previousLines(text, item.start)) {
		if (prefixOf(text, from, to) !== item.prefix) return null;
		const other = itemAt(text, from, to);
		if (other) {
			if (accept(other)) return other;
			if (other.indent.length < item.indent.length) return null;
			continue;
		}
		const body = text.slice(from + item.prefix.length, to);
		if (body.trim() && !/^[ \t]/.test(body)) return null;
	}
	return null;
}

export function indentList(state: EditorState, dir: 1 | -1): Transaction | null {
	const context = listContext(state);
	if (!context) return null;
	const { text, run } = context;
	const edits: LineEdit[] = [];
	for (const item of itemsTouched(state, context)) {
		const at = run.toPos(item.start + item.prefix.length);
		if (dir > 0) {
			const sibling = nearestItem(
				text,
				item,
				(other) => other.indent.length === item.indent.length,
			);
			const unit = (sibling ?? item).marker.length + ((sibling ?? item).spacing.length || 1);
			edits.push({ at, remove: 0, insert: " ".repeat(unit) });
			continue;
		}
		const parent = nearestItem(text, item, (other) => other.indent.length < item.indent.length);
		const remove = item.indent.length - (parent?.indent.length ?? 0);
		if (remove > 0) edits.push({ at, remove, insert: "" });
	}
	return editLines(state.tr, edits).scrollIntoView();
}

export function toggleComposerTask(state: EditorState, pos: number): Transaction | null {
	const $pos = state.doc.resolve(pos);
	if ($pos.parent.type.name !== COMPOSER_LINE) return null;
	const text = blockText($pos.parent);
	const at = $pos.parentOffset;
	const start = lineStart(text, at);
	const item = itemAt(text, start, lineEnd(text, at));
	if (!item?.box) return null;
	const box = markerEnd(item);
	if (box !== at || !/^\[[ xX]\]$/.test(text.slice(at, at + 3))) return null;
	return state.tr.insertText(text[at + 1] === " " ? "x" : " ", pos + 1, pos + 2);
}
