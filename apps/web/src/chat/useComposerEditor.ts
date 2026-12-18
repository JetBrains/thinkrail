import { useT } from "@thinkrail/locales/react";
import { isApplePlatform, isImeComposing } from "@thinkrail/ui/keyboard";
import { Editor } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { registerDictationEditor } from "@/speech";
import {
	type ComposerCodeAction,
	type ComposerCodeInfo,
	composerCodeAction,
	composerCodeInfos,
	composerCodeText,
} from "./composerCode";
import { claimsEnter, liveKeyOf, runLiveKey } from "./composerContext";
import {
	COMPOSER_EDITOR_OPTIONS,
	composerDOMRange,
	composerExtensions,
	pasteComposerText,
} from "./composerDocument";
import { type ComposerDraft, sameDraft } from "./composerDraft";
import {
	COMPOSER_FORMATS,
	type ComposerFormat,
	type ComposerFormatState,
	composerFormatState,
	formatComposer,
} from "./composerFormat";
import {
	COMPOSER_STRUCTURE,
	COMPOSER_SYNC,
	type ComposerSourceChange,
	composerMeta,
	composerMetaHistory,
	withComposerMeta,
} from "./composerHistory";
import {
	COMPOSER_INSERTS,
	type ComposerInsert,
	composerInsertState,
	insertComposer,
} from "./composerInsert";
import { type ComposerSnapshot, restoredSelection } from "./composerLayer";
import { markdownCodeAt, markdownSuppressed, suppressMarkdown } from "./composerMarkdown";
import { setPropsWithNativeSelection } from "./composerNativeSelection";
import { convertPaste, dismissPaste, type PasteConversion, pasteOfferOf } from "./composerPaste";
import {
	composerContent,
	normalizeComposerDraft,
	readComposerDoc,
	replaceComposerDraft,
	replaceComposerRange,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import { draftEnd, isLiveMarkdown, resetComposerState, setLiveMarkdown } from "./composerStructure";
import {
	atLiveTableGap,
	type ComposerTableAction,
	type ComposerTableFocus,
	composerTableAction,
	composerTableFocus,
	tableGapPrefix,
	tableGapPrefixAt,
} from "./composerTableEdit";

export interface ComposerHighlight {
	from: number;
	to: number;
	attrs: Record<string, string>;
}

export interface ComposerPasteState {
	code: boolean;
	markdown: boolean;
}

export interface ComposerCodeHeader {
	key: string;
	element: HTMLElement;
	info: ComposerCodeInfo;
}

interface EditorProps<M> {
	draft: ComposerDraft;
	meta: M;
	editMeta: (
		meta: NonNullable<M>,
		before: ComposerDraft,
		after: ComposerDraft,
		changed: readonly ComposerSourceChange[] | number,
	) => M;
	attributes: Record<string, string>;
	highlights: readonly ComposerHighlight[];
	readOnly: boolean;
	dictating: boolean;
	liveMarkdown: boolean;
	liveParagraph: () => boolean;
	onInput: (draft: ComposerDraft, caret: number, meta: M) => void;
	onCaret: (caret: number) => void;
	onKeyDown: (event: KeyboardEvent) => void;
}

function sameFocus(a: ComposerTableFocus | null, b: ComposerTableFocus | null): boolean {
	return (
		a === b ||
		(!!a &&
			!!b &&
			a.row === b.row &&
			a.column === b.column &&
			a.columns === b.columns &&
			a.align === b.align)
	);
}

const headerKeys = new WeakMap<HTMLElement, string>();
let headerCount = 0;

function codeHeaders(view: EditorView): ComposerCodeHeader[] {
	return composerCodeInfos(view.state).flatMap((info) => {
		const element = view.nodeDOM(info.pos)?.firstChild;
		if (!(element instanceof HTMLElement)) return [];
		let key = headerKeys.get(element);
		if (!key) {
			key = String(++headerCount);
			headerKeys.set(element, key);
		}
		return [{ key, element, info }];
	});
}

type TextRange = { from: number; to: number };

function sameRange(a: TextRange | null, b: TextRange | null): boolean {
	return a === b || (!!a && !!b && a.from === b.from && a.to === b.to);
}

const BAR_GAP = 4;

const clamp = (value: number, low: number, high: number) =>
	Math.min(Math.max(value, low), Math.max(low, high));

function selectionLine(view: EditorView) {
	const { from, to } = view.state.selection;
	const field = view.dom.getBoundingClientRect();
	return {
		top: clamp(view.coordsAtPos(from, 1).top, field.top, field.bottom),
		bottom: clamp(view.coordsAtPos(to, -1).bottom, field.top, field.bottom),
	};
}

function placeOverlay(overlay: HTMLElement, view: EditorView): void {
	const frame = overlay.offsetParent;
	if (!(frame instanceof HTMLElement)) return;
	const { style } = overlay;
	const bounds = frame.getBoundingClientRect();
	const { top, bottom } = selectionLine(view);
	const above = top - bounds.top - 2 * BAR_GAP;
	const below = bounds.bottom - bottom - 2 * BAR_GAP;
	const up = above > below;
	style.top = up ? "" : `${bottom + BAR_GAP - bounds.top}px`;
	style.bottom = up ? `${bounds.bottom - top + BAR_GAP}px` : "";
	style.maxHeight = `${Math.max(0, up ? above : below)}px`;
}

function scrollField(view: EditorView, top: number): void {
	view.dom.scrollTop = top;
}

function samePaste(a: ComposerPasteState | null, b: ComposerPasteState | null): boolean {
	return a === b || (!!a && !!b && a.code === b.code && a.markdown === b.markdown);
}

const NO_FORMAT: ComposerFormatState = { pressed: [], disabled: COMPOSER_FORMATS };

function sameFormat(a: ComposerFormatState, b: ComposerFormatState): boolean {
	const same = (x: readonly ComposerFormat[], y: readonly ComposerFormat[]) =>
		x.length === y.length && x.every((format, index) => format === y[index]);
	return a === b || (same(a.pressed, b.pressed) && same(a.disabled, b.disabled));
}

function sameHeaders(a: readonly ComposerCodeHeader[], b: readonly ComposerCodeHeader[]): boolean {
	return (
		a.length === b.length &&
		a.every(({ element, info }, index) => {
			const other = b[index];
			return (
				element === other?.element &&
				info.language === other.info.language &&
				info.label === other.info.label &&
				info.suggestion === other.info.suggestion &&
				info.collapsed === other.info.collapsed &&
				info.active === other.info.active
			);
		})
	);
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
	const [table, setTable] = useState<ComposerTableFocus | null>(null);
	const [enterKey, setEnterKey] = useState(false);
	const [format, setFormat] = useState(NO_FORMAT);
	const [inlineCode, setInlineCode] = useState<TextRange | null>(null);
	const [headers, setHeaders] = useState<readonly ComposerCodeHeader[]>([]);
	const [paste, setPaste] = useState<ComposerPasteState | null>(null);
	const kept = useRef(false);
	const overlay = useRef<{ element: HTMLElement; frame: ResizeObserver } | null>(null);
	const placeOverlays = useCallback(() => {
		const view = instance.current?.view;
		if (!view || view.isDestroyed || !overlay.current) return;
		placeOverlay(overlay.current.element, view);
	}, []);
	const overlayAnchor = useCallback(
		(element: HTMLElement | null) => {
			overlay.current?.frame.disconnect();
			overlay.current = null;
			const frame = element?.offsetParent;
			if (!element || !frame) return;
			overlay.current = { element, frame: new ResizeObserver(placeOverlays) };
			overlay.current.frame.observe(frame);
			placeOverlays();
		},
		[placeOverlays],
	);
	const syncFocus = useCallback(
		(view: EditorView) => {
			const { state } = view;
			const nextTable = composerTableFocus(state);
			setTable((previous) => (sameFocus(previous, nextTable) ? previous : nextTable));
			setEnterKey(claimsEnter(state));
			const nextFormat = composerFormatState(state);
			setFormat((previous) => (sameFormat(previous, nextFormat) ? previous : nextFormat));
			const code = markdownCodeAt(state, state.selection.head);
			const nextCode = code && {
				from: toTextOffset(state.doc, code.from),
				to: toTextOffset(state.doc, code.to),
			};
			setInlineCode((previous) => (sameRange(previous, nextCode) ? previous : nextCode));
			const nextHeaders = codeHeaders(view);
			setHeaders((previous) => (sameHeaders(previous, nextHeaders) ? previous : nextHeaders));
			const offer = pasteOfferOf(state);
			const nextPaste =
				offer && (offer.code || offer.markdown !== null)
					? { code: offer.code !== null, markdown: offer.markdown !== null }
					: null;
			setPaste((previous) => (samePaste(previous, nextPaste) ? previous : nextPaste));
			placeOverlays();
		},
		[placeOverlays],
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
				composerMetaHistory<M>((meta, before, after, changed) =>
					current.current.editMeta(meta, readComposerDoc(before), readComposerDoc(after), changed),
				),
			],
			...COMPOSER_EDITOR_OPTIONS,
			editorProps: {
				handleDOMEvents: {
					keydown: (view, event) => {
						if (current.current.dictating || isImeComposing(event) || view.composing) return true;
						const gap = view.state.selection instanceof GapCursor;
						if (
							!gap &&
							(event.key === "Escape" || event.metaKey || event.ctrlKey || event.altKey)
						) {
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
					beforeinput: (view, event) => {
						if (event.inputType !== "insertParagraph" || !event.cancelable || event.isComposing)
							return false;
						if (view.composing || current.current.dictating || !view.editable) return false;
						if (!view.hasFocus() || !current.current.liveParagraph()) return false;
						if (atLiveTableGap(view.state)) return false;
						const range = composerDOMRange(view, event.getTargetRanges()[0]);
						const { selection, doc } = view.state;
						if (range && (range.from !== selection.from || range.to !== selection.to))
							view.dispatch(
								view.state.tr.setSelection(TextSelection.create(doc, range.from, range.to)),
							);
						if (!runLiveKey(view, "Enter")) return false;
						event.preventDefault();
						return true;
					},
					focus: (view) => {
						if (kept.current) {
							kept.current = false;
							view.focus();
						}
						return false;
					},
					mousedown: () => {
						kept.current = false;
						return false;
					},
					paste: (_view, event) => current.current.dictating || event.defaultPrevented,
					drop: (_view, event) => current.current.dictating || event.defaultPrevented,
					cut: (_view, event) => current.current.dictating || event.defaultPrevented,
				},
			},
			onTransaction: ({ editor, transaction, appendedTransactions }) => {
				syncFocus(editor.view);
				const all = [transaction, ...appendedTransactions];
				const edited = all.some((tr) => tr.docChanged && !tr.getMeta(COMPOSER_STRUCTURE));
				if (transaction.getMeta(COMPOSER_SYNC)) return;
				if (!edited && !all.some((tr) => tr.selectionSet || tr.docChanged)) return;
				const { doc, selection } = editor.state;
				const offset = toTextOffset(doc, selection.from);
				if (edited)
					current.current.onInput(readComposerDoc(doc), offset, composerMeta(editor.state));
				else current.current.onCaret(offset);
			},
		});
		instance.current = editor;
		field.current = editor.view.dom;
		syncFocus(editor.view);
		const resized = new ResizeObserver(placeOverlays);
		resized.observe(editor.view.dom);
		editor.view.dom.addEventListener("scroll", placeOverlays, { passive: true });
		const unregister = registerDictationEditor(editor.view.dom, () => {
			const { selection, doc } = editor.state;
			const draft = readComposerDoc(doc);
			const from = toTextOffset(doc, selection.from);
			let to = toTextOffset(doc, selection.to);
			let expected = doc;
			const prefix = selection.empty ? tableGapPrefix(editor.state, selection.from) : "";
			return {
				before: draft.text.slice(0, from) + prefix,
				after: draft.text.slice(to),
				replace(text, caret) {
					if (editor.isDestroyed || current.current.readOnly || editor.state.doc !== expected)
						return;
					const lead = text ? prefix : "";
					const tr = replaceComposerRange(editor.state.tr, from, to, lead + text);
					if (editor.view.hasFocus())
						tr.setSelection(
							TextSelection.create(tr.doc, toDocPos(tr.doc, from + lead.length + caret)),
						).scrollIntoView();
					editor.view.dispatch(tr);
					to = from + lead.length + text.length;
					expected = editor.state.doc;
				},
			};
		});
		return () => {
			unregister();
			resized.disconnect();
			editor.view.dom.removeEventListener("scroll", placeOverlays);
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

	const { draft, meta, attributes, highlights, readOnly, liveMarkdown } = props;
	useLayoutEffect(() => {
		const editor = instance.current;
		if (!editor) return;
		const { view, state, schema } = editor;
		const next = normalizeComposerDraft(draft);
		const changed = !sameDraft(readComposerDoc(state.doc), next);
		if (changed && (!pending || !next.text)) {
			const live = current.current.liveMarkdown;
			view.updateState(resetComposerState(state, composerContent(schema, next), live));
			syncFocus(view);
		} else if (changed) {
			const tr = closeHistory(replaceComposerDraft(state.tr, next));
			view.dispatch(withComposerMeta(state, tr, meta).setMeta(COMPOSER_SYNC, true));
			view.dispatch(closeHistory(view.state.tr));
		}
		if (composerMeta(view.state) !== meta) {
			const tr = withComposerMeta(view.state, view.state.tr, meta).setMeta("addToHistory", false);
			view.dispatch(tr.setMeta(COMPOSER_SYNC, true));
		}
		if (pending) {
			const { start, end, focus } = pending;
			const { doc } = view.state;
			const from = toDocPos(doc, start);
			const selection =
				start === end && start === toTextOffset(doc, doc.content.size)
					? draftEnd(doc, isLiveMarkdown(view.state))
					: TextSelection.create(doc, from, start === end ? from : toDocPos(doc, end, 1));
			view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
			if (focus) {
				if (view.editable) view.focus();
				else view.dom.focus({ preventScroll: true });
			}
			setPending(null);
		} else if (changed)
			current.current.onCaret(toTextOffset(view.state.doc, view.state.selection.from));
	}, [draft, meta, pending, syncFocus]);

	useLayoutEffect(() => {
		const view = instance.current?.view;
		if (view && isLiveMarkdown(view.state) !== liveMarkdown)
			view.dispatch(setLiveMarkdown(view.state.tr, liveMarkdown));
	});

	useLayoutEffect(() => {
		const view = instance.current?.view;
		if (!view) return;
		const doc = view.state.doc;
		const decorations = DecorationSet.create(
			doc,
			highlights.map(({ from, to, attrs }) =>
				Decoration.inline(toDocPos(doc, from, -1), toDocPos(doc, to, 1), attrs),
			),
		);
		setPropsWithNativeSelection(view, {
			attributes,
			editable: () => !readOnly,
			decorations: (state) => (state.doc === doc ? decorations : null),
		});
		const tinted = highlights.length > 0;
		if (markdownSuppressed(view.state) !== tinted)
			view.dispatch(suppressMarkdown(view.state.tr, tinted));
	}, [attributes, draft, highlights, readOnly]);

	const selection = useCallback(() => {
		const view = instance.current?.view;
		if (!view?.hasFocus()) return null;
		const { doc, selection } = view.state;
		return { start: toTextOffset(doc, selection.from), end: toTextOffset(doc, selection.to) };
	}, []);
	const gapPrefix = useCallback((offset: number) => {
		const view = instance.current?.view;
		return view ? tableGapPrefixAt(view.state, offset) : "";
	}, []);
	const pasteText = useCallback((text: string) => {
		const view = instance.current?.view;
		if (!view?.editable || current.current.dictating) return;
		view.focus();
		pasteComposerText(view, text);
	}, []);
	const liveKey = useCallback((event: KeyboardEvent) => {
		const view = instance.current?.view;
		const key = liveKeyOf(event);
		return !!view?.editable && key !== null && runLiveKey(view, key);
	}, []);
	const blockAction = useCallback((act: (state: EditorState) => Transaction | null) => {
		const view = instance.current?.view;
		if (!view?.editable || current.current.dictating) return;
		const tr = act(view.state);
		if (!tr) return;
		view.dispatch(closeHistory(tr));
		view.dispatch(closeHistory(view.state.tr));
	}, []);
	const tableAction = useCallback(
		(action: ComposerTableAction) => blockAction((state) => composerTableAction(state, action)),
		[blockAction],
	);
	const formatAction = useCallback(
		(kind: ComposerFormat) => blockAction((state) => formatComposer(state, kind)),
		[blockAction],
	);
	const pasteAction = useCallback(
		(kind: PasteConversion) => blockAction((state) => convertPaste(state, kind)),
		[blockAction],
	);
	const insertAction = useCallback(
		(kind: ComposerInsert) => {
			if (!instance.current?.view.composing) blockAction((state) => insertComposer(state, kind));
		},
		[blockAction],
	);
	const insertState = useCallback((session: boolean) => {
		const view = instance.current?.view;
		return view ? composerInsertState(view.state, session) : COMPOSER_INSERTS;
	}, []);
	const pasteDismiss = useCallback(() => {
		const view = instance.current?.view;
		const tr = view && dismissPaste(view.state);
		if (tr) view.dispatch(tr);
	}, []);
	const codePos = useCallback((element: HTMLElement) => {
		const view = instance.current?.view;
		const header = view && codeHeaders(view).find((candidate) => candidate.element === element);
		return header ? header.info.pos : null;
	}, []);
	const codeAction = useCallback(
		(element: HTMLElement, action: ComposerCodeAction) =>
			blockAction((state) => {
				const pos = codePos(element);
				return pos === null ? null : composerCodeAction(state, pos, action);
			}),
		[blockAction, codePos],
	);
	const codeText = useCallback(
		(element: HTMLElement) => {
			const view = instance.current?.view;
			const pos = codePos(element);
			return view && pos !== null ? (composerCodeText(view.state, pos) ?? "") : "";
		},
		[codePos],
	);
	const refocus = useCallback(() => instance.current?.view.focus(), []);
	const keepSelection = useCallback(() => {
		kept.current = true;
	}, []);
	const snapshot = useCallback((): ComposerSnapshot | null => {
		const view = instance.current?.view;
		return view
			? { doc: view.state.doc, selection: view.state.selection, scroll: view.dom.scrollTop }
			: null;
	}, []);
	const restore = useCallback((saved: ComposerSnapshot) => {
		const view = instance.current?.view;
		const selection = view && restoredSelection(view.state, saved);
		if (!view || !selection) return false;
		if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection));
		return true;
	}, []);
	const reveal = useCallback(() => {
		const view = instance.current?.view;
		view?.dispatch(view.state.tr.scrollIntoView());
	}, []);
	const scrollTo = useCallback((top: number) => {
		const view = instance.current?.view;
		if (view) scrollField(view, top);
	}, []);
	return {
		host,
		field,
		select,
		selection,
		gapPrefix,
		pasteText,
		liveKey,
		table,
		tableAction,
		enterKey,
		format,
		formatAction,
		insertAction,
		insertState,
		overlayAnchor,
		paste,
		pasteAction,
		pasteDismiss,
		inlineCode,
		codeHeaders: headers,
		codeAction,
		codeText,
		refocus,
		keepSelection,
		snapshot,
		restore,
		reveal,
		scrollTo,
	};
}
