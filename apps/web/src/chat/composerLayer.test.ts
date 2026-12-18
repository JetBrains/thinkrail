import { expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { parseHTML } from "linkedom";
import { composerExtensions, composerPlugins } from "./composerDocument";
import {
	closesComposerLayer,
	inertOutside,
	layerTabTarget,
	strayLayerKey,
	untouchedSince,
} from "./composerLayer";
import { composerContent, toDocPos, toTextOffset } from "./composerSource";

const schema = getSchema(composerExtensions());

const press = (key: string, init: Partial<Parameters<typeof closesComposerLayer>[0]> = {}) => ({
	key,
	altKey: false,
	ctrlKey: false,
	metaKey: false,
	shiftKey: false,
	isComposing: false,
	keyCode: key === "Escape" ? 27 : 9,
	defaultPrevented: false,
	...init,
});

function stateOf(text: string, anchor: number, head = anchor): EditorState {
	const doc = composerContent(schema, { text, chips: [] });
	return EditorState.create({
		doc,
		plugins: composerPlugins(),
		selection: TextSelection.create(doc, toDocPos(doc, anchor), toDocPos(doc, head)),
	});
}

const ends = (state: EditorState, selection = state.selection) => ({
	anchor: toTextOffset(state.doc, selection.anchor),
	head: toTextOffset(state.doc, selection.head),
});

test("a bare Escape that no inner layer took closes the expanded editor", () => {
	expect(closesComposerLayer(press("Escape"), false)).toBe(true);
});

test("Escape stays with an inner layer, a modifier, an IME composition and a running dictation", () => {
	expect(closesComposerLayer(press("Escape", { defaultPrevented: true }), false)).toBe(false);
	for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const)
		expect(closesComposerLayer(press("Escape", { [modifier]: true }), false)).toBe(false);
	expect(closesComposerLayer(press("Escape", { isComposing: true }), false)).toBe(false);
	expect(closesComposerLayer(press("Escape", { keyCode: 229 }), false)).toBe(false);
	expect(closesComposerLayer(press("Escape"), true)).toBe(false);
	expect(closesComposerLayer(press("Enter"), false)).toBe(false);
});

test("Tab and Shift+Tab step through the layer's stops in document order and wrap at either end", () => {
	const stops = ["field", "bold", "insert", "send"];
	const at = (focused: string) => (stop: string) =>
		Math.sign(stops.indexOf(stop) - stops.indexOf(focused)) as -1 | 0 | 1;
	expect(layerTabTarget(stops, at("bold"), false)).toBe("insert");
	expect(layerTabTarget(stops, at("bold"), true)).toBe("field");
	expect(layerTabTarget(stops, at("send"), false)).toBe("field");
	expect(layerTabTarget(stops, at("field"), true)).toBe("send");
	expect(layerTabTarget(stops, () => -1, false)).toBe("field");
	expect(layerTabTarget(stops, () => 1, true)).toBe("send");
	expect(layerTabTarget(stops, (stop) => (stop === "send" ? 1 : -1), false)).toBe("send");
	expect(layerTabTarget(["field"], () => 0, false)).toBe("field");
	expect(layerTabTarget([], () => 0, true)).toBeNull();
});

const snapshotOf = (state: EditorState) => ({
	doc: state.doc,
	selection: state.selection,
	scroll: 0,
});
const select = (state: EditorState, anchor: number, head = anchor) =>
	state.apply(
		state.tr.setSelection(
			TextSelection.create(state.doc, toDocPos(state.doc, anchor), toDocPos(state.doc, head)),
		),
	);

test("a collapse finds the box untouched only while the draft and the selection, direction included, are as Expand left them", () => {
	const before = stateOf("Expand this draft\nsecond line", 11, 7);
	const saved = snapshotOf(before);
	expect(untouchedSince(before, saved)).toBe(true);
	const moved = select(before, 3);
	expect(untouchedSince(moved, saved)).toBe(false);
	expect(untouchedSince(select(moved, 21, 25), saved)).toBe(false);
	expect(untouchedSince(select(moved, 7, 11), saved)).toBe(false);
	const back = select(moved, 11, 7);
	expect(back.doc).toBe(before.doc);
	expect(untouchedSince(back, saved)).toBe(true);
});

test("over a rebuilt document with the same text and chips the selection compares by source offsets", () => {
	const text = "see @README.md\n| a | b |\n|---|---|\n| c | d |\nend words";
	const doc = composerContent(schema, { text, chips: [{ kind: "file", from: 4, to: 14 }] });
	const words = text.indexOf("words");
	const before = EditorState.create({
		doc,
		plugins: composerPlugins(),
		selection: TextSelection.create(doc, toDocPos(doc, words + 5), toDocPos(doc, words)),
	});
	const saved = snapshotOf(before);
	expect(toDocPos(doc, words)).not.toBe(words);
	const atEnd = select(before, text.length);
	const typed = atEnd.apply(atEnd.tr.insertText("x"));
	const end = toDocPos(typed.doc, text.length);
	const rebuilt = typed.apply(typed.tr.delete(end, end + 1));
	expect(rebuilt.doc).not.toBe(before.doc);
	expect(ends(rebuilt)).toEqual({ anchor: text.length, head: text.length });
	expect(untouchedSince(rebuilt, saved)).toBe(false);
	const reselected = select(rebuilt, words + 5, words);
	expect(untouchedSince(reselected, saved)).toBe(true);
	expect(untouchedSince(select(rebuilt, words, words + 5), saved)).toBe(false);
});

test("after a real edit the box is never untouched, even with the earlier selection", () => {
	const before = stateOf("Expand this draft", 11, 7);
	const saved = snapshotOf(before);
	const edited = before.apply(before.tr.insertText("that ", toDocPos(before.doc, 17)));
	expect(untouchedSince(select(edited, 11, 7), saved)).toBe(false);
});

test("a block selection is untouched exactly over the unchanged document", () => {
	const before = stateOf("first\n\nsecond", 0);
	const node = NodeSelection.create(before.doc, 0);
	const selected = before.apply(before.tr.setSelection(node));
	const saved = snapshotOf(selected);
	expect(untouchedSince(selected, saved)).toBe(true);
	const moved = selected.apply(selected.tr.setSelection(TextSelection.create(selected.doc, 1)));
	expect(untouchedSince(moved, saved)).toBe(false);
	expect(untouchedSince(moved.apply(moved.tr.setSelection(node)), saved)).toBe(true);
});

function windowPage() {
	const { document } = parseHTML(`<!doctype html><html><body>
		<div id="root"><div id="shell">
			<header id="topbar"><button id="settings"></button></header>
			<div id="controls" data-window-controls><button id="close"></button></div>
			<div id="workbench">
				<nav id="rail"><button id="projects"></button></nav>
				<div id="chat">
					<div id="transcript"></div>
					<div id="layer"><fieldset id="composer"><div id="field"></div></fieldset></div>
					<div id="spacer" inert></div>
				</div>
			</div>
			<div id="toasts"><ol data-toast-viewport></ol></div>
		</div></div>
		<div id="portal"><button id="menu"></button></div>
	</body></html>`);
	return (id: string) => {
		const element = document.getElementById(id);
		if (!element) throw new Error(`no #${id}`);
		return element;
	};
}

test("the expanded editor makes the rest of the app inert but not toasts, window controls or body portals, and gives back only what it marked", () => {
	const byId = windowPage();
	const inert = (ids: string[]) => ids.filter((id) => byId(id).hasAttribute("inert"));
	const all = ["root", "shell", "topbar", "controls", "workbench", "rail", "chat", "transcript"];
	const rest = ["layer", "composer", "spacer", "toasts", "portal"];
	const undo = inertOutside(byId("layer"));
	expect(inert([...all, ...rest])).toEqual(["topbar", "rail", "transcript", "spacer"]);
	undo();
	expect(inert([...all, ...rest])).toEqual(["spacer"]);
});

test("a key outside the expanded editor is its own when focus fell to the body or sits on what it leaves live in the app, not in a body portal", () => {
	const byId = windowPage();
	const composer = byId("composer");
	const body = composer.ownerDocument.body;
	expect(strayLayerKey(composer, body)).toBe(true);
	expect(strayLayerKey(composer, byId("close"))).toBe(true);
	expect(strayLayerKey(composer, byId("field"))).toBe(false);
	expect(strayLayerKey(composer, byId("menu"))).toBe(false);
});
