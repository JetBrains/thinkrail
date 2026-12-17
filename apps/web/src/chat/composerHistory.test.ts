import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { closeHistory, redo, undo, undoDepth } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import {
	applyTemplateSlotEdit,
	beginTemplateSlotSession,
	parseTemplateSlots,
	stepTemplateSlotSession,
	type TemplateSlotSessionState,
} from "@/prompt";
import { composerCodeAction, composerCodeInfos } from "./composerCode";
import { runLiveKey } from "./composerContext";
import {
	composerExtensions,
	composerKeyBindings,
	composerPlugins,
	moveDraggedText,
	pasteComposerText,
} from "./composerDocument";
import { editDraft, finalizeDraft, trackTemplateChips } from "./composerDraft";
import { formatComposer } from "./composerFormat";
import {
	COMPOSER_SYNC,
	type ComposerSourceChange,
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
		const ranged = (meta: NonNullable<Meta>, _before: PMNode, _after: PMNode, changed: unknown) => {
			changes.push(changed);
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
		expect(changes).toEqual([[{ start: tag, removed: 2, inserted: 4 }]]);
		const relabeled = readComposerDoc(state.doc).text;
		const box = relabeled.indexOf("[ ]") + 1;
		dispatch(toggleComposerTask(state, toDocPos(state.doc, box - 1)));
		expect(readComposerDoc(state.doc).text).toBe(relabeled.replace("[ ]", "[x]"));
		expect(changes.at(-1)).toEqual([{ start: box, removed: 1, inserted: 1 }]);
		expect(toTextOffset(state.doc, state.selection.from)).toBe(6);
		expect(toTextOffset(state.doc, state.selection.to)).toBe(12);
	});
});

type Slots = TemplateSlotSessionState | null;

const slotEdit = (
	session: TemplateSlotSessionState,
	before: PMNode,
	after: PMNode,
	changed: readonly ComposerSourceChange[] | number,
): Slots => {
	const [old, next] = [readComposerDoc(before).text, readComposerDoc(after).text];
	return old === next ? session : applyTemplateSlotEdit(old, next, changed, session);
};

function slotted(template: string, hint: string, pick?: (value: string) => [number, number]) {
	const begun = beginTemplateSlotSession(parseTemplateSlots(template, hint));
	const doc = composerContent(schema, { text: begun.value, chips: [] });
	const [from, to] = pick?.(begun.value) ?? [begun.selection.start, begun.selection.end];
	let state = EditorState.create({
		doc,
		plugins: [...composerPlugins(), composerMetaPlugin<Slots>(slotEdit)],
		selection: TextSelection.create(doc, toDocPos(doc, from), toDocPos(doc, to)),
	});
	const view = {
		get state() {
			return state;
		},
		dispatch(tr: Transaction) {
			state = state.apply(tr);
		},
	};
	view.dispatch(
		withComposerMeta(state, state.tr, begun.session)
			.setMeta("addToHistory", false)
			.setMeta(COMPOSER_SYNC, true),
	);
	return {
		view,
		type(chars: string) {
			for (const char of chars) view.dispatch(state.tr.insertText(char));
		},
		key(name: string) {
			if (composerKeyBindings[name]?.(view) || name !== "Backspace") return;
			const { from, empty } = state.selection;
			view.dispatch(empty ? state.tr.delete(from - 1, from) : state.tr.deleteSelection());
		},
		select(from: number, to = from) {
			const { doc } = state;
			view.dispatch(
				state.tr.setSelection(TextSelection.create(doc, toDocPos(doc, from), toDocPos(doc, to))),
			);
		},
		act(tr: Transaction | null) {
			if (!tr) throw new Error("no transaction");
			view.dispatch(closeHistory(tr));
			view.dispatch(closeHistory(state.tr));
		},
		tab(direction: 1 | -1 = 1) {
			const session = composerMeta<Slots>(state);
			if (!session) throw new Error("no session");
			const draft = readComposerDoc(state.doc);
			const tracked = trackTemplateChips(draft.chips);
			const step = stepTemplateSlotSession(draft.text, session, direction, tracked.onEdit);
			if (step.value !== draft.text) {
				const next = { text: step.value, chips: tracked.chips };
				const tr = closeHistory(replaceComposerDraft(state.tr, next));
				view.dispatch(withComposerMeta(state, tr, step.session).setMeta(COMPOSER_SYNC, true));
				view.dispatch(closeHistory(state.tr));
			} else
				view.dispatch(
					withComposerMeta(state, state.tr, step.session)
						.setMeta("addToHistory", false)
						.setMeta(COMPOSER_SYNC, true),
				);
			const { start, end } = step.selection;
			const { doc } = state;
			const head = start === end ? toDocPos(doc, start) : toDocPos(doc, end, 1);
			view.dispatch(state.tr.setSelection(TextSelection.create(doc, toDocPos(doc, start), head)));
		},
		chips: () => readComposerDoc(state.doc).chips.length,
		text: () => readComposerDoc(state.doc).text,
		slots: () => composerMeta<Slots>(state)?.slots.map(({ start, end }) => [start, end]) ?? null,
		send: () => finalizeDraft(readComposerDoc(state.doc), composerMeta<Slots>(state), []).text,
	};
}

describe("template slots through structure passes and source replacements", () => {
	test("a table pasted into a line-start slot, lazily joined by the next line, keeps the later marker untouched", () => {
		const draft = slotted("Data:\n$1\nOwner: $2.", "[a] [b]");
		pasteComposerText(draft.view, "| a | b |\n|---|---|\n| 1 | 2 |");
		expect(draft.view.state.doc.child(1).type.name).toBe("composerTable");
		expect(draft.slots()).toEqual([
			[6, 35],
			[43, 46],
		]);
		expect(draft.send()).toBe("Data:\n| a | b |\n|---|---|\n| 1 | 2 |\nOwner: .");
		undo(draft.view.state, draft.view.dispatch);
		expect(draft.text()).toBe("Data:\n⟨a⟩\nOwner: ⟨b⟩.");
		expect(draft.slots()).toEqual([
			[6, 9],
			[17, 20],
		]);
		redo(draft.view.state, draft.view.dispatch);
		expect(draft.send()).toBe("Data:\n| a | b |\n|---|---|\n| 1 | 2 |\nOwner: .");
	});

	for (const [template, value] of [
		["Review:\n$1\nFocus on $2.", "Review:\n"],
		["$1\nFocus on $2.", ""],
	] as const) {
		test(`a fence opener typed into the slot at ${value ? "a later" : "the first"} line keeps the session and the marker it swallows`, () => {
			const draft = slotted(template, "[a] [b]");
			draft.type("```");
			expect(draft.view.state.doc.lastChild?.type.name).toBe("composerCode");
			expect(draft.slots()).toEqual([
				[value.length, value.length + 3],
				[value.length + 13, value.length + 16],
			]);
			expect(draft.send()).toBe(`${value}\`\`\`\nFocus on .`);
		});
	}

	test("a delete across a fenced block from after one slot keeps both slots untouched", () => {
		const draft = slotted(
			"Check $1 here\n```js\nlog(1)\n```\nPlease review $2.",
			"[a] [b]",
			(v) => [v.indexOf(" here"), v.indexOf("log(1)")],
		);
		draft.key("Backspace");
		expect(draft.text()).toBe("Check ⟨a⟩log(1)\n```\nPlease review ⟨b⟩.");
		expect(draft.slots()).toEqual([
			[6, 9],
			[34, 37],
		]);
		expect(draft.send()).toBe("Check log(1)\n```\nPlease review .");
	});

	test("a delete from one marker up to the next is placed exactly, though both markers share their edges", () => {
		const draft = slotted("Check $1 here\n```js\nlog(1)\n```\n$2 done.", "[a] [b]", (v) => [
			6,
			v.lastIndexOf("⟨b⟩"),
		]);
		draft.key("Backspace");
		expect(draft.text()).toBe("Check ⟨b⟩ done.");
		expect(draft.slots()).toEqual([
			[6, 6],
			[6, 9],
		]);
		expect(draft.send()).toBe("Check done.");
	});

	test("a closed and an open fence pasted into a slot leave the marker after them untouched", () => {
		for (const [paste, sent] of [
			["```js\nx\n```", "Review:\n```js\nx\n```\nFocus on ."],
			["```js\nx", "Review:\n```js\nx\nFocus on ."],
		] as const) {
			const draft = slotted("Review:\n$1\nFocus on $2.", "[a] [b]");
			pasteComposerText(draft.view, paste);
			expect(draft.send()).toBe(sent);
		}
	});

	test("a table typed into a slot with Shift+Enter joins the next line lazily and keeps its marker", () => {
		const draft = slotted("Data:\n$1\nOwner: $2.", "[a] [b]");
		draft.type("| a | b |");
		draft.key("Shift-Enter");
		draft.type("|---|---|");
		expect(draft.view.state.doc.child(1).type.name).toBe("composerTable");
		expect(draft.send()).toBe("Data:\n| a | b |\n|---|---|\nOwner: .");
	});

	test("repeated spaces typed and deleted in a table-cell slot stay inside it and mirror exactly", () => {
		const draft = slotted(`| Case | Expected |\n|---|---|\n| $1 | \${2:-ok} |\nThen $1.`, "[a]");
		draft.type("a  b");
		expect(draft.slots()?.[0]).toEqual([32, 36]);
		expect(draft.send()).toBe("| Case | Expected |\n|---|---|\n| a  b | ok |\nThen a  b.");
		draft.key("Backspace");
		draft.key("Backspace");
		expect(draft.slots()?.[0]).toEqual([32, 34]);
		expect(draft.send()).toBe("| Case | Expected |\n|---|---|\n| a  | ok |\nThen a .");
	});

	test("a draft swapped without a known range counts only the text that differs, not the blocks it rebuilt", () => {
		const draft = slotted("Data:\n$1\nOwner: $2.", "[a] [b]");
		const { state } = draft.view;
		const table = "| a | b |\n|---|---|\n| 1 | 2 |";
		const next = editDraft(readComposerDoc(state.doc), 6, 9, table);
		draft.view.dispatch(replaceComposerDraft(state.tr, next));
		expect(draft.slots()).toEqual([
			[6, 35],
			[43, 46],
		]);
		expect(draft.send()).toBe(`Data:\n${table}\nOwner: .`);
	});

	test("joining the line after a fenced block into its closing fence with Backspace leaves both markers untouched", () => {
		const draft = slotted(
			"Check $1 here\n```js\nlog(1)\n```\nPlease review $2.",
			"[a] [b]",
			(v) => {
				const line = v.indexOf("Please");
				return [line, line];
			},
		);
		draft.key("Backspace");
		expect(draft.text()).toBe("Check ⟨a⟩ here\n```js\nlog(1)\n```Please review ⟨b⟩.");
		expect(draft.send()).toBe("Check here\n```js\nlog(1)\n```Please review .");
	});
});

describe("template slots through separate edits in one transaction", () => {
	const RENAME = "Rename $1 and update every $1 reference.";
	const wraps = [
		["strong", "**Rename Widget**"],
		["em", "*Rename Widget*"],
		["strike", "~~Rename Widget~~"],
		["link", "[Rename Widget]()"],
		["code", "`Rename Widget`"],
	] as const;
	for (const [kind, wrapped] of wraps) {
		test(`a ${kind} wrap and unwrap around a typed slot keep it enclosed and mirror exactly its value, through undo and redo`, () => {
			const draft = slotted(RENAME, "[name]");
			draft.type("Widget");
			draft.select(0, 13);
			draft.act(formatComposer(draft.view.state, kind));
			const at = wrapped.indexOf("Widget");
			expect(draft.slots()).toEqual([
				[at, at + 6],
				[wrapped.length + 18, wrapped.length + 24],
			]);
			expect(draft.send()).toBe(`${wrapped} and update every Widget reference.`);
			undo(draft.view.state, draft.view.dispatch);
			expect(draft.text()).toBe("Rename Widget and update every ⟨name⟩ reference.");
			expect(draft.slots()?.[0]).toEqual([7, 13]);
			redo(draft.view.state, draft.view.dispatch);
			expect(draft.send()).toBe(`${wrapped} and update every Widget reference.`);
			draft.select(at - 7, at + 6);
			draft.act(formatComposer(draft.view.state, kind));
			expect(draft.text()).toBe("Rename Widget and update every ⟨name⟩ reference.");
			expect(draft.slots()?.[0]).toEqual([7, 13]);
			expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
		});
	}

	test("a wrap exactly around the slot keeps both delimiters outside it, and the unwrap removes only them", () => {
		const draft = slotted(RENAME, "[name]");
		draft.type("Widget");
		draft.select(7, 13);
		draft.act(formatComposer(draft.view.state, "strong"));
		expect(draft.text()).toBe("Rename **Widget** and update every ⟨name⟩ reference.");
		expect(draft.slots()?.[0]).toEqual([9, 15]);
		expect(draft.send()).toBe("Rename **Widget** and update every Widget reference.");
		draft.act(formatComposer(draft.view.state, "strong"));
		expect(draft.slots()?.[0]).toEqual([7, 13]);
		expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
	});

	test("an unwrap whose delimiters were typed inside the slot shrinks it to the remaining value", () => {
		const draft = slotted(RENAME, "[name]");
		draft.type("**Widget**");
		draft.select(9, 15);
		draft.act(formatComposer(draft.view.state, "strong"));
		expect(draft.slots()?.[0]).toEqual([7, 13]);
		expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
	});

	test("ordinary typing at the active slot's end still grows it", () => {
		const draft = slotted(RENAME, "[name]");
		draft.type("Wid");
		draft.select(10);
		draft.type("get");
		expect(draft.slots()?.[0]).toEqual([7, 13]);
		expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
	});

	test("text moved across an untouched marker within a line keeps that marker, so the send strips it", () => {
		const draft = slotted("Alpha $1 omega", "[a]", () => [0, 0]);
		const { state } = draft.view;
		const slice = state.doc.slice(toDocPos(state.doc, 0), toDocPos(state.doc, 5));
		const tr = state.tr.delete(toDocPos(state.doc, 0), toDocPos(state.doc, 5));
		const end = toDocPos(tr.doc, " ⟨a⟩ omega".length);
		draft.view.dispatch(tr.replaceRange(end, end, slice).setMeta("uiEvent", "drop"));
		expect(draft.text()).toBe(" ⟨a⟩ omegaAlpha");
		expect(draft.slots()).toEqual([[1, 4]]);
		expect(draft.send()).toBe(" omegaAlpha");
	});

	test("text dragged out of a code block across an untouched marker keeps that marker, so the send strips it", () => {
		const draft = slotted("```js\nlog(1)\n```\nKeep $1 here\nEnd.", "[a]", (v) => [
			v.indexOf("log"),
			v.indexOf("log") + 6,
		]);
		const { doc } = draft.view.state;
		expect(moveDraggedText(draft.view, toDocPos(doc, draft.text().length))).toBe(true);
		expect(draft.text()).toBe("```js\n\n```\nKeep ⟨a⟩ here\nEnd.log(1)");
		expect(draft.slots()).toEqual([[16, 19]]);
		expect(draft.send()).toBe("```js\n\n```\nKeep here\nEnd.log(1)");
	});

	for (const lines of [2, 70]) {
		test(`indenting ${lines} code lines that hold markers keeps every marker, so the send strips them`, () => {
			const body = Array.from({ length: lines }, (_, i) =>
				i === 0 ? "$1 first" : i === lines - 1 ? "$2 last" : `line ${i}`,
			).join("\n");
			const draft = slotted(`\`\`\`\n${body}\n\`\`\``, "[a] [b]", (v) => [4, v.length - 4]);
			expect(runLiveKey(draft.view, "Tab")).toBe(true);
			const indented = body
				.replace("$1", "⟨a⟩")
				.replace("$2", "⟨b⟩")
				.split("\n")
				.map((line) => `  ${line}`)
				.join("\n");
			expect(draft.text()).toBe(`\`\`\`\n${indented}\n\`\`\``);
			const a = draft.text().indexOf("⟨a⟩");
			const b = draft.text().indexOf("⟨b⟩");
			expect(draft.slots()).toEqual([
				[a, a + 3],
				[b, b + 3],
			]);
			expect(draft.send()).toBe(
				`\`\`\`\n${indented.replace("⟨a⟩ ", "").replace("⟨b⟩ ", "")}\n\`\`\``,
			);
		});
	}
});

describe("template slots grown by an empty pair or typed into while empty", () => {
	const RENAME = "Rename $1 and update every $1 reference.";
	const pairs = [
		["strong", "**b**"],
		["em", "*b*"],
		["strike", "~~b~~"],
		["link", "[b]()"],
		["code", "`b`"],
	] as const;
	for (const [kind, inner] of pairs) {
		test(`an empty ${kind} pair toggled on a caret at the active slot's end joins the slot with the text typed inside it, through undo and redo`, () => {
			const draft = slotted(RENAME, "[name]");
			draft.type("Widget");
			draft.act(formatComposer(draft.view.state, kind));
			draft.type("b");
			const value = `Widget${inner}`;
			expect(draft.text()).toBe(`Rename ${value} and update every ⟨name⟩ reference.`);
			expect(draft.slots()?.[0]).toEqual([7, 7 + value.length]);
			expect(draft.send()).toBe(`Rename ${value} and update every ${value} reference.`);
			undo(draft.view.state, draft.view.dispatch);
			undo(draft.view.state, draft.view.dispatch);
			expect(draft.text()).toBe("Rename Widget and update every ⟨name⟩ reference.");
			expect(draft.slots()?.[0]).toEqual([7, 13]);
			redo(draft.view.state, draft.view.dispatch);
			redo(draft.view.state, draft.view.dispatch);
			expect(draft.slots()?.[0]).toEqual([7, 7 + value.length]);
			expect(draft.send()).toBe(`Rename ${value} and update every ${value} reference.`);
		});
	}

	test("typing into a cleared marker fills the slot from its first character, through undo and redo", () => {
		const draft = slotted(RENAME, "[name]");
		draft.key("Backspace");
		expect(draft.slots()?.[0]).toEqual([7, 7]);
		draft.type("Widget");
		expect(draft.slots()?.[0]).toEqual([7, 13]);
		expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
		undo(draft.view.state, draft.view.dispatch);
		expect(draft.text()).toBe("Rename ⟨name⟩ and update every ⟨name⟩ reference.");
		expect(draft.slots()?.[0]).toEqual([7, 13]);
		redo(draft.view.state, draft.view.dispatch);
		expect(draft.slots()?.[0]).toEqual([7, 13]);
		expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
	});

	test("a value typed into a cleared slot, erased and typed again, still fills that slot", () => {
		const draft = slotted(RENAME, "[name]");
		draft.key("Backspace");
		draft.type("W");
		draft.key("Backspace");
		expect(draft.slots()?.[0]).toEqual([7, 7]);
		draft.type("Gadget");
		expect(draft.send()).toBe("Rename Gadget and update every Gadget reference.");
	});

	test("typing into an empty default fills it from its first character, so the send mirrors the value", () => {
		const draft = slotted(`Name \${1:-} then \${1:-} again.`, "");
		draft.type("Widget");
		expect(draft.slots()).toEqual([
			[5, 11],
			[17, 17],
		]);
		expect(draft.send()).toBe("Name Widget then Widget again.");
	});

	test("a bold pair toggled in a cleared slot holds the text typed inside it", () => {
		const draft = slotted(RENAME, "[name]");
		draft.key("Backspace");
		draft.act(formatComposer(draft.view.state, "strong"));
		draft.type("b");
		expect(draft.slots()?.[0]).toEqual([7, 12]);
		expect(draft.send()).toBe("Rename **b** and update every **b** reference.");
	});

	test("a bold wrap over a selection ending at a cleared slot leaves the slot empty after the delimiters, so typing there fills it", () => {
		const draft = slotted("Call fn$1() then $1 again.", "[args]");
		draft.key("Backspace");
		draft.select(5, 7);
		draft.act(formatComposer(draft.view.state, "strong"));
		expect(draft.text()).toBe("Call **fn**() then ⟨args⟩ again.");
		expect(draft.slots()?.[0]).toEqual([11, 11]);
		draft.select(11);
		draft.type("W");
		expect(draft.send()).toBe("Call **fn**W() then W again.");
	});
});

describe("template slots copied into an empty group-mate", () => {
	const REPEATED = `Name \${1:-} then \${1:-} again.`;

	test("a value typed into an empty default and copied on Tab stays exact through a second Tab, undo, redo and the send", () => {
		const draft = slotted(REPEATED, "");
		draft.type("Widget");
		draft.tab();
		expect(draft.text()).toBe("Name Widget then Widget again.");
		expect(draft.slots()).toEqual([
			[5, 11],
			[17, 23],
		]);
		expect(draft.send()).toBe("Name Widget then Widget again.");
		draft.tab();
		expect(draft.slots()).toEqual([
			[5, 11],
			[17, 23],
		]);
		expect(draft.send()).toBe("Name Widget then Widget again.");
		undo(draft.view.state, draft.view.dispatch);
		expect(draft.text()).toBe("Name Widget then  again.");
		expect(draft.slots()).toEqual([
			[5, 11],
			[17, 17],
		]);
		redo(draft.view.state, draft.view.dispatch);
		expect(draft.slots()).toEqual([
			[5, 11],
			[17, 23],
		]);
		expect(draft.send()).toBe("Name Widget then Widget again.");
	});

	test("a value typed over the selected copy is the one sent", () => {
		const draft = slotted(REPEATED, "");
		draft.type("Widget");
		draft.tab();
		draft.type("Gadget");
		expect(draft.text()).toBe("Name Widget then Gadget again.");
		expect(draft.slots()).toEqual([
			[5, 11],
			[17, 23],
		]);
		expect(draft.send()).toBe("Name Gadget then Gadget again.");
	});

	test("a cleared marker refilled after Tab and Shift+Tab copies exactly into its emptied group-mate", () => {
		const draft = slotted("Rename $1 and update every $1 reference.", "[name]");
		draft.key("Backspace");
		draft.tab();
		draft.tab(-1);
		draft.type("Widget");
		draft.tab();
		expect(draft.text()).toBe("Rename Widget and update every Widget reference.");
		expect(draft.slots()).toEqual([
			[7, 13],
			[31, 37],
		]);
		expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
	});

	test("a folded paste copied into an empty group-mate on Tab is sent once per slot", () => {
		const log = Array.from({ length: 12 }, (_, i) => `log line ${i + 1}`).join("\n");
		const draft = slotted(REPEATED, "");
		pasteComposerText(draft.view, log);
		expect(draft.chips()).toBe(1);
		draft.tab();
		expect(draft.chips()).toBe(2);
		draft.tab();
		expect(draft.chips()).toBe(2);
		expect(draft.send()).toBe(`Name ${log} then ${log} again.`);
	});
});
