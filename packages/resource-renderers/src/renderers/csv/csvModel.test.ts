import { expect, test } from "bun:test";
import type { ReviewAnchor } from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import { csvRenderer } from ".";
import {
	alignCsvRows,
	changedCellIndices,
	csvSelectionDraft,
	parseCsv,
	sniffDelimiter,
	tableCellOfAnchor,
} from "./csvModel";

test("RFC-4180 parsing handles quoted, escaped, multiline, and CRLF fields", () => {
	const table = parseCsv('name,note\r\n"A","line 1\r\nline 2"\r\n"B","say ""hello"""');
	expect(table.rows.map((row) => row.cells)).toEqual([
		["name", "note"],
		["A", "line 1\nline 2"],
		["B", 'say "hello"'],
	]);
	expect(table.rows.map((row) => [row.startLine, row.endLine])).toEqual([
		[1, 1],
		[2, 3],
		[4, 4],
	]);
});

test("a leading UTF-8 BOM is not part of the first cell", () => {
	const table = parseCsv('\uFEFF"name","note"\r\nAda,ok');
	expect(table.rows.map((row) => row.cells)).toEqual([
		["name", "note"],
		["Ada", "ok"],
	]);
	expect(table.rows[0]?.raw).toBe('"name","note"');
	expect(parseCsv("\uFEFFid,name\n1,Ann").rows[0]?.cells).toEqual(["id", "name"]);
});

test("TSV parsing keeps delimiters inside quoted fields", () => {
	const table = parseCsv('a\tb\n1\t"two\tparts"', "\t");
	expect(table.rows[1]?.cells).toEqual(["1", "two\tparts"]);
});

test("row alignment pairs replacements and highlights only changed cells", () => {
	const original = parseCsv("id,name,role\n1,Ada,dev\n2,Lin,ops\n3,Sam,qa").rows;
	const modified = parseCsv("id,name,role\n1,Ada,lead\n2,Lin,ops\n4,Jo,qa").rows;
	const aligned = alignCsvRows(original, modified);
	expect(aligned.map((row) => row.kind)).toEqual(["unchanged", "changed", "unchanged", "changed"]);
	expect(aligned[1]?.changedCells).toEqual([2]);
	expect(aligned[3]?.changedCells).toEqual([0, 1]);
	const originalRow = original[1];
	const modifiedRow = modified[1];
	if (!originalRow || !modifiedRow) throw new Error("Expected aligned fixture rows");
	expect(changedCellIndices(originalRow, modifiedRow)).toEqual([2]);
});

test("a selected table cell round-trips and becomes unplaced after deletion", () => {
	const table = parseCsv('name,note\nAda,"line 1\nline 2"\nLin,ok');
	const draft = csvSelectionDraft(table.rows, {
		anchor: { row: 1, col: 1 },
		focus: { row: 2, col: 1 },
	});
	expect(draft).toEqual({
		selectors: [
			{ kind: "lineRange", startLine: 2, endLine: 4 },
			{ kind: "structural", scheme: "table-cell", ref: "1:1" },
		],
		label: "R1C1",
	});
	const anchor: ReviewAnchor = {
		path: "people.csv",
		side: "worktree",
		contentHash: "hash",
		selectors: [
			...(draft?.selectors ?? []),
			{ kind: "textQuote", exact: 'Ada,"line 1\nline 2"\nLin,ok', prefix: "", suffix: "" },
		],
	};
	expect(tableCellOfAnchor(anchor, table.rows)).toEqual({ row: 1, col: 1 });
	expect(tableCellOfAnchor(anchor, parseCsv("name,note").rows)).toBeNull();
	const shiftedAnchor: ReviewAnchor = {
		...anchor,
		selectors: anchor.selectors.map((selector) =>
			selector.kind === "lineRange" ? { kind: "lineRange", startLine: 4, endLine: 4 } : selector,
		),
	};
	expect(
		tableCellOfAnchor(shiftedAnchor, parseCsv("name,note\nNew,row\nAda,line\nLin,ok").rows),
	).toBeNull();
});

test("a large table selection preserves its full source range in either direction", () => {
	const count = 200_000;
	const table = parseCsv(`id,note\n${"1,example\n".repeat(count)}`);
	for (const [anchor, focus] of [
		[1, count],
		[count, 1],
	] as const) {
		expect(
			csvSelectionDraft(table.rows, {
				anchor: { row: anchor, col: 1 },
				focus: { row: focus, col: 1 },
			}),
		).toEqual({
			selectors: [
				{ kind: "lineRange", startLine: 2, endLine: count + 1 },
				{ kind: "structural", scheme: "table-cell", ref: `${anchor}:1` },
			],
			label: `R${anchor}C1`,
		});
	}
});

test("CSV renderer registration declares table-cell and line anchors", () => {
	expect(currentTranslator()(csvRenderer.labelKey)).toBe("Table");
	expect(csvRenderer).toMatchObject({
		id: "thinkrail/csv",
		labelKey: "viewer.renderer.table",
		match: { glob: ["*.csv", "*.tsv"], text: true },
		rank: 120,
		capabilities: {
			anchors: {
				view: ["line", "structural:table-cell"],
				diff: ["line", "structural:table-cell"],
			},
			mobile: true,
		},
	});
});

test("the delimiter is the one that splits the sampled records into a consistent multi-column shape, comma winning any tie", () => {
	expect(sniffDelimiter("a.csv", "id,name\n1,Ann\n")).toBe(",");
	expect(sniffDelimiter("a.csv", "id;name;score\n1;Ann;9,5\n2;Bob;7,25\n")).toBe(";");
	expect(sniffDelimiter("a.csv", "id|name\n1|Ann\n")).toBe("|");
	expect(sniffDelimiter("a.csv", '"last, first";score\n"Doe, Jane";8\n')).toBe(";");
	expect(sniffDelimiter("a.tsv", "id;name\n")).toBe("\t");
	expect(sniffDelimiter("a.csv", "", "id;name\n1;Ann\n")).toBe(";");
	expect(sniffDelimiter("a.csv", "")).toBe(",");
	expect(sniffDelimiter("a.csv", "\n\nid;name;score\n1;Ann;2\n")).toBe(";");
	expect(sniffDelimiter("a.csv", "\uFEFFid;name\r\n1;Ann\r\n")).toBe(";");
	expect(sniffDelimiter("a.csv", "single column\nstill one\n")).toBe(",");
	expect(sniffDelimiter("a.csv", "notes;draft;final,name\na;b;c,Ada\n")).toBe(",");
	expect(sniffDelimiter("a.csv", "notes,name\na;b;c,Ada\n")).toBe(",");
	expect(sniffDelimiter("a.csv", "a;b;c\nd;e\nf;g;h\n")).toBe(",");
	expect(sniffDelimiter("a.csv", "a;b|c\nd;e|f\n")).toBe(",");
});

test("delimiter sniffing samples records, so a quoted multiline field does not hide the delimiter", () => {
	expect(sniffDelimiter("a.csv", 'id;note\n1;"hello\nworld"\n2;"bye"\n')).toBe(";");
	expect(sniffDelimiter("a.csv", 'id,note\n1,"hello\nworld"\n2,"bye"\n')).toBe(",");
	expect(sniffDelimiter("a.csv", 'id;note\n1;"say ""hi""\nthere"\n2;"bye"\n')).toBe(";");
	expect(sniffDelimiter("a.csv", 'id;note\n1;""\n2;""\n')).toBe(";");
});
