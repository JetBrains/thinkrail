import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { redo, undo } from "@tiptap/pm/history";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { claimsEnter, type LiveKey, runLiveKey } from "./composerContext";
import { composerExtensions, composerPlugins } from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { parseGfm } from "./composerGfm";
import { indentList, inLiveList, toggleComposerTask } from "./composerList";
import { composerContent, readComposerDoc, toDocPos, toTextOffset } from "./composerSource";
import { setLiveMarkdown } from "./composerStructure";

const schema = getSchema(composerExtensions());

type TestView = { state: EditorState; dispatch: (tr: Transaction) => void };

function viewOf(
	text: string,
	caret = text.length,
	head = caret,
	chips: ComposerDraft["chips"] = [],
): TestView {
	const doc = composerContent(schema, { text, chips });
	const view: TestView = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(),
			selection: TextSelection.create(doc, toDocPos(doc, caret), toDocPos(doc, head)),
		}),
		dispatch: (tr) => {
			view.state = view.state.apply(tr);
		},
	};
	return view;
}

const text = (view: TestView) => readComposerDoc(view.state.doc).text;
const caret = (view: TestView) => toTextOffset(view.state.doc, view.state.selection.head);
const key = (view: TestView, name: LiveKey) => runLiveKey(view, name);
const off = (view: TestView) => view.dispatch(setLiveMarkdown(view.state.tr, false));

function gfmItemOnLastLine(source: string): boolean {
	const line = source.split("\n").length;
	const items: number[] = [];
	const walk = (node: {
		type: string;
		position?: { start: { line: number } } | undefined;
		children?: unknown;
	}) => {
		if (node.type === "listItem" && node.position) items.push(node.position.start.line);
		if (Array.isArray(node.children)) for (const child of node.children) walk(child);
	};
	walk(parseGfm(source));
	return items.includes(line);
}

describe("live list keys", () => {
	test("Enter continues a bullet, ordered or task item with its indentation and quote prefix", () => {
		for (const [source, expected] of [
			["- one", "- one\n- "],
			["* one", "* one\n* "],
			["  + nested", "  + nested\n  + "],
			["9. nine", "9. nine\n10. "],
			["3) three", "3) three\n4) "],
			["- [x] done", "- [x] done\n- [ ] "],
			["> - quoted", "> - quoted\n> - "],
		] as const) {
			const view = viewOf(source);
			expect(inLiveList(view.state)).toBe(true);
			expect(claimsEnter(view.state)).toBe(true);
			expect(key(view, "Enter")).toBe(true);
			expect(text(view)).toBe(expected);
			expect(caret(view)).toBe(expected.length);
		}
	});

	test("Enter in the middle of an item moves the rest into the next one, and replaces a selection", () => {
		const view = viewOf("intro\n- alpha beta\nafter", 13);
		expect(key(view, "Enter")).toBe(true);
		expect(text(view)).toBe("intro\n- alpha\n-  beta\nafter");
		expect(caret(view)).toBe(16);
		const selected = viewOf("1. keep this out", 8, 13);
		expect(key(selected, "Enter")).toBe(true);
		expect(text(selected)).toBe("1. keep \n2. out");
	});

	test("Enter on an empty item clears its marker and the next Enter is the shell's", () => {
		for (const [source, expected] of [
			["- one\n- ", "- one\n"],
			["- one\n  - [ ] ", "- one\n"],
			["1. one\n2. ", "1. one\n"],
		] as const) {
			const view = viewOf(source);
			expect(key(view, "Enter")).toBe(true);
			expect(text(view)).toBe(expected);
			expect(caret(view)).toBe(expected.length);
			expect(inLiveList(view.state)).toBe(false);
			expect(key(view, "Enter")).toBe(false);
		}
	});

	test("Enter before an item's content adds the line break before the item", () => {
		const view = viewOf("- item", 0);
		expect(key(view, "Enter")).toBe(true);
		expect(text(view)).toBe("\n- item");
		expect(caret(view)).toBe(1);
	});

	test("Tab nests touched items under the item above and Shift+Tab returns them, claiming the key", () => {
		const view = viewOf("- a\n- b\n- c", 6);
		expect(key(view, "Tab")).toBe(true);
		expect(text(view)).toBe("- a\n  - b\n- c");
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(text(view)).toBe("- a\n- b\n- c");
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(text(view)).toBe("- a\n- b\n- c");
		const ordered = viewOf("1. a\n2. b\n3. c", 7, 12);
		expect(key(ordered, "Tab")).toBe(true);
		expect(text(ordered)).toBe("1. a\n   2. b\n   3. c");
		expect(key(ordered, "Shift-Tab")).toBe(true);
		expect(text(ordered)).toBe("1. a\n2. b\n3. c");
	});

	for (const count of [3, 200]) {
		test(`indenting ${count} selected items keeps their chips, the selection's direction and offsets, and undoes as one step`, () => {
			const source = Array.from({ length: count }, (_, i) =>
				i === 1 ? "- see @a.md" : i === count - 1 ? `- [ ] last @b.md` : `- item ${i}`,
			).join("\n");
			const chips = (shift: (offset: number) => number) =>
				[source.indexOf("@a.md"), source.indexOf("@b.md")].map((from) => ({
					kind: "file" as const,
					from: shift(from),
					to: shift(from) + 5,
				}));
			const draft = { text: source, chips: chips((at) => at) };
			const view = viewOf(source, source.length, 2, draft.chips);
			const offsets = () => ({
				anchor: toTextOffset(view.state.doc, view.state.selection.anchor),
				head: toTextOffset(view.state.doc, view.state.selection.head),
			});
			const nested = source.replace(/^/gm, "  ");
			const grown = (at: number) => at + 2 * source.slice(0, at).split("\n").length;
			expect(indentList(view.state, 1)?.steps.length).toBe(count > 64 ? 1 : count);
			expect(key(view, "Tab")).toBe(true);
			expect(readComposerDoc(view.state.doc)).toEqual({ text: nested, chips: chips(grown) });
			expect(offsets()).toEqual({ anchor: source.length + 2 * count, head: 4 });
			undo(view.state, view.dispatch);
			expect(readComposerDoc(view.state.doc)).toEqual(draft);
			expect(offsets()).toEqual({ anchor: source.length, head: 2 });
			redo(view.state, view.dispatch);
			expect(readComposerDoc(view.state.doc)).toEqual({ text: nested, chips: chips(grown) });
			expect(key(view, "Shift-Tab")).toBe(true);
			expect(readComposerDoc(view.state.doc)).toEqual(draft);
			expect(offsets()).toEqual({ anchor: source.length, head: 2 });
			undo(view.state, view.dispatch);
			expect(readComposerDoc(view.state.doc).text).toBe(nested);
		});
	}

	test("each list key is one undo step and Escape releases Tab", () => {
		const view = viewOf("- one");
		key(view, "Enter");
		view.dispatch(view.state.tr.insertText("two"));
		expect(text(view)).toBe("- one\n- two");
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("- one\n- ");
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("- one");
		redo(view.state, view.dispatch);
		expect(text(view)).toBe("- one\n- ");
		expect(key(view, "Escape")).toBe(true);
		expect(key(view, "Tab")).toBe(false);
	});

	test("plain text, a thematic break, code, a table cell and off mode keep their own keys", () => {
		expect(inLiveList(viewOf("just text").state)).toBe(false);
		expect(inLiveList(viewOf("- - -").state)).toBe(false);
		expect(inLiveList(viewOf("***").state)).toBe(false);
		const fence = "```md\n- not a list\n```";
		const code = viewOf(fence, 10);
		expect(inLiveList(code.state)).toBe(false);
		key(code, "Enter");
		expect(text(code)).toBe("```md\n- no\nt a list\n```");
		const table = viewOf("| - a | b |\n|---|---|", 4);
		expect(inLiveList(table.state)).toBe(false);
		const view = viewOf("- one");
		off(view);
		expect(inLiveList(view.state)).toBe(false);
		expect(claimsEnter(view.state)).toBe(false);
		expect(key(view, "Enter")).toBe(false);
	});

	test("a line starting inside a formula is never an item, nor the item it continues, yet continues the real item open above it: Enter there starts that item's next one with its marker and number", () => {
		const define = "1. Define\n   $$\n   f(x) = x^2\n   $$";
		for (const [source, expected, at = source.length] of [
			[define, `${define}\n2. `],
			[define, "1. Define\n   $$\n   f(x) = x^2\n2. \n   $$", define.indexOf("x^2") + 3],
			[`${define}\n   more`, `${define}\n   more\n2. `],
			["- energy: $$E =\n  mc^2$$", "- energy: $$E =\n  mc^2$$\n- "],
			["- [x] done $$a\nb$$", "- [x] done $$a\nb$$\n- [ ] "],
			["> - q $$a\n> b$$", "> - q $$a\n> b$$\n> - "],
			["- a $$\n- b\n$$", "- a $$\n- b\n- \n$$", 10],
		] as const) {
			const view = viewOf(source, at);
			expect(inLiveList(view.state)).toBe(true);
			expect(claimsEnter(view.state)).toBe(true);
			expect(key(view, "Enter")).toBe(true);
			expect(text(view)).toBe(expected);
			expect(caret(view)).toBe(at + expected.length - source.length);
		}
		const continuing = viewOf("- a $$\n- b\n$$", 10);
		expect(key(continuing, "Tab")).toBe(true);
		expect(text(continuing)).toBe("- a $$\n- b\n$$");
		const touched = "- a\n- b $$\n- c\n$$\n- d";
		const range = viewOf(touched, 4, touched.length);
		expect(key(range, "Tab")).toBe(true);
		expect(text(range)).toBe("- a\n  - b $$\n- c\n$$\n  - d");
	});

	test("with no item open above a formula, its lines and the lines after it are text: a plus, minus or numbered line inside never makes an item there or below it, so Enter stays the shell's", () => {
		const formula = "$$\nL = a\n  + b\n  - c\n$$";
		for (const [source, at = source.length] of [
			[formula, formula.indexOf(" b") + 2],
			[formula, formula.indexOf(" c") + 2],
			[`intro\n${formula}\n\nend`, formula.indexOf(" b") + 8],
			["Para $$a\n- b$$"],
			["Para $$a\n- b$$\nc"],
			["Para $$a\n- b$$\n2. c"],
			["Para $$a\n1. b$$\nlazy"],
			["# Head $$a\n- b$$\nc"],
		] as const) {
			const view = viewOf(source, at);
			expect(inLiveList(view.state)).toBe(false);
			expect(claimsEnter(view.state)).toBe(false);
			expect(key(view, "Enter")).toBe(false);
			expect(key(view, "Tab")).toBe(false);
			expect(text(view)).toBe(source);
		}
		const after = viewOf(`${formula}\n- real`);
		expect(key(after, "Enter")).toBe(true);
		expect(text(after)).toBe(`${formula}\n- real\n- `);
	});

	test("a dollar pair, \\( or \\[ inside inline code is code, not a formula, so the items around it keep their list keys, marker and number", () => {
		const pid = "Use `$$` for the PID:\n1. run `echo $$`\n2. then `kill $$`";
		for (const [source, next, at = source.length] of [
			["- run `echo $$`\n- then `kill $$`", "- "],
			[pid, "3. "],
			[pid, "2. ", pid.indexOf("\n2.")],
			["- set `$$HOME`\n- and `$$PATH`", "- "],
			['- query `$$("a")`\n- then `$$("b")`', "- "],
			["- write `\\(`\n- then `\\)`", "- "],
			["- a ``x ` $$`` y\n- b $$", "- "],
		] as const) {
			const view = viewOf(source, at);
			expect(claimsEnter(view.state)).toBe(true);
			expect(key(view, "Enter")).toBe(true);
			expect(text(view)).toBe(`${source.slice(0, at)}\n${next}${source.slice(at)}`);
			expect(caret(view)).toBe(at + next.length + 1);
		}
		for (const source of [
			"Para `x` $$a\n- b$$\nc",
			"Para \\`$$a\n- b$$ `\nc",
			"Para `x $$a\n- b$$ `\nc",
		]) {
			const view = viewOf(source);
			expect(claimsEnter(view.state)).toBe(false);
			expect(key(view, "Enter")).toBe(false);
			expect(text(view)).toBe(source);
		}
	});

	test("lines GFM reads as text keep the shell's Enter: an empty marker or a number other than 1 right after a paragraph line, four columns of indentation with no item above", () => {
		for (const source of [
			"Title\n-",
			"Title\n- ",
			"Title\n* ",
			"Title\n2. [ ] ",
			"Title\n-[ ] ",
			"> Title\n> -",
			"para\n2. b",
			"para\n2. b\nlazy",
			"    - code",
			"text\n\n    1. code",
		]) {
			expect(gfmItemOnLastLine(source)).toBe(false);
			const view = viewOf(source);
			expect(inLiveList(view.state)).toBe(false);
			expect(key(view, "Enter")).toBe(false);
			expect(text(view)).toBe(source);
		}
		for (const [source, expected] of [
			["para\n1. b", "para\n1. b\n2. "],
			["para\n- b", "para\n- b\n- "],
			["- a\nlazy\n- ", "- a\nlazy\n"],
			["- a\n\n    - b", "- a\n\n    - b\n    - "],
			["1. a\n2. b", "1. a\n2. b\n3. "],
			["\n-", "\n"],
		] as const) {
			expect(gfmItemOnLastLine(source)).toBe(true);
			const view = viewOf(source);
			expect(key(view, "Enter")).toBe(true);
			expect(text(view)).toBe(expected);
		}
	});

	test("an empty task item right after a paragraph line is an item, as GFM reads it, so Enter ends the checklist instead of sending", () => {
		for (const [source, expected] of [
			["Title\n* [ ] ", "Title\n"],
			["Title\n- [ ] ", "Title\n"],
			["Title\n+ [x] ", "Title\n"],
			["Title\n- [ ]", "Title\n"],
			["Title\n1. [ ] ", "Title\n"],
			["> Title\n> - [ ] ", "> Title\n> "],
		] as const) {
			expect(gfmItemOnLastLine(source)).toBe(true);
			const view = viewOf(source);
			expect(inLiveList(view.state)).toBe(true);
			expect(claimsEnter(view.state)).toBe(true);
			expect(key(view, "Enter")).toBe(true);
			expect(text(view)).toBe(expected);
			expect(caret(view)).toBe(expected.length);
			expect(inLiveList(view.state)).toBe(false);
			expect(claimsEnter(view.state)).toBe(false);
		}
	});
});

describe("task boxes", () => {
	test("a toggle flips the box's one character, keeps the selection and is one undo step", () => {
		const source = "- [ ] one\n- [X] two\nend";
		const view = viewOf(source, source.length);
		const box = (offset: number) => toDocPos(view.state.doc, offset);
		const tr = toggleComposerTask(view.state, box(2));
		if (!tr) throw new Error("no toggle");
		view.dispatch(tr);
		expect(text(view)).toBe("- [x] one\n- [X] two\nend");
		expect(caret(view)).toBe(source.length);
		const second = toggleComposerTask(view.state, box(12));
		if (!second) throw new Error("no toggle");
		view.dispatch(second);
		expect(text(view)).toBe("- [x] one\n- [ ] two\nend");
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("- [x] one\n- [X] two\nend");
		expect(toggleComposerTask(view.state, box(0))).toBeNull();
		expect(toggleComposerTask(view.state, box(20))).toBeNull();
	});
});
