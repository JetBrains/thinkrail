import type { Node as PMNode } from "@tiptap/pm/model";
import {
	AllSelection,
	type EditorState,
	type Selection,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { CHIP_PLACEHOLDER } from "./composerFence";
import {
	indentColumns,
	itemFormulas,
	LIST_BREAK,
	LIST_ITEM,
	LIST_QUOTE,
	LIST_RULE,
} from "./composerItems";
import { FORMULA_LIMIT, insideFormula } from "./composerMath";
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

interface ListText {
	text: string;
	inFormula(start: number): boolean;
}

interface ListContext {
	source: ListText;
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

function continuedItem(
	source: ListText,
	start: number,
	end: number,
	checked = true,
): ListItem | null {
	const { text } = source;
	const starts = (item: ListItem | null): item is ListItem =>
		!!item && (!checked || startsItem(source, item));
	if (source.inFormula(start)) {
		for (const [from, to] of previousLines(text, start)) {
			if (source.inFormula(from)) continue;
			const own = itemAt(text, from, to);
			return starts(own) ? own : continuedItem(source, from, to, checked);
		}
		return null;
	}
	const prefix = prefixOf(text, start, end);
	const rest = text.slice(start + prefix.length, end);
	if (!rest.trim() || LIST_BREAK.test(rest) || LIST_RULE.test(rest)) return null;
	for (const [from, to] of previousLines(text, start)) {
		if (source.inFormula(from)) continue;
		if (prefixOf(text, from, to) !== prefix) return null;
		const body = text.slice(from + prefix.length, to);
		if (!body.trim() || LIST_BREAK.test(body)) return null;
		const owner = itemAt(text, from, to);
		if (starts(owner)) return owner;
	}
	return null;
}

function interruptsParagraph(source: ListText, item: ListItem): boolean {
	const { text } = source;
	if (item.start === 0) return false;
	const to = item.start - 1;
	const from = lineStart(text, to);
	if (source.inFormula(from)) return !continuedItem(source, from, to, false);
	if (prefixOf(text, from, to) !== item.prefix) return false;
	const body = text.slice(from + item.prefix.length, to);
	if (!body.trim() || LIST_BREAK.test(body) || LIST_RULE.test(body)) return false;
	return !itemAt(text, from, to) && !continuedItem(source, from, to, false);
}

function markerEnd(item: ListItem): number {
	return (
		item.start + item.prefix.length + item.indent.length + item.marker.length + item.spacing.length
	);
}

function startsItem(source: ListText, item: ListItem): boolean {
	const parent = (other: ListItem) => other.indent.length < item.indent.length;
	if (indentColumns(item.indent) >= 4 && !nearestItem(source, item, parent)) return false;
	if (!interruptsParagraph(source, item)) return true;
	return /\S/.test(source.text.slice(markerEnd(item), item.end)) && (item.number ?? 1) === 1;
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

function listText(text: string, first: number, last: number): ListText {
	let from = first;
	for (const [start] of previousLines(text, first)) from = start;
	const formulas = itemFormulas(text.slice(from, Math.min(text.length, last + FORMULA_LIMIT + 4)));
	return { text, inFormula: (start) => insideFormula(formulas, start - from) };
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
	const source = listText(text, start, start);
	const own = source.inFormula(start) ? null : itemAt(text, start, end);
	if (own && startsItem(source, own)) return { source, run, start, end, item: own, own: true };
	const owner = continuedItem(source, start, end);
	return owner ? { source, run, start, end, item: owner, own: false } : null;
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
	const { source, run, start, end, item, own } = context;
	const { text } = source;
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

function itemsTouched(
	state: EditorState,
	context: ListContext,
): { source: ListText; items: ListItem[] } {
	const { selection } = state;
	const { run } = context;
	const { text } = context.source;
	const items: ListItem[] = [];
	if (selection.from < run.from || selection.to > run.to) return { source: context.source, items };
	const to = run.toOffset(selection.to);
	const first = lineStart(text, run.toOffset(selection.from));
	const source = listText(text, first, lineStart(text, to));
	for (let from = first; from <= to; ) {
		const end = lineEnd(text, from);
		const item = source.inFormula(from) ? null : itemAt(text, from, end);
		if (item) items.push(item);
		if (end >= text.length) break;
		from = end + 1;
	}
	return { source, items };
}

function nearestItem(source: ListText, item: ListItem, accept: (other: ListItem) => boolean) {
	const { text } = source;
	for (const [from, to] of previousLines(text, item.start)) {
		if (source.inFormula(from)) continue;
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
	const { run } = context;
	const { source, items } = itemsTouched(state, context);
	const edits: LineEdit[] = [];
	for (const item of items) {
		const at = run.toPos(item.start + item.prefix.length);
		if (dir > 0) {
			const sibling = nearestItem(
				source,
				item,
				(other) => other.indent.length === item.indent.length,
			);
			const unit = (sibling ?? item).marker.length + ((sibling ?? item).spacing.length || 1);
			edits.push({ at, remove: 0, insert: " ".repeat(unit) });
			continue;
		}
		const parent = nearestItem(source, item, (other) => other.indent.length < item.indent.length);
		const remove = item.indent.length - (parent?.indent.length ?? 0);
		if (remove > 0) edits.push({ at, remove, insert: "" });
	}
	return editLines(state.tr, edits).scrollIntoView();
}

export type ComposerListKind = "bullet" | "ordered" | "task";

function ofKind(item: ListItem, kind: ComposerListKind): boolean {
	if (kind === "task") return item.box;
	return !item.box && (item.number === null) === (kind === "bullet");
}

function touchedLines(state: EditorState) {
	const { doc } = state;
	let { selection } = state;
	if (selection instanceof AllSelection) {
		if (doc.firstChild?.type.name !== COMPOSER_LINE || doc.lastChild?.type.name !== COMPOSER_LINE)
			return null;
		selection = TextSelection.create(doc, 1, doc.content.size - 1);
	}
	const run = lineRun(doc, selection);
	if (!run || selection.from < run.from || selection.to > run.to) return null;
	const { text } = run;
	const from = run.toOffset(selection.from);
	let to = run.toOffset(selection.to);
	if (to > from && text[to - 1] === "\n") to--;
	const first = lineStart(text, from);
	const lines: [number, number][] = [];
	for (let at = first; ; ) {
		const end = lineEnd(text, at);
		lines.push([at, end]);
		if (end >= to) break;
		at = end + 1;
	}
	return { run, source: listText(text, first, lineStart(text, to)), lines, caret: selection.empty };
}

export function applyComposerList(state: EditorState, kind: ComposerListKind): Transaction | null {
	const touched = touchedLines(state);
	if (!touched) return null;
	const { run, source, lines, caret } = touched;
	const { text } = source;
	const counters = new Map<string, number>();
	const first = lines[0]?.[0] ?? 0;
	const previous = first > 0 ? itemAt(text, lineStart(text, first - 1), first - 1) : null;
	if (previous && previous.number !== null && !previous.box)
		counters.set(previous.prefix + previous.indent, previous.number + 1);
	const edits: LineEdit[] = [];
	for (const [start, end] of lines) {
		if (source.inFormula(start)) continue;
		const prefix = prefixOf(text, start, end);
		const rest = text.slice(start + prefix.length, end);
		if (!rest.trim() && !(caret && lines.length === 1)) continue;
		const item = itemAt(text, start, end);
		const indent = item?.indent ?? /^[ \t]*/.exec(rest)?.[0] ?? "";
		const depth = prefix + indent;
		for (const known of counters.keys()) if (known.length > depth.length) counters.delete(known);
		const number = counters.get(depth) ?? 1;
		if (item && ofKind(item, kind)) {
			if (item.number !== null) counters.set(depth, item.number + 1);
			continue;
		}
		if (kind === "ordered") counters.set(depth, number + 1);
		const marker = kind === "ordered" ? `${number}. ` : kind === "task" ? "- [ ] " : "- ";
		const at = start + prefix.length + indent.length;
		edits.push({
			at: run.toPos(at),
			remove: item ? item.content - at : 0,
			insert: marker,
		});
	}
	return edits.length ? editLines(state.tr, edits).scrollIntoView() : null;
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
