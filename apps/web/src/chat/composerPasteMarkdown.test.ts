import { describe, expect, test } from "bun:test";
import { parseGfm } from "./composerGfm";
import {
	htmlMarkdown,
	OUTPUT_LIMIT,
	type PasteRequest,
	pasteMarkdown,
	TABLE_CELL_LIMIT,
	tsvMarkdown,
} from "./composerPasteMarkdown";

const FENCE = "```";
const md = (...lines: string[]) => lines.join("\n");
const markdownOf = (source: string) => htmlMarkdown(source)?.markdown ?? null;
const request = (text: string, html: string | null, folded = false): PasteRequest => ({
	text,
	whole: true,
	html,
	folded,
});
const blocks = (source: string) => parseGfm(source).children.map((node) => node.type);

describe("HTML", () => {
	test("Google Docs keeps headings, inline styles, links and nested lists, not its bold wrapper", () => {
		const docs = [
			'<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234">',
			'<h1 dir="ltr"><span style="font-size:20pt;font-weight:700;">Release plan</span></h1>',
			'<p dir="ltr"><span style="font-weight:700;">Bold</span><span style="font-weight:400;"> and </span>',
			'<span style="font-style:italic;">italic</span><span> and </span>',
			'<span style="text-decoration:line-through;">gone</span><span> with </span>',
			'<a href="https://example.com/docs"><span style="text-decoration:underline;">a link</span></a></p>',
			'<ul><li dir="ltr" aria-level="1"><p dir="ltr"><span>First</span></p></li>',
			'<ul><li aria-level="2"><p><span>Nested</span></p></li></ul>',
			'<li aria-level="1"><p><span>Second</span></p></li></ul></b>',
		].join("");
		expect(markdownOf(docs)).toBe(
			md(
				"# Release plan",
				"",
				"**Bold** and *italic* and ~~gone~~ with [a link](https://example.com/docs)",
				"",
				"- First",
				"  - Nested",
				"- Second",
			),
		);
	});

	test("Jira keeps code, strike, tables with block cells, quotes, numbered lists and rules", () => {
		const jira = [
			"<p>Steps with <code>npm test</code> and <s>old</s>:</p>",
			"<pre><code>const a = 1;\n  if (a) run();</code></pre>",
			"<table><tbody><tr><th><p>Key</p></th><th><p>Value</p></th></tr>",
			"<tr><td><p>a|b</p></td><td><p>line 1</p><p>line 2</p></td></tr></tbody></table>",
			"<blockquote><p>Quoted</p></blockquote>",
			'<ol start="3"><li>three</li><li>four</li></ol><hr>',
		].join("");
		expect(markdownOf(jira)).toBe(
			md(
				"Steps with `npm test` and ~~old~~:",
				"",
				FENCE,
				"const a = 1;",
				"  if (a) run();",
				FENCE,
				"",
				"| Key | Value |",
				"| - | - |",
				"| a\\|b | line 1<br>line 2 |",
				"",
				"> Quoted",
				"",
				"3. three",
				"4. four",
				"",
				"---",
			),
		);
	});

	test("Google Sheets becomes a table with a plain header row, escaped cells and in-cell breaks", () => {
		const sheets = [
			'<google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}--></style>',
			'<table cellspacing="0" dir="ltr" border="1"><colgroup><col width="100"/><col width="100"/></colgroup><tbody>',
			'<tr style="height:21px;"><td style="font-weight:bold;">Name</td><td>Note</td></tr>',
			"<tr><td>a*b</td><td>x<br>y</td></tr>",
			'<tr><td><a href="https://sheet.dev">site</a></td><td></td></tr>',
			"</tbody></table></google-sheets-html-origin>",
		].join("");
		expect(markdownOf(sheets)).toBe(
			md("| Name | Note |", "| - | - |", "| a\\*b | x<br>y |", "| [site](https://sheet.dev) | |"),
		);
	});

	test("task boxes, collapsed whitespace, marks kept off spaces and links around blocks", () => {
		expect(
			markdownOf(
				'<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>',
			),
		).toBe(md("- [x] done", "- [ ] todo"));
		expect(markdownOf("<p>  many   spaces\n here </p><p><br><b>bold </b>next<br></p>")).toBe(
			md("many spaces here", "", "**bold** next"),
		);
		expect(markdownOf('<a href="https://a.dev"><div>Card title</div></a>')).toBe(
			"[Card title](https://a.dev)",
		);
		expect(markdownOf("<p><b>user_id</b> and snake_case and _x_ and a*b</p>")).toBe(
			"**user_id** and snake_case and \\_x\\_ and a\\*b",
		);
	});

	test("markup runs nothing and keeps no resource address: scripts, styles, frames and images are dropped", () => {
		const hostile = [
			"<style>p{background:url(https://evil.test/bg.png)}</style><script>window.__pasted = 1</script>",
			'<p><b>Hi</b> <img src="https://evil.test/pixel.png" alt="logo" onerror="window.__pasted = 2">',
			'<a href="javascript:alert(1)">click</a> <a href="https://ok.dev">ok</a></p>',
			'<iframe src="https://evil.test/frame"></iframe><link rel="stylesheet" href="https://evil.test/x.css">',
		].join("");
		const result = markdownOf(hostile);
		expect(result).toBe("**Hi** logoclick [ok](https://ok.dev)");
		expect(result).not.toContain("evil.test");
		expect(result).not.toContain("__pasted");
		expect(result).not.toContain("javascript");
	});

	test("HTML without structure, such as an editor's colored code, offers nothing", () => {
		const colored =
			'<div style="color:#d4d4d4;white-space:pre;"><div><span style="color:#569cd6;">const</span><span> a = 1;</span></div><div>  b();</div></div>';
		expect(htmlMarkdown(colored)).toBeNull();
		expect(pasteMarkdown(request("const a = 1;\n  b();", colored))).toBeNull();
	});
});

describe("hidden markup", () => {
	test("the hidden attribute and inline display:none or visibility:hidden keep their text out of the prompt", () => {
		const hidden =
			'<p><strong>Visible</strong><span style="display:none">hidden</span><span hidden>missing</span></p>';
		expect(pasteMarkdown(request("Visible", hidden))).toEqual({
			markdown: "**Visible**",
			open: false,
			close: false,
			table: false,
		});
		expect(
			markdownOf(
				'<p><b>Shown</b><span style="Visibility: Hidden !important">gone</span><span style="visibility:collapse">x</span><i style="DISPLAY : NONE">y</i></p>',
			),
		).toBe("**Shown**");
	});

	test("rows, items, cells, preformatted text and task boxes inside hidden markup are dropped the same way", () => {
		const table = [
			"<table><tr><th>Key</th><th hidden>Secret</th><th>Value</th></tr>",
			'<tr style="display:none"><td>gone</td><td>gone</td><td>gone</td></tr>',
			"<tr><td>a</td><td hidden>s</td><td>1</td></tr></table>",
		].join("");
		expect(markdownOf(table)).toBe(md("| Key | Value |", "| - | - |", "| a | 1 |"));
		expect(
			markdownOf('<ul><li>one</li><li hidden>secret</li><li style="display:none">two</li></ul>'),
		).toBe("- one");
		expect(
			markdownOf('<p><b>Run</b></p><pre>visible<span style="display:none"> leaked</span></pre>'),
		).toBe(md("**Run**", "", FENCE, "visible", FENCE));
		expect(
			markdownOf(
				'<ul><li><input type="checkbox" checked hidden><span hidden>[x]</span> plain</li><li><b>b</b></li></ul>',
			),
		).toBe(md("- plain", "- **b**"));
	});

	test("aria-hidden alone and a hiding class stay: no stylesheet is evaluated", () => {
		expect(
			markdownOf(
				'<style>.off{display:none}</style><p><b>Lead</b> <span aria-hidden="true">icon</span> <span class="off">styled</span></p>',
			),
		).toBe("**Lead** icon styled");
	});
});

describe("tabular text", () => {
	test("rectangular tab-separated rows become an escaped table, quoted cells included", () => {
		expect(tsvMarkdown('Name\tNote\na|b\t"two\nlines"\nc\\d\t*x*\n')).toBe(
			md("| Name | Note |", "| - | - |", "| a\\|b | two<br>lines |", "| c\\d | \\*x\\* |"),
		);
	});

	test("ragged rows, one row, one column or tab-indented code are not a table", () => {
		expect(tsvMarkdown("a\tb\nc")).toBeNull();
		expect(tsvMarkdown("one\ttwo")).toBeNull();
		expect(tsvMarkdown("one\ntwo")).toBeNull();
		expect(tsvMarkdown("\tfoo();\n\tbar();")).toBeNull();
	});
});

describe("budgets", () => {
	test("a table reserves its rows times its width, spans and padding included, before any cell is built", () => {
		const ragged = '<table><tr><td colspan="3">a</td></tr><tr><td><b>b</b></td></tr></table>';
		expect(htmlMarkdown(ragged, { cells: 6, output: OUTPUT_LIMIT })?.markdown).toBe(
			md("| a | | |", "| - | - | - |", "| **b** | | |"),
		);
		expect(htmlMarkdown(ragged, { cells: 5, output: OUTPUT_LIMIT })).toBeNull();
		const spanned = `<table><tr><td colspan="64">x</td></tr>${"<tr></tr>".repeat(782)}</table>`;
		expect(783 * 64).toBeGreaterThan(TABLE_CELL_LIMIT);
		expect(htmlMarkdown(spanned)).toBeNull();
	});

	test("the budget is shared by every table of one conversion, and tabular text counts the same way", () => {
		const pair = "<table><tr><th><b>A</b></th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>";
		expect(htmlMarkdown(pair + pair, { cells: 8, output: OUTPUT_LIMIT })).not.toBeNull();
		expect(htmlMarkdown(pair + pair, { cells: 7, output: OUTPUT_LIMIT })).toBeNull();
		expect(tsvMarkdown("a\tb\tc\n1\t2\t3", { cells: 6, output: OUTPUT_LIMIT })).not.toBeNull();
		expect(tsvMarkdown("a\tb\tc\n1\t2\t3", { cells: 5, output: OUTPUT_LIMIT })).toBeNull();
	});

	test("a result past the output limit is no offer, never a truncated one", () => {
		const limits = { cells: TABLE_CELL_LIMIT, output: 40 };
		expect(htmlMarkdown(`<p><b>${"a".repeat(30)}</b></p>`, limits)?.markdown).toHaveLength(34);
		expect(htmlMarkdown(`<p><b>${"*".repeat(30)}</b></p>`, limits)).toBeNull();
		expect(tsvMarkdown(`k\tv\n${"x".repeat(20)}\ty`, limits)).toBeNull();
	});
});

describe("choice", () => {
	test("HTML wins over the tabular text it came with, which stands in when the HTML has no structure", () => {
		const table =
			"<table><tr><th>A</th><th>B</th></tr><tr><td><b>1</b></td><td>2</td></tr></table>";
		expect(pasteMarkdown(request("A\tB\n1\t2", table))).toEqual({
			markdown: md("| A | B |", "| - | - |", "| **1** | 2 |"),
			open: true,
			close: true,
			table: true,
		});
		expect(pasteMarkdown(request("A\tB\n1\t2", "<div>A B</div>"))).toEqual({
			markdown: md("| A | B |", "| - | - |", "| 1 | 2 |"),
			open: true,
			close: true,
			table: true,
		});
	});

	test("a table with a row span declines the HTML, so the aligned tabular text or the literal paste stands", () => {
		const spanned = [
			"<table><tr><th>Team</th><th>Owner</th></tr>",
			'<tr><td rowspan="2">Tools</td><td>Ann</td></tr>',
			"<tr><td>Bob</td></tr></table>",
		].join("");
		expect(htmlMarkdown(spanned)).toBeNull();
		expect(htmlMarkdown(`<h1>Team</h1>${spanned}`)).toBeNull();
		expect(pasteMarkdown(request("Team\tOwner\nTools\tAnn\n\tBob", spanned))).toEqual({
			markdown: md("| Team | Owner |", "| - | - |", "| Tools | Ann |", "| | Bob |"),
			open: true,
			close: true,
			table: true,
		});
		expect(pasteMarkdown(request("Team Owner\nTools Ann\nBob", spanned))).toBeNull();
		for (const span of ['rowspan="1"', 'rowspan="x"', ""]) {
			const plain = `<table><tr><th>A</th><th>B</th></tr><tr><td ${span}>1</td><td>2</td></tr></table>`;
			expect(markdownOf(plain)).toBe(md("| A | B |", "| - | - |", "| 1 | 2 |"));
		}
		const open = '<table><tr><td rowspan="0">A</td><td>B</td></tr><tr><td>C</td></tr></table>';
		expect(htmlMarkdown(open)).toBeNull();
	});

	test("a column span past 64 declines the HTML, so the aligned tabular text or the literal paste stands; a zero or supported span still converts", () => {
		const heads = (count: number) =>
			Array.from({ length: count }, (_, index) => `<th>H${index + 1}</th>`).join("");
		const wide = `<table><tr>${heads(66)}</tr><tr><td colspan="65">Ann</td><td>Bob</td></tr></table>`;
		expect(htmlMarkdown(wide)).toBeNull();
		const tsv = [
			Array.from({ length: 66 }, (_, index) => `H${index + 1}`).join("\t"),
			["Ann", ...Array.from({ length: 64 }, () => ""), "Bob"].join("\t"),
		].join("\n");
		const aligned = pasteMarkdown(request(tsv, wide));
		expect(aligned).toMatchObject({ table: true });
		const rows = aligned === null || aligned === "literal" ? [] : aligned.markdown.split("\n");
		expect(rows.at(-1)?.split("|").at(-2)?.trim()).toBe("Bob");
		expect(rows.at(-1)?.split("|")).toHaveLength(68);
		expect(pasteMarkdown(request("H1 H2\nAnn Bob", wide))).toBeNull();
		const full = `<table><tr>${heads(65)}</tr><tr><td colspan="64">Ann</td><td>Bob</td></tr></table>`;
		const last = markdownOf(full)?.split("\n").at(-1)?.split("|");
		expect(last?.[1]?.trim()).toBe("Ann");
		expect(last?.at(-2)?.trim()).toBe("Bob");
		expect(last).toHaveLength(67);
		const zero =
			'<table><tr><th>A</th><th>B</th></tr><tr><td colspan="0">x</td><td>y</td></tr></table>';
		expect(markdownOf(zero)).toBe(md("| A | B |", "| - | - |", "| x | y |"));
	});

	test("a result says whether it starts or ends with a block, and whether that last block is a table, so the paste can be set apart from its line", () => {
		const heading = pasteMarkdown(
			request("Title\nBold text", "<h1>Title</h1><p><b>Bold</b> text</p>"),
		);
		expect(heading).toEqual({
			markdown: "# Title\n\n**Bold** text",
			open: true,
			close: false,
			table: false,
		});
		const list = pasteMarkdown(request("a\nb", "<p><i>Steps</i></p><ul><li>a</li><li>b</li></ul>"));
		expect(list).toEqual({
			markdown: "*Steps*\n\n- a\n- b",
			open: false,
			close: true,
			table: false,
		});
		expect(pasteMarkdown(request("hello", "<strong>hello</strong>"))).toEqual({
			markdown: "**hello**",
			open: false,
			close: false,
			table: false,
		});
		const quote = pasteMarkdown(request("q", "<blockquote>q</blockquote><pre>x</pre>"));
		expect(quote).toMatchObject({ open: true, close: true, table: false });
		const cells = "<table><tr><th>A</th></tr><tr><td>1</td></tr></table>";
		expect(pasteMarkdown(request("Intro A 1", `<p><b>Intro</b></p>${cells}`))).toMatchObject({
			open: false,
			close: true,
			table: true,
		});
		expect(pasteMarkdown(request("A 1 after", `${cells}<p>after</p>`))).toMatchObject({
			open: true,
			close: false,
			table: false,
		});
		expect(pasteMarkdown(request("A 1", `<blockquote>${cells}</blockquote>`))).toMatchObject({
			close: true,
			table: false,
		});
		expect(pasteMarkdown(request("Name\tCost\nPink\t20", null))).toEqual({
			markdown: md("| Name | Cost |", "| - | - |", "| Pink | 20 |"),
			open: true,
			close: true,
			table: true,
		});
		if (!heading || heading === "literal") throw new Error("no heading");
		expect(blocks(heading.markdown)).toEqual(["heading", "paragraph"]);
	});

	test("a folded paste that already is Markdown is offered as itself; a log is not", () => {
		const doc = md("# Plan", "", ...Array.from({ length: 11 }, (_, i) => `- step ${i}`));
		expect(pasteMarkdown(request(doc, null, true))).toBe("literal");
		expect(pasteMarkdown({ text: doc.slice(0, 20), whole: false, html: null, folded: true })).toBe(
			"literal",
		);
		expect(pasteMarkdown(request(doc, null, false))).toBeNull();
		const log = Array.from({ length: 12 }, (_, i) => `2026-01-0${i % 9} INFO worker ${i} ready`);
		expect(pasteMarkdown(request(log.join("\n"), null, true))).toBeNull();
	});

	test("only the whole pasted text is read as a table", () => {
		expect(
			pasteMarkdown({ text: "a\tb\n1\t2", whole: false, html: null, folded: true }),
		).toBeNull();
	});
});
