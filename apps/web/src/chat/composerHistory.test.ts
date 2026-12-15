import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { closeHistory, redo, undo, undoDepth } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import {
	composerContent,
	composerExtensions,
	composerPlugins,
	readComposerDoc,
} from "./composerDocument";
import {
	COMPOSER_SYNC,
	composerMeta,
	composerMetaHistory,
	composerMetaPlugin,
	withComposerMeta,
} from "./composerHistory";

type Meta = { label: string; text: string } | null;

const edits: string[] = [];
const edit = (meta: NonNullable<Meta>, _before: PMNode, after: PMNode): Meta => {
	const text = readComposerDoc(after).text;
	edits.push(text);
	return { label: meta.label, text };
};
const schema = getSchema([...composerExtensions(), composerMetaHistory<Meta>(edit)]);

function editor(text: string, meta: Meta) {
	const doc = composerContent(schema, { text, chips: [] });
	let state = EditorState.create({
		doc,
		plugins: [...composerPlugins(), composerMetaPlugin<Meta>(edit)],
		selection: TextSelection.atEnd(doc),
	});
	const dispatch = (tr: Transaction) => {
		state = state.apply(tr);
	};
	dispatch(
		withComposerMeta(state, state.tr, meta)
			.setMeta("addToHistory", false)
			.setMeta(COMPOSER_SYNC, true),
	);
	edits.length = 0;
	return {
		get state() {
			return state;
		},
		dispatch,
		type(chars: string) {
			for (const char of chars) dispatch(state.tr.insertText(char));
		},
		read: () => ({ text: readComposerDoc(state.doc).text, meta: composerMeta<Meta>(state) }),
	};
}

describe("composer metadata history", () => {
	test("slot edits do not invalidate the composing document view", () => {
		const view = editor("Rename ", { label: "slot", text: "Rename " });
		const initial = view.state.doc;
		view.dispatch(view.state.tr.insertText("あ").setMeta("composition", 1));
		expect(view.read().meta?.text).toBe("Rename あ");
		expect(view.state.doc.sameMarkup(initial)).toBe(true);
	});

	test("grouped input carries its metadata into one undo event that redo restores", () => {
		const view = editor("Rename ", { label: "slot", text: "Rename " });
		view.type("Widget");
		expect(view.read()).toEqual({
			text: "Rename Widget",
			meta: { label: "slot", text: "Rename Widget" },
		});
		expect(undoDepth(view.state)).toBe(1);

		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "Rename ", meta: { label: "slot", text: "Rename " } });
		redo(view.state, view.dispatch);
		expect(view.read()).toEqual({
			text: "Rename Widget",
			meta: { label: "slot", text: "Rename Widget" },
		});
		expect(edits).toEqual([
			"Rename W",
			"Rename Wi",
			"Rename Wid",
			"Rename Widg",
			"Rename Widge",
			"Rename Widget",
		]);
	});

	test("a synced replacement records its metadata without re-deriving it; undo and redo restore both", () => {
		const view = editor("Rename Widget", { label: "first", text: "Rename Widget" });
		const next = composerContent(schema, { text: "Rename Widget Widget", chips: [] });
		const tr = closeHistory(
			view.state.tr.replaceWith(0, view.state.doc.content.size, next.content),
		);
		view.dispatch(
			withComposerMeta(view.state, tr, { label: "second", text: "mirrored" }).setMeta(
				COMPOSER_SYNC,
				true,
			),
		);
		view.dispatch(closeHistory(view.state.tr));
		view.dispatch(
			withComposerMeta(view.state, view.state.tr, { label: "third", text: "mirrored" })
				.setMeta("addToHistory", false)
				.setMeta(COMPOSER_SYNC, true),
		);
		expect(edits).toEqual([]);

		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({
			text: "Rename Widget",
			meta: { label: "first", text: "Rename Widget" },
		});
		redo(view.state, view.dispatch);
		expect(view.read()).toEqual({
			text: "Rename Widget Widget",
			meta: { label: "third", text: "mirrored" },
		});
		expect(edits).toEqual([]);
	});

	for (const grouped of [true, false]) {
		test(`redo preserves Escape across ${grouped ? "grouped" : "separate"} edits`, () => {
			const view = editor("Rename ", { label: "slot", text: "Rename " });
			view.type("Widget");
			view.dispatch(withComposerMeta(view.state, view.state.tr, null).setMeta(COMPOSER_SYNC, true));
			if (!grouped) view.dispatch(closeHistory(view.state.tr));
			view.type("!");
			if (!grouped) {
				undo(view.state, view.dispatch);
				expect(view.read()).toEqual({ text: "Rename Widget", meta: null });
			}
			undo(view.state, view.dispatch);
			expect(view.read()).toEqual({ text: "Rename ", meta: { label: "slot", text: "Rename " } });
			redo(view.state, view.dispatch);
			if (!grouped) {
				expect(view.read()).toEqual({ text: "Rename Widget", meta: null });
				redo(view.state, view.dispatch);
			}
			expect(view.read()).toEqual({ text: "Rename Widget!", meta: null });
		});
	}

	test("input without metadata never derives any", () => {
		const view = editor("", null);
		view.type("hi");
		expect(view.read()).toEqual({ text: "hi", meta: null });
		expect(edits).toEqual([]);
	});
});
