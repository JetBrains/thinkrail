import { useT } from "@thinkrail/locales/react";
import { isApplePlatform, isImeComposing } from "@thinkrail/ui/keyboard";
import { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { registerDictationEditor } from "@/speech";
import {
	COMPOSER_EDITOR_OPTIONS,
	composerContent,
	composerDOMRange,
	composerExtensions,
	pasteComposerText,
	readComposerDoc,
	toDocPos,
	toTextOffset,
} from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import {
	COMPOSER_SYNC,
	composerMeta,
	composerMetaHistory,
	withComposerMeta,
} from "./composerHistory";

export interface ComposerHighlight {
	from: number;
	to: number;
	attrs: Record<string, string>;
}

interface EditorProps<M> {
	draft: ComposerDraft;
	meta: M;
	editMeta: (meta: NonNullable<M>, before: ComposerDraft, after: ComposerDraft, caret: number) => M;
	attributes: Record<string, string>;
	highlights: readonly ComposerHighlight[];
	readOnly: boolean;
	dictating: boolean;
	onInput: (draft: ComposerDraft, caret: number, meta: M) => void;
	onCaret: (caret: number) => void;
	onKeyDown: (event: KeyboardEvent) => void;
}

export function useComposerEditor<M>(props: EditorProps<M>) {
	const host = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLElement | null>(null);
	const instance = useRef<Editor | null>(null);
	const current = useRef(props);
	const [pending, setPending] = useState<{ start: number; end: number; focus: boolean } | null>(
		null,
	);
	const select = useCallback(
		(start: number, end = start, focus = true) => setPending({ start, end, focus }),
		[],
	);

	useLayoutEffect(() => {
		current.current = props;
	});
	useLayoutEffect(() => {
		if (!host.current) return;
		const editor = new Editor({
			element: host.current,
			extensions: [
				...composerExtensions(),
				composerMetaHistory<M>((meta, before, after, head) => {
					const next = readComposerDoc(after);
					return current.current.editMeta(
						meta,
						readComposerDoc(before),
						next,
						toTextOffset(next, head),
					);
				}),
			],
			...COMPOSER_EDITOR_OPTIONS,
			editorProps: {
				handleDOMEvents: {
					keydown: (view, event) => {
						if (current.current.dictating || isImeComposing(event) || view.composing) return true;
						if (event.key === "Escape" || event.metaKey || event.ctrlKey || event.altKey) {
							const range = composerDOMRange(view);
							if (range && range.from === range.to && range.from !== view.state.selection.head)
								view.dispatch(
									view.state.tr.setSelection(TextSelection.create(view.state.doc, range.from)),
								);
						}
						current.current.onKeyDown(event);
						return (
							event.defaultPrevented ||
							event.key === "Escape" ||
							(event.ctrlKey && isApplePlatform() && (event.key === "a" || event.key === "e"))
						);
					},
					paste: (_view, event) => current.current.dictating || event.defaultPrevented,
					drop: (_view, event) => current.current.dictating || event.defaultPrevented,
					cut: (_view, event) => current.current.dictating || event.defaultPrevented,
				},
			},
			onTransaction: ({ editor, transaction }) => {
				if (
					transaction.getMeta(COMPOSER_SYNC) ||
					(!transaction.docChanged && !transaction.selectionSet)
				)
					return;
				const { doc, selection } = editor.state;
				const draft = readComposerDoc(doc);
				const offset = toTextOffset(draft, selection.from);
				if (transaction.docChanged)
					current.current.onInput(draft, offset, composerMeta(editor.state));
				else current.current.onCaret(offset);
			},
		});
		instance.current = editor;
		field.current = editor.view.dom;
		const unregister = registerDictationEditor(editor.view.dom, () => {
			const { selection, doc } = editor.state;
			const draft = readComposerDoc(doc);
			const from = Math.max(1, selection.from);
			let to = Math.min(doc.content.size - 1, selection.to);
			let expected = doc;
			return {
				before: draft.text.slice(0, toTextOffset(draft, from)),
				after: draft.text.slice(toTextOffset(draft, to)),
				replace(text, caret) {
					if (editor.isDestroyed || current.current.readOnly || editor.state.doc !== expected)
						return;
					const tr = editor.state.tr.insertText(text, from, to);
					if (editor.view.hasFocus())
						tr.setSelection(TextSelection.create(tr.doc, from + caret)).scrollIntoView();
					editor.view.dispatch(tr);
					to = from + text.length;
					expected = editor.state.doc;
				},
			};
		});
		return () => {
			unregister();
			field.current = null;
			instance.current = null;
			editor.destroy();
		};
	}, []);

	const translator = useT();
	const lastTranslator = useRef(translator);
	useLayoutEffect(() => {
		if (lastTranslator.current === translator) return;
		lastTranslator.current = translator;
		instance.current?.createNodeViews();
	}, [translator]);

	const { draft, meta, attributes, highlights, readOnly } = props;
	useLayoutEffect(() => {
		const editor = instance.current;
		if (!editor) return;
		const { view, state, schema } = editor;
		const doc = composerContent(schema, draft);
		const changed = !doc.content.eq(state.doc.content);
		if (changed && (!pending || !draft.text)) {
			view.updateState(
				EditorState.create({ doc, plugins: state.plugins, selection: TextSelection.atEnd(doc) }),
			);
		} else if (changed) {
			const tr = closeHistory(state.tr.replaceWith(0, state.doc.content.size, doc.content));
			view.dispatch(withComposerMeta(state, tr, meta).setMeta(COMPOSER_SYNC, true));
			view.dispatch(closeHistory(view.state.tr));
		}
		if (composerMeta(view.state) !== meta) {
			const tr = withComposerMeta(view.state, view.state.tr, meta).setMeta("addToHistory", false);
			view.dispatch(tr.setMeta(COMPOSER_SYNC, true));
		}
		if (pending) {
			const { start, end, focus } = pending;
			const from = toDocPos(draft, start);
			const selection = TextSelection.create(
				view.state.doc,
				from,
				start === end ? from : toDocPos(draft, end, 1),
			);
			view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
			if (focus) {
				if (view.editable) view.focus();
				else view.dom.focus({ preventScroll: true });
			}
			setPending(null);
		} else if (changed) current.current.onCaret(draft.text.length);
	}, [draft, meta, pending]);

	useLayoutEffect(() => {
		const view = instance.current?.view;
		if (!view) return;
		const doc = view.state.doc;
		const decorations = DecorationSet.create(
			doc,
			highlights.map(({ from, to, attrs }) =>
				Decoration.inline(toDocPos(draft, from, -1), toDocPos(draft, to, 1), attrs),
			),
		);
		view.setProps({
			attributes,
			editable: () => !readOnly,
			decorations: (state) => (state.doc === doc ? decorations : null),
		});
	}, [attributes, draft, highlights, readOnly]);

	const selection = useCallback(() => {
		const view = instance.current?.view;
		if (!view?.hasFocus()) return null;
		const { doc, selection } = view.state;
		const value = readComposerDoc(doc);
		return { start: toTextOffset(value, selection.from), end: toTextOffset(value, selection.to) };
	}, []);
	const pasteText = useCallback((text: string) => {
		const view = instance.current?.view;
		if (!view?.editable || current.current.dictating) return;
		view.focus();
		pasteComposerText(view, text);
	}, []);
	return { host, field, select, selection, pasteText };
}
