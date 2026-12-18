import { type ComposerFence, composerFences, sourceLines } from "./composerFence";
import { composerRuns, type GfmRoot, parseGfm } from "./composerGfm";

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

type MdastNode = GfmRoot["children"][number];
type MdastTable = Extract<MdastNode, { type: "table" }>;
type MdastPositioned = {
	position?:
		| { start: { offset?: number | undefined }; end: { offset?: number | undefined } }
		| undefined;
};

const MAX_RUN_LENGTH = 4_000;
const MAX_TABLE_SOURCE = 16_000;
const MAX_TABLE_RUNS = 32;
const DELIMITER_CELL = /^[ \t]*:?-+:?[ \t]*$/;
const layouts = new WeakMap<GfmRoot, readonly ComposerTableLayout[]>();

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
	const lines = sourceLines(source.slice(from, to)).map((line) => ({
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

function tablesOf(source: string, root: GfmRoot): readonly ComposerTableLayout[] {
	const known = layouts.get(root);
	if (known) return known;
	const tables: ComposerTableLayout[] = [];
	for (const node of root.children) {
		if (node.type !== "table") continue;
		const layout = tableLayout(source, node);
		if (layout) tables.push(layout);
	}
	layouts.set(root, tables);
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

export function composerTables(
	text: string,
	fences: readonly ComposerFence[] = composerFences(text),
	parse: (source: string) => GfmRoot = parseGfm,
): ComposerTableLayout[] {
	if (!text.includes("|")) return [];
	const lines = sourceLines(text);
	const tables: ComposerTableLayout[] = [];
	let runs = 0;
	let budget = MAX_TABLE_SOURCE;
	for (const run of composerRuns(text, fences, lines)) {
		if (runs >= MAX_TABLE_RUNS) break;
		const length = run.to - run.from;
		if (length > MAX_RUN_LENGTH || length > budget) continue;
		if (!lines.slice(run.firstLine + 1, run.endLine).some((line) => isDelimiterRow(line.text)))
			continue;
		runs++;
		budget -= length;
		const source = text.slice(run.from, run.to);
		for (const table of tablesOf(source, parse(source))) {
			if (table.from + run.from >= run.start) tables.push(shift(table, run.from));
		}
	}
	return tables;
}
