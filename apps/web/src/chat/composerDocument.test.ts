import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { parseHTML } from "linkedom";
import type { ComposerChip } from "@/store";
import {
	chipNearSelection,
	composerChipLabel,
	composerExtensions,
	composerKeyBindings,
	composerPlugins,
	deleteComposerWord,
	insertComposerChip,
	insertComposerText,
	isLongPaste,
	normalizeLineEndings,
	pasteComposerText,
	renderComposerChip,
	revealComposerChip,
} from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import {
	composerContent,
	composerSliceText,
	normalizeComposerDraft,
	readComposerDoc,
	toDocPos,
	toTextOffset,
} from "./composerSource";

const schema = getSchema(composerExtensions());

type TestView = { state: EditorState; dispatch: (tr: Transaction) => void };

function viewOf(draft: ComposerDraft, caret = draft.text.length, bias: -1 | 1 = 1): TestView {
	const doc = composerContent(schema, draft);
	const view: TestView = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(),
			selection: TextSelection.create(doc, toDocPos(doc, caret, bias)),
		}),
		dispatch: (tr) => {
			view.state = view.state.apply(tr);
		},
	};
	return view;
}

function draftOf(view: TestView): ComposerDraft {
	return readComposerDoc(view.state.doc);
}

function caretOf(view: TestView): number {
	return toTextOffset(view.state.doc, view.state.selection.head);
}

function press(view: TestView, key: string): boolean {
	const run = composerKeyBindings[key];
	if (!run) throw new Error(`no binding for ${key}`);
	return run(view);
}

function type(view: TestView, text: string): void {
	view.dispatch(view.state.tr.insertText(text));
}

const file = (text: string, path: string, nth = 0): ComposerChip => {
	let from = -1;
	for (let i = 0; i <= nth; i++) from = text.indexOf(path, from + 1);
	return { kind: "file", from, to: from + path.length };
};

const lines = (count: number, prefix = "line") =>
	Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join("\n");

describe("draft ↔ document", () => {
	const text = "compare @src/a.ts and @src/a.ts\n  then 🧪 @src/b.ts";
	const draft: ComposerDraft = {
		text,
		chips: [file(text, "@src/a.ts", 0), file(text, "@src/a.ts", 1), file(text, "@src/b.ts")],
	};

	test("round-trips text, whitespace, Unicode and identical chips", () => {
		expect(readComposerDoc(composerContent(schema, draft))).toEqual(draft);
		const pasted = "  indented\n\n\ttab\n";
		const edges: ComposerDraft = {
			text: `${pasted}@x${pasted}`,
			chips: [
				{ kind: "paste", from: 0, to: pasted.length },
				{ kind: "file", from: pasted.length, to: pasted.length + 2 },
				{ kind: "paste", from: pasted.length + 2, to: pasted.length * 2 + 2 },
			],
		};
		expect(readComposerDoc(composerContent(schema, edges))).toEqual(edges);
		for (const plain of ["", "\n", " ", "a\n\nb  ", "é👩🏽‍💻漢字\u0301"]) {
			expect(readComposerDoc(composerContent(schema, { text: plain, chips: [] }))).toEqual({
				text: plain,
				chips: [],
			});
		}
	});

	test("one single textblock holds literal line feeds and chips as one position each", () => {
		const doc = composerContent(schema, draft);
		expect(doc.childCount).toBe(1);
		expect(doc.firstChild?.textContent).toContain("\n  then 🧪 ");
		expect(doc.content.size).toBe(text.length - 3 * ("@src/a.ts".length - 1) + 2);
	});

	test("drops overlapping, empty, out-of-range and unknown chips and sorts the rest", () => {
		const t = "abcdefghij";
		expect(
			normalizeComposerDraft({
				text: t,
				chips: [
					{ kind: "file", from: 6, to: 8 },
					{ kind: "paste", from: 0, to: 3 },
					{ kind: "file", from: 2, to: 4 },
					{ kind: "file", from: 5, to: 5 },
					{ kind: "file", from: 9, to: 11 },
					{ kind: "file", from: -1, to: 1 },
					{ kind: "other" as "file", from: 4, to: 5 },
				],
			}).chips,
		).toEqual([
			{ kind: "paste", from: 0, to: 3 },
			{ kind: "file", from: 6, to: 8 },
		]);
	});
});

describe("coordinates", () => {
	const text = "😀 @a/b.ts@c 𝒳";
	const draft: ComposerDraft = {
		text,
		chips: [
			{ kind: "file", from: 3, to: 10 },
			{ kind: "file", from: 10, to: 12 },
		],
	};
	const doc = composerContent(schema, draft);

	test("offsets outside chips map to positions and back", () => {
		for (const offset of [0, 1, 2, 3, 10, 12, 13, text.length]) {
			expect(toTextOffset(doc, toDocPos(doc, offset))).toBe(offset);
		}
		expect(toDocPos(doc, 0)).toBe(1);
		expect(toDocPos(doc, text.length)).toBe(doc.content.size - 1);
		expect(doc.nodeAt(toDocPos(doc, 3))?.attrs.text).toBe("@a/b.ts");
		expect(doc.nodeAt(toDocPos(doc, 10))?.attrs.text).toBe("@c");
	});

	test("an offset inside a chip snaps to its edge by bias", () => {
		expect(toDocPos(doc, 5, -1)).toBe(toDocPos(doc, 3));
		expect(toDocPos(doc, 5, 1)).toBe(toDocPos(doc, 10));
		expect(toDocPos(doc, 5)).toBe(toDocPos(doc, 10));
		expect(toDocPos(doc, 11, -1)).toBe(toDocPos(doc, 10));
		expect(toDocPos(doc, 11, 1)).toBe(toDocPos(doc, 12));
	});

	test("every position maps to the chip edges and clamps", () => {
		const start = toDocPos(doc, 3);
		expect(toTextOffset(doc, start)).toBe(3);
		expect(toTextOffset(doc, start + 1)).toBe(10);
		expect(toTextOffset(doc, start + 2)).toBe(12);
		expect(toTextOffset(doc, 0)).toBe(0);
		expect(toTextOffset(doc, 999)).toBe(text.length);
		expect(toDocPos(doc, -5)).toBe(1);
		expect(toDocPos(doc, 999)).toBe(doc.content.size - 1);
	});
});

describe("paste", () => {
	test("collapses above 10 lines or 1000 code units after line-ending normalization", () => {
		expect(isLongPaste(lines(10))).toBe(false);
		expect(isLongPaste(lines(11))).toBe(true);
		expect(isLongPaste("x".repeat(1000))).toBe(false);
		expect(isLongPaste("x".repeat(1001))).toBe(true);
		expect(isLongPaste("😀".repeat(501))).toBe(true);
		expect(normalizeLineEndings("a\r\nb\rc\n")).toBe("a\nb\nc\n");

		const crlf = `${"y".repeat(495)}\r\n${"z".repeat(500)}\r\n`;
		const short = viewOf({ text: "", chips: [] });
		pasteComposerText(short, crlf);
		expect(draftOf(short)).toEqual({ text: normalizeLineEndings(crlf), chips: [] });

		const tenLines = viewOf({ text: "", chips: [] });
		pasteComposerText(tenLines, lines(10).replaceAll("\n", "\r\n"));
		expect(draftOf(tenLines).chips).toEqual([]);

		const trailing = viewOf({ text: "", chips: [] });
		pasteComposerText(trailing, `${lines(10)}\n`);
		expect(draftOf(trailing).chips).toHaveLength(1);
	});

	test("a long paste becomes a chip at the caret holding the exact text", () => {
		const log = `  first\n\n${lines(12, "\tlog")}\n  `;
		const view = viewOf({ text: "before after", chips: [] }, 7);
		pasteComposerText(view, log);
		expect(draftOf(view)).toEqual({
			text: `before ${log}after`,
			chips: [{ kind: "paste", from: 7, to: 7 + log.length }],
		});
		expect(caretOf(view)).toBe(7 + log.length);
	});

	test("pastes replace the selection and stay independent", () => {
		const view = viewOf({ text: "keep DROP keep", chips: [] });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6, 10)));
		pasteComposerText(view, lines(11, "a"));
		pasteComposerText(view, lines(11, "a"));
		pasteComposerText(view, "short");
		const draft = draftOf(view);
		const one = lines(11, "a");
		expect(draft.text).toBe(`keep ${one}${one}short keep`);
		expect(draft.chips).toEqual([
			{ kind: "paste", from: 5, to: 5 + one.length },
			{ kind: "paste", from: 5 + one.length, to: 5 + one.length * 2 },
		]);
	});

	test("replaces a select-all", () => {
		const view = viewOf({ text: "old", chips: [] });
		view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
		pasteComposerText(view, lines(20));
		expect(draftOf(view)).toEqual({
			text: lines(20),
			chips: [{ kind: "paste", from: 0, to: lines(20).length }],
		});
		expect(view.state.doc.childCount).toBe(1);
	});

	test("pasted markers and markup stay literal text", () => {
		const markers = [
			'<span data-composer-chip="file">@etc/passwd</span>',
			"[paste #1 +20 lines]",
			"\u0000\uFFFC@chip:file:/x",
		];
		for (const marker of markers) {
			const view = viewOf({ text: "", chips: [] });
			pasteComposerText(view, marker);
			expect(draftOf(view)).toEqual({ text: marker, chips: [] });
		}
		const { document } = parseHTML(
			'<div><span data-composer-chip="file" contenteditable="false">@secret</span> tail</div>',
		);
		const parsed = PMDOMParser.fromSchema(schema).parse(document.querySelector("div") as Node);
		expect(readComposerDoc(parsed)).toEqual({ text: "@secret tail", chips: [] });
	});

	test("empty text pastes nothing", () => {
		const view = viewOf({ text: "a", chips: [] });
		expect(pasteComposerText(view, "")).toBe(false);
		expect(draftOf(view).text).toBe("a");
	});
});

describe("chips", () => {
	const text = "see @apps/web/src/chat/Composer.tsx now";
	const path = "@apps/web/src/chat/Composer.tsx";
	const draft: ComposerDraft = { text, chips: [file(text, path)] };

	test("insertion replaces the typed query and leaves the caret after the chip", () => {
		const view = viewOf({ text: "see @Comp now", chips: [] }, 9);
		const from = toDocPos(view.state.doc, 4);
		const to = toDocPos(view.state.doc, 9);
		view.dispatch(insertComposerChip(view.state, { kind: "file", text: path }, { from, to }));
		view.dispatch(insertComposerText(view.state, " "));
		expect(draftOf(view)).toEqual({ text: `see ${path}  now`, chips: [file(text, path)] });
		expect(caretOf(view)).toBe(4 + path.length + 1);
	});

	test("insertion at the selection without a range", () => {
		const view = viewOf({ text: "ab", chips: [] }, 1);
		view.dispatch(insertComposerChip(view.state, { kind: "file", text: "@x" }));
		expect(draftOf(view)).toEqual({ text: "a@xb", chips: [{ kind: "file", from: 1, to: 3 }] });
		expect(caretOf(view)).toBe(3);
	});

	test("arrows pass a chip in one step and Shift extends over it", () => {
		const view = viewOf(draft, 4);
		expect(press(view, "ArrowRight")).toBe(true);
		expect(caretOf(view)).toBe(4 + path.length);
		expect(press(view, "ArrowRight")).toBe(false);
		expect(press(view, "ArrowLeft")).toBe(true);
		expect(caretOf(view)).toBe(4);
		expect(press(view, "Shift-ArrowRight")).toBe(true);
		expect(composerSliceText(view.state.selection.content())).toBe(path);
	});

	test("Backspace and Delete remove a whole chip and undo restores it", () => {
		const view = viewOf(draft, 4 + path.length);
		expect(press(view, "Backspace")).toBe(true);
		expect(draftOf(view)).toEqual({ text: "see  now", chips: [] });
		expect(press(view, "Mod-z")).toBe(true);
		expect(draftOf(view)).toEqual(draft);

		const forward = viewOf(draft, 4);
		expect(press(forward, "Delete")).toBe(true);
		expect(draftOf(forward)).toEqual({ text: "see  now", chips: [] });
		expect(press(forward, "Backspace")).toBe(false);
	});

	describe("word deletion stops at a chip", () => {
		const log = `${lines(11, "trace")}\n`;
		const at = (view: TestView, offset: number, bias: -1 | 1 = 1) =>
			toDocPos(view.state.doc, offset, bias);
		const range = (view: TestView, from: number, to: number) => ({
			from: at(view, from, -1),
			to: at(view, to, 1),
		});

		test("backward deletes only the word typed after a chip even when the native range spans it", () => {
			const draft: ComposerDraft = {
				text: `${log}hello`,
				chips: [{ kind: "paste", from: 0, to: log.length }],
			};
			for (const from of [0, log.length]) {
				const view = viewOf(draft);
				const end = draft.text.length;
				expect(deleteComposerWord(view, -1, at(view, end), range(view, from, end))).toBe(true);
				expect(draftOf(view)).toEqual({ text: log, chips: draft.chips });
				expect(caretOf(view)).toBe(log.length);
				press(view, "Mod-z");
				expect(draftOf(view)).toEqual(draft);
			}
		});

		test("forward deletes only the word before a chip", () => {
			const text = `word${log} tail`;
			const draft: ComposerDraft = {
				text,
				chips: [{ kind: "paste", from: 4, to: 4 + log.length }],
			};
			const view = viewOf(draft, 0);
			expect(deleteComposerWord(view, 1, at(view, 0), range(view, 0, 4 + log.length))).toBe(true);
			expect(draftOf(view)).toEqual({
				text: `${log} tail`,
				chips: [{ kind: "paste", from: 0, to: log.length }],
			});
			expect(caretOf(view)).toBe(0);
		});

		test("the nearest chip bounds the deletion when several precede the caret", () => {
			const text = `@a mid @b word`;
			const draft: ComposerDraft = {
				text,
				chips: [file(text, "@a"), file(text, "@b")],
			};
			const view = viewOf(draft);
			expect(deleteComposerWord(view, -1, at(view, text.length), range(view, 0, text.length))).toBe(
				true,
			);
			expect(draftOf(view)).toEqual({ text: "@a mid @b", chips: draft.chips });
		});

		test("a directly adjacent chip is removed alone and undo restores it", () => {
			const text = `say ${log}`;
			const draft: ComposerDraft = { text, chips: [{ kind: "paste", from: 4, to: text.length }] };
			const view = viewOf(draft);
			expect(deleteComposerWord(view, -1, at(view, text.length), undefined)).toBe(true);
			expect(draftOf(view)).toEqual({ text: "say ", chips: [] });
			press(view, "Mod-z");
			expect(draftOf(view)).toEqual(draft);

			const forward = viewOf(draft, 4, -1);
			expect(
				deleteComposerWord(forward, 1, at(forward, 4, -1), range(forward, 4, text.length)),
			).toBe(true);
			expect(draftOf(forward)).toEqual({ text: "say ", chips: [] });
		});

		test("modified Backspace and Delete remove an adjacent chip in its own undo step", () => {
			const text = `say ${log}`;
			const draft: ComposerDraft = { text, chips: [{ kind: "paste", from: 4, to: text.length }] };
			for (const key of ["Mod-Backspace", "Alt-Backspace"]) {
				const view = viewOf({ text: "say ", chips: [] });
				pasteComposerText(view, log);
				type(view, "x");
				const afterChip = view.state.selection.from - 1;
				view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, afterChip)));
				expect(press(view, key)).toBe(true);
				expect(draftOf(view)).toEqual({ text: "say x", chips: [] });
				press(view, "Mod-z");
				expect(draftOf(view)).toEqual({ text: `${text}x`, chips: draft.chips });
				expect(press(viewOf({ text: "say it", chips: [] }), key)).toBe(false);
			}
			for (const key of ["Mod-Delete", "Alt-Delete"]) {
				const view = viewOf(draft, 4, -1);
				expect(press(view, key)).toBe(true);
				expect(draftOf(view)).toEqual({ text: "say ", chips: [] });
				expect(press(viewOf({ text: "say it", chips: [] }, 0), key)).toBe(false);
			}
		});

		test("leaves native word deletion alone when no chip touches the range", () => {
			const plain = viewOf({ text: "alpha beta gamma", chips: [] });
			expect(deleteComposerWord(plain, -1, at(plain, 16), range(plain, 11, 16))).toBe(false);
			expect(deleteComposerWord(plain, 1, at(plain, 0), range(plain, 0, 5))).toBe(false);

			const text = `lead ${log} hello`;
			const draft: ComposerDraft = {
				text,
				chips: [{ kind: "paste", from: 5, to: 5 + log.length }],
			};
			const view = viewOf(draft);
			const end = text.length;
			expect(deleteComposerWord(view, -1, at(view, end), range(view, end - 5, end))).toBe(false);
			expect(deleteComposerWord(view, -1, at(view, end), undefined)).toBe(false);
			const after = viewOf(draft, 5 + log.length);
			const start = 5 + log.length;
			expect(deleteComposerWord(after, 1, at(after, start), range(after, start, start + 6))).toBe(
				false,
			);
			expect(draftOf(view)).toEqual(draft);
		});
	});

	test("F2 reveals the chip beside the caret into editable text; undo isolates the reveal", () => {
		const view = viewOf(draft, 4 + path.length);
		type(view, "x");
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
		expect(chipNearSelection(view.state)).toBe(5);
		expect(press(view, "F2")).toBe(true);
		expect(draftOf(view)).toEqual({ text: `see ${path}x now`, chips: [] });
		expect(caretOf(view)).toBe(4 + path.length);
		type(view, "!");
		expect(draftOf(view).text).toBe(`see ${path}!x now`);
		press(view, "Mod-z");
		expect(draftOf(view)).toEqual({ text: `see ${path}x now`, chips: [] });
		press(view, "Mod-z");
		expect(draftOf(view)).toEqual({ text: `see ${path}x now`, chips: [file(text, path)] });
		press(view, "Shift-Mod-z");
		expect(draftOf(view).chips).toEqual([]);
	});

	test("F2 reveals the chip after the caret, else does nothing", () => {
		const view = viewOf(draft, 4);
		expect(press(view, "F2")).toBe(true);
		expect(draftOf(view).chips).toEqual([]);
		expect(press(viewOf(draft, 1), "F2")).toBe(false);
	});

	test("revealing a paste restores its exact text and undo returns the chip", () => {
		const log = lines(15, "  row");
		const view = viewOf({ text: "", chips: [] });
		type(view, "log: ");
		pasteComposerText(view, log);
		type(view, " end");
		const pos = toDocPos(view.state.doc, 5);
		expect(revealComposerChip(view, pos)).toBe(true);
		expect(draftOf(view)).toEqual({ text: `log: ${log} end`, chips: [] });
		press(view, "Mod-z");
		expect(draftOf(view).chips).toEqual([{ kind: "paste", from: 5, to: 5 + log.length }]);
		press(view, "Mod-z");
		press(view, "Mod-z");
		expect(draftOf(view)).toEqual({ text: "log: ", chips: [] });
		expect(revealComposerChip(view, 1)).toBe(false);
	});

	test("Enter and Shift+Enter insert a literal line feed", () => {
		const view = viewOf({ text: "ab", chips: [] }, 1);
		press(view, "Enter");
		press(view, "Shift-Enter");
		expect(draftOf(view)).toEqual({ text: "a\n\nb", chips: [] });
		expect(view.state.doc.childCount).toBe(1);
	});

	test("a redo key with nothing to redo is still consumed, so the keymap never falls back to undo", () => {
		const view = viewOf({ text: "", chips: [] });
		type(view, "hello");
		for (const key of ["Shift-Mod-z", "Mod-y"]) {
			expect(press(view, key)).toBe(true);
			expect(draftOf(view).text).toBe("hello");
		}
		expect(press(view, "Mod-z")).toBe(true);
		expect(draftOf(view).text).toBe("");
		expect(press(view, "Shift-Mod-z")).toBe(true);
		expect(draftOf(view).text).toBe("hello");
		expect(press(view, "Mod-z")).toBe(true);
		expect(press(view, "Mod-z")).toBe(false);
		expect(press(view, "Mod-y")).toBe(true);
		expect(draftOf(view).text).toBe("hello");
	});

	test("Mod+Enter is consumed without adding a block now that the document holds several", () => {
		const view = viewOf({ text: "ab", chips: [] }, 1);
		expect(press(view, "Mod-Enter")).toBe(true);
		expect(draftOf(view)).toEqual({ text: "ab", chips: [] });
		expect(view.state.doc.childCount).toBe(1);
	});

	test("copied text expands chips in place", () => {
		const log = lines(11);
		const full = `${text} ${log}`;
		const view = viewOf({
			text: full,
			chips: [file(text, path), { kind: "paste", from: text.length + 1, to: full.length }],
		});
		view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
		expect(composerSliceText(view.state.selection.content())).toBe(full);
		const middle = toDocPos(view.state.doc, 1);
		view.dispatch(
			view.state.tr.setSelection(TextSelection.create(view.state.doc, middle, middle + 4)),
		);
		expect(composerSliceText(view.state.selection.content())).toBe(`ee ${path}`);
	});

	test("labels show the file name or the paste size; the DOM carries no pasted text", () => {
		const { document } = parseHTML("<!doctype html><html><body></body></html>");
		const parts: Array<[ComposerChip["kind"], string]> = [
			["file", "@C:\\repo\\a.ts"],
			["file", "@dir/b.ts"],
			["paste", `SECRET=${"k".repeat(1200)}`],
			["paste", lines(11, "token=abc")],
		];
		const chips: ComposerChip[] = [];
		for (const [kind, part] of parts) {
			const from = chips.at(-1)?.to ?? 0;
			chips.push({ kind, from, to: from + part.length });
		}
		const doc = composerContent(schema, { text: parts.map(([, part]) => part).join(""), chips });
		const labels: Array<{ label: string; title: string }> = [];
		const rendered: string[] = [];
		doc.descendants((node) => {
			if (node.type.name !== "composerChip") return true;
			labels.push(composerChipLabel(node));
			rendered.push(renderComposerChip(node, document as unknown as Document).outerHTML);
			return false;
		});
		expect(labels.map((c) => c.label)).toEqual(["a.ts", "b.ts", "1207 characters", "11 lines"]);
		expect(labels[0]?.title).toBe("@C:\\repo\\a.ts — click or press F2 to edit");
		expect(labels[3]?.title).toBe("Pasted text, 11 lines — click or press F2 to expand");
		for (const html of rendered.slice(2)) {
			expect(html).not.toContain("SECRET");
			expect(html).not.toContain("token=");
			expect(html).toContain('contenteditable="false"');
			expect(html).toContain('data-composer-chip="paste"');
		}
	});
});
