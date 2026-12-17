import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { closeHistory, redo, undo } from "@tiptap/pm/history";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { composerExtensions, composerPlugins } from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { type ComposerInsert, composerInsertState, insertComposer } from "./composerInsert";
import {
	COMPOSER_CELL,
	composerContent,
	readComposerDoc,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import { setLiveMarkdown, showsTableSource } from "./composerStructure";

const schema = getSchema(composerExtensions());
const TABLE = "|  |  |\n|---|---|\n|  |  |";

type TestView = { state: EditorState; dispatch: (tr: Transaction) => void };

function viewOf(source: string | ComposerDraft, anchor: number, head = anchor): TestView {
	const draft = typeof source === "string" ? { text: source, chips: [] } : source;
	const doc = composerContent(schema, draft);
	const view: TestView = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(),
			selection: TextSelection.create(doc, toDocPos(doc, anchor), toDocPos(doc, head)),
		}),
		dispatch: (tr) => {
			view.state = view.state.apply(tr);
		},
	};
	return view;
}

const text = (view: TestView) => readComposerDoc(view.state.doc).text;
const offset = (view: TestView, pos: number) => toTextOffset(view.state.doc, pos);
const ends = (view: TestView) => ({
	anchor: offset(view, view.state.selection.anchor),
	head: offset(view, view.state.selection.head),
});

function run(view: TestView, kind: ComposerInsert): boolean {
	const tr = insertComposer(view.state, kind);
	if (!tr) return false;
	view.dispatch(closeHistory(tr));
	view.dispatch(closeHistory(view.state.tr));
	return true;
}

function typed(view: TestView, value: string): void {
	view.dispatch(view.state.tr.insertText(value));
}

function undoOnce(view: TestView): void {
	expect(undo(view.state, view.dispatch)).toBe(true);
}

describe("list commands", () => {
	test("bulleted, numbered and checklist turn the caret's line into an item, keep its text and caret, and undo in one step", () => {
		for (const [kind, expected] of [
			["bulletList", "- say hello"],
			["orderedList", "1. say hello"],
			["taskList", "- [ ] say hello"],
		] as const) {
			const view = viewOf("say hello", 4);
			expect(run(view, kind)).toBe(true);
			expect(text(view)).toBe(expected);
			const marker = expected.length - "say hello".length;
			expect(ends(view)).toEqual({ anchor: 4 + marker, head: 4 + marker });
			undoOnce(view);
			expect(text(view)).toBe("say hello");
			expect(ends(view)).toEqual({ anchor: 4, head: 4 });
			expect(redo(view.state, view.dispatch)).toBe(true);
			expect(text(view)).toBe(expected);
		}
	});

	test("an empty draft or an empty line takes just the marker with the caret after it", () => {
		const empty = viewOf("", 0);
		expect(run(empty, "taskList")).toBe(true);
		expect(text(empty)).toBe("- [ ] ");
		expect(ends(empty)).toEqual({ anchor: 6, head: 6 });
		const blank = viewOf("intro\n\n", 7);
		expect(run(blank, "orderedList")).toBe(true);
		expect(text(blank)).toBe("intro\n\n1. ");
		expect(ends(blank)).toEqual({ anchor: 10, head: 10 });
	});

	test("selected lines each become an item, blank lines stay blank and a selection ending at a line start leaves that line", () => {
		const source = "a\nb\n\nc\nd";
		const bullets = viewOf(source, 0, source.indexOf("d"));
		expect(run(bullets, "bulletList")).toBe(true);
		expect(text(bullets)).toBe("- a\n- b\n\n- c\nd");
		expect(ends(bullets)).toEqual({ anchor: 2, head: "- a\n- b\n\n- c\n".length });
		const numbers = viewOf(source, 0, source.length);
		expect(run(numbers, "orderedList")).toBe(true);
		expect(text(numbers)).toBe("1. a\n2. b\n\n3. c\n4. d");
		undoOnce(numbers);
		expect(text(numbers)).toBe(source);
	});

	test("numbering continues the ordered item above, keeps items already of that kind and switches other kinds", () => {
		const source = "1. one\ntwo\n- three\n7) seven\neight";
		const view = viewOf(source, source.indexOf("two"), source.length);
		expect(run(view, "orderedList")).toBe(true);
		expect(text(view)).toBe("1. one\n2. two\n3. three\n7) seven\n8. eight");
		const bullets = viewOf("- [x] done\n* star\n2. two", 0, 24);
		expect(run(bullets, "bulletList")).toBe(true);
		expect(text(bullets)).toBe("- done\n* star\n- two");
		const tasks = viewOf("- a\n1. b\n- [x] c", 0, 16);
		expect(run(tasks, "taskList")).toBe(true);
		expect(text(tasks)).toBe("- [ ] a\n- [ ] b\n- [x] c");
	});

	test("nested and quoted lines keep their quote prefix and indentation, numbered per depth", () => {
		const quoted = viewOf("> quote\n  indented", 0, 18);
		expect(run(quoted, "bulletList")).toBe(true);
		expect(text(quoted)).toBe("> - quote\n  - indented");
		const nested = "a\n  b\n  c\nd";
		const view = viewOf(nested, 0, nested.length);
		expect(run(view, "orderedList")).toBe(true);
		expect(text(view)).toBe("1. a\n  1. b\n  2. c\n2. d");
	});

	test("a mention and a folded paste holding line breaks stay whole on their line", () => {
		const source = "see @README.md and X\nY end\nnext";
		const chips = [
			{ kind: "file" as const, from: 4, to: 14 },
			{ kind: "paste" as const, from: 19, to: 22 },
		];
		const view = viewOf({ text: source, chips }, 0, source.length);
		expect(run(view, "bulletList")).toBe(true);
		expect(readComposerDoc(view.state.doc)).toEqual({
			text: "- see @README.md and X\nY end\n- next",
			chips: [
				{ kind: "file", from: 6, to: 16 },
				{ kind: "paste", from: 21, to: 24 },
			],
		});
		undoOnce(view);
		expect(readComposerDoc(view.state.doc)).toEqual({ text: source, chips });
	});

	test("a reversed selection keeps its direction over the same text", () => {
		const view = viewOf("a\nb", 3, 0);
		expect(run(view, "taskList")).toBe(true);
		expect(text(view)).toBe("- [ ] a\n- [ ] b");
		expect(ends(view)).toEqual({ anchor: 15, head: 6 });
	});

	test("lines inside a multi-line formula stay its source", () => {
		const source = "$$\na\n+ b\n$$\nnext";
		const view = viewOf(source, 0, source.length);
		expect(run(view, "bulletList")).toBe(true);
		expect(text(view)).toBe("- $$\na\n+ b\n$$\n- next");
	});

	test("Select All over plain lines converts every line and refuses across a table", () => {
		const view = viewOf("one\ntwo", 0);
		view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
		expect(run(view, "bulletList")).toBe(true);
		expect(text(view)).toBe("- one\n- two");
		const table = viewOf("intro\n| a | b |\n|---|---|\n| c | d |", 0);
		table.dispatch(table.state.tr.setSelection(new AllSelection(table.state.doc)));
		expect(insertComposer(table.state, "bulletList")).toBeNull();
	});

	test("refuses in a cell, a code block, across a table, at the gap below one, and when nothing would change", () => {
		const table = "| a | b |\n|---|---|\n| c | d |";
		expect(insertComposer(viewOf(table, 2).state, "bulletList")).toBeNull();
		expect(insertComposer(viewOf(`x\n${table}\ny`, 0, 33).state, "orderedList")).toBeNull();
		expect(insertComposer(viewOf("```\ncode\n```", 5).state, "taskList")).toBeNull();
		const gap = viewOf(table, 0);
		const end = gap.state.doc.content.size;
		gap.dispatch(gap.state.tr.setSelection(new GapCursor(gap.state.doc.resolve(end))));
		expect(insertComposer(gap.state, "bulletList")).toBeNull();
		expect(insertComposer(viewOf("- a\n* b", 0, 7).state, "bulletList")).toBeNull();
		expect(insertComposer(viewOf("a\n\n\nb", 2, 3).state, "bulletList")).toBeNull();
	});

	test("act the same with Live Markdown off", () => {
		const view = viewOf("one\ntwo", 0, 7);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(run(view, "orderedList")).toBe(true);
		expect(text(view)).toBe("1. one\n2. two");
	});
});

describe("table command", () => {
	const firstCell = (view: TestView) => {
		const { $head } = view.state.selection;
		return {
			cell: $head.parent.type.name === COMPOSER_CELL && $head.parent.attrs.header === true,
			row: $head.index(1),
			part: $head.index(2),
		};
	};

	test("adds a two-column header and one empty row after the caret's line, set apart by a blank line, with the caret in the first header cell as a live grid", () => {
		const view = viewOf("say hello", 4);
		expect(run(view, "table")).toBe(true);
		expect(text(view)).toBe(`say hello\n\n${TABLE}`);
		expect(ends(view)).toEqual({ anchor: 13, head: 13 });
		expect(firstCell(view)).toEqual({ cell: true, row: 0, part: 1 });
		expect(showsTableSource(view.state, view.state.selection.head)).toBe(false);
		typed(view, "Name");
		expect(text(view)).toBe("say hello\n\n| Name |  |\n|---|---|\n|  |  |");
		undoOnce(view);
		undoOnce(view);
		expect(text(view)).toBe("say hello");
		expect(ends(view)).toEqual({ anchor: 4, head: 4 });
	});

	test("between lines it keeps the next line apart; a selection is kept and the table goes after its last line", () => {
		const view = viewOf("one\ntwo", 1);
		expect(run(view, "table")).toBe(true);
		expect(text(view)).toBe(`one\n\n${TABLE}\n\ntwo`);
		const source = "pick these words\nnext";
		const selected = viewOf(source, source.indexOf("these"), source.indexOf(" words") + 6);
		expect(run(selected, "table")).toBe(true);
		expect(text(selected)).toBe(`pick these words\n\n${TABLE}\n\nnext`);
		expect(firstCell(selected).cell).toBe(true);
		const lines = "first line\nsecond";
		const ending = viewOf(lines, 0, "first line\n".length);
		expect(run(ending, "table")).toBe(true);
		expect(text(ending)).toBe(`first line\n\n${TABLE}\n\nsecond`);
		const items = viewOf("- one\n- two", 0, "- one\n".length);
		expect(run(items, "table")).toBe(true);
		expect(text(items)).toBe(`- one\n\n${TABLE}\n\n- two`);
	});

	test("an empty draft or a blank line takes the table on that line", () => {
		const empty = viewOf("", 0);
		expect(run(empty, "table")).toBe(true);
		expect(text(empty)).toBe(TABLE);
		expect(ends(empty)).toEqual({ anchor: 2, head: 2 });
		const blank = viewOf("intro\n\n", 7);
		expect(run(blank, "table")).toBe(true);
		expect(text(blank)).toBe(`intro\n\n${TABLE}`);
	});

	test("inside a table, at the gap below one or in a code block it goes after that block", () => {
		const table = "| a | b |\n|---|---|\n| c | d |";
		const cell = viewOf(`${table}\n\nafter`, 2);
		expect(run(cell, "table")).toBe(true);
		expect(text(cell)).toBe(`${table}\n\n${TABLE}\n\nafter`);
		expect(ends(cell)).toEqual({ anchor: table.length + 4, head: table.length + 4 });
		const gap = viewOf(table, 0);
		const end = gap.state.doc.content.size;
		gap.dispatch(gap.state.tr.setSelection(new GapCursor(gap.state.doc.resolve(end))));
		expect(run(gap, "table")).toBe(true);
		expect(text(gap)).toBe(`${table}\n\n${TABLE}`);
		const code = viewOf("```\ncode\n```", 5);
		expect(run(code, "table")).toBe(true);
		expect(text(code)).toBe(`\`\`\`\ncode\n\`\`\`\n\n${TABLE}`);
	});

	test("inside a multi-line formula it goes after the formula's closing line, in both modes", () => {
		for (const live of [true, false]) {
			const source = "intro\n$$\na\n$$\nend";
			for (const caret of [source.indexOf("a"), "intro\n$$".length]) {
				const view = viewOf(source, caret);
				if (!live) view.dispatch(setLiveMarkdown(view.state.tr, false));
				expect(run(view, "table")).toBe(true);
				expect(text(view)).toBe(`intro\n$$\na\n$$\n\n${TABLE}\n\nend`);
				undoOnce(view);
				expect(text(view)).toBe(source);
				expect(ends(view)).toEqual({ anchor: caret, head: caret });
			}
			const chained = "$$\na\n$$ and $$b\nc$$\nend";
			const view = viewOf(chained, chained.indexOf("a"));
			if (!live) view.dispatch(setLiveMarkdown(view.state.tr, false));
			expect(run(view, "table")).toBe(true);
			expect(text(view)).toBe(`$$\na\n$$ and $$b\nc$$\n\n${TABLE}\n\nend`);
		}
		const item = "- $$\n  a\n  $$\n- next";
		const view = viewOf(item, item.indexOf("a"), item.indexOf("a") + 1);
		expect(run(view, "table")).toBe(true);
		expect(text(view)).toBe(`- $$\n  a\n  $$\n\n${TABLE}\n\n- next`);
	});

	test("refuses where the inserted rows could not be a table: inside an unclosed fence", () => {
		expect(insertComposer(viewOf("```\ncode", 5).state, "table")).toBeNull();
	});

	test("keeps a mention and a folded paste whole", () => {
		const source = "see @README.md X\nY";
		const chips = [
			{ kind: "file" as const, from: 4, to: 14 },
			{ kind: "paste" as const, from: 15, to: 18 },
		];
		const view = viewOf({ text: source, chips }, 0);
		expect(run(view, "table")).toBe(true);
		expect(readComposerDoc(view.state.doc)).toEqual({ text: `${source}\n\n${TABLE}`, chips });
	});

	test("with Live Markdown off the caret still lands in the first cell's source", () => {
		const view = viewOf("note", 4);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(run(view, "table")).toBe(true);
		expect(text(view)).toBe(`note\n\n${TABLE}`);
		expect(ends(view)).toEqual({ anchor: 8, head: 8 });
		typed(view, "Key");
		expect(text(view)).toBe("note\n\n| Key |  |\n|---|---|\n|  |  |");
	});
});

describe("formula command", () => {
	const selected = (view: TestView) => {
		const { anchor, head } = ends(view);
		return text(view).slice(Math.min(anchor, head), Math.max(anchor, head));
	};

	test("wraps the selected expression in $$ and keeps it selected, in its direction; a caret gets an empty pair with the caret between", () => {
		const source = "area a^2 here";
		const view = viewOf(source, 5, 8);
		expect(run(view, "formula")).toBe(true);
		expect(text(view)).toBe("area $$a^2$$ here");
		expect(selected(view)).toBe("a^2");
		undoOnce(view);
		expect(text(view)).toBe(source);
		const reversed = viewOf(source, 8, 5);
		expect(run(reversed, "formula")).toBe(true);
		expect(ends(reversed)).toEqual({ anchor: 10, head: 7 });
		const caret = viewOf("area  now", 5);
		expect(run(caret, "formula")).toBe(true);
		expect(text(caret)).toBe("area $$$$ now");
		expect(ends(caret)).toEqual({ anchor: 7, head: 7 });
		typed(caret, "x");
		expect(text(caret)).toBe("area $$x$$ now");
	});

	test("wraps a cell's text and works with Live Markdown off", () => {
		const table = "| a+b | c |\n|---|---|\n| d | e |";
		const cell = viewOf(table, 2, 5);
		expect(run(cell, "formula")).toBe(true);
		expect(text(cell)).toBe("| $$a+b$$ | c |\n|---|---|\n| d | e |");
		const off = viewOf("x + y", 0, 5);
		off.dispatch(setLiveMarkdown(off.state.tr, false));
		expect(run(off, "formula")).toBe(true);
		expect(text(off)).toBe("$$x + y$$");
	});

	test("refuses inside code or a formula, over a formula or a chip, across items, and where its delimiters would pair with others", () => {
		for (const [source, from, to] of [
			["`a^2` b", 2, 2],
			["`a^2` b", 1, 4],
			["$$x$$ b", 3, 3],
			["$$x$$ b", 0, 5],
			["a $$x$$ b", 0, 9],
			["- a\n- b", 2, 7],
			["$$a and b", 8, 9],
			["x\\", 2, 2],
			["a\\ b", 0, 2],
		] as const)
			expect(insertComposer(viewOf(source, from, to).state, "formula")).toBeNull();
		const chip = { text: "see @README.md", chips: [{ kind: "file" as const, from: 4, to: 14 }] };
		expect(insertComposer(viewOf(chip, 0, 14).state, "formula")).toBeNull();
	});

	test("a caret gets the empty pair only where typing into it makes exactly that formula, in both modes", () => {
		for (const live of [true, false]) {
			const at = (source: string, caret: number) => {
				const view = viewOf(source, caret);
				if (!live) view.dispatch(setLiveMarkdown(view.state.tr, false));
				return view;
			};
			for (const source of ["see $$ here and ", "cost 5$", "see $$ here\nand "])
				expect(insertComposer(at(source, source.length).state, "formula")).toBeNull();
			for (const [source, caret, typedText] of [
				["$$a$$ and ", 10, "$$a$$ and $$x^2$$"],
				["say  then $$ later", 4, "say $$x^2$$ then $$ later"],
				["see $$ here\n\nand ", 17, "see $$ here\n\nand $$x^2$$"],
			] as const) {
				const view = at(source, caret);
				expect(run(view, "formula")).toBe(true);
				typed(view, "x^2");
				expect(text(view)).toBe(typedText);
				undoOnce(view);
				undoOnce(view);
				expect(text(view)).toBe(source);
				expect(ends(view)).toEqual({ anchor: caret, head: caret });
			}
		}
	});
});

describe("the insert menu's state", () => {
	test("lists the commands that would refuse, and a template slot session leaves only the formula", () => {
		expect(composerInsertState(viewOf("say hello", 4).state, false)).toEqual([]);
		expect(composerInsertState(viewOf("- a", 3).state, false)).toEqual(["bulletList"]);
		expect(composerInsertState(viewOf("```\ncode\n```", 5).state, false)).toEqual([
			"bulletList",
			"orderedList",
			"taskList",
			"formula",
		]);
		expect(composerInsertState(viewOf("say hello", 4).state, true)).toEqual([
			"bulletList",
			"orderedList",
			"taskList",
			"table",
		]);
		expect(composerInsertState(viewOf("`a^2`", 2).state, true)).toEqual([
			"bulletList",
			"orderedList",
			"taskList",
			"table",
			"formula",
		]);
	});
});
