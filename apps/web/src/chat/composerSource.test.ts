import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { redo, undo, undoDepth } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { ComposerChip } from "@/store";
import {
	composerExtensions,
	composerKeyBindings,
	composerPlugins,
	pasteComposerText,
} from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import {
	COMPOSER_CELL,
	COMPOSER_LINE,
	COMPOSER_SYNTAX,
	COMPOSER_TABLE,
	composerContent,
	composerSliceText,
	composerStructureTransaction,
	readComposerDoc,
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
		expect(doc.childCount).toBe(3);
		expect(doc.child(0).type.name).toBe(COMPOSER_LINE);
		expect(doc.child(1).type.name).toBe(COMPOSER_TABLE);
		expect(doc.child(2).type.name).toBe(COMPOSER_LINE);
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

	test("fenced, incomplete and list-owned tables stay one editable text block", () => {
		for (const source of [
			"```\n| a | b |\n|---|---|\n```",
			"| a | b |\n|---|",
			"| a | b |\nno delimiter",
			"- item\n\n  | a |\n  |---|",
			"> | a |\n> |---|",
		]) {
			const doc = composerContent(schema, { text: source, chips: [] });
			expect(doc.childCount).toBe(1);
			expect(readComposerDoc(doc).text).toBe(source);
		}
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

	test("typing a delimiter row turns text into a table in the same undo step", () => {
		const view = viewOf({ text: "| a | b |\n", chips: [] });
		view.dispatch(view.state.tr.insertText("|---|---|"));
		expect(text(view)).toBe("| a | b |\n|---|---|");
		expect(cells(view.state.doc)).toEqual([["a", "b"], []]);
		expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_SYNTAX);
		expect(showsTableSource(view.state, view.state.selection.head)).toBe(true);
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

	test("a selection across cells copies and deletes exactly its source range", () => {
		const view = viewOf(DRAFT, 0);
		const from = SOURCE.indexOf("thod");
		const to = SOURCE.indexOf("ath") + 1;
		select(view, from, to);
		expect(composerSliceText(view.state.selection.content())).toBe(SOURCE.slice(from, to));
		expect(press(view, "Backspace")).toBe(true);
		expect(text(view)).toBe(SOURCE.slice(0, from) + SOURCE.slice(to));
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);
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

	test("an external reset keeps the live Markdown flag; only live mode snaps the caret out of syntax", () => {
		const source = "| k | v |\n|---|---|\n| x | y |";
		const doc = composerContent(schema, { text: source, chips: [] });
		const off = viewOf({ text: "", chips: [] });
		off.dispatch(setLiveMarkdown(off.state.tr, false));
		const reset = resetComposerState(off.state, doc);
		expect(isLiveMarkdown(reset)).toBe(false);
		expect(reset.doc).toBe(doc);
		expect(toTextOffset(reset.doc, reset.selection.head)).toBe(source.length);
		const live = resetComposerState(viewOf({ text: "", chips: [] }).state, doc);
		expect(isLiveMarkdown(live)).toBe(true);
		expect(live.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
		expect(toTextOffset(live.doc, live.selection.head)).toBe(source.indexOf("y") + 1);
	});
});
