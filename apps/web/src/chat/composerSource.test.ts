import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { redo, undo, undoDepth } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { ComposerChip } from "@/store";
import {
	composerExtensions,
	composerKeyBindings,
	composerPlugins,
	insertComposerText,
	pasteComposerText,
} from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { COMPOSER_SYNC } from "./composerHistory";
import {
	CODE_BLOCK_LIMIT,
	COMPOSER_CELL,
	COMPOSER_CODE,
	COMPOSER_LINE,
	COMPOSER_SYNTAX,
	COMPOSER_TABLE,
	composerContent,
	composerSliceText,
	composerStructureTransaction,
	liveCodeBlocks,
	readComposerDoc,
	replaceComposerDraft,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import {
	isLiveMarkdown,
	resetComposerState,
	setLiveMarkdown,
	showsTableSource,
} from "./composerStructure";

const schema = getSchema(composerExtensions());

const TABLE = [
	"| Method |  Path      | Note |",
	"| :----- | ---------: |:----:|",
	"|  GET   | /a \\| b   |      |",
	"| 😀 |x|",
].join("\n");
const FILE = "@README.md";
const FENCE = "```ts\n| not | a |\n|-----|---|\nconst x = 1;\n```";
const LOG = "  trace | line\n".repeat(11);
const INTRO = `Check ${FILE} first:\n`;
const SOURCE = `${INTRO}${TABLE}\n${FENCE}\n${LOG}`;
const DRAFT: ComposerDraft = {
	text: SOURCE,
	chips: [
		{ kind: "file", from: 6, to: 6 + FILE.length },
		{ kind: "paste", from: SOURCE.length - LOG.length, to: SOURCE.length },
	],
};

type TestView = { state: EditorState; dispatch: (tr: Transaction) => void };

function viewOf(draft: ComposerDraft, caret = draft.text.length): TestView {
	const doc = composerContent(schema, draft);
	const view: TestView = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(),
			selection: TextSelection.create(doc, toDocPos(doc, caret)),
		}),
		dispatch: (tr) => {
			view.state = view.state.apply(tr);
		},
	};
	return view;
}

const text = (view: TestView) => readComposerDoc(view.state.doc).text;
const table = (doc: PMNode) => {
	let found: PMNode | undefined;
	doc.forEach((node) => {
		if (!found && node.type.name === COMPOSER_TABLE) found = node;
	});
	return found;
};
const rows = (doc: PMNode) => {
	const out: { kind: string; parts: [string, string][] }[] = [];
	table(doc)?.forEach((row) => {
		const parts: [string, string][] = [];
		row.forEach((part) => {
			parts.push([part.type.name === COMPOSER_CELL ? "cell" : "syntax", part.textContent]);
		});
		out.push({ kind: row.attrs.kind, parts });
	});
	return out;
};
const cells = (doc: PMNode) =>
	rows(doc).map(({ parts }) => parts.filter(([kind]) => kind === "cell").map(([, value]) => value));
const select = (view: TestView, from: number, to = from) =>
	view.dispatch(
		view.state.tr.setSelection(
			TextSelection.create(
				view.state.doc,
				toDocPos(view.state.doc, from),
				toDocPos(view.state.doc, to),
			),
		),
	);
const press = (view: TestView, key: string) => {
	const run = composerKeyBindings[key];
	if (!run) throw new Error(`no binding for ${key}`);
	return run(view);
};
const insideChip = (chips: readonly ComposerChip[], offset: number) =>
	chips.some((chip) => offset > chip.from && offset < chip.to);

describe("source structure", () => {
	test("round-trips a table between a file chip, a fence and a folded paste exactly", () => {
		const doc = composerContent(schema, DRAFT);
		expect(readComposerDoc(doc)).toEqual(DRAFT);
		expect(doc.childCount).toBe(4);
		expect(doc.child(0).type.name).toBe(COMPOSER_LINE);
		expect(doc.child(1).type.name).toBe(COMPOSER_TABLE);
		expect(doc.child(2).type.name).toBe(COMPOSER_CODE);
		expect(doc.child(2).textContent).toBe(FENCE);
		expect(doc.child(3).type.name).toBe(COMPOSER_LINE);
		expect(rows(doc)).toEqual([
			{
				kind: "header",
				parts: [
					["syntax", "| "],
					["cell", "Method"],
					["syntax", " |  "],
					["cell", "Path"],
					["syntax", "      | "],
					["cell", "Note"],
					["syntax", " |"],
				],
			},
			{ kind: "delimiter", parts: [["syntax", "| :----- | ---------: |:----:|"]] },
			{
				kind: "body",
				parts: [
					["syntax", "|  "],
					["cell", "GET"],
					["syntax", "   | "],
					["cell", "/a \\| b"],
					["syntax", "   | "],
					["cell", ""],
					["syntax", "     |"],
				],
			},
			{
				kind: "body",
				parts: [
					["syntax", "| "],
					["cell", "😀"],
					["syntax", " |"],
					["cell", "x"],
					["syntax", "|"],
				],
			},
		]);
		const aligns: unknown[] = [];
		table(doc)
			?.child(0)
			.forEach((part) => {
				if (part.type.name === COMPOSER_CELL) aligns.push(part.attrs.align);
			});
		expect(aligns).toEqual(["left", "right", "center"]);
	});

	test("every offset maps to a position and back; table content offsets land in cells", () => {
		const doc = composerContent(schema, DRAFT);
		for (let offset = 0; offset <= SOURCE.length; offset++) {
			if (insideChip(DRAFT.chips, offset)) continue;
			expect(toTextOffset(doc, toDocPos(doc, offset))).toBe(offset);
		}
		const tableStart = INTRO.length;
		const parentAt = (offset: number) => doc.resolve(toDocPos(doc, offset)).parent;
		for (const value of ["GET", "/a \\| b", "😀", "Method"]) {
			const at = SOURCE.indexOf(value, tableStart);
			expect(parentAt(at).type.name).toBe(COMPOSER_CELL);
			expect(parentAt(at).textContent).toBe(value);
			expect(parentAt(at + value.length).textContent).toBe(value);
		}
		const empty = SOURCE.indexOf("|      |", tableStart) + 2;
		expect(parentAt(empty).type.name).toBe(COMPOSER_CELL);
		expect(parentAt(empty).textContent).toBe("");
		expect(parentAt(SOURCE.indexOf(":-----", tableStart)).type.name).toBe(COMPOSER_SYNTAX);
		const pipe = SOURCE.indexOf("\\|", tableStart);
		expect(toTextOffset(doc, toDocPos(doc, pipe + 1))).toBe(pipe + 1);
	});

	test("incomplete and list-owned tables stay editable text lines", () => {
		for (const source of [
			"| a | b |\n|---|",
			"| a | b |\nno delimiter",
			"- item\n\n  | a |\n  |---|",
			"> | a |\n> |---|",
		]) {
			const doc = composerContent(schema, { text: source, chips: [] });
			doc.forEach((block) => {
				expect(block.type.name).toBe(COMPOSER_LINE);
			});
			expect(readComposerDoc(doc).text).toBe(source);
		}
	});

	test("a list item line and the lines continuing it are their own text block; other lines stay together", () => {
		const blocks = (source: string) => {
			const doc = composerContent(schema, { text: source, chips: [] });
			expect(readComposerDoc(doc).text).toBe(source);
			const found: string[] = [];
			doc.forEach((block) => {
				found.push(`${block.type.name === COMPOSER_LINE ? "" : "#"}${block.textContent}`);
			});
			return found;
		};
		expect(blocks("Plan\n- one\n  more\n- two\n\n1. first\n  - nested\nafter")).toEqual([
			"Plan",
			"- one\n  more",
			"- two",
			"",
			"1. first",
			"  - nested\nafter",
		]);
		expect(blocks("Title\n2. not\n-\n    code\n- [ ] task\n> - quoted\n---\n# head")).toEqual([
			"Title\n2. not\n-\n    code",
			"- [ ] task",
			"> - quoted\n---\n# head",
		]);
		expect(blocks("- a\n```\n- in fence\n```\n- b")).toEqual([
			"- a",
			"#```\n- in fence\n```",
			"- b",
		]);
		const long = `- head\n${"x".repeat(64_001)}\n- tail`;
		expect(blocks(long)).toEqual([long]);
		expect(blocks("$$\nL = a\n  + b\n  - c\n$$\n- real")).toEqual([
			"$$\nL = a\n  + b\n  - c\n$$",
			"- real",
		]);
		expect(blocks("- a $$\n> b\n- c\n$$\n- d\n\\[x\n+ y\\]")).toEqual([
			"- a $$\n> b\n- c\n$$",
			"- d\n\\[x\n+ y\\]",
		]);
	});

	test("a dollar pair, \\( or \\[ inside inline code is no formula delimiter for the item blocks; one outside code still keeps a formula's lines in one block", () => {
		const blocks = (source: string) => {
			const doc = composerContent(schema, { text: source, chips: [] });
			expect(readComposerDoc(doc).text).toBe(source);
			const found: string[] = [];
			doc.forEach((block) => {
				found.push(block.textContent);
			});
			return found;
		};
		for (const source of [
			"- run `echo $$`\n- then `kill $$`",
			"Use `$$` for the PID:\n1. run `echo $$`\n2. then `kill $$`",
			"- set `$$HOME`\n- and `$$PATH`",
			'- query `$$("a")`\n- then `$$("b")`',
			"- write `\\(` or `\\[`\n- then `\\)` or `\\]`",
			"- a ``x ` $$`` y\n- b $$",
		]) {
			expect(blocks(source)).toEqual(source.split("\n"));
		}
		for (const source of [
			"- `x` $$a\n- b$$",
			"- a \\`$$\n- b $$",
			"- a `x $$\n  - b $$`",
			"- open `a $$\n- b $$`",
		]) {
			expect(blocks(source)).toEqual([source]);
		}
		expect(blocks("Para `x $$a\n- b$$ `\n- c")).toEqual(["Para `x $$a\n- b$$ `", "- c"]);
		expect(blocks("- a `x\n\n- b $$\n- c` $$")).toEqual(["- a `x", "", "- b $$\n- c` $$"]);
	});

	test("a fence is one code textblock keeping its fences, blank lines, indentation and chips", () => {
		const fence = `\`\`\`ts\nif (a) {\n\n\t${FILE}();\n}\n\`\`\``;
		const source = `intro\n${fence}\n| a |\n|---|\n\`\`\`\n| not | a |\n|---|---|\n\`\`\``;
		const at = source.indexOf(FILE);
		const draft: ComposerDraft = {
			text: source,
			chips: [{ kind: "file", from: at, to: at + FILE.length }],
		};
		const doc = composerContent(schema, draft);
		expect(readComposerDoc(doc)).toEqual(draft);
		const kinds: [string, string][] = [];
		doc.forEach((node) => {
			kinds.push([node.type.name, node.textBetween(0, node.content.size, undefined, "@")]);
		});
		expect(kinds).toEqual([
			[COMPOSER_LINE, "intro"],
			[COMPOSER_CODE, "```ts\nif (a) {\n\n\t@();\n}\n```"],
			[COMPOSER_TABLE, "| a ||---|"],
			[COMPOSER_CODE, "```\n| not | a |\n|---|---|\n```"],
		]);
		for (let offset = 0; offset <= source.length; offset++) {
			if (insideChip(draft.chips, offset)) continue;
			expect(toTextOffset(doc, toDocPos(doc, offset))).toBe(offset);
		}
		const parentAt = (offset: number) => doc.resolve(toDocPos(doc, offset)).parent.type.name;
		expect(parentAt(source.indexOf("```ts"))).toBe(COMPOSER_CODE);
		expect(parentAt(source.indexOf("\n\n\t") + 1)).toBe(COMPOSER_CODE);
		expect(parentAt(source.indexOf("intro") + 5)).toBe(COMPOSER_LINE);
	});

	test("the live code blocks are the first 32 fences with their positions, parsed once per document", () => {
		const source = `intro\n${"```ts\nx\n```\n".repeat(CODE_BLOCK_LIMIT + 2)}end`;
		const doc = composerContent(schema, { text: source, chips: [] });
		const live = liveCodeBlocks(doc);
		expect(live).toHaveLength(CODE_BLOCK_LIMIT);
		expect(liveCodeBlocks(doc)).toBe(live);
		for (const { pos, node, text, parts } of live) {
			expect(doc.nodeAt(pos)).toBe(node);
			expect(text).toBe("```ts\nx\n```");
			expect(parts.tag).toBe("ts");
		}
		expect(live[0]?.pos).toBe(doc.child(0).nodeSize);
	});

	test("an unclosed fence runs to the end, and typing its closer restructures without changing text", () => {
		const view = viewOf({ text: "a\n```py\nx = 1\nafter", chips: [] });
		expect(view.state.doc.childCount).toBe(2);
		expect(view.state.doc.child(1).type.name).toBe(COMPOSER_CODE);
		select(view, "a\n```py\nx = 1".length);
		view.dispatch(insertComposerText(view.state, "\n```"));
		expect(text(view)).toBe("a\n```py\nx = 1\n```\nafter");
		const names: string[] = [];
		view.state.doc.forEach((node) => {
			names.push(node.type.name);
		});
		expect(names).toEqual([COMPOSER_LINE, COMPOSER_CODE, COMPOSER_LINE]);
		expect(toTextOffset(view.state.doc, view.state.selection.head)).toBe(
			"a\n```py\nx = 1\n```".length,
		);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("a\n```py\nx = 1\nafter");
	});

	test("a chip inside a cell stays one position and round-trips", () => {
		const source = `| file | note |\n|---|---|\n| ${FILE} | ok |`;
		const draft: ComposerDraft = {
			text: source,
			chips: [{ kind: "file", from: source.indexOf(FILE), to: source.indexOf(FILE) + FILE.length }],
		};
		const doc = composerContent(schema, draft);
		expect(readComposerDoc(doc)).toEqual(draft);
		expect(cells(doc)[2]).toEqual(["", "ok"]);
		expect(toTextOffset(doc, toDocPos(doc, source.indexOf(FILE) + FILE.length))).toBe(
			source.indexOf(FILE) + FILE.length,
		);
	});
});

describe("editing through cells", () => {
	const get = SOURCE.indexOf("GET");

	test("editing one cell changes only its text; undo, redo and copy keep the full literal source", () => {
		const view = viewOf(DRAFT, 0);
		select(view, get, get + 3);
		expect(view.state.selection.$from.parent.type.name).toBe(COMPOSER_CELL);
		view.dispatch(view.state.tr.insertText("POST"));
		const edited = SOURCE.replace("GET", "POST");
		expect(text(view)).toBe(edited);
		expect(readComposerDoc(view.state.doc).chips).toEqual(
			DRAFT.chips.map((chip) =>
				chip.kind === "paste" ? { ...chip, from: chip.from + 1, to: chip.to + 1 } : chip,
			),
		);
		expect(cells(view.state.doc)[2]).toEqual(["POST", "/a \\| b", ""]);
		view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
		expect(composerSliceText(view.state.selection.content())).toBe(edited);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);
		redo(view.state, view.dispatch);
		expect(text(view)).toBe(edited);
	});

	test("switching live Markdown is history-neutral and keeps the document, selection and undo", () => {
		const view = viewOf(DRAFT, 0);
		select(view, get, get + 3);
		view.dispatch(view.state.tr.insertText("POST"));
		const doc = view.state.doc;
		const depth = undoDepth(view.state);
		const selection = view.state.selection;
		expect(isLiveMarkdown(view.state)).toBe(true);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(isLiveMarkdown(view.state)).toBe(false);
		expect(view.state.doc).toBe(doc);
		expect(view.state.selection.eq(selection)).toBe(true);
		expect(undoDepth(view.state)).toBe(depth);
		view.dispatch(setLiveMarkdown(view.state.tr, true));
		expect(view.state.doc).toBe(doc);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		redo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE.replace("GET", "POST"));
	});

	test("structure follows the text: a pipe splits a cell and a newline returns the table to source", () => {
		const view = viewOf(DRAFT, 0);
		select(view, get + 1);
		view.dispatch(view.state.tr.insertText("|"));
		const piped = `${SOURCE.slice(0, get + 1)}|${SOURCE.slice(get + 1)}`;
		expect(text(view)).toBe(piped);
		expect(cells(view.state.doc)[2]).toEqual(["G", "ET", "/a \\| b", ""]);
		expect(toTextOffset(view.state.doc, view.state.selection.head)).toBe(get + 2);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);
		expect(cells(view.state.doc)[2]).toEqual(["GET", "/a \\| b", ""]);

		const header = SOURCE.indexOf("Path") + 2;
		select(view, header);
		view.dispatch(view.state.tr.insertText("\n"));
		expect(text(view)).toBe(`${SOURCE.slice(0, header)}\n${SOURCE.slice(header)}`);
		expect(table(view.state.doc)).toBeUndefined();
		undo(view.state, view.dispatch);
		expect(table(view.state.doc)).toBeDefined();
	});

	test("typing a delimiter row turns text into a table in the same undo step, source while the row is open and a grid with the caret below once its closing pipe completes it", () => {
		const view = viewOf({ text: "| a | b |\n", chips: [] });
		view.dispatch(view.state.tr.insertText("|---|---"));
		expect(text(view)).toBe("| a | b |\n|---|---");
		expect(cells(view.state.doc)).toEqual([["a", "b"], []]);
		expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_SYNTAX);
		expect(showsTableSource(view.state, view.state.selection.head)).toBe(true);
		view.dispatch(view.state.tr.insertText("|"));
		expect(text(view)).toBe("| a | b |\n|---|---|");
		expect(view.state.selection).toBeInstanceOf(GapCursor);
		expect(showsTableSource(view.state, toDocPos(view.state.doc, 2))).toBe(false);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("| a | b |\n|---|---");
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("| a | b |\n");
		expect(table(view.state.doc)).toBeUndefined();
	});

	test("restructuring waits for an active composition to finish", () => {
		const view = viewOf(DRAFT, 0);
		select(view, get + 1);
		view.dispatch(view.state.tr.insertText("|").setMeta("composition", 3));
		expect(cells(view.state.doc)[2]).toEqual(["G|ET", "/a \\| b", ""]);
		const restructure = composerStructureTransaction(view.state);
		expect(restructure).not.toBeNull();
		if (restructure) view.dispatch(restructure);
		expect(cells(view.state.doc)[2]).toEqual(["G", "ET", "/a \\| b", ""]);
	});

	test("a selection across cells copies its exact source; live it clears only cell content, off the whole range", () => {
		const view = viewOf(DRAFT, 0);
		const from = SOURCE.indexOf("thod");
		const to = SOURCE.indexOf("ath") + 1;
		select(view, from, to);
		expect(composerSliceText(view.state.selection.content())).toBe(SOURCE.slice(from, to));
		expect(press(view, "Backspace")).toBe(true);
		expect(text(view)).toBe(SOURCE.replace("| Method |  Path", "| Me |  th"));
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);
		select(view, from, to);
		pasteComposerText(view, "X");
		expect(text(view)).toBe(SOURCE.replace("| Method |  Path", "| MeX |  th"));
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);

		view.dispatch(setLiveMarkdown(view.state.tr, false));
		select(view, from, to);
		expect(press(view, "Backspace")).toBe(true);
		expect(text(view)).toBe(SOURCE.slice(0, from) + SOURCE.slice(to));
		undo(view.state, view.dispatch);
		select(view, from, to);
		pasteComposerText(view, "X");
		expect(text(view)).toBe(`${SOURCE.slice(0, from)}X${SOURCE.slice(to)}`);
	});

	test("edge Backspace and Delete never cross a cell in live mode and edit literal source when off", () => {
		const view = viewOf(DRAFT, 0);
		select(view, get);
		expect(press(view, "Backspace")).toBe(true);
		expect(text(view)).toBe(SOURCE);
		select(view, get + 3);
		expect(press(view, "Delete")).toBe(true);
		expect(text(view)).toBe(SOURCE);

		view.dispatch(setLiveMarkdown(view.state.tr, false));
		select(view, get);
		expect(press(view, "Backspace")).toBe(true);
		expect(text(view)).toBe(SOURCE.slice(0, get - 1) + SOURCE.slice(get));
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);
	});

	test("navigation into hidden syntax snaps to a cell; an edit leaving the caret there shows the table as source", () => {
		const view = viewOf(DRAFT, 0);
		const at = (offset: number) =>
			view.dispatch(
				view.state.tr.setSelection(
					TextSelection.create(view.state.doc, toDocPos(view.state.doc, offset)),
				),
			);
		const caret = () => toTextOffset(view.state.doc, view.state.selection.head);
		at(SOURCE.indexOf(":-----"));
		expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
		expect(caret()).toBe(get);
		const note = SOURCE.indexOf("Note");
		at(note + "Note |".length);
		expect(caret()).toBe(note + 4);
		at(SOURCE.indexOf("| Method"));
		expect(caret()).toBe(SOURCE.indexOf("Method"));
		const cell = toDocPos(view.state.doc, get);
		expect(showsTableSource(view.state, cell)).toBe(false);

		at(get + 3);
		view.dispatch(view.state.tr.insertText("|"));
		const piped = `${SOURCE.slice(0, get + 3)}|${SOURCE.slice(get + 3)}`;
		expect(text(view)).toBe(piped);
		expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_SYNTAX);
		expect(caret()).toBe(get + 4);
		const shown = () => showsTableSource(view.state, toDocPos(view.state.doc, get));
		expect(shown()).toBe(true);
		at(get + 1);
		expect(shown()).toBe(true);
		at(get);
		expect(press(view, "Backspace")).toBe(true);
		expect(text(view)).toBe(piped.slice(0, get - 1) + piped.slice(get));
		at(0);
		expect(showsTableSource(view.state, toDocPos(view.state.doc, get - 1))).toBe(false);
	});

	test("a synced replacement that ends in a table (a template, a recall) keeps it a live grid", () => {
		const view = viewOf({ text: "/tabled", chips: [] });
		const source = "| Case | Expected |\n|---|---|\n| ⟨case⟩ | ok |";
		const tr = replaceComposerDraft(view.state.tr, { text: source, chips: [] });
		view.dispatch(tr.setMeta(COMPOSER_SYNC, true));
		const slot = source.indexOf("⟨case⟩");
		view.dispatch(
			view.state.tr.setSelection(
				TextSelection.create(
					view.state.doc,
					toDocPos(view.state.doc, slot),
					toDocPos(view.state.doc, slot + "⟨case⟩".length),
				),
			),
		);
		expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
		expect(showsTableSource(view.state, view.state.selection.head)).toBe(false);
	});

	test("whitespace typed in a live cell stays in that cell, so a multi-word edit never shows source", () => {
		const source = "| k | v |\n|---|---|\n| x | y |";
		const view = viewOf({ text: source, chips: [] }, source.indexOf("x") + 1);
		const inCell = () => {
			expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
			expect(showsTableSource(view.state, view.state.selection.head)).toBe(false);
		};
		for (const char of " z") {
			view.dispatch(view.state.tr.insertText(char));
			inCell();
		}
		const multi = "| k | v |\n|---|---|\n| x z | y |";
		expect(text(view)).toBe(multi);
		expect(cells(view.state.doc)).toEqual([["k", "v"], [], ["x z", "y"]]);

		select(view, multi.indexOf("y"));
		view.dispatch(view.state.tr.insertText(" "));
		inCell();
		select(view, multi.indexOf("k") + 1);
		view.dispatch(view.state.tr.insertText(" "));
		inCell();
		const padded = "| k  | v |\n|---|---|\n| x z |  y |";
		expect(text(view)).toBe(padded);
		expect(cells(view.state.doc)).toEqual([["k ", "v"], [], ["x z", "y"]]);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("| k | v |\n|---|---|\n| x z |  y |");
	});

	test("undo and redo never restructure, so a cell left holding whitespace keeps the rest of history exact", () => {
		const source = "| k | v |\n|---|---|\n| x | y |";
		const view = viewOf({ text: source, chips: [] }, source.indexOf("x") + 1);
		view.dispatch(view.state.tr.insertText(" "));
		const spaced = "| k | v |\n|---|---|\n| x  | y |";
		select(view, spaced.indexOf("k") + 1);
		view.dispatch(view.state.tr.insertText("!"));
		const steps: string[] = [text(view)];
		while (undo(view.state, view.dispatch)) steps.push(text(view));
		while (redo(view.state, view.dispatch)) steps.push(text(view));
		const edited = "| k! | v |\n|---|---|\n| x  | y |";
		expect(steps).toEqual([edited, spaced, source, spaced, edited]);
	});

	test("Enter and Shift+Enter over a selection across blocks replace exactly that source range in one undo step", () => {
		const source = "before\n| a | b |\n|---|---|\n|123|456|\n\nafter";
		for (const key of ["Enter", "Shift-Enter"]) {
			const view = viewOf({ text: source, chips: [] }, 0);
			select(view, source.indexOf("efo"), source.indexOf("5"));
			expect(press(view, key)).toBe(true);
			expect(text(view)).toBe("b\n56|\n\nafter");
			undo(view.state, view.dispatch);
			expect(text(view)).toBe(source);
		}
	});

	test("an external reset takes the requested live Markdown flag and never snaps an off caret into a cell", () => {
		const source = "| k | v |\n|---|---|\n| x | y |";
		const doc = composerContent(schema, { text: source, chips: [] });
		const fresh = viewOf({ text: "", chips: [] });
		expect(isLiveMarkdown(fresh.state)).toBe(true);
		const reset = resetComposerState(fresh.state, doc, false);
		expect(isLiveMarkdown(reset)).toBe(false);
		expect(reset.doc).toBe(doc);
		expect(reset.selection.$head.parent.type.name).toBe(COMPOSER_SYNTAX);
		expect(toTextOffset(reset.doc, reset.selection.head)).toBe(source.length);
		const off = viewOf({ text: "", chips: [] });
		off.dispatch(setLiveMarkdown(off.state.tr, false));
		const live = resetComposerState(off.state, doc, true);
		expect(isLiveMarkdown(live)).toBe(true);
		expect(live.selection).toBeInstanceOf(GapCursor);
		expect(toTextOffset(live.doc, live.selection.head)).toBe(source.length);
		const text = composerContent(schema, { text: `${source}\n\nafter`, chips: [] });
		const after = resetComposerState(off.state, text, true);
		expect(after.selection.$head.parent.type.name).toBe(COMPOSER_LINE);
		expect(toTextOffset(after.doc, after.selection.head)).toBe(source.length + 7);
		const bare = composerContent(schema, { text: "a | b\n--|--\nc | d", chips: [] });
		const cell = resetComposerState(off.state, bare, true);
		expect(cell.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
		expect(cell.selection.$head.parent.textContent).toBe("d");
	});

	test("clearing an unevenly padded cell keeps the caret, the grid and the padding", () => {
		const source = "|   x   | y |\n|---|---|\n| 1 | 2 |";
		const x = source.indexOf("x");
		const cleared = viewOf({ text: source, chips: [] }, x + 1);
		cleared.dispatch(
			cleared.state.tr.delete(cleared.state.selection.head - 1, cleared.state.selection.head),
		);
		expect(text(cleared)).toBe(source.replace("x", ""));
		expect(cleared.state.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
		expect(showsTableSource(cleared.state, cleared.state.selection.head)).toBe(false);
		expect(toTextOffset(cleared.state.doc, cleared.state.selection.head)).toBe(x);
		cleared.dispatch(cleared.state.tr.insertText("z"));
		expect(text(cleared)).toBe(source.replace("x", "z"));
		expect(cells(cleared.state.doc)[0]).toEqual(["z", "y"]);

		const spaced = viewOf({ text: source, chips: [] }, 0);
		select(spaced, x, x + 1);
		spaced.dispatch(spaced.state.tr.insertText(" "));
		expect(text(spaced)).toBe(source.replace("x", " "));
		expect(spaced.state.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
		expect(showsTableSource(spaced.state, spaced.state.selection.head)).toBe(false);
		spaced.dispatch(spaced.state.tr.insertText("w"));
		expect(text(spaced)).toBe(source.replace("x", " w"));
		select(spaced, source.indexOf("1"));
		spaced.dispatch(spaced.state.tr.insertText("!"));
		expect(cells(spaced.state.doc)[0]).toEqual(["w", "y"]);
	});

	test("switching to live with a selection touching syntax shows that table as source and keeps the selection", () => {
		const source = "intro\n| k | v |\n|---|---|\n| x | y |\n\nafter";
		const view = viewOf({ text: source, chips: [] }, 0);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		const from = source.indexOf("tro");
		const to = source.indexOf("-|-");
		select(view, from, to);
		const selection = view.state.selection;
		view.dispatch(setLiveMarkdown(view.state.tr, true));
		expect(view.state.selection.eq(selection)).toBe(true);
		expect(showsTableSource(view.state, view.state.selection.head)).toBe(true);
		expect(composerSliceText(view.state.selection.content())).toBe(source.slice(from, to));
		select(view, source.indexOf("after"));
		expect(showsTableSource(view.state, toDocPos(view.state.doc, source.indexOf("x")))).toBe(false);
	});

	test("switching on keeps a source caret in place unless it ends a final table, and the next edit lands there", () => {
		const source = "| k | v |\n|---|---|\n| x | y |";
		const ends = [source.indexOf("\n"), source.lastIndexOf("\n"), source.length];
		for (const offset of ends) {
			const view = viewOf({ text: source, chips: [] }, 0);
			view.dispatch(setLiveMarkdown(view.state.tr, false));
			select(view, offset);
			view.dispatch(setLiveMarkdown(view.state.tr, true));
			view.dispatch(view.state.tr);
			view.dispatch(insertComposerText(view.state, "Z"));
			const expected =
				offset === source.length
					? `${source}\n\nZ`
					: `${source.slice(0, offset)}Z${source.slice(offset)}`;
			expect(text(view)).toBe(expected);
		}
		const open = "| k | v |\n|---|---|\n| x |";
		const pasted = viewOf({ text: "| k | v |\n", chips: [] });
		pasted.dispatch(pasted.state.tr.insertText("|---|---|\n| x |"));
		select(pasted, open.indexOf("\n"));
		expect(showsTableSource(pasted.state, pasted.state.selection.head)).toBe(true);
		pasteComposerText(pasted, " ");
		pasted.dispatch(insertComposerText(pasted.state, "Z"));
		expect(text(pasted)).toBe(open.replace("| v |", "| v | Z"));
	});

	test("undo back to the literal end of a final table rests in the gap below it", () => {
		const source = "| k | v |\n|---|---|\n| x | y |";
		const view = viewOf({ text: source, chips: [] }, 0);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		select(view, source.length);
		view.dispatch(view.state.tr.insertText("!"));
		view.dispatch(setLiveMarkdown(view.state.tr, true));
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(source);
		expect(view.state.selection).toBeInstanceOf(GapCursor);
		expect(showsTableSource(view.state, toDocPos(view.state.doc, source.indexOf("x")))).toBe(false);
	});

	test("switching on keeps a range with an end in table syntax, either way round and across two tables, through later updates", () => {
		const source = "| k | v |\n|---|---|\n| x | y |\n\nend";
		const two = "| a |\n|---|\n| 1 |\n\nmid\n\n| b |\n|---|\n| 2 |";
		const cases: [string, number, number][] = [
			[source, 1, 33],
			[source, 33, 1],
			[two, 1, two.lastIndexOf("|", two.lastIndexOf("\n"))],
			[two, two.lastIndexOf("|", two.lastIndexOf("\n")), 1],
		];
		for (const [draft, anchor, head] of cases) {
			const view = viewOf({ text: draft, chips: [] }, 0);
			view.dispatch(setLiveMarkdown(view.state.tr, false));
			select(view, anchor, head);
			const selection = view.state.selection;
			view.dispatch(setLiveMarkdown(view.state.tr, true));
			view.dispatch(view.state.tr);
			expect(view.state.selection.eq(selection)).toBe(true);
			for (const end of [view.state.selection.$anchor, view.state.selection.$head])
				if (end.parent.type.name === COMPOSER_SYNTAX)
					expect(showsTableSource(view.state, end.pos)).toBe(true);
			expect(press(view, "Backspace")).toBe(true);
			const [from, to] = anchor < head ? [anchor, head] : [head, anchor];
			expect(text(view)).toBe(draft.slice(0, from) + draft.slice(to));
		}
	});

	test("a paste or text input ending a draft with a complete table shows the grid and rests after it; an open last row stays source", () => {
		const table = "| k | v |\n|---|---|\n| x | y |";
		const view = viewOf({ text: "", chips: [] });
		expect(pasteComposerText(view, table)).toBe(true);
		const typed = viewOf({ text: "", chips: [] });
		typed.dispatch(typed.state.tr.insertText(table));
		const chars = viewOf({ text: "", chips: [] });
		for (const char of table) {
			if (char === "\n") press(chars, "Shift-Enter");
			else chars.dispatch(insertComposerText(chars.state, char));
		}
		for (const field of [view, typed, chars]) {
			expect(text(field)).toBe(table);
			expect(field.state.selection).toBeInstanceOf(GapCursor);
			expect(showsTableSource(field.state, toDocPos(field.state.doc, table.indexOf("x")))).toBe(
				false,
			);
		}
		for (const open of ["| k | v |\n|---|---|\n| x |", "| k | v |\n|---|---|\n| x | y"]) {
			const field = viewOf({ text: "", chips: [] });
			field.dispatch(field.state.tr.insertText(open));
			expect(text(field)).toBe(open);
			expect(field.state.selection).not.toBeInstanceOf(GapCursor);
			expect(toTextOffset(field.state.doc, field.state.selection.head)).toBe(open.length);
		}
	});
});
