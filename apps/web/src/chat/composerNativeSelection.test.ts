import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { EditorState, type Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { composerExtensions, composerPlugins } from "./composerDocument";
import { composerMarkdownPlugin } from "./composerMarkdown";
import type { ComposerMathDeps } from "./composerMath";
import {
	composerNativeSelectionPlugin,
	nativeRange,
	setPropsWithNativeSelection,
	withNativeSelection,
} from "./composerNativeSelection";
import { composerContent, readComposerDoc, toDocPos } from "./composerSource";
import { setComposerFocus } from "./composerStructure";

const schema = getSchema(composerExtensions());
const OWNER = composerNativeSelectionPlugin().spec.key;
const MARKDOWN = composerMarkdownPlugin().spec.key;

function lateMath() {
	const listeners = new Set<() => void>();
	let ready = false;
	const deps: ComposerMathDeps = {
		renderer: () =>
			ready
				? {
						valid: () => true,
						render: (tex, _display, into) => {
							into.textContent = tex;
						},
					}
				: null,
		load: () => {},
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	return {
		deps,
		finish() {
			ready = true;
			for (const listener of listeners) listener();
		},
	};
}

function nativeEditor(text: string, math = lateMath()) {
	const doc = composerContent(schema, { text, chips: [] });
	const plugins = composerPlugins(undefined, math.deps);
	const timers: (() => void)[] = [];
	const node = {};
	let selected = node;
	let native = { anchor: 0, head: 0 };
	const view = {
		state: EditorState.create({ doc, plugins, selection: TextSelection.atEnd(doc) }),
		composing: false,
		isDestroyed: false,
		focused: true,
		dom: {
			contains: (other: unknown) => other === node,
			ownerDocument: {
				defaultView: {
					setTimeout: (run: () => void) => timers.push(run),
					clearTimeout: () => {},
				},
				getSelection: () => ({
					anchorNode: selected,
					anchorOffset: native.anchor,
					focusNode: selected,
					focusOffset: native.head,
				}),
			},
		},
		hasFocus: () => view.focused,
		posAtDOM: (_node: unknown, offset: number) => offset,
		setProps: () => render(),
		dispatch(tr: Transaction) {
			const previous = view.state;
			view.state = view.state.apply(tr);
			render();
			for (const each of views) each?.update?.(view as never, previous);
		},
	};
	const render = () => {
		if (view.focused)
			native = { anchor: view.state.selection.anchor, head: view.state.selection.head };
	};
	const owned = (plugin: Plugin) => plugin.spec.key === OWNER || plugin.spec.key === MARKDOWN;
	render();
	const views = plugins.filter(owned).map((plugin) => plugin.spec.view?.(view as never));
	const owner = plugins.find((plugin) => plugin.spec.key === OWNER);
	return {
		view,
		math,
		moveNatively(by: number) {
			native = { anchor: native.anchor + by, head: native.head + by };
		},
		release() {
			for (const run of timers.splice(0)) run();
		},
		blur() {
			view.focused = false;
			owner?.props.handleDOMEvents?.blur?.call(owner, view as never, new Event("blur") as never);
		},
		focusFromOutside() {
			selected = {};
			view.focused = true;
			view.dispatch(setComposerFocus(view.state.tr, true));
			selected = node;
			native = { anchor: 1, head: 1 };
		},
		type(chars: string) {
			view.dispatch(view.state.tr.insertText(chars));
		},
		text: () => readComposerDoc(view.state.doc).text,
		pending: () => timers.length,
	};
}

const LONG = `**bold** ${"long line ".repeat(120)}note`;

describe("composer native selection", () => {
	test("a publication takes a native selection moved in the focused editor since its last render, with its direction, and nothing else", () => {
		const text = "```ts\nconst a = 1;\n```\nnote";
		const state = EditorState.create({ doc: composerContent(schema, { text, chips: [] }) });
		const end = toDocPos(state.doc, text.length);
		const nodes = { anchorNode: {}, focusNode: {} };
		let reads = 0;
		const native = (anchor: number, head = anchor, focused = true, inside = true) => {
			const getSelection = () => {
				reads++;
				return { ...nodes, anchorOffset: anchor, focusOffset: head };
			};
			const view = {
				dom: { ownerDocument: { getSelection }, contains: () => inside },
				hasFocus: () => focused,
				posAtDOM: (_node: unknown, offset: number) => offset,
			};
			return view as unknown as Parameters<typeof nativeRange>[0];
		};
		const rendered = nativeRange(native(end));
		const caret = () => state.tr.setSelection(TextSelection.create(state.doc, end));
		const publish = (view: Parameters<typeof nativeRange>[0], tr = caret(), synced = rendered) => {
			const { selection } = withNativeSelection(view, tr, synced);
			return [selection.anchor, selection.head, selection instanceof GapCursor];
		};
		expect(publish(native(end - 1))).toEqual([end - 1, end - 1, false]);
		expect(publish(native(end, end - 2))).toEqual([end, end - 2, false]);
		const before = reads;
		expect(publish(native(end - 1, end - 1, false))).toEqual([end, end, false]);
		expect(withNativeSelection(native(end - 1), caret(), undefined).selection.head).toBe(end);
		expect(reads).toBe(before);
		expect(nativeRange(native(end, end, false))).toBeUndefined();
		const stale = nativeRange(native(end - 3));
		expect(publish(native(end - 3), caret(), stale)).toEqual([end, end, false]);
		expect(publish(native(end - 1, end - 1, true, false))).toEqual([end, end, false]);
		expect(publish(native(state.doc.content.size))).toEqual([end, end, false]);
		expect(publish(native(-1))).toEqual([end, end, false]);
		const after = state.doc.content.size;
		const gap = state.tr.setSelection(new GapCursor(state.doc.resolve(after)));
		expect(publish(native(end - 1), gap)).toEqual([after, after, true]);
	});

	test("a deferred Markdown parse released between a native caret move and its read keeps the moved caret", () => {
		const editor = nativeEditor(LONG);
		expect(editor.pending()).toBe(1);
		editor.moveNatively(-1);
		editor.release();
		editor.type("v");
		expect(editor.text()).toBe(LONG.replace(/note$/, "notve"));
	});

	test("a formula redraw once math loads keeps a native caret move it has not read", () => {
		const text = "Solve \\(x^2\\) note";
		const editor = nativeEditor(text);
		editor.moveNatively(-1);
		editor.math.finish();
		editor.type("v");
		expect(editor.text()).toBe(text.replace(/note$/, "notve"));
	});

	test("a props redraw keeps a native caret move it has not read, and leaves an IME composition's caret alone", () => {
		const text = "plain note";
		const editor = nativeEditor(text);
		editor.moveNatively(-1);
		setPropsWithNativeSelection(editor.view as never, {});
		editor.type("v");
		expect(editor.text()).toBe("plain notve");
		const composing = nativeEditor(text);
		composing.view.composing = true;
		composing.moveNatively(-1);
		setPropsWithNativeSelection(composing.view as never, {});
		composing.view.composing = false;
		composing.type("v");
		expect(composing.text()).toBe(`${text}v`);
	});

	test("a focus that arrives with the page's selection outside keeps the editor's caret, not the browser's placement at the start", () => {
		const text = "plain note";
		const editor = nativeEditor(text);
		editor.blur();
		editor.focusFromOutside();
		setPropsWithNativeSelection(editor.view as never, {});
		editor.type("!");
		expect(editor.text()).toBe(`${text}!`);
	});

	test("after a blur the redraw keeps the editor's own caret, not one the page moved meanwhile", () => {
		const editor = nativeEditor(LONG);
		editor.blur();
		editor.moveNatively(-1);
		editor.view.focused = true;
		editor.release();
		editor.type("v");
		expect(editor.text()).toBe(`${LONG}v`);
	});
});
