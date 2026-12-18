import { describe, expect, test } from "bun:test";
import { composerTables } from "./composerTable";

const slices = (text: string, ranges: readonly { from: number; to: number }[]) =>
	ranges.map(({ from, to }) => text.slice(from, to));

describe("composerTables", () => {
	test("reads rows as whole lines and cells as the content GFM reads, padding excluded", () => {
		const text = "intro\n| a |  b  |  |\n|:--|--:|---|\n| \\| | `x` |\nrow\n\nafter";
		const [table, ...rest] = composerTables(text);
		expect(rest).toEqual([]);
		if (!table) throw new Error("no table");
		expect(text.slice(table.from, table.to)).toBe(
			"| a |  b  |  |\n|:--|--:|---|\n| \\| | `x` |\nrow",
		);
		expect(table.align).toEqual(["left", "right", null]);
		expect(table.rows.map((row) => [row.kind, text.slice(row.from, row.to)])).toEqual([
			["header", "| a |  b  |  |"],
			["delimiter", "|:--|--:|---|"],
			["body", "| \\| | `x` |"],
			["body", "row"],
		]);
		expect(table.rows.map((row) => slices(text, row.cells))).toEqual([
			["a", "b", ""],
			[],
			["\\|", "`x`"],
			["row"],
		]);
		const empty = table.rows[0]?.cells[2];
		expect(empty && text.slice(empty.from - 2, empty.from + 2)).toBe("|  |");
	});

	test("skips fenced code, list-owned rows and runs without a delimiter row", () => {
		expect(composerTables("~~~\n| a |\n|---|\n~~~\n")).toEqual([]);
		expect(composerTables("```js\n| a |\n|---|\n```")).toEqual([]);
		expect(composerTables("- item\n\n  | a |\n  |---|")).toEqual([]);
		expect(composerTables("| a | b |\n| c | d |")).toEqual([]);
		const [after] = composerTables("```\nx\n```\n| a |\n|---|");
		expect(after?.rows.map((row) => row.kind)).toEqual(["header", "delimiter"]);
	});

	test("finds each table of a draft independently and skips an oversized run", () => {
		const text = "| a |\n|---|\n\n| b | c |\n|---|---|\n| 1 | 2 |";
		expect(composerTables(text).map((table) => text.slice(table.from, table.to))).toEqual([
			"| a |\n|---|",
			"| b | c |\n|---|---|\n| 1 | 2 |",
		]);
		const huge = `| a |\n|---|\n${"| row |\n".repeat(500)}`;
		expect(composerTables(huge)).toEqual([]);
	});

	test("a table run over 4,000 units stays source", () => {
		const table = (rows: number) => `| a |\n|---|\n${"| 123456 |\n".repeat(rows)}`.trimEnd();
		const fits = table(360);
		const over = table(370);
		expect(fits.length).toBeLessThanOrEqual(4_000);
		expect(over.length).toBeGreaterThan(4_000);
		expect(composerTables(fits).map(({ rows }) => rows.length)).toEqual([362]);
		expect(composerTables(over)).toEqual([]);
	});

	test("recognition stops at 32 table runs or 16,000 units of them per draft", () => {
		const small = Array.from({ length: 40 }, (_, i) => `| t${i} |\n|---|`).join("\n\n");
		expect(composerTables(small)).toHaveLength(32);
		const block = `| a |\n|---|\n${"| 123456 |\n".repeat(340)}`.trimEnd();
		const large = Array.from({ length: 5 }, () => block).join("\n\n");
		expect(block.length * 4).toBeLessThanOrEqual(16_000);
		expect(block.length * 5).toBeGreaterThan(16_000);
		expect(composerTables(large)).toHaveLength(4);
	});

	test("delimiter-like rows are checked by a linear scan: tabs, colons and indented logs", () => {
		const [tabbed] = composerTables("a\t|\tb\n :--\t|\t--:\t\n1|2");
		expect(tabbed?.align).toEqual(["left", "right"]);
		for (const n of [2_000, 4_000, 8_000])
			expect(composerTables(`title\n${" ".repeat(n)}x|`)).toEqual([]);
		const log = Array.from({ length: 200 }, () => "    trace | line\n    --- | ---").join("\n\n");
		expect(composerTables(`intro\n\n${log}`)).toEqual([]);
	});
});
