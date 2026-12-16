import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export type ComposerTableAlign = "left" | "right" | "center" | null;

export interface ComposerTableRange {
	from: number;
	to: number;
}

export interface ComposerTableRow extends ComposerTableRange {
	kind: "header" | "delimiter" | "body";
	cells: readonly ComposerTableRange[];
}

export interface ComposerTableLayout extends ComposerTableRange {
	align: readonly ComposerTableAlign[];
	rows: readonly ComposerTableRow[];
}

type Line = ComposerTableRange & { text: string };
type MdastRoot = ReturnType<typeof fromMarkdown>;
type MdastNode = MdastRoot["children"][number];
type MdastTable = Extract<MdastNode, { type: "table" }>;
type MdastPositioned = {
	position?:
		| { start: { offset?: number | undefined }; end: { offset?: number | undefined } }
		| undefined;
};

const MAX_RUN_LENGTH = 4_000;
const MAX_TABLE_SOURCE = 16_000;
const MAX_TABLE_RUNS = 32;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const DELIMITER_CELL = /^[ \t]*:?-+:?[ \t]*$/;
const INDENTED = /^[ \t]/;
const PARSE_OPTIONS = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
const cache = new Map<string, readonly ComposerTableLayout[]>();

function splitLines(text: string): Line[] {
	const lines: Line[] = [];
	let from = 0;
	for (;;) {
		const end = text.indexOf("\n", from);
		const to = end < 0 ? text.length : end;
		lines.push({ from, to, text: text.slice(from, to) });
		if (end < 0) return lines;
		from = end + 1;
	}
}

function openFence(line: string) {
	const match = FENCE.exec(line);
	const marker = match?.[1];
	if (!marker || (marker.startsWith("`") && match[2]?.includes("`"))) return null;
	return marker;
}

function closesFence(line: string, marker: string): boolean {
	const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
	return !!match && match[0] === marker[0] && match.length >= marker.length;
}

function isDelimiterRow(line: string): boolean {
	if (!line.includes("|")) return false;
	let from = 0;
	let to = line.length;
	while (from < to && (line[from] === " " || line[from] === "\t")) from++;
	while (to > from && (line[to - 1] === " " || line[to - 1] === "\t")) to--;
	if (line[from] === "|") from++;
	if (to > from && line[to - 1] === "|") to--;
	return line
		.slice(from, to)
		.split("|")
		.every((cell) => DELIMITER_CELL.test(cell));
}

function offsetOf(node: MdastPositioned, edge: "start" | "end"): number | undefined {
	return node.position?.[edge].offset;
}

function cellContent(source: string, cell: MdastNode, end: number): ComposerTableRange | null {
	const start = offsetOf(cell, "start");
	if (start === undefined) return null;
	const children = "children" in cell ? cell.children : [];
	const first = children[0];
	const last = children.at(-1);
	if (first && last) {
		const from = offsetOf(first, "start");
		const to = offsetOf(last, "end");
		return from === undefined || to === undefined ? null : { from, to };
	}
	let at = start;
	if (source[at] === "|") at++;
	if (at < end && (source[at] === " " || source[at] === "\t")) at++;
	return { from: at, to: at };
}

function tableLayout(source: string, table: MdastTable): ComposerTableLayout | null {
	const start = offsetOf(table, "start");
	const end = offsetOf(table, "end");
	if (start === undefined || end === undefined) return null;
	const from = source.lastIndexOf("\n", start - 1) + 1;
	const stop = source.indexOf("\n", end);
	const to = stop < 0 ? source.length : stop;
	const lines = splitLines(source.slice(from, to)).map((line) => ({
		...line,
		from: line.from + from,
		to: line.to + from,
	}));
	if (lines.length !== table.children.length + 1) return null;
	const rows: ComposerTableRow[] = [];
	for (const [index, row] of table.children.entries()) {
		const line = lines[index === 0 ? 0 : index + 1];
		const rowStart = offsetOf(row, "start");
		const rowEnd = offsetOf(row, "end");
		if (!line || rowStart === undefined || rowEnd === undefined) return null;
		if (rowStart < line.from || rowEnd > line.to) return null;
		const cells: ComposerTableRange[] = [];
		let at = line.from;
		for (const cell of row.children) {
			const content = cellContent(source, cell, offsetOf(cell, "end") ?? line.to);
			if (!content || content.from < at || content.to > line.to) return null;
			cells.push(content);
			at = content.to;
		}
		rows.push({ kind: index === 0 ? "header" : "body", from: line.from, to: line.to, cells });
		if (index === 0) {
			const delimiter = lines[1];
			if (!delimiter) return null;
			rows.push({ kind: "delimiter", from: delimiter.from, to: delimiter.to, cells: [] });
		}
	}
	return { from, to, align: table.align ?? [], rows };
}

function parseTables(source: string): readonly ComposerTableLayout[] {
	const cached = cache.get(source);
	if (cached) {
		cache.delete(source);
		cache.set(source, cached);
		return cached;
	}
	const tables: ComposerTableLayout[] = [];
	for (const node of fromMarkdown(source, PARSE_OPTIONS).children) {
		if (node.type !== "table") continue;
		const layout = tableLayout(source, node);
		if (layout) tables.push(layout);
	}
	cache.set(source, tables);
	if (cache.size > MAX_TABLE_RUNS) cache.delete(cache.keys().next().value ?? "");
	return tables;
}

function shift(table: ComposerTableLayout, by: number): ComposerTableLayout {
	const move = ({ from, to }: ComposerTableRange) => ({ from: from + by, to: to + by });
	return {
		...move(table),
		align: table.align,
		rows: table.rows.map((row) => ({ ...row, ...move(row), cells: row.cells.map(move) })),
	};
}

export function composerTables(text: string): ComposerTableLayout[] {
	if (!text.includes("|")) return [];
	const lines = splitLines(text);
	const tables: ComposerTableLayout[] = [];
	let fence: string | null = null;
	let owner = 0;
	let runStart = -1;
	let runOwner = 0;
	let runs = 0;
	let budget = MAX_TABLE_SOURCE;
	const flush = (end: number) => {
		if (runStart < 0) return;
		const start = runStart;
		runStart = -1;
		const first = lines[start];
		const last = lines[end - 1];
		if (!first || !last || runs >= MAX_TABLE_RUNS) return;
		const from = INDENTED.test(first.text) ? (lines[runOwner]?.from ?? first.from) : first.from;
		const length = last.to - from;
		if (length > MAX_RUN_LENGTH || length > budget) return;
		if (!lines.slice(start + 1, end).some((line) => isDelimiterRow(line.text))) return;
		runs++;
		budget -= length;
		for (const table of parseTables(text.slice(from, last.to))) {
			if (table.from + from >= first.from) tables.push(shift(table, from));
		}
	};
	for (const [index, { text: line }] of lines.entries()) {
		if (fence) {
			if (closesFence(line, fence)) fence = null;
			owner = index + 1;
			continue;
		}
		const marker = openFence(line);
		if (marker) {
			flush(index);
			fence = marker;
			owner = index + 1;
			continue;
		}
		if (!line.trim()) {
			flush(index);
			continue;
		}
		if (runStart < 0) {
			runStart = index;
			runOwner = owner;
		}
		if (!INDENTED.test(line)) owner = index;
	}
	flush(lines.length);
	return tables;
}
