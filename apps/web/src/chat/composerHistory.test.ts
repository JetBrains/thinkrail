import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { closeHistory, redo, undo, undoDepth } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { composerCodeAction, composerCodeInfos } from "./composerCode";
import { composerExtensions, composerPlugins } from "./composerDocument";
import {
	COMPOSER_SYNC,
	composerMeta,
	composerMetaHistory,
	composerMetaPlugin,
	withComposerMeta,
} from "./composerHistory";
import { toggleComposerTask } from "./composerList";
import {
	composerContent,
	readComposerDoc,
	replaceComposerDraft,
	toDocPos,
	toTextOffset,
} from "./composerSource";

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
		sync(next: string, meta: Meta) {
			const tr = closeHistory(replaceComposerDraft(state.tr, { text: next, chips: [] }));
			dispatch(withComposerMeta(state, tr, meta).setMeta(COMPOSER_SYNC, true));
			dispatch(closeHistory(state.tr));
			dispatch(state.tr.setSelection(TextSelection.atEnd(state.doc)));
		},
		navigate(meta: Meta) {
			dispatch(
				withComposerMeta(state, state.tr, meta)
					.setMeta("addToHistory", false)
					.setMeta(COMPOSER_SYNC, true),
			);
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

	test("a slot dismissed after undo stays dismissed through redo and undo", () => {
		const view = editor("Rename ", { label: "slot", text: "Rename " });
		view.type("Widget");
		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "Rename ", meta: { label: "slot", text: "Rename " } });
		view.dispatch(withComposerMeta(view.state, view.state.tr, null).setMeta(COMPOSER_SYNC, true));
		redo(view.state, view.dispatch);
		expect(view.read()).toEqual({
			text: "Rename Widget",
			meta: { label: "slot", text: "Rename Widget" },
		});
		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "Rename ", meta: null });
	});

	test("re-picking a template after a dismissal and an undo restores the new slot session", () => {
		const view = editor("/rena", null);
		view.sync("Rename ", { label: "first", text: "Rename " });
		view.navigate(null);
		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "/rena", meta: null });
		view.sync("Rename ", { label: "second", text: "Rename " });
		view.type("Widget");
		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "Rename ", meta: { label: "second", text: "Rename " } });
		redo(view.state, view.dispatch);
		expect(view.read()).toEqual({
			text: "Rename Widget",
			meta: { label: "second", text: "Rename Widget" },
		});
	});

	test("re-picking the same template over a dismissed draft keeps the new slot session through undo", () => {
		const view = editor("/rena", null);
		view.sync("Rename ", { label: "first", text: "Rename " });
		view.navigate(null);
		view.dispatch(view.state.tr.insertText("/rena", 1, view.state.doc.content.size - 1));
		view.sync("Rename ", { label: "second", text: "Rename " });
		view.type("Widget");
		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "Rename ", meta: { label: "second", text: "Rename " } });
		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "/rena", meta: null });
		undo(view.state, view.dispatch);
		expect(view.read()).toEqual({ text: "Rename ", meta: null });
	});

	test("input without metadata never derives any", () => {
		const view = editor("", null);
		view.type("hi");
		expect(view.read()).toEqual({ text: "hi", meta: null });
		expect(edits).toEqual([]);
	});

	test("an edit away from the selection hands the metadata its own changed range: a code language and a task box", () => {
		const source = "Check ⟨name⟩ here\n```js\nlog(1)\n```\n- [ ] keep\nPlease review ⟨name⟩.";
		const changes: unknown[] = [];
		const ranged = (meta: NonNullable<Meta>, _before: PMNode, after: PMNode, changed: unknown) => {
			const { from, to } = changed as { from: number; to: number };
			changes.push({ from: toTextOffset(after, from), to: toTextOffset(after, to) });
			return meta;
		};
		const doc = composerContent(schema, { text: source, chips: [] });
		let state = EditorState.create({
			doc,
			plugins: [...composerPlugins(), composerMetaPlugin<Meta>(ranged)],
			selection: TextSelection.create(doc, toDocPos(doc, 6), toDocPos(doc, 12)),
		});
		const dispatch = (tr: Transaction | null) => {
			if (!tr) throw new Error("no transaction");
			state = state.apply(tr);
		};
		dispatch(
			withComposerMeta(state, state.tr, { label: "slot", text: source })
				.setMeta("addToHistory", false)
				.setMeta(COMPOSER_SYNC, true),
		);
		const block = composerCodeInfos(state)[0];
		if (!block) throw new Error("no live code block");
		dispatch(composerCodeAction(state, block.pos, { kind: "language", language: "text" }));
		const tag = source.indexOf("js");
		expect(changes).toEqual([{ from: tag, to: tag + 4 }]);
		const relabeled = readComposerDoc(state.doc).text;
		const box = relabeled.indexOf("[ ]") + 1;
		dispatch(toggleComposerTask(state, toDocPos(state.doc, box - 1)));
		expect(readComposerDoc(state.doc).text).toBe(relabeled.replace("[ ]", "[x]"));
		expect(changes.at(-1)).toEqual({ from: box, to: box + 1 });
		expect(toTextOffset(state.doc, state.selection.from)).toBe(6);
		expect(toTextOffset(state.doc, state.selection.to)).toBe(12);
	});
});
