import { GapCursor } from "@tiptap/pm/gapcursor";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import {
	AllSelection,
	type EditorState,
	Selection,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import type { ComposerChip } from "@/store";
import { type ComposerDraft, editDraft } from "./composerDraft";
import {
	COMPOSER_CELL,
	COMPOSER_LINE,
	COMPOSER_ROW,
	COMPOSER_SYNTAX,
	COMPOSER_TABLE,
	readComposerDoc,
	replaceComposerDraft,
	sourceLength,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import {
	finalTableGap,
	isLiveMarkdown,
	revealTableSource,
	showsTableSource,
} from "./composerStructure";
import type { ComposerTableAlign } from "./composerTable";

export type ComposerTableAction =
	| "row-above"
	| "row-below"
	| "delete-row"
	| "column-left"
	| "column-right"
	| "delete-column"
	| "align-left"
	| "align-center"
	| "align-right";

export interface ComposerTableFocus {
	row: number;
	column: number;
	columns: number;
	align: ComposerTableAlign;
}

interface Range {
	from: number;
	to: number;
}

interface Edit extends Range {
	text: string;
}

interface LiveCell {
	tablePos: number;
	table: PMNode;
	rowIndex: number;
	column: number;
}

interface RowSource extends Range {
	kind: string;
}

interface Segments {
	segments: Range[];
	lead: boolean;
	trail: boolean;
	start: number;
}

const BLANK_CELL = "  ";
const SPACE = /[ \t]/;

function liveCellAt(state: EditorState, $pos: ResolvedPos): LiveCell | null {
	if (!isLiveMarkdown(state) || state.selection instanceof AllSelection) return null;
	if ($pos.depth < 3 || $pos.parent.type.name !== COMPOSER_CELL) return null;
	if (showsTableSource(state, $pos.pos)) return null;
	const row = $pos.node(2);
	let column = 0;
	for (let i = 0; i < $pos.index(2); i++) if (row.child(i).type.name === COMPOSER_CELL) column++;
	return { tablePos: $pos.before(1), table: $pos.node(1), rowIndex: $pos.index(1), column };
}

function liveCell(state: EditorState): LiveCell | null {
	return liveCellAt(state, state.selection.$head);
}

function cellCount(row: PMNode): number {
	let count = 0;
	row.forEach((part) => {
		if (part.type.name === COMPOSER_CELL) count++;
	});
	return count;
}

function cellRange(table: PMNode, tablePos: number, rowIndex: number, column: number): Range {
	let index = Math.max(0, Math.min(rowIndex, table.childCount - 1));
	while (index > 0 && cellCount(table.child(index)) === 0) index--;
	const row = table.child(index);
	let pos = tablePos + 2;
	for (let i = 0; i < index; i++) pos += table.child(i).nodeSize;
	const target = Math.max(0, Math.min(column, cellCount(row) - 1));
	let seen = 0;
	for (let i = 0; i < row.childCount; i++) {
		const part = row.child(i);
		if (part.type.name === COMPOSER_CELL && seen++ === target)
			return { from: pos + 1, to: pos + 1 + part.content.size };
		pos += part.nodeSize;
	}
	return { from: pos, to: pos };
}

function cellRows(table: PMNode): number[] {
	const rows: number[] = [];
	table.forEach((row, _offset, index) => {
		if (row.attrs.kind !== "delimiter" && cellCount(row) > 0) rows.push(index);
	});
	return rows;
}

function tableRows(doc: PMNode, tablePos: number, table: PMNode): RowSource[] {
	let offset = toTextOffset(doc, tablePos + 3);
	const rows: RowSource[] = [];
	table.forEach((row) => {
		const from = offset;
		row.forEach((part) => {
			offset += sourceLength(part);
		});
		rows.push({ kind: String(row.attrs.kind), from, to: offset });
		offset += 1;
	});
	return rows;
}

function inChip(chips: readonly ComposerChip[], at: number): ComposerChip | undefined {
	return chips.find((chip) => at >= chip.from && at < chip.to);
}

function rowSegments(draft: ComposerDraft, { from, to }: Range): Segments {
	const { text, chips } = draft;
	const pipes: number[] = [];
	for (let at = from; at < to; at++) {
		const chip = inChip(chips, at);
		if (chip) at = chip.to - 1;
		else if (text[at] === "\\") at++;
		else if (text[at] === "|") pipes.push(at);
	}
	let start = from;
	while (start < to && SPACE.test(text[start] ?? "")) start++;
	let end = to;
	while (end > start && SPACE.test(text[end - 1] ?? "")) end--;
	const lead = pipes[0] === start;
	const trail = pipes.at(-1) === end - 1 && (pipes.length > 1 || !lead);
	const segments: Range[] = [];
	let begin = lead ? start + 1 : start;
	for (const pipe of lead ? pipes.slice(1) : pipes) {
		segments.push({ from: begin, to: pipe });
		begin = pipe + 1;
	}
	if (!trail) segments.push({ from: begin, to });
	return { segments, lead, trail, start };
}

function trimmed(text: string, { from, to }: Range): Range {
	let start = from;
	while (start < to && SPACE.test(text[start] ?? "")) start++;
	let end = to;
	while (end > start && SPACE.test(text[end - 1] ?? "")) end--;
	return { from: start, to: end };
}

function delimiterAlign(text: string, segment: Range | undefined): ComposerTableAlign {
	if (!segment) return null;
	const { from, to } = trimmed(text, segment);
	const left = text[from] === ":";
	const right = to > from && text[to - 1] === ":";
	return left && right ? "center" : left ? "left" : right ? "right" : null;
}

function newRow(draft: ComposerDraft, row: RowSource, columns: number): string {
	const { start } = rowSegments(draft, row);
	const indent = draft.text.slice(row.from, start);
	return `${indent}|${Array.from({ length: columns }, () => BLANK_CELL).join("|")}|`;
}

function insertColumn(draft: ComposerDraft, rows: RowSource[], k: number, column: number): Edit[] {
	const { text } = draft;
	const delimiter = rows.find((row) => row.kind === "delimiter");
	const model = delimiter ? rowSegments(draft, delimiter).segments : [];
	const source = model[Math.min(column, model.length - 1)];
	const dashes = source ? text.slice(source.from, source.to).replaceAll(":", "-") : "---";
	const edits: Edit[] = [];
	for (const row of rows) {
		const { segments, lead, trail } = rowSegments(draft, row);
		const n = segments.length;
		if (k > n || n === 0) continue;
		const cell = row.kind === "delimiter" ? dashes : BLANK_CELL;
		const first = segments[0];
		const previous = segments[k - 1];
		const before =
			k === 0 ? (lead && first ? first.from - 1 : null) : previous ? previous.to : null;
		if (k < n && before !== null)
			edits.push({ from: before + 1, to: before + 1, text: `${cell}|` });
		else if (k < n && first) edits.push({ from: first.from, to: first.from, text: `|${cell}|` });
		else if (trail && previous)
			edits.push({ from: previous.to + 1, to: previous.to + 1, text: `${cell}|` });
		else edits.push({ from: row.to, to: row.to, text: `|${cell}|` });
	}
	return edits;
}

function deleteColumn(draft: ComposerDraft, rows: RowSource[], k: number): Edit[] {
	const edits: Edit[] = [];
	for (const row of rows) {
		const { segments, lead, trail } = rowSegments(draft, row);
		const segment = segments[k];
		if (!segment) continue;
		if (segments.length === 1) {
			const content = trimmed(draft.text, segment);
			const bare = !lead && !trail;
			if (content.from < content.to || bare) edits.push({ ...content, text: bare ? "|" : "" });
		} else if ((k === 0 && !lead) || (k === segments.length - 1 && !trail)) {
			edits.push({ ...segment, text: "" });
		} else edits.push({ from: segment.from, to: segment.to + 1, text: "" });
	}
	return edits;
}

function alignColumn(
	draft: ComposerDraft,
	rows: RowSource[],
	k: number,
	align: Exclude<ComposerTableAlign, null>,
): Edit[] {
	const delimiter = rows.find((row) => row.kind === "delimiter");
	const segment = delimiter ? rowSegments(draft, delimiter).segments[k] : undefined;
	if (!segment) return [];
	const target = delimiterAlign(draft.text, segment) === align ? null : align;
	const content = trimmed(draft.text, segment);
	const left = target === "left" || target === "center" ? 1 : 0;
	const right = target === "right" || target === "center" ? 1 : 0;
	const width = content.to - content.from;
	const dashes = Math.max(1, width - left - right);
	return [{ ...content, text: `${left ? ":" : ""}${"-".repeat(dashes)}${right ? ":" : ""}` }];
}

function applyEdits(state: EditorState, edits: Edit[]): Transaction {
	let draft = readComposerDoc(state.doc);
	for (const edit of [...edits].sort((a, b) => b.from - a.from))
		draft = editDraft(draft, edit.from, edit.to, edit.text);
	return replaceComposerDraft(state.tr, draft);
}

function selectCell(
	tr: Transaction,
	tablePos: number,
	rowIndex: number,
	column: number,
	whole: boolean,
): Transaction {
	const table = tr.doc.nodeAt(tablePos);
	if (table?.type.name !== COMPOSER_TABLE) return tr;
	const { from, to } = cellRange(table, tablePos, rowIndex, column);
	return tr.setSelection(TextSelection.create(tr.doc, whole ? from : to, to)).scrollIntoView();
}

function insertRow(state: EditorState, cell: LiveCell, above: boolean): Transaction | null {
	const draft = readComposerDoc(state.doc);
	const rows = tableRows(state.doc, cell.tablePos, cell.table);
	const header = rows[0];
	const current = rows[cell.rowIndex];
	if (!header || !current || (above && cell.rowIndex === 0)) return null;
	const anchor = cell.rowIndex === 0 ? rows[1] : current;
	if (!anchor) return null;
	const columns = rowSegments(draft, header).segments.length;
	const line = newRow(draft, current, columns);
	const edit = above
		? { from: anchor.from, to: anchor.from, text: `${line}\n` }
		: { from: anchor.to, to: anchor.to, text: `\n${line}` };
	const rowIndex = above ? cell.rowIndex : Math.max(cell.rowIndex, 1) + 1;
	return selectCell(applyEdits(state, [edit]), cell.tablePos, rowIndex, cell.column, false);
}

function deleteRow(state: EditorState, cell: LiveCell): Transaction | null {
	if (cell.rowIndex < 2) return null;
	const row = tableRows(state.doc, cell.tablePos, cell.table)[cell.rowIndex];
	if (!row) return null;
	const tr = applyEdits(state, [{ from: row.from - 1, to: row.to, text: "" }]);
	const rowIndex = Math.min(cell.rowIndex, cell.table.childCount - 2);
	return selectCell(tr, cell.tablePos, rowIndex, cell.column, false);
}

function columnCount(cell: LiveCell): number {
	return cellCount(cell.table.child(0));
}

function columnAction(state: EditorState, cell: LiveCell, action: ComposerTableAction) {
	const draft = readComposerDoc(state.doc);
	const rows = tableRows(state.doc, cell.tablePos, cell.table);
	if (action === "column-left" || action === "column-right") {
		const k = action === "column-left" ? cell.column : cell.column + 1;
		const tr = applyEdits(state, insertColumn(draft, rows, k, cell.column));
		return selectCell(tr, cell.tablePos, cell.rowIndex, k, false);
	}
	if (action === "delete-column") {
		const tr = applyEdits(state, deleteColumn(draft, rows, cell.column));
		return selectCell(tr, cell.tablePos, cell.rowIndex, cell.column, false);
	}
	const align = action === "align-left" ? "left" : action === "align-center" ? "center" : "right";
	const edits = alignColumn(draft, rows, cell.column, align);
	if (!edits.length) return null;
	const { anchor, head } = state.selection;
	const anchorOffset = toTextOffset(state.doc, anchor);
	const headOffset = toTextOffset(state.doc, head);
	const tr = applyEdits(state, edits);
	const shift = (offset: number) =>
		edits.reduce(
			(at, edit) => (edit.to <= offset ? at + edit.text.length - (edit.to - edit.from) : at),
			offset,
		);
	const pos = (offset: number) => toDocPos(tr.doc, shift(offset));
	return tr.setSelection(TextSelection.create(tr.doc, pos(anchorOffset), pos(headOffset)));
}

export function composerTableFocus(state: EditorState): ComposerTableFocus | null {
	const cell = liveCell(state);
	if (!cell) return null;
	const align: unknown = state.selection.$head.parent.attrs.align;
	return {
		row: Math.max(0, cellRows(cell.table).indexOf(cell.rowIndex)),
		column: cell.column,
		columns: columnCount(cell),
		align: align === "left" || align === "center" || align === "right" ? align : null,
	};
}

export function tableActionAvailable(
	focus: ComposerTableFocus,
	action: ComposerTableAction,
): boolean {
	if (action === "row-above" || action === "delete-row") return focus.row > 0;
	if (action === "row-below") return true;
	if (focus.column >= focus.columns) return false;
	return action !== "delete-column" || focus.columns > 1;
}

export function composerTableAction(
	state: EditorState,
	action: ComposerTableAction,
): Transaction | null {
	const cell = liveCell(state);
	const focus = composerTableFocus(state);
	if (!cell || !focus || !tableActionAvailable(focus, action)) return null;
	if (action === "row-above" || action === "row-below")
		return insertRow(state, cell, action === "row-above");
	if (action === "delete-row") return deleteRow(state, cell);
	return columnAction(state, cell, action);
}

function exitTable(state: EditorState, cell: LiveCell, dir: 1 | -1): Transaction | null {
	const { doc } = state;
	if (dir < 0) {
		if (cell.tablePos === 0) return null;
		const before = Selection.findFrom(doc.resolve(cell.tablePos), -1, true);
		return before ? state.tr.setSelection(before).scrollIntoView() : null;
	}
	const after = cell.tablePos + cell.table.nodeSize;
	if (after >= doc.content.size)
		return state.tr.setSelection(new GapCursor(doc.resolve(after))).scrollIntoView();
	const next = Selection.findFrom(doc.resolve(after), 1, true);
	return next ? state.tr.setSelection(next).scrollIntoView() : null;
}

function atTableGap(state: EditorState): number | null {
	const { selection, doc } = state;
	if (!(selection instanceof GapCursor) || !isLiveMarkdown(state)) return null;
	return finalTableGap(doc) === selection.head ? selection.head : null;
}

function lastCell(state: EditorState, whole: boolean): Transaction | null {
	const gap = atTableGap(state);
	const table = state.doc.lastChild;
	if (gap === null || !table) return null;
	const tablePos = gap - table.nodeSize;
	return selectCell(state.tr, tablePos, table.childCount - 1, Number.MAX_SAFE_INTEGER, whole);
}

export function moveTableCell(state: EditorState, dir: 1 | -1): Transaction | null {
	if (dir < 0 && atTableGap(state) !== null) return lastCell(state, true);
	const cell = liveCell(state);
	if (!cell) return null;
	const rows = cellRows(cell.table);
	const order: [number, number][] = rows.flatMap((rowIndex) =>
		Array.from({ length: cellCount(cell.table.child(rowIndex)) }, (_, column): [number, number] => [
			rowIndex,
			column,
		]),
	);
	const index = order.findIndex(([row, column]) => row === cell.rowIndex && column === cell.column);
	const target = order[index + dir];
	if (!target) return exitTable(state, cell, dir);
	return selectCell(state.tr, cell.tablePos, target[0], target[1], true);
}

export function tableRowDown(state: EditorState): Transaction | null {
	const cell = liveCell(state);
	if (!cell) return null;
	const rows = cellRows(cell.table);
	const next = rows[rows.indexOf(cell.rowIndex) + 1];
	if (next === undefined) return insertRow(state, cell, false);
	return selectCell(state.tr, cell.tablePos, next, cell.column, true);
}

export function inLiveTable(state: EditorState): boolean {
	return liveCell(state) !== null;
}

export function atLiveTableGap(state: EditorState): boolean {
	return atTableGap(state) !== null;
}

export function leaveTableGap(state: EditorState): Transaction | null {
	return lastCell(state, false);
}

export function enterTableGap(
	state: EditorState,
	endOfTextblock: boolean,
	lastColumn: boolean,
): Transaction | null {
	const { selection, doc } = state;
	const gap = finalTableGap(doc);
	const cell = selection.empty ? liveCell(state) : null;
	if (!cell || gap === null || cell.tablePos + cell.table.nodeSize !== gap) return null;
	const row = cell.table.child(cell.rowIndex);
	if (cell.rowIndex !== cell.table.childCount - 1 || !endOfTextblock) return null;
	if (lastColumn && cell.column !== cellCount(row) - 1) return null;
	return state.tr.setSelection(new GapCursor(doc.resolve(gap))).scrollIntoView();
}

const TABLE_GAP_PREFIX = "\n\n";

export function tableGapPrefix(state: EditorState, pos: number): string {
	if (!isLiveMarkdown(state)) return "";
	const { doc } = state;
	if (pos === finalTableGap(doc)) return TABLE_GAP_PREFIX;
	const end = TextSelection.atEnd(doc).$head;
	const trailing = pos === end.pos && end.parent.type.name === COMPOSER_SYNTAX;
	return trailing && !showsTableSource(state, pos) ? TABLE_GAP_PREFIX : "";
}

export function tableGapPrefixAt(state: EditorState, offset: number): string {
	const { doc, selection } = state;
	const gap = selection instanceof GapCursor && toTextOffset(doc, selection.head) === offset;
	return tableGapPrefix(state, gap ? selection.head : toDocPos(doc, offset));
}

function closedCell($pos: ResolvedPos): boolean {
	const next = $pos.node(2).maybeChild($pos.index(2) + 1);
	return !!next && next.type.name !== COMPOSER_CELL && next.textContent.includes("|");
}

export function typedCellText(state: EditorState, pos: number, text: string): string {
	if (!text.includes("|")) return text;
	const $pos = state.doc.resolve(pos);
	if (!liveCellAt(state, $pos) || !closedCell($pos)) return text;
	const before = $pos.parent.textBetween(0, $pos.parentOffset);
	const slashes = before.length - before.replace(/\\+$/, "").length;
	let out = "";
	let escaped = slashes % 2 === 1;
	for (const char of text) {
		if (char === "|" && !escaped) out += "\\|";
		else out += char;
		escaped = char === "\\" ? !escaped : false;
	}
	return out;
}

function cellSpan(table: PMNode, tablePos: number): Range {
	const span = { from: -1, to: -1 };
	table.descendants((node, offset) => {
		if (node.type.name === COMPOSER_ROW) return true;
		if (node.type.name === COMPOSER_CELL) {
			const start = tablePos + 2 + offset;
			if (span.from < 0) span.from = start;
			span.to = start + node.content.size;
		}
		return false;
	});
	return span;
}

function pipelessEdge(row: PMNode, index: number): boolean {
	const pipe = (node: PMNode | null) =>
		!!node && node.type.name !== COMPOSER_CELL && node.textContent.includes("|");
	return !pipe(row.maybeChild(index - 1)) || !pipe(row.maybeChild(index + 1));
}

function coversTable(table: PMNode, pos: number, from: number, to: number): boolean {
	const cells = cellSpan(table, pos);
	return from <= cells.from && to >= cells.to && (from < pos || to > pos + table.nodeSize);
}

/**
 * The range a live grid edit over `from`–`to` acts on, or null when it is no grid edit. A covered
 * table counts whole: an end that snapped into its edge cell widens to the table's first or last
 * source character, so cut, copy and drag carry exactly what the deletion removes.
 */
export function liveGridRange(state: EditorState, from: number, to: number): Range | null {
	if (!isLiveMarkdown(state) || state.selection instanceof AllSelection) return null;
	let live = false;
	let source = false;
	const range = { from, to };
	state.doc.nodesBetween(from, to, (node, pos) => {
		if (node.type.name !== COMPOSER_TABLE) return false;
		if (showsTableSource(state, pos + 3)) source = true;
		else live = true;
		if (coversTable(node, pos, from, to)) {
			range.from = Math.min(range.from, pos + 3);
			range.to = Math.max(range.to, pos + node.nodeSize - 3);
		}
		return false;
	});
	return live && !source ? range : null;
}

export function liveGridReplace(
	state: EditorState,
	from: number,
	to: number,
	content: PMNode | string,
): Transaction | null {
	if (!liveGridRange(state, from, to)) return null;
	const { doc } = state;
	const ranges: [number, number][] = [];
	let run: [number, number] | null = null;
	let kept: { pos: number; index: number } | null = null;
	let reveal: number | null = null;
	const flush = () => {
		if (run && run[0] < run[1]) ranges.push(run);
		run = null;
	};
	const extend = (start: number, end: number) => {
		if (run) run[1] = end;
		else run = [start, end];
	};
	doc.nodesBetween(from, to, (node, pos, parent, index) => {
		if (node.type.name === COMPOSER_TABLE) {
			if (!coversTable(node, pos, from, to)) {
				kept = { pos, index };
				return true;
			}
			extend(pos, pos + node.nodeSize);
			return false;
		}
		if (node.type.name === COMPOSER_ROW) return true;
		if (!node.isTextblock) return false;
		const contentEnd = pos + node.nodeSize - 1;
		let start = Math.max(from, pos + 1);
		const end = Math.min(to, contentEnd);
		if (node.type.name === COMPOSER_LINE) {
			const ending = kept?.index === index - 1 && start === pos + 1 && end < contentEnd;
			if (ending && node.firstChild?.text?.startsWith("\n")) start++;
			extend(start, end);
			return false;
		}
		flush();
		if (node.type.name !== COMPOSER_CELL || start >= end) return false;
		ranges.push([start, end]);
		const emptied = start === pos + 1 && end === contentEnd;
		if (emptied && parent && kept && pipelessEdge(parent, index)) reveal = kept.pos;
		return false;
	});
	flush();
	const tr = state.tr;
	for (const [start, end] of ranges.reverse()) tr.delete(start, end);
	const at = Selection.near(tr.doc.resolve(tr.mapping.map(from, -1)), 1).from;
	if (typeof content !== "string") tr.insert(at, content);
	else if (content) tr.insertText(content, at);
	const size = typeof content === "string" ? content.length : content.nodeSize;
	tr.setSelection(TextSelection.create(tr.doc, at + size));
	return reveal === null ? tr : revealTableSource(tr, reveal);
}
