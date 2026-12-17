import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { redo, undo, undoDepth } from "@tiptap/pm/history";
import type { Plugin } from "@tiptap/pm/state";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";
import {
	composerCodeAction,
	composerCodeInfos,
	composerCodeText,
	guessCodeLanguage,
	indentCode,
	inLiveCode,
	wrapComposerCode,
} from "./composerCode";
import { type LiveKey, runLiveKey } from "./composerContext";
import { composerExtensions, composerKeyBindings, composerPlugins } from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { codeLanguageLabel } from "./composerFence";
import {
	CODE_BLOCK_LIMIT,
	COMPOSER_CODE,
	COMPOSER_LINE,
	composerContent,
	liveCodeBlocks,
	readComposerDoc,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import {
	composerPresentationPlugin,
	revealRange,
	setComposerFocus,
	setLiveMarkdown,
} from "./composerStructure";

const schema = getSchema(composerExtensions());
const FILE = "@README.md";

type TestView = { state: EditorState; dispatch: (tr: Transaction) => void };

function viewOf(source: string | ComposerDraft, caret?: number): TestView {
	const draft = typeof source === "string" ? { text: source, chips: [] } : source;
	const doc = composerContent(schema, draft);
	const view: TestView = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(),
			selection: TextSelection.create(doc, toDocPos(doc, caret ?? draft.text.length)),
		}),
		dispatch: (tr) => {
			view.state = view.state.apply(tr);
		},
	};
	view.dispatch(setComposerFocus(view.state.tr, true));
	return view;
}

const text = (view: TestView) => readComposerDoc(view.state.doc).text;
const caret = (view: TestView) => toTextOffset(view.state.doc, view.state.selection.head);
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
const key = (view: TestView, name: LiveKey) => runLiveKey(view, name);
const apply = (view: TestView, tr: Transaction | null) => {
	if (!tr) throw new Error("no transaction");
	view.dispatch(tr);
};
const off = (view: TestView) => view.dispatch(setLiveMarkdown(view.state.tr, false));
const infos = (view: TestView) =>
	composerCodeInfos(view.state).map(({ pos: _pos, ...info }) => info);
const blockPos = (view: TestView, index: number) => {
	const info = composerCodeInfos(view.state)[index];
	if (!info) throw new Error(`no live code block ${index}`);
	return info.pos;
};
const PRESENTATION = composerPresentationPlugin().spec.key;
const presentationOf = (view: TestView): Plugin | undefined =>
	view.state.plugins.find((plugin) => plugin.spec.key === PRESENTATION);
const act = (view: TestView, index: number, action: Parameters<typeof composerCodeAction>[2]) =>
	apply(view, composerCodeAction(view.state, blockPos(view, index), action));

describe("live code keys", () => {
	test("Enter keeps the line's indentation and adds one unit after an opening bracket; Shift+Enter stays literal", () => {
		const source = "```ts\nfunction f() {\n  return 1;\n}\n```";
		const view = viewOf(source, source.indexOf("1;") + 2);
		expect(key(view, "Enter")).toBe(true);
		expect(text(view)).toBe("```ts\nfunction f() {\n  return 1;\n  \n}\n```");
		expect(caret(view)).toBe(source.indexOf("1;") + 5);
		select(view, source.indexOf("{") + 1);
		expect(key(view, "Enter")).toBe(true);
		expect(text(view)).toBe("```ts\nfunction f() {\n  \n  return 1;\n  \n}\n```");
		expect(undoDepth(view.state)).toBe(2);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("```ts\nfunction f() {\n  return 1;\n  \n}\n```");
		const run = composerKeyBindings["Shift-Enter"];
		if (!run) throw new Error("no Shift-Enter");
		select(view, source.indexOf("  return"));
		run(view);
		expect(text(view)).toBe("```ts\nfunction f() {\n\n  return 1;\n  \n}\n```");
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.child(0).type.name).toBe(COMPOSER_CODE);
	});

	test("Enter closes only a newly typed, empty opener; an unclosed opener with a body keeps it as code", () => {
		const view = viewOf("Intro\n```ts");
		expect(key(view, "Enter")).toBe(true);
		expect(text(view)).toBe("Intro\n```ts\n\n```");
		expect(caret(view)).toBe("Intro\n```ts\n".length);
		expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_CODE);
		const restored = viewOf("~~~~py\nkept\n  more", 6);
		expect(key(restored, "Enter")).toBe(true);
		expect(text(restored)).toBe("~~~~py\n\nkept\n  more");
		expect(caret(restored)).toBe(7);
		expect(restored.state.doc.childCount).toBe(1);
		expect(restored.state.doc.child(0).type.name).toBe(COMPOSER_CODE);
		undo(restored.state, restored.dispatch);
		expect(text(restored)).toBe("~~~~py\nkept\n  more");
		const source = `\`\`\`ts\n${FILE}`;
		const pasted = viewOf(
			{ text: source, chips: [{ kind: "file", from: 6, to: source.length }] },
			5,
		);
		expect(key(pasted, "Enter")).toBe(true);
		expect(readComposerDoc(pasted.state.doc)).toEqual({
			text: `\`\`\`ts\n\n${FILE}`,
			chips: [{ kind: "file", from: 7, to: source.length + 1 }],
		});
		expect(pasted.state.doc.childCount).toBe(1);
	});

	test("a closed fence, a fence line inside a block and the closing line only add a line", () => {
		const closed = viewOf("```ts\nx\n```", 5);
		key(closed, "Enter");
		expect(text(closed)).toBe("```ts\n\nx\n```");
		const nested = viewOf("```\n```ts");
		key(nested, "Enter");
		expect(text(nested)).toBe("```\n```ts\n");
		const closing = viewOf("```ts\nx\n```");
		key(closing, "Enter");
		expect(text(closing)).toBe("```ts\nx\n```\n");
		expect(closing.state.selection.$head.parent.type.name).toBe(COMPOSER_LINE);
	});

	test("Tab and Shift+Tab indent and outdent the touched code lines with the block's unit", () => {
		const source = "```py\ndef f():\nreturn 1\n```";
		const view = viewOf(source, source.indexOf("return"));
		expect(key(view, "Tab")).toBe(true);
		expect(text(view)).toBe("```py\ndef f():\n    return 1\n```");
		select(view, source.indexOf("def"), text(view).indexOf("1") + 1);
		expect(key(view, "Tab")).toBe(true);
		expect(text(view)).toBe("```py\n    def f():\n        return 1\n```");
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(text(view)).toBe("```py\ndef f():\nreturn 1\n```");
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(text(view)).toBe("```py\ndef f():\nreturn 1\n```");
		const go = viewOf("```go\nfunc f() {\nx\n}\n```", "```go\nfunc f() {\n".length);
		key(go, "Tab");
		expect(text(go)).toBe("```go\nfunc f() {\n\tx\n}\n```");
		const two = viewOf("```ts\nconst a = 1;\n```", 6);
		key(two, "Tab");
		expect(text(two)).toBe("```ts\n  const a = 1;\n```");
		const spaced = viewOf("```\nif x:\n   y\nz\n```", "```\nif x:\n   y\n".length);
		key(spaced, "Tab");
		expect(text(spaced)).toBe("```\nif x:\n   y\n   z\n```");
	});

	for (const count of [3, 200]) {
		test(`indenting ${count} selected lines keeps their chips, the selection's direction and offsets, and undoes as one step`, () => {
			const body = Array.from({ length: count }, (_, i) =>
				i === 1 ? "@a.md(1);" : i === count - 1 ? `log(${i}, @b.md);` : `a(${i});`,
			).join("\n");
			const source = `\`\`\`js\n${body}\n\`\`\`\nafter`;
			const chips = (shift: (offset: number) => number) =>
				[source.indexOf("@a.md"), source.indexOf("@b.md")].map((from) => ({
					kind: "file" as const,
					from: shift(from),
					to: shift(from) + 5,
				}));
			const draft = { text: source, chips: chips((at) => at) };
			const start = 6;
			const end = start + body.length;
			const view = viewOf(draft, start);
			const offsets = () => ({
				anchor: toTextOffset(view.state.doc, view.state.selection.anchor),
				head: toTextOffset(view.state.doc, view.state.selection.head),
			});
			select(view, end, start);
			const indented = `\`\`\`js\n${body.replace(/^/gm, "  ")}\n\`\`\`\nafter`;
			const lineOf = (at: number) => source.slice(0, at).split("\n").length - 2;
			const grown = (at: number) => at + 2 * (lineOf(at) + 1);
			expect(indentCode(view.state, 1)?.steps.length).toBe(count > 64 ? 1 : count);
			expect(key(view, "Tab")).toBe(true);
			expect(readComposerDoc(view.state.doc)).toEqual({ text: indented, chips: chips(grown) });
			expect(offsets()).toEqual({ anchor: end + 2 * count, head: start + 2 });
			undo(view.state, view.dispatch);
			expect(readComposerDoc(view.state.doc)).toEqual(draft);
			expect(offsets()).toEqual({ anchor: end, head: start });
			redo(view.state, view.dispatch);
			expect(readComposerDoc(view.state.doc)).toEqual({ text: indented, chips: chips(grown) });
			select(view, start + 2, end + 2 * count);
			expect(key(view, "Shift-Tab")).toBe(true);
			expect(readComposerDoc(view.state.doc)).toEqual(draft);
			expect(offsets()).toEqual({ anchor: start, head: end });
			undo(view.state, view.dispatch);
			expect(readComposerDoc(view.state.doc).text).toBe(indented);
		});
	}

	test("a fence line, a released Tab, off mode and plain text leave the keys to the shell", () => {
		const view = viewOf("```ts\nx\n```", 3);
		expect(key(view, "Tab")).toBe(false);
		select(view, 7);
		expect(key(view, "Escape")).toBe(true);
		expect(key(view, "Tab")).toBe(false);
		expect(key(view, "Escape")).toBe(false);
		expect(text(view)).toBe("```ts\nx\n```");
		const switched = viewOf("```ts\nx\n```", 7);
		off(switched);
		for (const name of ["Enter", "Tab", "Shift-Tab", "Escape"] as const)
			expect(key(switched, name)).toBe(false);
		const plain = viewOf("before\n```ts\nx\n```", 3);
		expect(key(plain, "Enter")).toBe(false);
		expect(key(plain, "Tab")).toBe(false);
	});
});

describe("code block controls", () => {
	test("every live block reports its language, label, suggestion, fold and whether the reveal range touches it", () => {
		const source =
			"```ts\nconst a = 1;\n```\n```\ninterface A { b: string }\n```\n```foo\nx\n```\n```text\ny\n```";
		const view = viewOf(source, 8);
		expect(infos(view)).toEqual([
			{
				language: "typescript",
				label: "TypeScript",
				suggestion: null,
				collapsed: false,
				active: true,
			},
			{ language: null, label: "", suggestion: "typescript", collapsed: false, active: false },
			{ language: null, label: "foo", suggestion: null, collapsed: false, active: false },
			{ language: "text", label: "text", suggestion: null, collapsed: false, active: false },
		]);
		for (const { pos } of composerCodeInfos(view.state))
			expect(view.state.doc.nodeAt(pos)?.type.name).toBe(COMPOSER_CODE);
		expect(composerCodeInfos(viewOf("```\nconst a = 1;\n```").state)[0]?.suggestion).toBeNull();
		expect(infos(viewOf("a\n```ts\nx\n```", 1)).map(({ active }) => active)).toEqual([false]);
		off(view);
		expect(composerCodeInfos(view.state)).toEqual([]);
	});

	test("picking a language rewrites only the fence's tag in one undo step and keeps the caret", () => {
		const view = viewOf("```js title=a\nconst x = 1;\n```", 20);
		act(view, 0, { kind: "language", language: "python" });
		expect(text(view)).toBe("```python title=a\nconst x = 1;\n```");
		expect(caret(view)).toBe(24);
		act(view, 0, { kind: "language", language: "text" });
		expect(text(view)).toBe("```text title=a\nconst x = 1;\n```");
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("```python title=a\nconst x = 1;\n```");
		const bare = viewOf("~~~\nx\n~~~", 4);
		act(bare, 0, { kind: "language", language: "typescript" });
		expect(text(bare)).toBe("~~~typescript\nx\n~~~");
		expect(composerCodeAction(viewOf("plain", 2).state, 0, { kind: "collapse" })).toBeNull();
	});

	test("an info word holding a chip or too long to be a tag is no language: a pick inserts a tag before it", () => {
		const paste = "x".repeat(1001);
		const source = `\`\`\`${paste}\nabc\n\`\`\``;
		const draft: ComposerDraft = {
			text: source,
			chips: [{ kind: "paste", from: 3, to: 3 + paste.length }],
		};
		const view = viewOf(draft, source.indexOf("abc") + 1);
		expect(infos(view)).toEqual([
			{ language: null, label: "", suggestion: null, collapsed: false, active: true },
		]);
		act(view, 0, { kind: "language", language: "json" });
		expect(readComposerDoc(view.state.doc)).toEqual({
			text: `\`\`\`json ${paste}\nabc\n\`\`\``,
			chips: [{ kind: "paste", from: 8, to: 8 + paste.length }],
		});
		expect(infos(view)[0]).toMatchObject({ language: "json", label: "JSON" });
		expect(composerCodeText(view.state, blockPos(view, 0))).toBe("abc");
		undo(view.state, view.dispatch);
		expect(readComposerDoc(view.state.doc)).toEqual(draft);
		const mixed = `\`\`\`ts${FILE} x\nabc\n\`\`\``;
		const file = viewOf(
			{ text: mixed, chips: [{ kind: "file", from: 5, to: 5 + FILE.length }] },
			1,
		);
		expect(infos(file)[0]).toMatchObject({ language: null, label: "" });
		act(file, 0, { kind: "language", language: "python" });
		expect(readComposerDoc(file.state.doc)).toEqual({
			text: `\`\`\`python ts${FILE} x\nabc\n\`\`\``,
			chips: [{ kind: "file", from: 12, to: 12 + FILE.length }],
		});
		const tag = "a".repeat(65);
		const long = viewOf(`\`\`\` ${tag} b\nx\n\`\`\``, 1);
		expect(infos(long)[0]).toMatchObject({ language: null, label: "" });
		act(long, 0, { kind: "language", language: "typescript" });
		expect(text(long)).toBe(`\`\`\`typescript ${tag} b\nx\n\`\`\``);
	});

	test("header actions apply to their own block wherever the caret is", () => {
		const source = "```ts\nconst a = 1;\n```\nmid\n```js title=a\nlet b;\nlet c;\n```";
		const at = source.indexOf("mid") + 1;
		const view = viewOf(source, at);
		act(view, 1, { kind: "language", language: "python" });
		const python = source.replace("```js", "```python");
		expect(text(view)).toBe(python);
		expect(caret(view)).toBe(at);
		expect(composerCodeText(view.state, blockPos(view, 1))).toBe("let b;\nlet c;");
		expect(composerCodeText(view.state, blockPos(view, 0))).toBe("const a = 1;");
		act(view, 1, { kind: "collapse" });
		expect(caret(view)).toBe(at);
		expect(infos(view).map(({ collapsed }) => collapsed)).toEqual([false, true]);
		act(view, 1, { kind: "expand" });
		expect(infos(view).map(({ collapsed }) => collapsed)).toEqual([false, false]);
		expect(text(view)).toBe(python);
		const line = toDocPos(view.state.doc, source.indexOf("mid")) - 1;
		expect(composerCodeAction(view.state, line, { kind: "collapse" })).toBeNull();
		expect(composerCodeText(view.state, line)).toBeNull();
	});

	test("the copy text is the literal body with chips expanded and no fences", () => {
		const source = `\`\`\`ts\na\n\n\t${FILE}\n\`\`\``;
		const at = source.indexOf(FILE);
		const view = viewOf(
			{ text: source, chips: [{ kind: "file", from: at, to: at + FILE.length }] },
			7,
		);
		expect(composerCodeText(view.state, 0)).toBe(`a\n\n\t${FILE}`);
		expect(composerCodeText(viewOf("```\nx", 4).state, 0)).toBe("x");
		expect(composerCodeText(viewOf("```\n```", 2).state, 0)).toBe("");
		expect(composerCodeText(viewOf("plain", 2).state, 0)).toBeNull();
	});

	test("collapse is presentation only: text and history stay, and the caret entering the body reopens it", () => {
		const source = "```ts\nconst a = 1;\nconst b = 2;\n```\nafter";
		const view = viewOf(source, source.indexOf("b ="));
		const depth = undoDepth(view.state);
		act(view, 0, { kind: "collapse" });
		expect(text(view)).toBe(source);
		expect(undoDepth(view.state)).toBe(depth);
		expect(caret(view)).toBe(5);
		expect(infos(view)[0]?.collapsed).toBe(true);
		select(view, source.indexOf("after"));
		select(view, 2);
		expect(infos(view)[0]?.collapsed).toBe(true);
		act(view, 0, { kind: "expand" });
		expect(infos(view)[0]?.collapsed).toBe(false);
		act(view, 0, { kind: "collapse" });
		select(view, source.indexOf("a ="));
		expect(infos(view)[0]?.collapsed).toBe(false);
		redo(view.state, view.dispatch);
		expect(text(view)).toBe(source);
	});

	test("only the first 32 code blocks are presented live, but Enter, Tab, Shift+Tab and Escape keep their code meaning in every block", () => {
		const returns = "```ts\nreturn 1;\n```\n";
		for (const count of [CODE_BLOCK_LIMIT, CODE_BLOCK_LIMIT + 1]) {
			const source = returns.repeat(count);
			const at = source.lastIndexOf(";") + 1;
			const view = viewOf(source, at);
			expect(view.state.selection.$head.parent.type.name).toBe(COMPOSER_CODE);
			expect(inLiveCode(view.state)).toBe(true);
			expect(key(view, "Enter")).toBe(true);
			expect(text(view)).toBe(`${source.slice(0, at)}\n${source.slice(at)}`);
			off(view);
			expect(inLiveCode(view.state)).toBe(false);
			expect(key(view, "Enter")).toBe(false);
		}
		const block = "```ts\nconst a = 1;\n```\n";
		const source = `${block.repeat(CODE_BLOCK_LIMIT + 1)}end`;
		const last = source.lastIndexOf("const a");
		const view = viewOf(source, last);
		expect(liveCodeBlocks(view.state.doc)).toHaveLength(CODE_BLOCK_LIMIT);
		expect(composerCodeInfos(view.state)).toHaveLength(CODE_BLOCK_LIMIT);
		expect(key(view, "Tab")).toBe(true);
		expect(text(view)).toBe(`${source.slice(0, last)}  ${source.slice(last)}`);
		expect(key(view, "Shift-Tab")).toBe(true);
		expect(text(view)).toBe(source);
		expect(key(view, "Escape")).toBe(true);
		expect(key(view, "Tab")).toBe(false);
		const presentation = presentationOf(view);
		const decorations = presentation?.props.decorations;
		if (!presentation || !decorations) throw new Error("no presentation decorations");
		const decorated = () => {
			const set = decorations.call(presentation, view.state);
			return set instanceof DecorationSet ? set.find() : [];
		};
		const lastLive = liveCodeBlocks(view.state.doc).at(-1);
		if (!lastLive) throw new Error("no live block");
		const liveEnd = lastLive.pos + lastLive.node.nodeSize;
		expect(decorated().filter((decoration) => decoration.from >= liveEnd)).toEqual([]);
		expect(decorated().length).toBeLessThanOrEqual(CODE_BLOCK_LIMIT * 3);
		view.dispatch(view.state.tr.delete(0, view.state.doc.child(0).nodeSize));
		expect(text(view)).toBe(source.slice(block.length));
		const { doc } = view.state;
		const lastCode =
			doc.content.size - (doc.lastChild?.nodeSize ?? 0) - doc.child(CODE_BLOCK_LIMIT - 1).nodeSize;
		expect(liveCodeBlocks(doc).at(-1)?.pos).toBe(lastCode);
		expect(decorated().some((decoration) => decoration.from === lastCode)).toBe(true);
	});

	test("a primary-button press holds the reveal range until release anywhere, not when it moves focus into the editor, and teardown drops the listeners", () => {
		const source = "before\n```ts\nconst c = 3;\n```\nafter";
		const view = viewOf(source, source.indexOf("c = 3"));
		const presentation = presentationOf(view);
		const press = presentation?.props.handleDOMEvents?.mousedown;
		if (!presentation?.spec.view || !press) throw new Error("no presentation pointer handling");
		type Options = boolean | EventListenerOptions | undefined;
		const capture = (options: Options) =>
			typeof options === "boolean" ? options : !!options?.capture;
		const listeners: { type: string; listener: EventListener; capture: boolean }[] = [];
		const win = {
			addEventListener(type: string, listener: EventListener, options?: Options) {
				listeners.push({ type, listener, capture: capture(options) });
			},
			removeEventListener(type: string, listener: EventListener, options?: Options) {
				const at = listeners.findIndex(
					(entry) =>
						entry.type === type &&
						entry.listener === listener &&
						entry.capture === capture(options),
				);
				if (at >= 0) listeners.splice(at, 1);
			},
		};
		const fire = (type: string, target: "element" | "window") => {
			const reaches = (entry: (typeof listeners)[number]) =>
				target === "window" || entry.capture || type !== "blur";
			for (const entry of [...listeners])
				if (entry.type === type && reaches(entry)) entry.listener(new Event(type));
		};
		const editor = {
			get state() {
				return view.state;
			},
			dispatch: (tr: Transaction) => view.dispatch(tr),
			isDestroyed: false,
			dom: { ownerDocument: { defaultView: win } },
		};
		const gestures = () => listeners.filter((entry) => !entry.type.startsWith("pointer"));
		const pluginView = presentation.spec.view(editor as never);
		const down = (button: number) => press.call(presentation, editor as never, { button } as never);
		const range = () => revealRange(view.state);
		const selected = () => ({ from: view.state.selection.from, to: view.state.selection.to });
		const held = range();
		if (!held) throw new Error("a focused editor reveals its selection");
		down(0);
		select(view, source.indexOf("after") + 2);
		fire("blur", "element");
		expect(range()).toEqual(held);
		expect(infos(view)[0]?.active).toBe(true);
		view.dispatch(view.state.tr.insertText("X", toDocPos(view.state.doc, 0)));
		expect(range()).toEqual({ from: held.from + 1, to: held.to + 1 });
		fire("mouseup", "element");
		expect(range()).toEqual(selected());
		expect(infos(view)[0]?.active).toBe(false);
		expect(gestures()).toHaveLength(0);
		down(2);
		expect(gestures()).toHaveLength(0);
		down(0);
		expect(gestures().length).toBeGreaterThan(0);
		fire("dragend", "element");
		expect(gestures()).toHaveLength(0);
		select(view, source.indexOf("c = 3") + 1);
		down(0);
		select(view, 2);
		fire("blur", "element");
		expect(infos(view)[0]?.active).toBe(true);
		fire("blur", "window");
		expect(range()).toEqual(selected());
		expect(infos(view)[0]?.active).toBe(false);
		expect(gestures()).toHaveLength(0);
		down(0);
		pluginView.destroy?.();
		expect(gestures()).toHaveLength(0);
	});
});

describe("wrapping as code", () => {
	test("wraps a range in its own fence lines and selects the wrapped text", () => {
		const view = viewOf("see:\nconst a = 1;\nok");
		apply(view, wrapComposerCode(view.state, 5, 17, "typescript"));
		expect(text(view)).toBe("see:\n```typescript\nconst a = 1;\n```\nok");
		const { from, to } = view.state.selection;
		expect([toTextOffset(view.state.doc, from), toTextOffset(view.state.doc, to)]).toEqual([
			19, 31,
		]);
		expect(view.state.doc.child(1).type.name).toBe(COMPOSER_CODE);
		undo(view.state, view.dispatch);
		expect(text(view)).toBe("see:\nconst a = 1;\nok");
		const inline = viewOf("a b c");
		apply(inline, wrapComposerCode(inline.state, 2, 3));
		expect(text(inline)).toBe("a \n```\nb\n```\n c");
		const lines = viewOf("x\n");
		apply(lines, wrapComposerCode(lines.state, 0, 2));
		expect(text(lines)).toBe("```\nx\n```\n");
	});

	test("picks a backtick fence longer than any its content starts a line with", () => {
		const view = viewOf("x\n```\ny\n  ````");
		apply(view, wrapComposerCode(view.state, 0, text(view).length));
		expect(text(view)).toBe("`````\nx\n```\ny\n  ````\n`````");
		expect(view.state.doc.childCount).toBe(1);
	});

	test("keeps chips, counts a folded paste's own fences and never nests in a code block", () => {
		const folded = "```\nfolded\n````";
		const source = `run ${FILE} with\n${folded}`;
		const file = source.indexOf(FILE);
		const paste = source.indexOf(folded);
		const draft: ComposerDraft = {
			text: source,
			chips: [
				{ kind: "file", from: file, to: file + FILE.length },
				{ kind: "paste", from: paste, to: paste + folded.length },
			],
		};
		expect(wrapComposerCode(viewOf(draft).state, file + 2, source.length)).toBeNull();
		const view = viewOf(draft);
		apply(view, wrapComposerCode(view.state, 0, source.length));
		expect(readComposerDoc(view.state.doc)).toEqual({
			text: `\`\`\`\`\`\n${source}\n\`\`\`\`\``,
			chips: [
				{ kind: "file", from: file + 6, to: file + 6 + FILE.length },
				{ kind: "paste", from: paste + 6, to: paste + 6 + folded.length },
			],
		});
		expect(wrapComposerCode(view.state, 8, 10)).toBeNull();
		expect(wrapComposerCode(viewOf("```\nx\n```").state, 4, 5)).toBeNull();
		expect(wrapComposerCode(viewOf("a\n```\nx").state, 0, 4)).toBeNull();
	});

	test("a range that only touches a closed fence's edge is outside it; any range in an unclosed one is inside", () => {
		const after = viewOf("```\nx\n```\nafter");
		apply(after, wrapComposerCode(after.state, 9, 15));
		expect(text(after)).toBe("```\nx\n```\n```\n\nafter\n```");
		expect(after.state.doc.childCount).toBe(2);
		const draft: ComposerDraft = {
			text: "log\n```\nx\n```",
			chips: [{ kind: "paste", from: 0, to: 4 }],
		};
		const before = viewOf(draft);
		apply(before, wrapComposerCode(before.state, 0, 4));
		expect(text(before)).toBe("```\nlog\n\n```\n```\nx\n```");
		expect(before.state.doc.childCount).toBe(2);
		expect(wrapComposerCode(viewOf("```\nx").state, 5, 5)).toBeNull();
		expect(wrapComposerCode(viewOf("```\nx\n```").state, 9, 9)).not.toBeNull();
	});

	test("a selection ending in a folded paste's own line feed keeps the whole chip inside the fence", () => {
		const log = "x\n".repeat(11);
		const draft: ComposerDraft = { text: log, chips: [{ kind: "paste", from: 0, to: log.length }] };
		const view = viewOf(draft);
		apply(view, wrapComposerCode(view.state, 0, log.length));
		expect(readComposerDoc(view.state.doc)).toEqual({
			text: `\`\`\`\n${log}\n\`\`\``,
			chips: [{ kind: "paste", from: 4, to: 4 + log.length }],
		});
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.child(0).type.name).toBe(COMPOSER_CODE);
		const plain = viewOf(`${log}after`);
		apply(plain, wrapComposerCode(plain.state, 0, log.length));
		expect(text(plain)).toBe(`\`\`\`\n${log.slice(0, -1)}\n\`\`\`\nafter`);
	});
});

describe("guessCodeLanguage", () => {
	test("answers only when exactly one language is certain", () => {
		expect(guessCodeLanguage('{"a": [1, true]}')).toBe("json");
		expect(guessCodeLanguage("interface A {\n  b: string;\n}")).toBe("typescript");
		expect(guessCodeLanguage("def main():\n    return 1")).toBe("python");
		expect(guessCodeLanguage("#!/usr/bin/env bash\necho hi")).toBe("shellscript");
		expect(guessCodeLanguage("@@ -1,2 +1,2 @@\n-a\n+b")).toBe("diff");
		expect(guessCodeLanguage("<!doctype html>\n<html></html>")).toBe("html");
		expect(guessCodeLanguage("package main\n\nfunc main() {}")).toBe("go");
		expect(guessCodeLanguage("fn main() {\n    let mut a = 1;\n}")).toBe("rust");
		expect(guessCodeLanguage("SELECT id FROM users WHERE a = 1;")).toBe("sql");
		for (const ambiguous of ["const a = 1;", "if (status === 429) {\n  retry();\n}", "", "{"])
			expect(guessCodeLanguage(ambiguous)).toBeNull();
		expect(guessCodeLanguage("def f():\n  x: string = 1\ninterface A {}")).toBeNull();
		expect(guessCodeLanguage("properties:\n  name:\n    type: string")).toBeNull();
		expect(guessCodeLanguage("enabled: boolean\nretries: number")).toBeNull();
		for (const typed of [
			"function f(a: string) {}",
			"let a: number = 1;",
			"const f = (): void => {};",
		])
			expect(guessCodeLanguage(typed)).toBe("typescript");
	});

	test("reads line syntax within one line, never joining words across line breaks", () => {
		for (const text of [
			"package\nlodash\nreact",
			"import\nexport",
			"class\nName:",
			"type\nName = value",
			"Invalid value for retries:\nnumber, got NaN",
			"fn\nmain(",
			`x${"\n".repeat(3_998)}y`,
			`${" \n".repeat(1_000)}interface`,
		])
			expect(guessCodeLanguage(text)).toBeNull();
		const blank = "\n \n\t\n".repeat(200);
		for (const [text, language] of [
			[`${blank}interface A {\n  b: string;\n}`, "typescript"],
			[`${blank}def main():\n    return 1`, "python"],
			[`${blank}package main\n${blank}func main() {}`, "go"],
			[`${blank}  fn main() {}`, "rust"],
			["SELECT id\nFROM users", "sql"],
		] as const)
			expect(guessCodeLanguage(text)).toBe(language);
	});

	test("labels a catalog language by its display name and anything else by its tag", () => {
		expect(codeLanguageLabel("ts")).toBe("TypeScript");
		expect(codeLanguageLabel("Shell")).toBe("Shell");
		expect(codeLanguageLabel("elixir")).toBe("elixir");
		expect(codeLanguageLabel("")).toBe("");
	});
});
