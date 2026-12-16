import type { Node as PMNode } from "@tiptap/pm/model";
import { AllSelection, type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CHIP_PLACEHOLDER } from "./composerFence";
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

interface ListContext {
	text: string;
	base: number;
	start: number;
	end: number;
	item: ListItem;
	own: boolean;
}

const QUOTE = /^(?:[ \t]*>[ \t]?)*/;
const ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+|$)(\[[ xX]\](?:[ \t]+|$))?/;
const RULE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const BLOCK = /^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|`{3}|~{3})/;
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
	const prefix = QUOTE.exec(line)?.[0] ?? "";
	const rest = line.slice(prefix.length);
	if (RULE.test(rest)) return null;
	const match = ITEM.exec(rest);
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
	return QUOTE.exec(text.slice(start, end))?.[0] ?? "";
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
	if (!rest.trim() || BLOCK.test(rest) || RULE.test(rest)) return null;
	for (const [from, to] of previousLines(text, start)) {
		if (prefixOf(text, from, to) !== prefix) return null;
		const body = text.slice(from + prefix.length, to);
		if (!body.trim() || BLOCK.test(body)) return null;
		const owner = itemAt(text, from, to);
		if (owner && (!checked || startsItem(text, owner))) return owner;
	}
	return null;
}

function columns(indent: string): number {
	let width = 0;
	for (const char of indent) width = char === "\t" ? width + 4 - (width % 4) : width + 1;
	return width;
}

function interruptsParagraph(text: string, item: ListItem): boolean {
	if (item.start === 0) return false;
	const to = item.start - 1;
	const from = lineStart(text, to);
	if (prefixOf(text, from, to) !== item.prefix) return false;
	const body = text.slice(from + item.prefix.length, to);
	if (!body.trim() || BLOCK.test(body) || RULE.test(body)) return false;
	return !itemAt(text, from, to) && !continuedItem(text, from, to, false);
}

function markerEnd(item: ListItem): number {
	return (
		item.start + item.prefix.length + item.indent.length + item.marker.length + item.spacing.length
	);
}

function startsItem(text: string, item: ListItem): boolean {
	const parent = (other: ListItem) => other.indent.length < item.indent.length;
	if (columns(item.indent) >= 4 && !nearestItem(text, item, parent)) return false;
	if (!interruptsParagraph(text, item)) return true;
	return /\S/.test(text.slice(markerEnd(item), item.end)) && (item.number ?? 1) === 1;
}

function listContext(state: EditorState): ListContext | null {
	const { selection } = state;
	if (!isLiveMarkdown(state) || selection instanceof AllSelection) return null;
	const { $head } = selection;
	if ($head.parent.type.name !== COMPOSER_LINE) return null;
	const text = blockText($head.parent);
	const start = lineStart(text, $head.parentOffset);
	const end = lineEnd(text, $head.parentOffset);
	const base = $head.start();
	const own = itemAt(text, start, end);
	if (own && startsItem(text, own)) return { text, base, start, end, item: own, own: true };
	const owner = continuedItem(text, start, end);
	return owner ? { text, base, start, end, item: owner, own: false } : null;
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
	const { text, base, start, end, item, own } = context;
	const { selection } = state;
	const at = selection.from - base;
	if (own && selection.empty) {
		if (!text.slice(item.content, end).trim()) {
			const from = base + start + item.prefix.length;
			const tr = state.tr.delete(from, base + end);
			return tr.setSelection(TextSelection.create(tr.doc, from)).scrollIntoView();
		}
		if (at < item.content) {
			const tr = state.tr.insertText(`${item.prefix.trimEnd()}\n`, base + start);
			return tr.scrollIntoView();
		}
	}
	return replaceSelection(state, `\n${nextItem(item)}`).scrollIntoView();
}

function itemsTouched(state: EditorState, context: ListContext): ListItem[] {
	const { selection } = state;
	const { text, base } = context;
	if (!selectionWithinTextblock(selection)) return [];
	const items: ListItem[] = [];
	const to = selection.to - base;
	for (let from = lineStart(text, selection.from - base); from <= to; ) {
		const end = lineEnd(text, from);
		const item = itemAt(text, from, end);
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
	const { text, base } = context;
	const edits: LineEdit[] = [];
	for (const item of itemsTouched(state, context)) {
		const at = base + item.start + item.prefix.length;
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
