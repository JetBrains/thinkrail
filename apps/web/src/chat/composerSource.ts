import { Fragment, type Node as PMNode, type Schema, Slice } from "@tiptap/pm/model";
import {
	AllSelection,
	type EditorState,
	type Selection,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { Mapping, StepMap, Transform } from "@tiptap/pm/transform";
import type { ComposerChip } from "@/store";
import { type ComposerDraft, editDraft } from "./composerDraft";
import {
	CHIP_PLACEHOLDER,
	composerFences,
	type FenceParts,
	fenceParts,
	placeholderSource,
	sourceLines,
} from "./composerFence";
import { gfmParser } from "./composerGfm";
import { listItemLines } from "./composerItems";
import { composerFormulas } from "./composerMath";
import { type ComposerTableLayout, type ComposerTableRange, composerTables } from "./composerTable";

export const COMPOSER_LINE = "composerLine";
export const COMPOSER_CHIP = "composerChip";
export const COMPOSER_TABLE = "composerTable";
export const COMPOSER_ROW = "composerTableRow";
export const COMPOSER_CELL = "composerTableCell";
export const COMPOSER_SYNTAX = "composerTableSyntax";
export const COMPOSER_CODE = "composerCode";
export const CODE_BLOCK_LIMIT = 32;
const LINE_EDIT_STEPS = 64;
const ITEM_BLOCK_LIMIT = 1_000;
const ITEM_SEGMENT_LIMIT = 64_000;

export interface ComposerCodeBlock {
	text: string;
	parts: FenceParts;
}

export interface ComposerCodeAt extends ComposerCodeBlock {
	pos: number;
	node: PMNode;
}

const PADDING = /^[ \t]*$/;

type ChipKind = ComposerChip["kind"];

interface Span {
	node: PMNode;
	pos: number;
	start: number;
	end: number;
}

interface SourceMap {
	spans: Span[];
	length: number;
}

const sourceMaps = new WeakMap<PMNode, SourceMap>();
const codeBlocks = new WeakMap<PMNode, ComposerCodeBlock | null>();
const liveCode = new WeakMap<PMNode, readonly ComposerCodeAt[]>();

function isChipKind(kind: unknown): kind is ChipKind {
	return kind === "file" || kind === "paste";
}

export function isComposerChip(node: PMNode | null | undefined): node is PMNode {
	return node?.type.name === COMPOSER_CHIP;
}

export function chipText(node: PMNode): string {
	return String(node.attrs.text ?? "");
}

export function isTableTextblock(node: PMNode): boolean {
	return node.type.name === COMPOSER_CELL || node.type.name === COMPOSER_SYNTAX;
}

export function codeBlockOf(node: PMNode | null | undefined): ComposerCodeBlock | null {
	if (node?.type.name !== COMPOSER_CODE) return null;
	const cached = codeBlocks.get(node);
	if (cached !== undefined) return cached;
	const text = node.textBetween(0, node.content.size, undefined, CHIP_PLACEHOLDER);
	const parts = fenceParts(text);
	const block = parts ? { text, parts } : null;
	codeBlocks.set(node, block);
	return block;
}

export function liveCodeBlocks(doc: PMNode): readonly ComposerCodeAt[] {
	const cached = liveCode.get(doc);
	if (cached) return cached;
	const found: ComposerCodeAt[] = [];
	doc.forEach((node, pos) => {
		const block = found.length < CODE_BLOCK_LIMIT ? codeBlockOf(node) : null;
		if (block) found.push({ ...block, pos, node });
	});
	liveCode.set(doc, found);
	return found;
}

export function normalizeComposerDraft(draft: ComposerDraft): ComposerDraft {
	const sorted = [...draft.chips].sort((a, b) => a.from - b.from || a.to - b.to);
	const chips: ComposerChip[] = [];
	let end = 0;
	for (const chip of sorted) {
		const valid =
			isChipKind(chip.kind) &&
			Number.isInteger(chip.from) &&
			Number.isInteger(chip.to) &&
			chip.from >= end &&
			chip.from < chip.to &&
			chip.to <= draft.text.length;
		if (!valid) continue;
		chips.push({ kind: chip.kind, from: chip.from, to: chip.to });
		end = chip.to;
	}
	return { text: draft.text, chips };
}

function joinsLines(node: PMNode): boolean {
	const name = node.type.name;
	return (
		name === COMPOSER_LINE ||
		name === COMPOSER_CODE ||
		name === COMPOSER_TABLE ||
		name === COMPOSER_ROW
	);
}

function inlineLength(node: PMNode): number {
	if (node.isText) return node.text?.length ?? 0;
	return isComposerChip(node) ? chipText(node).length : 0;
}

export function sourceLength(node: PMNode): number {
	let length = 0;
	node.forEach((child) => {
		length += inlineLength(child);
	});
	return length;
}

function writeFragment(fragment: Fragment, out: { text: string; chips: ComposerChip[] }): void {
	fragment.forEach((node, _offset, index) => {
		if (index > 0 && joinsLines(node)) out.text += "\n";
		if (node.isText) out.text += node.text ?? "";
		else if (!node.isLeaf) writeFragment(node.content, out);
		else if (isComposerChip(node)) {
			const value = chipText(node);
			if (value && isChipKind(node.attrs.kind))
				out.chips.push({
					kind: node.attrs.kind,
					from: out.text.length,
					to: out.text.length + value.length,
				});
			out.text += value;
		}
	});
}

export function readComposerDoc(doc: PMNode): ComposerDraft {
	const out = { text: "", chips: [] as ComposerChip[] };
	writeFragment(doc.content, out);
	return out;
}

export function composerSliceText(slice: Slice): string {
	const out = { text: "", chips: [] as ComposerChip[] };
	writeFragment(slice.content, out);
	return out.text;
}

function sourceMap(doc: PMNode): SourceMap {
	const cached = sourceMaps.get(doc);
	if (cached) return cached;
	const spans: Span[] = [];
	let offset = 0;
	const add = (node: PMNode, pos: number) => {
		const length = sourceLength(node);
		spans.push({ node, pos, start: offset, end: offset + length });
		offset += length;
	};
	doc.forEach((block, blockPos, blockIndex) => {
		if (blockIndex > 0) offset += 1;
		if (block.type.name !== COMPOSER_TABLE) {
			add(block, blockPos);
			return;
		}
		block.forEach((row, rowPos, rowIndex) => {
			if (rowIndex > 0) offset += 1;
			row.forEach((part, partPos) => {
				add(part, blockPos + 1 + rowPos + 1 + partPos);
			});
		});
	});
	const map = { spans, length: offset };
	sourceMaps.set(doc, map);
	return map;
}

function inlinePos(span: Span, local: number, bias: -1 | 1): number {
	let pos = span.pos + 1;
	let rest = local;
	let result: number | null = null;
	span.node.forEach((child) => {
		if (result !== null) return;
		const length = inlineLength(child);
		if (child.isText) {
			if (rest <= length) result = pos + rest;
			else {
				rest -= length;
				pos += child.nodeSize;
			}
			return;
		}
		if (rest === 0) result = pos;
		else if (rest < length) result = bias < 0 ? pos : pos + 1;
		else {
			rest -= length;
			pos += child.nodeSize;
		}
	});
	return result ?? pos;
}

function firstSpan(spans: Span[], reaches: (span: Span) => boolean): number {
	let low = 0;
	let high = spans.length;
	while (low < high) {
		const mid = (low + high) >> 1;
		const span = spans[mid];
		if (span && reaches(span)) high = mid;
		else low = mid + 1;
	}
	return low;
}

function preferredSpan(spans: Span[], target: number, bias: -1 | 1): Span | undefined {
	for (let i = firstSpan(spans, (span) => span.end >= target); i < spans.length; i++) {
		const span = spans[i];
		if (!span || target > span.end) continue;
		const next = spans[i + 1];
		if (next && next.start === target && span.end === target) {
			const cell = (candidate: Span) => candidate.node.type.name === COMPOSER_CELL;
			if (cell(next) !== cell(span)) return cell(next) ? next : span;
			return bias < 0 ? span : next;
		}
		return span;
	}
	return spans.at(-1);
}

export function toDocPos(doc: PMNode, offset: number, bias: -1 | 1 = 1): number {
	const { spans, length } = sourceMap(doc);
	const target = Math.max(0, Math.min(offset, length));
	const span = preferredSpan(spans, target, bias);
	return span ? inlinePos(span, Math.max(0, target - span.start), bias) : 0;
}

export function toTextOffset(doc: PMNode, pos: number): number {
	const { spans, length } = sourceMap(doc);
	const at = Math.max(0, Math.min(pos, doc.content.size));
	const first = firstSpan(spans, (span) => span.pos + span.node.nodeSize - 1 >= at);
	let before: Span | undefined = spans[first - 1];
	for (let i = first; i < spans.length; i++) {
		const span = spans[i];
		if (!span) break;
		const contentStart = span.pos + 1;
		const contentEnd = span.pos + span.node.nodeSize - 1;
		if (at < contentStart) return before ? before.end : span.start;
		if (at <= contentEnd) {
			let offset = span.start;
			let cursor = contentStart;
			span.node.forEach((child) => {
				if (cursor >= at) return;
				const length = inlineLength(child);
				if (child.isText) offset += Math.min(length, at - cursor);
				else offset += length;
				cursor += child.nodeSize;
			});
			return offset;
		}
		before = span;
	}
	return before?.end ?? length;
}

export function withinTextblock(doc: PMNode, from: number, to: number): boolean {
	const $from = doc.resolve(from);
	return $from.parent.isTextblock && $from.sameParent(doc.resolve(to));
}

export function selectionWithinTextblock(selection: Selection): boolean {
	return (
		!(selection instanceof AllSelection) &&
		selection.$from.parent.isTextblock &&
		selection.$from.sameParent(selection.$to)
	);
}

type SourceBlock = ComposerTableRange &
	({ kind: "table"; table: ComposerTableLayout } | { kind: "code" } | { kind: "item" });

function itemBlocks(text: string, blocks: readonly ComposerTableRange[]): ComposerTableRange[] {
	const items: ComposerTableRange[] = [];
	let at = 0;
	for (const { from, to } of [...blocks, { from: text.length + 1, to: text.length }]) {
		const end = from - 1;
		if (end >= at && end - at <= ITEM_SEGMENT_LIMIT) {
			const segment = text.slice(at, end);
			const shift = <T extends ComposerTableRange>(range: T): T => ({
				...range,
				from: range.from + at,
				to: range.to + at,
			});
			const formulas = composerFormulas(segment).map(shift);
			const lines = sourceLines(segment).map(shift);
			items.push(...listItemLines(lines, ITEM_BLOCK_LIMIT - items.length, formulas));
		}
		at = to + 1;
	}
	return items;
}

function blocksInSource(draft: ComposerDraft, schema: Schema): SourceBlock[] {
	const { text, toSource } = placeholderSource(draft);
	const move = ({ from, to }: ComposerTableRange) => ({ from: toSource(from), to: toSource(to) });
	const fences = composerFences(text);
	const found = composerTables(text, fences, gfmParser(schema).parse);
	const tables = found.map(
		(table): SourceBlock => ({
			kind: "table",
			...move(table),
			table: {
				...move(table),
				align: table.align,
				rows: table.rows.map((row) => ({ ...row, ...move(row), cells: row.cells.map(move) })),
			},
		}),
	);
	const code = fences.map((fence): SourceBlock => ({ kind: "code", ...move(fence) }));
	const structural = [...found, ...fences].sort((a, b) => a.from - b.from);
	const items = itemBlocks(text, structural).map(
		(item): SourceBlock => ({ kind: "item", ...move(item) }),
	);
	return [...tables, ...code, ...items].sort((a, b) => a.from - b.from);
}

function heldCell(
	text: string,
	cell: ComposerTableRange,
	hold?: ComposerTableRange,
): ComposerTableRange {
	if (!hold) return cell;
	if (cell.from === cell.to) {
		const from = Math.min(cell.from, hold.from);
		const to = Math.max(cell.to, hold.to);
		return PADDING.test(text.slice(from, to)) ? hold : cell;
	}
	if (hold.from > cell.from || cell.to > hold.to) return cell;
	const padding =
		PADDING.test(text.slice(hold.from, cell.from)) && PADDING.test(text.slice(cell.to, hold.to));
	return padding ? hold : cell;
}

export function composerContent(
	schema: Schema,
	draft: ComposerDraft,
	hold?: ComposerTableRange,
): PMNode {
	const { text, chips } = normalizeComposerDraft(draft);
	let chipIndex = 0;
	const inline = (from: number, to: number): PMNode[] => {
		const nodes: PMNode[] = [];
		let at = from;
		while (chipIndex < chips.length) {
			const chip = chips[chipIndex];
			if (!chip || chip.from >= to) break;
			if (chip.from > at) nodes.push(schema.text(text.slice(at, chip.from)));
			nodes.push(
				schema.node(COMPOSER_CHIP, { kind: chip.kind, text: text.slice(chip.from, chip.to) }),
			);
			at = chip.to;
			chipIndex++;
		}
		if (to > at) nodes.push(schema.text(text.slice(at, to)));
		return nodes;
	};
	const blocks: PMNode[] = [];
	let at = 0;
	for (const block of blocksInSource({ text, chips }, schema)) {
		if (block.from > at) blocks.push(schema.node(COMPOSER_LINE, null, inline(at, block.from - 1)));
		at = block.to + 1;
		if (block.kind === "code") {
			blocks.push(schema.node(COMPOSER_CODE, null, inline(block.from, block.to)));
			continue;
		}
		if (block.kind === "item") {
			blocks.push(schema.node(COMPOSER_LINE, null, inline(block.from, block.to)));
			continue;
		}
		const { table } = block;
		const rows = table.rows.map((row) => {
			const parts: PMNode[] = [];
			let cursor = row.from;
			const syntax = (to: number) => {
				if (to > cursor) parts.push(schema.node(COMPOSER_SYNTAX, null, inline(cursor, to)));
			};
			row.cells.forEach((cell, column) => {
				const content = heldCell(text, cell, hold);
				syntax(content.from);
				parts.push(
					schema.node(
						COMPOSER_CELL,
						{ align: table.align[column] ?? null, header: row.kind === "header" },
						inline(content.from, content.to),
					),
				);
				cursor = content.to;
			});
			syntax(row.to);
			return schema.node(COMPOSER_ROW, { kind: row.kind }, parts);
		});
		blocks.push(schema.node(COMPOSER_TABLE, null, rows));
	}
	if (at <= text.length) blocks.push(schema.node(COMPOSER_LINE, null, inline(at, text.length)));
	return schema.topNodeType.create(null, blocks);
}

function minimalSteps(doc: PMNode, next: PMNode): Transform | null {
	const start = doc.content.findDiffStart(next.content);
	if (start === null) return null;
	const end = doc.content.findDiffEnd(next.content);
	if (!end) return null;
	let { a: endA, b: endB } = end;
	if (endA < start && doc.content.size < next.content.size) {
		endB = start + (endB - endA);
		endA = start;
	} else if (endB < start) {
		endA = start + (endA - endB);
		endB = start;
	}
	const transform = new Transform(doc);
	try {
		transform.replace(start, endA, next.slice(start, endB));
	} catch {
		return null;
	}
	return transform.doc.eq(next) ? transform : null;
}

function replaceBlocks(tr: Transaction, next: PMNode): void {
	const doc = tr.doc;
	let first = 0;
	while (
		first < doc.childCount &&
		first < next.childCount &&
		doc.child(first).eq(next.child(first))
	)
		first++;
	let last = 0;
	while (
		last < doc.childCount - first &&
		last < next.childCount - first &&
		doc.child(doc.childCount - 1 - last).eq(next.child(next.childCount - 1 - last))
	)
		last++;
	let from = 0;
	for (let i = 0; i < first; i++) from += doc.child(i).nodeSize;
	let to = doc.content.size;
	for (let i = 0; i < last; i++) to -= doc.child(doc.childCount - 1 - i).nodeSize;
	const blocks: PMNode[] = [];
	for (let i = first; i < next.childCount - last; i++) blocks.push(next.child(i));
	tr.replaceWith(from, to, Fragment.from(blocks));
}

function replaceDocument(tr: Transaction, next: PMNode): Transaction {
	if (tr.doc.eq(next)) return tr;
	const steps = minimalSteps(tr.doc, next);
	if (steps) for (const step of steps.steps) tr.step(step);
	else replaceBlocks(tr, next);
	return tr;
}

const SOURCE_EDITS = "composerSourceEdits";

export interface ComposerSourceEdit {
	from: number;
	to: number;
	length: number;
}

interface RecordedEdits {
	first: number;
	end: number;
	edits: (() => readonly ComposerSourceEdit[]) | null;
}

function recordEdits(tr: Transaction, first: number, edits: RecordedEdits["edits"]): Transaction {
	if (tr.steps.length === first) return tr;
	const recorded: readonly RecordedEdits[] = tr.getMeta(SOURCE_EDITS) ?? [];
	return tr.setMeta(SOURCE_EDITS, [...recorded, { first, end: tr.steps.length, edits }]);
}

function replaceSource(tr: Transaction, draft: ComposerDraft, edit?: ComposerSourceEdit) {
	const first = tr.steps.length;
	replaceDocument(tr, composerContent(tr.doc.type.schema, draft));
	return recordEdits(tr, first, edit ? () => [edit] : null);
}

export function replaceComposerDraft(tr: Transaction, draft: ComposerDraft): Transaction {
	return replaceSource(tr, draft);
}

export function replaceComposerRange(
	tr: Transaction,
	from: number,
	to: number,
	text: string,
	chips: readonly ComposerChip[] = [],
): Transaction {
	const next = editDraft(readComposerDoc(tr.doc), from, to, text, chips);
	return replaceSource(tr, next, { from, to, length: text.length });
}

function narrowEdit(before: string, after: string, edit: ComposerSourceEdit): ComposerSourceEdit {
	let { from, to } = edit;
	let end = from + edit.length;
	while (from < to && from < end && before[from] === after[from]) from++;
	while (to > from && end > from && before[to - 1] === after[end - 1]) {
		to--;
		end--;
	}
	return { from, to, length: end - from };
}

function docAt(tr: Transaction, step: number): PMNode {
	return tr.docs[step] ?? tr.doc;
}

function stepsEdit(tr: Transaction, first: number, end: number): ComposerSourceEdit | null {
	let changed: { from: number; to: number } | null = null;
	for (const map of tr.mapping.maps.slice(first, end)) {
		const ranges: { from: number; to: number }[] = [];
		map.forEach((_from, _to, from, to) => {
			ranges.push({ from, to });
		});
		if (changed) changed = { from: map.map(changed.from, 1), to: map.map(changed.to, -1) };
		for (const { from, to } of ranges)
			changed = changed
				? { from: Math.min(changed.from, from), to: Math.max(changed.to, to) }
				: { from, to };
	}
	if (!changed) return null;
	const before = docAt(tr, first);
	const after = docAt(tr, end);
	const oldLength = sourceMap(before).length;
	const newLength = sourceMap(after).length;
	const from = toTextOffset(after, changed.from);
	const tail = Math.min(newLength - toTextOffset(after, changed.to), oldLength - from);
	return { from, to: oldLength - tail, length: newLength - tail - from };
}

export function composerSourceEdits(tr: Transaction): ComposerSourceEdit[] {
	const recorded: readonly RecordedEdits[] = tr.getMeta(SOURCE_EDITS) ?? [];
	const edits: ComposerSourceEdit[] = [];
	let step = 0;
	const plain = (end: number) => {
		for (; step < end; step++) {
			const edit = stepsEdit(tr, step, step + 1);
			if (edit) edits.push(edit);
		}
	};
	for (const { first, end, edits: exact } of recorded) {
		plain(first);
		step = end;
		if (exact) {
			edits.push(...exact());
			continue;
		}
		const rebuilt = stepsEdit(tr, first, end);
		if (!rebuilt) continue;
		const before = readComposerDoc(docAt(tr, first)).text;
		edits.push(narrowEdit(before, readComposerDoc(docAt(tr, end)).text, rebuilt));
	}
	plain(tr.steps.length);
	return edits;
}

export interface LineEdit {
	at: number;
	remove: number;
	insert: string;
}

function linesOnly(doc: PMNode, from: number, to: number): boolean {
	const $from = doc.resolve(from);
	const $to = doc.resolve(to);
	if ($from.sameParent($to)) return $from.parent.isTextblock;
	if ($from.depth !== 1 || $to.depth !== 1) return false;
	for (let index = $from.index(0); index <= $to.index(0); index++)
		if (doc.child(index).type.name !== COMPOSER_LINE) return false;
	return true;
}

export function editLines(tr: Transaction, edits: readonly LineEdit[]): Transaction {
	const first = edits[0];
	const last = edits.at(-1);
	if (!first || !last) return tr;
	const from = first.at;
	const to = last.at + last.remove;
	const { doc } = tr;
	const start = tr.steps.length;
	const exact = () =>
		[...edits].reverse().map(({ at, remove, insert }) => ({
			from: toTextOffset(doc, at),
			to: toTextOffset(doc, at + remove),
			length: insert.length,
		}));
	if (edits.length <= LINE_EDIT_STEPS || !linesOnly(doc, from, to)) {
		for (const { at, remove, insert } of [...edits].reverse()) {
			if (remove) tr.delete(at, at + remove);
			if (insert) tr.insertText(insert, at);
		}
		return recordEdits(tr, start, exact);
	}
	const { selection } = tr;
	const schema = tr.doc.type.schema;
	const pieces: string[] = [];
	let nodes: PMNode[] = [];
	const flush = () => {
		const text = pieces.join("");
		pieces.length = 0;
		if (text) nodes.push(schema.text(text));
	};
	let pos = from;
	let next = 0;
	const rebuild = (content: Fragment) => {
		nodes = [];
		content.forEach((node) => {
			if (!node.isText) {
				for (let edit = edits[next]; edit?.at === pos; edit = edits[++next])
					pieces.push(edit.insert);
				flush();
				nodes.push(node);
				pos += node.nodeSize;
				return;
			}
			const text = node.text ?? "";
			let cut = 0;
			for (let edit = edits[next]; edit && edit.at <= pos + text.length; edit = edits[++next]) {
				pieces.push(text.slice(cut, edit.at - pos), edit.insert);
				cut = edit.at - pos + edit.remove;
			}
			pieces.push(text.slice(cut));
			pos += text.length;
		});
	};
	const rest = () => {
		for (let edit = edits[next]; edit; edit = edits[++next]) pieces.push(edit.insert);
		flush();
	};
	const mapping = new Mapping(
		[...edits].reverse().map(({ at, remove, insert }) => new StepMap([at, remove, insert.length])),
	);
	const $from = doc.resolve(from);
	if ($from.sameParent(doc.resolve(to))) {
		rebuild($from.parent.content.cut(from - $from.start(), to - $from.start()));
		rest();
		tr.replaceWith(from, to, nodes);
	} else {
		const slice = doc.slice(from, to);
		const blocks: PMNode[] = [];
		slice.content.forEach((block, _offset, index) => {
			if (index > 0) pos += 2;
			rebuild(block.content);
			if (index === slice.content.childCount - 1) rest();
			else flush();
			blocks.push(block.copy(Fragment.from(nodes)));
		});
		tr.replace(from, to, new Slice(Fragment.from(blocks), slice.openStart, slice.openEnd));
	}
	return recordEdits(tr, start, exact).setSelection(selection.map(tr.doc, mapping));
}

export function replaceComposerSource(
	state: EditorState,
	from: number,
	to: number,
	text: string,
	chips: readonly ComposerChip[] = [],
): Transaction {
	const tr = replaceComposerRange(state.tr, from, to, text, chips);
	const caret = toDocPos(tr.doc, from + text.length, chips.length ? 1 : -1);
	return tr.setSelection(TextSelection.create(tr.doc, caret));
}

function activeCell({ doc, selection }: EditorState): ComposerTableRange | undefined {
	const { $head } = selection;
	if ($head.parent.type.name !== COMPOSER_CELL) return undefined;
	return { from: toTextOffset(doc, $head.start()), to: toTextOffset(doc, $head.end()) };
}

export function composerStructureTransaction(state: EditorState): Transaction | null {
	const next = composerContent(state.schema, readComposerDoc(state.doc), activeCell(state));
	if (next.eq(state.doc)) return null;
	const { selection, doc } = state;
	const anchor = toTextOffset(doc, selection.anchor);
	const head = toTextOffset(doc, selection.head);
	const tr = replaceDocument(state.tr, next);
	return tr.setSelection(
		selection instanceof TextSelection
			? TextSelection.create(tr.doc, toDocPos(tr.doc, anchor), toDocPos(tr.doc, head))
			: selection instanceof AllSelection
				? new AllSelection(tr.doc)
				: selection.map(tr.doc, tr.mapping),
	);
}
