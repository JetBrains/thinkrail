import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { redo, undo } from "@tiptap/pm/history";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";
import { liveKeyOf, runLiveKey } from "./composerContext";
import {
	composerExtensions,
	composerKeyBindings,
	composerPlugins,
	insertComposerChip,
	insertComposerText,
	moveDraggedText,
	pasteComposerText,
} from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import {
	COMPOSER_CELL,
	composerContent,
	readComposerDoc,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import { setLiveMarkdown, showsTableSource } from "./composerStructure";
import {
	type ComposerTableAction,
	composerTableAction,
	composerTableFocus,
	tableActionAvailable,
	tableGapPrefixAt,
	typedCellText,
} from "./composerTableEdit";

const schema = getSchema(composerExtensions());

type TestView = {
	state: EditorState;
	dispatch: (tr: Transaction) => void;
	editable: boolean;
};

function viewOf(draft: ComposerDraft | string, caret?: number): TestView {
	const value = typeof draft === "string" ? { text: draft, chips: [] } : draft;
	const doc = composerContent(schema, value);
	const view: TestView = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(),
			selection: TextSelection.create(doc, toDocPos(doc, caret ?? value.text.length)),
		}),
		dispatch: (tr) => {
			view.state = view.state.apply(tr);
		},
		editable: true,
	};
	return view;
}

const text = (view: TestView) => readComposerDoc(view.state.doc).text;
const caret = (view: TestView) => toTextOffset(view.state.doc, view.state.selection.head);
const selected = (view: TestView) => {
	const { doc, selection } = view.state;
	return text(view).slice(toTextOffset(doc, selection.from), toTextOffset(doc, selection.to));
};
const inCell = (view: TestView) =>
	view.state.selection.$head.parent.type.name === COMPOSER_CELL &&
	!showsTableSource(view.state, view.state.selection.head);
const at = (view: TestView, from: number, to = from) =>
	view.dispatch(
		view.state.tr.setSelection(
			TextSelection.create(
				view.state.doc,
				toDocPos(view.state.doc, from),
				toDocPos(view.state.doc, to),
			),
		),
	);
const act = (view: TestView, action: ComposerTableAction) => {
	const tr = composerTableAction(view.state, action);
	if (tr) view.dispatch(tr);
	return tr !== null;
};
const clipboard = (view: TestView, kind: "copy" | "cut") => {
	const data = new Map<string, string>();
	const event = {
		clipboardData: {
			clearData: () => data.clear(),
			setData: (type: string, value: string) => data.set(type, value),
		},
		preventDefault: () => {},
	};
	for (const plugin of view.state.plugins)
		plugin.props.handleDOMEvents?.[kind]?.call(plugin, view as never, event as never);
	return data.get("text/plain");
};
const dragText = (view: TestView) =>
	view.state.plugins
		.map((plugin) =>
			plugin.props.clipboardTextSerializer?.call(
				plugin,
				view.state.selection.content(),
				view as never,
			),
		)
		.find((value) => value !== undefined);
const key = (view: TestView, name: string) => {
	const live = liveKeyOf({
		key: name.replace("Shift-", ""),
		shiftKey: name.startsWith("Shift-"),
		altKey: false,
		ctrlKey: false,
		metaKey: false,
	});
	return live !== null && runLiveKey(view, live);
};

const TABLE = "| Method |  Path      |\n| :----- | ---------: |\n|  GET   | /a \\| b   |\n| 😀 |x|";
const SOURCE = `${TABLE}\n\nafter`;
const GET = SOURCE.indexOf("GET");

describe("row and column actions", () => {
	test("row actions insert or remove one source line and keep every other character", () => {
		const view = viewOf(SOURCE, GET + 1);
		expect(composerTableFocus(view.state)).toEqual({
			row: 1,
			column: 0,
			columns: 2,
			align: "left",
		});
		expect(act(view, "row-below")).toBe(true);
		const below = SOURCE.replace("b   |\n", "b   |\n|  |  |\n");
		expect(text(view)).toBe(below);
		expect(inCell(view)).toBe(true);
		expect(caret(view)).toBe(below.indexOf("|  |  |") + 2);
		expect(composerTableFocus(view.state)).toMatchObject({ row: 2, column: 0 });
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(SOURCE);
		redo(view.state, view.dispatch);
		expect(text(view)).toBe(below);

		const fresh = viewOf(SOURCE, GET + 1);
		expect(act(fresh, "row-above")).toBe(true);
		expect(text(fresh)).toBe(SOURCE.replace("|  GET", "|  |  |\n|  GET"));

		const header = viewOf(SOURCE, SOURCE.indexOf("Path"));
		expect(composerTableFocus(header.state)).toMatchObject({ row: 0, column: 1 });
		expect(composerTableAction(header.state, "row-above")).toBeNull();
		expect(composerTableAction(header.state, "delete-row")).toBeNull();
		expect(act(header, "row-below")).toBe(true);
		expect(text(header)).toBe(SOURCE.replace(": |\n", ": |\n|  |  |\n"));
		expect(composerTableFocus(header.state)).toMatchObject({ row: 1, column: 1 });

		const only = viewOf("| a | b |\n|---|---|\n| 1 | 2 |", 22);
		expect(act(only, "delete-row")).toBe(true);
		expect(text(only)).toBe("| a | b |\n|---|---|");
		expect(selected(only)).toBe("");
		expect(composerTableFocus(only.state)).toMatchObject({ row: 0, column: 0 });

		const removed = viewOf(SOURCE, SOURCE.indexOf("😀"));
		expect(act(removed, "delete-row")).toBe(true);
		expect(text(removed)).toBe(SOURCE.replace("\n| 😀 |x|", ""));
		expect(composerTableFocus(removed.state)).toMatchObject({ row: 1, column: 0 });
	});

	test("column actions add or remove one cell per row, mirroring the delimiter width, and skip short rows", () => {
		const view = viewOf(SOURCE, GET + 1);
		expect(act(view, "column-right")).toBe(true);
		const right = [
			"| Method |  |  Path      |",
			"| :----- | ------ | ---------: |",
			"|  GET   |  | /a \\| b   |",
			"| 😀 |  |x|",
		].join("\n");
		expect(text(view)).toBe(`${right}\n\nafter`);
		expect(composerTableFocus(view.state)).toMatchObject({ row: 1, column: 1, columns: 3 });
		expect(inCell(view)).toBe(true);
		expect(act(view, "delete-column")).toBe(true);
		expect(text(view)).toBe(SOURCE);

		const left = viewOf(SOURCE, GET + 1);
		expect(act(left, "column-left")).toBe(true);
		expect(text(left)).toBe(
			[
				"|  | Method |  Path      |",
				"| ------ | :----- | ---------: |",
				"|  |  GET   | /a \\| b   |",
				"|  | 😀 |x|",
				"",
				"after",
			].join("\n"),
		);

		const short = viewOf("| a | b | c |\n|---|---|---|\n| 1 |", 6);
		expect(act(short, "column-right")).toBe(true);
		expect(text(short)).toBe("| a | b |  | c |\n|---|---|---|---|\n| 1 |");
		expect(act(short, "column-left")).toBe(true);
		expect(text(short)).toBe("| a | b |  |  | c |\n|---|---|---|---|---|\n| 1 |");
	});

	test("rows without outer pipes keep a pipe after every edit, so the table stays a table", () => {
		const bare = "a | b\n--|--\nc | d";
		const first = viewOf(bare, 0);
		expect(act(first, "delete-column")).toBe(true);
		expect(text(first)).toBe("| b\n|--\n| d");
		expect(composerTableFocus(first.state)).toMatchObject({ columns: 1, column: 0 });
		expect(composerTableAction(first.state, "delete-column")).toBeNull();

		const last = viewOf(bare, bare.indexOf("d"));
		expect(act(last, "delete-column")).toBe(true);
		expect(text(last)).toBe("a |\n--|\nc |");

		const start = viewOf(bare, 0);
		expect(act(start, "column-left")).toBe(true);
		expect(text(start)).toBe("|  |a | b\n|--|--|--\n|  |c | d");
		const end = viewOf(bare, bare.indexOf("d"));
		expect(act(end, "column-right")).toBe(true);
		expect(text(end)).toBe("a | b|  |\n--|--|--|\nc | d|  |");
		expect(act(end, "row-below")).toBe(true);
		expect(text(end)).toBe("a | b|  |\n--|--|--|\nc | d|  |\n|  |  |  |");

		const single = viewOf("| a | b |\n|---|---|\n| x |", "| a | b |\n|---|---|\n| ".length);
		expect(act(single, "delete-column")).toBe(true);
		expect(text(single)).toBe("| b |\n|---|\n|  |");
	});

	test("deleting a column judges a short row by its structural pipes, never an escaped one or a chip's", () => {
		const escaped = viewOf("a|b\n--|--\nX\\|1\nY|Z", 0);
		expect(act(escaped, "delete-column")).toBe(true);
		expect(text(escaped)).toBe("|b\n|--\n|\n|Z");
		at(escaped, text(escaped).indexOf("Z"));
		expect(composerTableFocus(escaped.state)).toMatchObject({ row: 2, column: 0, columns: 1 });

		const path = "@a|b.md";
		const source = `a|b\n--|--\n${path}\nY|Z`;
		const from = source.indexOf(path);
		const chipped = viewOf(
			{ text: source, chips: [{ kind: "file", from, to: from + path.length }] },
			0,
		);
		expect(act(chipped, "delete-column")).toBe(true);
		expect(text(chipped)).toBe("|b\n|--\n|\n|Z");

		const trailed = viewOf("a|b\n--|--\nX\\|1 |\nY|Z", 0);
		expect(act(trailed, "delete-column")).toBe(true);
		expect(text(trailed)).toBe("|b\n|--\n |\n|Z");
	});

	test("cells past the header's width stay editable, but column and alignment actions are unavailable there", () => {
		const wide = "a|b\n--|--\nX|Y|Z";
		const view = viewOf(wide, wide.indexOf("Z"));
		const focus = composerTableFocus(view.state);
		expect(focus).toMatchObject({ row: 1, column: 2, columns: 2 });
		const columnActions: ComposerTableAction[] = [
			"column-left",
			"column-right",
			"delete-column",
			"align-left",
			"align-center",
			"align-right",
		];
		for (const action of columnActions) {
			expect(focus && tableActionAvailable(focus, action)).toBe(false);
			expect(composerTableAction(view.state, action)).toBeNull();
		}
		expect(focus && tableActionAvailable(focus, "row-below")).toBe(true);
		expect(act(view, "row-below")).toBe(true);
		expect(text(view)).toBe(`${wide}\n|  |  |`);

		const inside = viewOf(wide, wide.indexOf("Y"));
		const within = composerTableFocus(inside.state);
		for (const action of columnActions)
			expect(within && tableActionAvailable(within, action)).toBe(true);
		const short = viewOf("| a | b | c |\n|---|---|---|\n| 1 |", 6);
		const header = composerTableFocus(short.state);
		expect(header && tableActionAvailable(header, "delete-column")).toBe(true);
	});

	test("alignment rewrites only one delimiter cell, keeping its width when the dashes allow", () => {
		const view = viewOf(SOURCE, GET + 1);
		expect(act(view, "align-right")).toBe(true);
		expect(text(view)).toBe(SOURCE.replace("| :----- |", "| -----: |"));
		expect(composerTableFocus(view.state)?.align).toBe("right");
		expect(act(view, "align-right")).toBe(true);
		expect(text(view)).toBe(SOURCE.replace("| :----- |", "| ------ |"));
		expect(composerTableFocus(view.state)?.align).toBeNull();
		expect(act(view, "align-center")).toBe(true);
		expect(text(view)).toBe(SOURCE.replace("| :----- |", "| :----: |"));
		expect(caret(view)).toBe(GET + 1);

		const narrow = viewOf("a|b\n-|-\nc|d", 0);
		expect(act(narrow, "align-center")).toBe(true);
		expect(text(narrow)).toBe("a|b\n:-:|-\nc|d");
	});

	test("a chip or an escaped pipe in a row is never read as a separator", () => {
		const path = "@a|b.md";
		const source = `| f | n |\n|---|---|\n| ${path} | x\\|y |`;
		const from = source.indexOf(path);
		const view = viewOf(
			{ text: source, chips: [{ kind: "file", from, to: from + path.length }] },
			source.indexOf("x"),
		);
		expect(act(view, "column-left")).toBe(true);
		const shifted = from + "  |".length + "---|".length;
		expect(readComposerDoc(view.state.doc)).toEqual({
			text: `| f |  | n |\n|---|---|---|\n| ${path} |  | x\\|y |`,
			chips: [{ kind: "file", from: shifted, to: shifted + path.length }],
		});
	});

	test("actions are unavailable off, in a revealed table and outside a table", () => {
		const off = viewOf(SOURCE, GET + 1);
		off.dispatch(setLiveMarkdown(off.state.tr, false));
		expect(composerTableFocus(off.state)).toBeNull();
		expect(composerTableAction(off.state, "row-below")).toBeNull();
		const outside = viewOf(SOURCE);
		expect(composerTableFocus(outside.state)).toBeNull();
	});
});

describe("presentation", () => {
	test("a live table decorates every row and cell on every render; off mode decorates none", () => {
		const count = (view: TestView) => {
			let found = 0;
			for (const plugin of view.state.plugins) {
				const set = plugin.props.decorations?.call(plugin, view.state);
				if (set instanceof DecorationSet) found += set.find().length;
			}
			return found;
		};
		const view = viewOf(SOURCE, GET);
		expect(count(view)).toBe(10);
		expect(count(view)).toBe(10);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(count(view)).toBe(0);
	});
});

describe("contextual keys", () => {
	test("Tab and Shift+Tab select neighbouring cells; past the last cell Tab moves to the next block", () => {
		const view = viewOf(SOURCE, SOURCE.indexOf("Method") + 2);
		expect(key(view, "Tab")).toBe(true);
		expect(selected(view)).toBe("Path");
		expect(key(view, "Tab")).toBe(true);
		expect(selected(view)).toBe("GET");
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(selected(view)).toBe("Path");
		at(view, SOURCE.indexOf("x"));
		expect(key(view, "Tab")).toBe(true);
		expect(caret(view)).toBe(TABLE.length + 1);
		expect(text(view)).toBe(SOURCE);
		expect(key(view, "Tab")).toBe(false);
		at(view, SOURCE.indexOf("Method"));
		expect(key(view, "Shift-Tab")).toBe(false);
	});

	test("Tab past a final table rests after it without editing; typing there starts a paragraph", () => {
		const view = viewOf(TABLE, TABLE.indexOf("x"));
		expect(key(view, "Tab")).toBe(true);
		expect(view.state.selection).toBeInstanceOf(GapCursor);
		expect(text(view)).toBe(TABLE);
		expect(key(view, "Tab")).toBe(false);
		expect(key(view, "Escape")).toBe(false);
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(selected(view)).toBe("x");
		expect(key(view, "Tab")).toBe(true);
		view.dispatch(insertComposerText(view.state, "after"));
		expect(text(view)).toBe(`${TABLE}\n\nafter`);
		expect(caret(view)).toBe(text(view).length);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(TABLE);
		expect(key(view, "Tab")).toBe(false);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(view.state.selection).toBeInstanceOf(TextSelection);
		expect(caret(view)).toBe(TABLE.length);
		view.dispatch(setLiveMarkdown(view.state.tr, true));
		expect(view.state.selection).toBeInstanceOf(GapCursor);
	});

	test("Shift+Enter at the gap inserts one literal line feed in one undo step", () => {
		const view = viewOf(TABLE, TABLE.indexOf("x"));
		expect(key(view, "Tab")).toBe(true);
		expect(composerKeyBindings["Shift-Enter"]?.(view)).toBe(true);
		expect(text(view)).toBe(`${TABLE}\n`);
		expect(caret(view)).toBe(TABLE.length + 1);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(TABLE);
	});

	test("literal text with a line break at the gap still starts a paragraph; only a lone line feed skips the prefix", () => {
		const cases: [string, string][] = [
			["a\nb", `${TABLE}\n\na\nb`],
			["\nc", `${TABLE}\n\n\nc`],
		];
		for (const [data, expected] of cases) {
			const view = viewOf(TABLE, TABLE.indexOf("x"));
			expect(key(view, "Tab")).toBe(true);
			view.dispatch(insertComposerText(view.state, data, undefined, true));
			expect(text(view)).toBe(expected);
			expect(caret(view)).toBe(expected.length);
			undo(view.state, view.dispatch);
			expect(text(view)).toBe(TABLE);
		}
	});

	test("one gap rule serves the selection, a drop position and a draft offset; never a cell, a full table end in a cell, off mode or source", () => {
		const gap = viewOf(TABLE, TABLE.indexOf("x"));
		expect(key(gap, "Tab")).toBe(true);
		const end = gap.state.doc.content.size;
		const dropped = viewOf(TABLE, 0);
		dropped.dispatch(insertComposerText(dropped.state, "drop", { from: end, to: end }));
		expect(text(dropped)).toBe(`${TABLE}\n\ndrop`);
		const chip = viewOf(TABLE, 0);
		chip.dispatch(
			insertComposerChip(chip.state, { kind: "file", text: "@a.md" }, { from: end, to: end }),
		);
		expect(readComposerDoc(chip.state.doc)).toEqual({
			text: `${TABLE}\n\n@a.md`,
			chips: [{ kind: "file", from: TABLE.length + 2, to: TABLE.length + 7 }],
		});

		expect(tableGapPrefixAt(gap.state, TABLE.length)).toBe("\n\n");
		const unfocused = viewOf(TABLE, 0);
		expect(tableGapPrefixAt(unfocused.state, TABLE.length)).toBe("\n\n");
		expect(tableGapPrefixAt(unfocused.state, TABLE.indexOf("x") + 1)).toBe("");
		const bare = "a | b\n--|--\nc | d";
		expect(tableGapPrefixAt(viewOf(bare, 0).state, bare.length)).toBe("");
		const tabbed = viewOf(bare, bare.indexOf("d"));
		expect(key(tabbed, "Tab")).toBe(true);
		expect(tabbed.state.selection).toBeInstanceOf(GapCursor);
		expect(tableGapPrefixAt(tabbed.state, bare.length)).toBe("\n\n");
		expect(tableGapPrefixAt(viewOf(SOURCE, 0).state, SOURCE.length)).toBe("");
		const typed = viewOf("| a | b |\n", 10);
		typed.dispatch(typed.state.tr.insertText("|---|---|"));
		expect(tableGapPrefixAt(typed.state, text(typed).length)).toBe("");
		unfocused.dispatch(setLiveMarkdown(unfocused.state.tr, false));
		expect(tableGapPrefixAt(unfocused.state, TABLE.length)).toBe("");
	});

	test("arrows step from the end of a final table to the gap after it and back; Backspace there only moves", () => {
		const view = viewOf(TABLE, TABLE.indexOf("😀") + 2);
		expect(composerKeyBindings.ArrowRight?.(view)).toBe(false);
		at(view, TABLE.indexOf("x") + 1);
		expect(composerKeyBindings.ArrowRight?.(view)).toBe(true);
		expect(view.state.selection).toBeInstanceOf(GapCursor);
		expect(composerKeyBindings.ArrowRight?.(view)).toBe(true);
		expect(composerKeyBindings.ArrowLeft?.(view)).toBe(true);
		expect(caret(view)).toBe(TABLE.indexOf("x") + 1);
		expect(inCell(view)).toBe(true);
		at(view, TABLE.indexOf("😀"));
		const down = { ...view, endOfTextblock: () => true };
		expect(composerKeyBindings.ArrowDown?.(down)).toBe(true);
		expect(view.state.selection).toBeInstanceOf(GapCursor);
		expect(composerKeyBindings.Backspace?.(view)).toBe(true);
		expect(text(view)).toBe(TABLE);
		expect(caret(view)).toBe(TABLE.indexOf("x") + 1);
		const followed = viewOf(SOURCE, SOURCE.indexOf("x") + 1);
		expect(composerKeyBindings.ArrowRight?.(followed)).toBe(false);
	});

	test("a header-only table reaches the gap from its header, whose hidden delimiter row is no stop", () => {
		const head = "| x | y |\n|---|---|";
		const view = viewOf(head, head.indexOf("y") + 1);
		expect(inCell(view)).toBe(true);
		expect(composerKeyBindings.ArrowRight?.(view)).toBe(true);
		expect(view.state.selection).toBeInstanceOf(GapCursor);
		expect(composerKeyBindings.ArrowLeft?.(view)).toBe(true);
		expect(caret(view)).toBe(head.indexOf("y") + 1);
		expect(inCell(view)).toBe(true);
		const down = { ...view, endOfTextblock: () => true };
		expect(composerKeyBindings.ArrowDown?.(down)).toBe(true);
		expect(view.state.selection).toBeInstanceOf(GapCursor);
		expect(composerKeyBindings.ArrowLeft?.(view)).toBe(true);
		at(view, head.indexOf("x") + 1);
		expect(composerKeyBindings.ArrowRight?.(view)).toBe(false);
	});

	test("Enter moves down a column and adds a row past the last one", () => {
		const view = viewOf(SOURCE, SOURCE.indexOf("Path"));
		expect(key(view, "Enter")).toBe(true);
		expect(selected(view)).toBe("/a \\| b");
		expect(key(view, "Enter")).toBe(true);
		expect(selected(view)).toBe("x");
		expect(key(view, "Enter")).toBe(true);
		expect(text(view)).toBe(SOURCE.replace("|x|\n", "|x|\n|  |  |\n"));
		expect(composerTableFocus(view.state)).toMatchObject({ row: 3, column: 1 });
		const head = viewOf("| a | b |\n|---|---|", 2);
		expect(key(head, "Enter")).toBe(true);
		expect(text(head)).toBe("| a | b |\n|---|---|\n|  |  |");
	});

	test("Escape releases Tab until the caret leaves its cell; nothing is routed off or in a revealed table", () => {
		const view = viewOf(SOURCE, GET + 1);
		expect(key(view, "Escape")).toBe(true);
		at(view, GET + 3);
		expect(key(view, "Tab")).toBe(false);
		expect(key(view, "Shift-Tab")).toBe(false);
		expect(key(view, "Escape")).toBe(false);
		expect(key(view, "Enter")).toBe(true);
		expect(key(view, "Tab")).toBe(true);

		view.dispatch(setLiveMarkdown(view.state.tr, false));
		for (const name of ["Tab", "Shift-Tab", "Enter", "Escape"]) expect(key(view, name)).toBe(false);

		const typed = viewOf("| a | b |\n", 10);
		typed.dispatch(typed.state.tr.insertText("|---|---|"));
		expect(showsTableSource(typed.state, typed.state.selection.head)).toBe(true);
		expect(key(typed, "Enter")).toBe(false);
		expect(
			liveKeyOf({ key: "Enter", shiftKey: true, altKey: false, ctrlKey: false, metaKey: false }),
		).toBeNull();
		expect(
			liveKeyOf({ key: "Tab", shiftKey: false, altKey: false, ctrlKey: true, metaKey: false }),
		).toBeNull();
	});
});

describe("editing a live grid", () => {
	const GRID = "| abc | def |\n|---|---|\n| 123 | 456 |\n\nafter";

	test("a pipe typed into a delimited live cell is escaped; an open row, a backslash or off mode keep it literal", () => {
		const view = viewOf(GRID, GRID.indexOf("123") + 1);
		const pos = () => view.state.selection.head;
		expect(typedCellText(view.state, pos(), "|")).toBe("\\|");
		expect(typedCellText(view.state, pos(), "x|\\|y")).toBe("x\\|\\|y");
		expect(typedCellText(view.state, pos(), "plain")).toBe("plain");
		const slashed = viewOf("| a\\ | b |\n|---|---|", 4);
		expect(typedCellText(slashed.state, slashed.state.selection.head, "|")).toBe("|");
		const open = viewOf("| a | b |\n|---|---|\n| 1");
		expect(open.state.selection.$head.parent.type.name).toBe(COMPOSER_CELL);
		expect(typedCellText(open.state, open.state.selection.head, "|")).toBe("|");
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(typedCellText(view.state, pos(), "|")).toBe("|");
	});

	test("deleting or typing over cells changes only their content; off mode replaces the source range", () => {
		const view = viewOf(GRID, 0);
		at(view, GRID.indexOf("bc"), GRID.indexOf("3"));
		expect(composerKeyBindings.Backspace?.(view)).toBe(true);
		expect(text(view)).toBe("| a |  |\n|---|---|\n| 3 | 456 |\n\nafter");
		expect(inCell(view)).toBe(true);
		expect(caret(view)).toBe(3);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(GRID);

		at(view, GRID.indexOf("bc"), GRID.indexOf("3"));
		pasteComposerText(view, "Z");
		expect(text(view)).toBe("| aZ |  |\n|---|---|\n| 3 | 456 |\n\nafter");

		const off = viewOf(GRID, 0);
		off.dispatch(setLiveMarkdown(off.state.tr, false));
		at(off, GRID.indexOf("bc"), GRID.indexOf("3"));
		expect(composerKeyBindings.Backspace?.(off)).toBe(true);
		expect(text(off)).toBe(`| a3 | 456 |\n\nafter`);
	});

	test("a selection from text into a cell keeps that table's boundary, removes a table it covers, and select-all and Shift+Enter stay literal", () => {
		const source = `before\n${GRID}`;
		const view = viewOf(source, 0);
		at(view, source.indexOf("fore"), source.indexOf("c |"));
		expect(composerKeyBindings.Delete?.(view)).toBe(true);
		expect(text(view)).toBe(`be\n| c | def |\n|---|---|\n| 123 | 456 |\n\nafter`);

		const all = viewOf(source, 0);
		all.dispatch(all.state.tr.setSelection(new AllSelection(all.state.doc)));
		expect(composerKeyBindings.Backspace?.(all)).toBe(true);
		expect(text(all)).toBe("");

		const two = `intro\n| a |\n|---|\n| 1 |\n\nmid\n\n${GRID}`;
		const whole = viewOf(two, 0);
		at(whole, two.indexOf("tro"), two.indexOf("def"));
		expect(composerKeyBindings.Backspace?.(whole)).toBe(true);
		expect(text(whole)).toBe("in\n|  | def |\n|---|---|\n| 123 | 456 |\n\nafter");

		const literal = viewOf(source, 0);
		at(literal, source.indexOf("fore"), source.indexOf("c |"));
		expect(composerKeyBindings["Shift-Enter"]?.(literal)).toBe(true);
		expect(text(literal)).toBe(`be\nc | def |\n|---|---|\n| 123 | 456 |\n\nafter`);
	});

	test("clearing from a cell into the text after a table keeps the blank line that ends it", () => {
		const cases: [number, number, string][] = [
			[GRID.indexOf("456"), GRID.indexOf("after"), "| abc | def |\n|---|---|\n| 123 |  |\n\nafter"],
			[GRID.indexOf("56"), GRID.indexOf("ter"), "| abc | def |\n|---|---|\n| 123 | 4 |\n\nter"],
		];
		for (const [from, to, expected] of cases) {
			const view = viewOf(GRID, 0);
			at(view, from, to);
			expect(composerKeyBindings.Backspace?.(view)).toBe(true);
			expect(text(view)).toBe(expected);
			expect(inCell(view)).toBe(true);
			undo(view.state, view.dispatch);
			expect(text(view)).toBe(GRID);
		}
		const through = viewOf(GRID, 0);
		at(through, GRID.indexOf("456"), GRID.length);
		expect(composerKeyBindings.Backspace?.(through)).toBe(true);
		expect(text(through)).toBe("| abc | def |\n|---|---|\n| 123 |  |\n");
	});

	test("a cut from a cell into the next fenced block removes the code it carries, keeping the table's boundary", () => {
		for (const gap of ["", "\n"]) {
			const source = `| a | b |\n|---|---|\n| c | d |\n${gap}\`\`\`js\nlog(123)\n\`\`\`\nafter`;
			const view = viewOf(source, 0);
			const through = source.indexOf("log(123)") + "log(123)".length;
			at(view, source.indexOf("c |"), through);
			expect(clipboard(view, "copy")).toBe(source.slice(source.indexOf("c |"), through));
			expect(clipboard(view, "cut")).toBe(source.slice(source.indexOf("c |"), through));
			expect(text(view)).toBe("| a | b |\n|---|---|\n|  |  |\n\n```\nafter");
			undo(view.state, view.dispatch);
			expect(text(view)).toBe(source);

			const backward = viewOf(source, 0);
			at(backward, through, source.indexOf("d |"));
			expect(composerKeyBindings.Backspace?.(backward)).toBe(true);
			expect(text(backward)).toBe("| a | b |\n|---|---|\n| c |  |\n\n```\nafter");
		}
		const code = "```js\nlog(1)\n```\n| a | b |\n|---|---|\n| c | d |";
		const end = code.indexOf(" |", code.indexOf("c |"));
		const into = viewOf(code, 0);
		at(into, code.indexOf("(1)"), end);
		expect(clipboard(into, "cut")).toBe(code.slice(code.indexOf("(1)"), end));
		expect(text(into)).toBe("```js\nlog\n|  |  |\n|---|---|\n|  | d |");
		undo(into.state, into.dispatch);
		expect(text(into)).toBe(code);
	});

	test("a range reaching past a first or final table removes all of its source; undo restores it", () => {
		const last = "Expected:\n| a | b |\n|---|---|\n| c | d |";
		const ending = viewOf(last, 0);
		at(ending, 0, last.length);
		expect(selected(ending)).toBe(last.slice(0, -2));
		expect(composerKeyBindings.Backspace?.(ending)).toBe(true);
		expect(text(ending)).toBe("");
		undo(ending.state, ending.dispatch);
		expect(text(ending)).toBe(last);

		const first = "| a | b |\n|---|---|\n| c | d |\n\nafter";
		const leading = viewOf(first, 0);
		at(leading, 0, first.length);
		expect(selected(leading)).toBe(first.slice(2));
		expect(composerKeyBindings.Backspace?.(leading)).toBe(true);
		expect(text(leading)).toBe("");
		undo(leading.state, leading.dispatch);
		expect(text(leading)).toBe(first);
		at(leading, 0, first.indexOf("ter"));
		pasteComposerText(leading, "Z");
		expect(text(leading)).toBe("Zter");

		const inside = viewOf(first, 0);
		at(inside, first.indexOf("a"), first.indexOf("d") + 1);
		expect(composerKeyBindings.Backspace?.(inside)).toBe(true);
		expect(text(inside)).toBe("|  |  |\n|---|---|\n|  |  |\n\nafter");
	});

	test("emptying a cell without a pipe on one side shows its table as source instead of moving the row's values", () => {
		const source = "| a | b |\n|---|---|\nc | d\n\nafter";
		const view = viewOf(source, 0);
		at(view, source.indexOf("b"), source.indexOf("c") + 1);
		expect(composerKeyBindings.Backspace?.(view)).toBe(true);
		const cleared = "| a |  |\n|---|---|\n | d\n\nafter";
		expect(text(view)).toBe(cleared);
		expect(showsTableSource(view.state, view.state.selection.head)).toBe(true);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(source);
		at(view, source.indexOf("a"), source.indexOf("b") + 1);
		expect(composerKeyBindings.Backspace?.(view)).toBe(true);
		expect(showsTableSource(view.state, view.state.selection.head)).toBe(false);
	});

	test("dragging a selection across live cells clears only their content and drops its exact source; below a final table it lands at the gap", () => {
		const view = viewOf(GRID, 0);
		at(view, GRID.indexOf("bc"), GRID.indexOf("3"));
		const slice = "bc | def |\n|---|---|\n| 12";
		expect(moveDraggedText(view, toDocPos(view.state.doc, GRID.length))).toBe(true);
		expect(text(view)).toBe(`| a |  |\n|---|---|\n| 3 | 456 |\n\nafter${slice}`);
		expect(selected(view)).toBe(slice);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(GRID);

		const final = "intro\n| k | v |\n|---|---|\n| x | y |";
		const moved = viewOf(final, 0);
		at(moved, 1, 3);
		expect(moveDraggedText(moved, moved.state.doc.content.size)).toBe(true);
		expect(text(moved)).toBe("iro\n| k | v |\n|---|---|\n| x | y |\n\nnt");
		expect(selected(moved)).toBe("nt");
	});

	test("off or in a table shown as source a drag lands at the exact text offset it was dropped on", () => {
		const lead = "abc\n| k | v |\n|---|---|\n| x | y |";
		const off = viewOf(lead, 0);
		off.dispatch(setLiveMarkdown(off.state.tr, false));
		at(off, 1, lead.indexOf("v |"));
		expect(moveDraggedText(off, toDocPos(off.state.doc, lead.indexOf("x") + 1))).toBe(true);
		expect(text(off)).toBe("av |\n|---|---|\n| xbc\n| k |  | y |");
		expect(selected(off)).toBe("bc\n| k | ");
		undo(off.state, off.dispatch);
		expect(text(off)).toBe(lead);

		const tail = "| q |\n|---|\n| aa |\n\naaab";
		const repeated = viewOf(tail, 0);
		repeated.dispatch(setLiveMarkdown(repeated.state.tr, false));
		at(repeated, tail.indexOf("aa |"), tail.indexOf("aaab") + 1);
		const drop = toDocPos(repeated.state.doc, tail.indexOf("aaab") + 2);
		expect(moveDraggedText(repeated, drop)).toBe(true);
		expect(text(repeated)).toBe("| q |\n|---|\n| aaa |\n\naab");

		const shown = viewOf(lead, 0);
		shown.dispatch(setLiveMarkdown(shown.state.tr, false));
		at(shown, 1, lead.indexOf(" | v") + 2);
		shown.dispatch(setLiveMarkdown(shown.state.tr, true));
		expect(showsTableSource(shown.state, shown.state.selection.to)).toBe(true);
		expect(moveDraggedText(shown, toDocPos(shown.state.doc, lead.indexOf("x") + 1))).toBe(true);
		expect(text(shown)).toBe("a v |\n|---|---|\n| xbc\n| k | | y |");
	});

	test("cut, copy and drag of a range covering a first or final table carry all of its source and chips; a drop inside that range does nothing", () => {
		const last = "Expected:\n| a | b |\n|---|---|\n| c | d |";
		const ending = viewOf(last, 0);
		at(ending, last.length, 0);
		expect(selected(ending)).toBe(last.slice(0, -2));
		expect(dragText(ending)).toBe(last);
		expect(clipboard(ending, "copy")).toBe(last);
		expect(clipboard(ending, "cut")).toBe(last);
		expect(text(ending)).toBe("");
		pasteComposerText(ending, last);
		expect(text(ending)).toBe(last);
		undo(ending.state, ending.dispatch);
		expect(text(ending)).toBe("");
		undo(ending.state, ending.dispatch);
		expect(text(ending)).toBe(last);

		const self = viewOf(last, 0);
		at(self, 0, last.length);
		expect(moveDraggedText(self, self.state.doc.content.size)).toBe(true);
		expect(text(self)).toBe(last);

		const before = `before\n${last.slice(last.indexOf("|"))}`;
		const trailing = viewOf(before, 0);
		at(trailing, 2, before.length);
		expect(moveDraggedText(trailing, toDocPos(trailing.state.doc, 0))).toBe(true);
		expect(text(trailing)).toBe(`${before.slice(2)}be`);
		expect(selected(trailing)).toBe(before.slice(2));
		undo(trailing.state, trailing.dispatch);
		expect(text(trailing)).toBe(before);

		const first = "| a | b |\n|---|---|\n| c | d |\n\nafter";
		const through = first.indexOf("after") + 1;
		const leading = viewOf(first, 0);
		at(leading, first.indexOf("a"), through);
		expect(clipboard(leading, "copy")).toBe(first.slice(0, through));
		expect(moveDraggedText(leading, toDocPos(leading.state.doc, first.length))).toBe(true);
		expect(text(leading)).toBe(`${first.slice(through)}${first.slice(0, through)}`);
		undo(leading.state, leading.dispatch);
		expect(text(leading)).toBe(first);
		at(leading, through, first.indexOf("a"));
		expect(clipboard(leading, "cut")).toBe(first.slice(0, through));
		expect(text(leading)).toBe(first.slice(through));

		const chipped: ComposerDraft = {
			text: "intro\n| @a.md | b |\n|---|---|\n| c | d |",
			chips: [{ kind: "file", from: 8, to: 13 }],
		};
		const moved = viewOf(chipped, 0);
		at(moved, 1, chipped.text.length);
		expect(moveDraggedText(moved, toDocPos(moved.state.doc, 0))).toBe(true);
		expect(readComposerDoc(moved.state.doc)).toEqual({
			text: `${chipped.text.slice(1)}i`,
			chips: [{ kind: "file", from: 7, to: 12 }],
		});

		const partial = viewOf(first, 0);
		at(partial, first.indexOf("b"), through);
		expect(clipboard(partial, "copy")).toBe(first.slice(first.indexOf("b"), through));
		expect(clipboard(partial, "cut")).toBe(first.slice(first.indexOf("b"), through));
		expect(text(partial)).toBe("| a |  |\n|---|---|\n|  |  |\n\nfter");
	});
});
