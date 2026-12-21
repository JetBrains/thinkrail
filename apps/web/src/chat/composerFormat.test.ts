import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { redo, undo } from "@tiptap/pm/history";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { composerExtensions, composerPlugins } from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { type ComposerFormat, composerFormatState, formatComposer } from "./composerFormat";
import { composerContent, readComposerDoc, toDocPos, toTextOffset } from "./composerSource";
import { setLiveMarkdown } from "./composerStructure";

const schema = getSchema(composerExtensions());

type TestView = { state: EditorState; dispatch: (tr: Transaction) => void };

function viewOf(source: string | ComposerDraft, from: number, to = from): TestView {
	const draft = typeof source === "string" ? { text: source, chips: [] } : source;
	const doc = composerContent(schema, draft);
	const view: TestView = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(),
			selection: TextSelection.create(doc, toDocPos(doc, from), toDocPos(doc, to)),
		}),
		dispatch: (tr) => {
			view.state = view.state.apply(tr);
		},
	};
	return view;
}

function selectWord(text: string, word: string, chips: ComposerDraft["chips"] = []) {
	const at = text.indexOf(word);
	return viewOf({ text, chips }, at, at + word.length);
}

const text = (view: TestView) => readComposerDoc(view.state.doc).text;
const selected = (view: TestView) => {
	const { from, to } = view.state.selection;
	return text(view).slice(toTextOffset(view.state.doc, from), toTextOffset(view.state.doc, to));
};
const caret = (view: TestView) => toTextOffset(view.state.doc, view.state.selection.head);

function format(view: TestView, kind: ComposerFormat): boolean {
	const tr = formatComposer(view.state, kind);
	if (tr) view.dispatch(tr);
	return tr !== null;
}

describe("formatting the selection", () => {
	test("wraps the selection in each construct's syntax and keeps its content selected", () => {
		for (const [kind, expected] of [
			["strong", "say **hello** world"],
			["em", "say *hello* world"],
			["strike", "say ~~hello~~ world"],
			["code", "say `hello` world"],
		] as const) {
			const view = selectWord("say hello world", "hello");
			expect(format(view, kind)).toBe(true);
			expect(text(view)).toBe(expected);
			expect(selected(view)).toBe("hello");
		}
	});

	test("a link puts the caret where the address goes, or around a selected address", () => {
		const view = selectWord("read the docs now", "the docs");
		expect(format(view, "link")).toBe(true);
		expect(text(view)).toBe("read [the docs]() now");
		expect(caret(view)).toBe("read [the docs](".length);
		const url = selectWord("see https://x.dev here", "https://x.dev");
		expect(format(url, "link")).toBe(true);
		expect(text(url)).toBe("see [](https://x.dev) here");
		expect(caret(url)).toBe("see [".length);
	});

	test("trims edge whitespace from the selection before wrapping", () => {
		const view = selectWord("say hello world", " hello ");
		format(view, "strong");
		expect(text(view)).toBe("say **hello** world");
	});

	test("removes the construct's own syntax when the selection is inside or over it", () => {
		const inside = selectWord("say **hello** world", "hello");
		expect(format(inside, "strong")).toBe(true);
		expect(text(inside)).toBe("say hello world");
		expect(selected(inside)).toBe("hello");
		const over = selectWord("say **hello** world", "**hello**");
		format(over, "strong");
		expect(text(over)).toBe("say hello world");
		const nested = selectWord("a **b *c* d** e", "c");
		format(nested, "em");
		expect(text(nested)).toBe("a **b c d** e");
		const link = selectWord("open [the docs](https://x.dev) now", "docs");
		format(link, "link");
		expect(text(link)).toBe("open the docs now");
		const caretIn = viewOf("say ~~hello~~ world", 8);
		format(caretIn, "strike");
		expect(text(caretIn)).toBe("say hello world");
	});

	test("inserts an empty pair at a caret outside the construct", () => {
		const view = viewOf("ab", 1);
		expect(format(view, "em")).toBe(true);
		expect(text(view)).toBe("a**b");
		expect(caret(view)).toBe(2);
	});

	test("an inline code span outlasts backticks inside it and pads one at an edge", () => {
		const inner = selectWord("x a`b y", "a`b");
		format(inner, "code");
		expect(text(inner)).toBe("x ``a`b`` y");
		const edge = selectWord("x `a y", "`a");
		format(edge, "code");
		expect(text(edge)).toBe("x `` `a `` y");
	});

	test("keeps chips inside the wrapped range", () => {
		const source = "see @README.md now";
		const view = viewOf({ text: source, chips: [{ kind: "file", from: 4, to: 14 }] }, 0, 18);
		format(view, "strong");
		expect(readComposerDoc(view.state.doc)).toEqual({
			text: "**see @README.md now**",
			chips: [{ kind: "file", from: 6, to: 16 }],
		});
	});

	test("refuses inside code, across a blank line and across cells", () => {
		const fence = "```\nconst a = 1;\n```";
		expect(formatComposer(selectWord(fence, "const").state, "strong")).toBeNull();
		expect(formatComposer(selectWord("one\n\ntwo", "one\n\ntwo").state, "em")).toBeNull();
		const table = "| a | b |\n|---|---|\n| c | d |";
		expect(formatComposer(viewOf(table, 2, 6).state, "strong")).toBeNull();
	});

	test("formats a whole simple draft selected with Select All like the same text selected by hand", () => {
		const source = "see @README.md now ";
		const chips = [{ kind: "file" as const, from: 4, to: 14 }];
		const view = viewOf({ text: source, chips }, 0);
		view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
		expect(composerFormatState(view.state)).toEqual({ pressed: [], disabled: [] });
		expect(format(view, "strong")).toBe(true);
		expect(readComposerDoc(view.state.doc)).toEqual({
			text: "**see @README.md now** ",
			chips: [{ kind: "file", from: 6, to: 16 }],
		});
		expect(selected(view)).toBe("see @README.md now");
		undo(view.state, view.dispatch);
		expect(readComposerDoc(view.state.doc)).toEqual({ text: source, chips });
		redo(view.state, view.dispatch);
		expect(text(view)).toBe("**see @README.md now** ");
		const plain = viewOf("hello", 0);
		const selectAll = () =>
			plain.dispatch(plain.state.tr.setSelection(new AllSelection(plain.state.doc)));
		selectAll();
		expect(format(plain, "strong")).toBe(true);
		expect(text(plain)).toBe("**hello**");
		selectAll();
		expect(composerFormatState(plain.state).pressed).toEqual(["strong"]);
		expect(format(plain, "strong")).toBe(true);
		expect(text(plain)).toBe("hello");
	});

	test("Select All refuses inline formats across a table or a fence, and on a blank draft acts as a caret", () => {
		for (const source of ["intro\n| a | b |\n|---|---|\n| c | d |", "intro\n```\ncode\n```"]) {
			const view = viewOf(source, 0);
			view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
			expect(composerFormatState(view.state).disabled).toEqual([
				"strong",
				"em",
				"strike",
				"link",
				"code",
			]);
			expect(formatComposer(view.state, "strong")).toBeNull();
		}
		const blank = viewOf("", 0);
		blank.dispatch(blank.state.tr.setSelection(new AllSelection(blank.state.doc)));
		expect(composerFormatState(blank.state).disabled).toEqual(["codeBlock"]);
		expect(format(blank, "strong")).toBe(true);
		expect(text(blank)).toBe("****");
		expect(caret(blank)).toBe(2);
	});

	test("refuses a selection partly over inline code but wraps one enclosing it whole", () => {
		const source = "foo `xx` zz";
		const partial = viewOf(source, 5, 11);
		expect(formatComposer(partial.state, "strong")).toBeNull();
		expect(composerFormatState(partial.state).disabled).toEqual([
			"strong",
			"em",
			"strike",
			"link",
			"code",
		]);
		const before = viewOf(source, 0, 6);
		expect(formatComposer(before.state, "em")).toBeNull();
		const whole = viewOf(source, 4, 11);
		expect(format(whole, "strong")).toBe(true);
		expect(text(whole)).toBe("foo **`xx` zz**");
		const exact = selectWord(source, "`xx`");
		expect(format(exact, "em")).toBe(true);
		expect(text(exact)).toBe("foo *`xx`* zz");
	});

	test("wraps a code block without choosing a language and is one undo step", () => {
		const source = "run:\nconst a = 1;\nok";
		const view = selectWord(source, "const a = 1;");
		expect(format(view, "codeBlock")).toBe(true);
		expect(text(view)).toBe("run:\n```\nconst a = 1;\n```\nok");
		undo(view.state, view.dispatch);
		expect(text(view)).toBe(source);
		const bold = selectWord("say hello", "hello");
		format(bold, "strong");
		undo(bold.state, bold.dispatch);
		expect(text(bold)).toBe("say hello");
	});
});

describe("the docked toolbar's state", () => {
	const INLINE: ComposerFormat[] = ["strong", "em", "strike", "link", "code"];

	test("presses what the selection or caret is inside and disables what would refuse", () => {
		const view = selectWord("say **hello** world", "hello");
		expect(composerFormatState(view.state)).toEqual({ pressed: ["strong"], disabled: [] });
		const blank = selectWord("one\n\ntwo", "one\n\ntwo");
		expect(composerFormatState(blank.state)).toEqual({
			pressed: [],
			disabled: INLINE,
		});
		expect(composerFormatState(viewOf("say **hello** world", 8).state)).toEqual({
			pressed: ["strong"],
			disabled: ["codeBlock"],
		});
		expect(composerFormatState(viewOf("say **hello** world", 4).state)).toEqual({
			pressed: [],
			disabled: ["codeBlock"],
		});
	});

	test("a caret acts where formatting would act and refuses inside code and formulas", () => {
		expect(composerFormatState(viewOf("say hello", 2).state)).toEqual({
			pressed: [],
			disabled: ["codeBlock"],
		});
		expect(composerFormatState(viewOf("run `npm test` now", 8).state)).toEqual({
			pressed: ["code"],
			disabled: ["strong", "em", "strike", "link", "codeBlock"],
		});
		expect(composerFormatState(viewOf("so $$x^2$$ ok", 6).state).disabled).toEqual([
			...INLINE,
			"codeBlock",
		]);
		const fence = viewOf("```\nconst a\n```", 6);
		expect(composerFormatState(fence.state).disabled).toEqual([...INLINE, "codeBlock"]);
		expect(formatComposer(fence.state, "strong")).toBeNull();
	});

	test("Select All offers Code block exactly where the wrap acts, lists, tables and fences included", () => {
		const selectAll = (source: string) => {
			const view = viewOf(source, 0);
			view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
			return view;
		};
		for (const [source, inline, wrapped] of [
			["Plan\n- a\n- b", INLINE, "```\nPlan\n- a\n- b\n```"],
			["Plan\na\nb", [], "```\nPlan\na\nb\n```"],
			["- [ ] a\n  - b", INLINE, "```\n- [ ] a\n  - b\n```"],
			[
				"intro\n| a | b |\n|---|---|\n| c | d |",
				INLINE,
				"```\nintro\n| a | b |\n|---|---|\n| c | d |\n```",
			],
			["intro\n```\ncode\n```", INLINE, "````\nintro\n```\ncode\n```\n````"],
		] as const) {
			const view = selectAll(source);
			expect(composerFormatState(view.state).disabled).toEqual(inline);
			expect(format(view, "codeBlock")).toBe(true);
			expect(text(view)).toBe(wrapped);
			expect(selected(view)).toBe(source);
			undo(view.state, view.dispatch);
			expect(text(view)).toBe(source);
		}
		for (const source of ["", "intro\n```\nopen\n"]) {
			const view = selectAll(source);
			expect(composerFormatState(view.state).disabled).toContain("codeBlock");
			expect(formatComposer(view.state, "codeBlock")).toBeNull();
		}
		const source = selectAll("Plan\n- a\n- b");
		source.dispatch(setLiveMarkdown(source.state.tr, false));
		expect(composerFormatState(source.state).disabled).toEqual(INLINE);
		const list = viewOf("Plan\n- a\n- b", 0, "Plan\n- a\n- b".length);
		expect(composerFormatState(list.state).disabled).toEqual(INLINE);
		const cell = viewOf("intro\n| a | b |\n|---|---|\n| c | d |", 0, 13);
		expect(composerFormatState(cell.state).disabled).toContain("codeBlock");
	});

	test("a cell formats inline but never wraps a code block", () => {
		const table = "| a | b |\n|---|---|\n| cell | d |";
		expect(composerFormatState(selectWord(table, "cell").state)).toEqual({
			pressed: [],
			disabled: ["codeBlock"],
		});
		const view = selectWord(table, "cell");
		expect(format(view, "strong")).toBe(true);
		expect(text(view)).toBe("| a | b |\n|---|---|\n| **cell** | d |");
	});

	test("acts in both Live Markdown modes, Select All included", () => {
		const off = selectWord("say **hello** world", "hello");
		off.dispatch(setLiveMarkdown(off.state.tr, false));
		expect(composerFormatState(off.state)).toEqual({ pressed: ["strong"], disabled: [] });
		const all = selectWord("say hello", "hello");
		all.dispatch(all.state.tr.setSelection(new AllSelection(all.state.doc)));
		expect(composerFormatState(all.state)).toEqual({ pressed: [], disabled: [] });
		all.dispatch(setLiveMarkdown(all.state.tr, false));
		expect(composerFormatState(all.state)).toEqual({ pressed: [], disabled: [] });
		const blank = viewOf("", 0);
		blank.dispatch(blank.state.tr.setSelection(new AllSelection(blank.state.doc)));
		expect(composerFormatState(blank.state)).toEqual({ pressed: [], disabled: ["codeBlock"] });
	});
});
