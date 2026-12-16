import { t as translate } from "@thinkrail/locales/react";
import { Extension, type Extensions, Node } from "@tiptap/core";
import { selectAll } from "@tiptap/pm/commands";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
	type Command,
	type EditorState,
	Plugin,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import type { EditorView, NodeView } from "@tiptap/pm/view";

import type { ComposerChip } from "@/store";
import { composerChunksPlugin } from "./composerChunks";
import { type CodeTokenDeps, composerCodeTokensPlugin } from "./composerCodeTokens";
import { composerContextPlugin } from "./composerContext";
import { editDraft } from "./composerDraft";
import { composerMarkdownPlugin } from "./composerMarkdown";
import type { ComposerMathDeps } from "./composerMath";
import { composerPastePlugin, offerPaste, type PasteConvert } from "./composerPaste";
import {
	COMPOSER_CELL,
	COMPOSER_CHIP,
	COMPOSER_CODE,
	COMPOSER_LINE,
	COMPOSER_ROW,
	COMPOSER_SYNTAX,
	COMPOSER_TABLE,
	chipText,
	composerSliceText,
	isComposerChip,
	isTableTextblock,
	readComposerDoc,
	replaceComposerDraft,
	replaceComposerSource,
	selectionWithinTextblock,
	toDocPos,
	toTextOffset,
	withinTextblock,
} from "./composerSource";
import {
	composerPresentationPlugin,
	composerStructurePlugin,
	finalTableGap,
	isLiveMarkdown,
	showsTableSource,
	startGapComposition,
} from "./composerStructure";
import {
	atLiveTableGap,
	enterTableGap,
	leaveTableGap,
	liveGridRange,
	liveGridReplace,
	tableGapPrefix,
	typedCellText,
} from "./composerTableEdit";

type ComposerChipKind = ComposerChip["kind"];

const COMPOSER_BLOCK = "composerBlock";
const PASTE_COLLAPSE_LINES = 10;
const PASTE_COLLAPSE_LENGTH = 1000;

export const COMPOSER_EDITOR_OPTIONS = {
	injectCSS: false,
	enableInputRules: false,
	enablePasteRules: false,
	enableCoreExtensions: { keymap: false },
} as const;

type ComposerViewLike = Pick<EditorView, "state" | "dispatch"> &
	Partial<Pick<EditorView, "endOfTextblock">>;

const CHIP_BASE = "inline cursor-pointer rounded-sm border px-4 align-baseline transition-colors";
const CHIP_TONE: Record<ComposerChipKind, string> = {
	file: "border-primary-soft bg-primary-subtle text-primary hover:border-primary-muted hover:bg-control-soft-primary-bg-hovered",
	paste:
		"border-border-default bg-container-elevated-bg text-text-default hover:bg-control-bg-hovered",
};

export function normalizeLineEndings(text: string): string {
	return text.replace(/\r\n?/g, "\n");
}

export function isLongPaste(text: string): boolean {
	return text.length > PASTE_COLLAPSE_LENGTH || text.split("\n").length > PASTE_COLLAPSE_LINES;
}

function crossesTextblocks(state: EditorState, range?: { from: number; to: number }): boolean {
	return range
		? !withinTextblock(state.doc, range.from, range.to)
		: !selectionWithinTextblock(state.selection);
}

type ComposerRange = { from: number; to: number };

function replaceAcross(
	state: EditorState,
	from: number,
	to: number,
	text: string,
	chips?: readonly ComposerChip[],
	literal = false,
): Transaction {
	const chip = chips?.length === 1 ? chips[0] : undefined;
	const whole = !chips?.length || (chip?.from === 0 && chip.to === text.length);
	const content = chip ? state.schema.node(COMPOSER_CHIP, { kind: chip.kind, text }) : text;
	const grid = literal || !whole ? null : liveGridReplace(state, from, to, content);
	if (grid) return grid;
	const { doc } = state;
	return replaceComposerSource(state, toTextOffset(doc, from), toTextOffset(doc, to), text, chips);
}

function insertAtTableGap(
	state: EditorState,
	{ from, to }: ComposerRange,
	text: string,
	chips: readonly ComposerChip[] = [],
	literal = false,
): Transaction | null {
	const prefix = from === to ? tableGapPrefix(state, from) : "";
	if (!prefix) return null;
	const lead = literal && text === "\n" ? "" : prefix;
	const at = toTextOffset(state.doc, from);
	const moved = chips.map((chip) => ({
		...chip,
		from: chip.from + lead.length,
		to: chip.to + lead.length,
	}));
	return replaceComposerSource(state, at, at, lead + text, moved);
}

export function insertComposerText(
	state: EditorState,
	text: string,
	range?: ComposerRange,
	literal = false,
): Transaction {
	const gap = insertAtTableGap(state, range ?? state.selection, text, [], literal);
	if (gap) return gap;
	if (crossesTextblocks(state, range)) {
		const { from, to } = range ?? state.selection;
		return replaceAcross(state, from, to, text, undefined, literal);
	}
	const tr = state.tr;
	if (!range) return text ? tr.insertText(text) : tr.deleteSelection();
	tr.insertText(text, range.from, range.to);
	return tr.setSelection(TextSelection.create(tr.doc, range.from + text.length));
}

export function insertComposerChip(
	state: EditorState,
	chip: { kind: ComposerChipKind; text: string },
	range?: ComposerRange,
): Transaction {
	const chips = [{ kind: chip.kind, from: 0, to: chip.text.length }];
	const gap = insertAtTableGap(state, range ?? state.selection, chip.text, chips);
	if (gap) return gap;
	if (crossesTextblocks(state, range)) {
		const { from, to } = range ?? state.selection;
		return replaceAcross(state, from, to, chip.text, chips);
	}
	const node = state.schema.node(COMPOSER_CHIP, { kind: chip.kind, text: chip.text });
	const tr = state.tr;
	if (!range) return tr.replaceSelectionWith(node, false);
	tr.replaceWith(range.from, range.to, node);
	return tr.setSelection(TextSelection.create(tr.doc, range.from + 1));
}

function typeComposerText(view: ComposerViewLike, text: string, range: ComposerRange): boolean {
	const { state } = view;
	const gap = insertAtTableGap(state, range, text);
	if (gap) {
		view.dispatch(gap.scrollIntoView());
		return true;
	}
	const typed = typedCellText(state, range.from, text);
	if (withinTextblock(state.doc, range.from, range.to)) {
		if (typed === text) return false;
		view.dispatch(insertComposerText(state, typed, range).scrollIntoView());
		return true;
	}
	view.dispatch(replaceAcross(state, range.from, range.to, typed).scrollIntoView());
	return true;
}

function pasteTransaction(
	state: EditorState,
	raw: string,
	html: string | null,
): Transaction | null {
	const text = normalizeLineEndings(raw);
	if (!text) return null;
	const folded = isLongPaste(text);
	const tr = folded
		? insertComposerChip(state, { kind: "paste", text })
		: insertComposerText(state, text);
	return offerPaste(state, tr, text, folded, html)
		.scrollIntoView()
		.setMeta("paste", true)
		.setMeta("uiEvent", "paste");
}

function revealChipTransaction(state: EditorState, pos: number): Transaction | null {
	const node = state.doc.nodeAt(pos);
	if (!isComposerChip(node)) return null;
	const text = chipText(node);
	const tr = state.tr.replaceWith(pos, pos + 1, state.schema.text(text));
	return tr.setSelection(TextSelection.create(tr.doc, pos + text.length)).scrollIntoView();
}

function chipBeside(state: EditorState, dir: -1 | 1): number | null {
	const { selection } = state;
	if (!(selection instanceof TextSelection) || !selection.$cursor) return null;
	const $cursor = selection.$cursor;
	const node = dir < 0 ? $cursor.nodeBefore : $cursor.nodeAfter;
	if (!isComposerChip(node)) return null;
	return dir < 0 ? $cursor.pos - 1 : $cursor.pos;
}

export function chipNearSelection(state: EditorState): number | null {
	const { from, to } = state.selection;
	if (to - from === 1 && isComposerChip(state.doc.nodeAt(from))) return from;
	return chipBeside(state, -1) ?? chipBeside(state, 1);
}

function dispatchIsolated(view: ComposerViewLike, tr: Transaction): void {
	view.dispatch(closeHistory(tr));
	view.dispatch(closeHistory(view.state.tr));
}

export function revealComposerChip(view: ComposerViewLike, pos: number): boolean {
	const tr = revealChipTransaction(view.state, pos);
	if (!tr) return false;
	dispatchIsolated(view, tr);
	return true;
}

function revealChipNearCaret(view: ComposerViewLike): boolean {
	const pos = chipNearSelection(view.state);
	return pos !== null && revealComposerChip(view, pos);
}

export function pasteComposerText(
	view: ComposerViewLike,
	raw: string,
	html: string | null = null,
): boolean {
	const tr = pasteTransaction(view.state, raw, html);
	if (!tr) return false;
	dispatchIsolated(view, tr);
	return true;
}

function moveOverChip(dir: -1 | 1, extend: boolean): (view: ComposerViewLike) => boolean {
	return ({ state, dispatch }) => {
		const { selection } = state;
		if (!(selection instanceof TextSelection)) return false;
		if (!extend && !selection.empty) return false;
		const $head = selection.$head;
		const node = dir < 0 ? $head.nodeBefore : $head.nodeAfter;
		if (!isComposerChip(node)) return false;
		const head = $head.pos + dir;
		const anchor = extend ? selection.anchor : head;
		dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)).scrollIntoView());
		return true;
	};
}

function deleteChip(dir: -1 | 1): (view: ComposerViewLike) => boolean {
	return (view) => {
		const pos = chipBeside(view.state, dir);
		if (pos === null) return false;
		dispatchIsolated(view, view.state.tr.delete(pos, pos + 1).scrollIntoView());
		return true;
	};
}

function neighbourRange(offset: number, dir: -1 | 1, state: EditorState) {
	const { text, chips } = readComposerDoc(state.doc);
	if (dir < 0 ? offset <= 0 : offset >= text.length) return null;
	const chip = chips.find((c) => (dir < 0 ? c.to === offset : c.from === offset));
	if (chip) return { from: chip.from, to: chip.to };
	const code = text.codePointAt(dir < 0 ? offset - 2 : offset) ?? 0;
	const width = code > 0xffff && (dir > 0 || offset >= 2) ? 2 : 1;
	return dir < 0 ? { from: offset - width, to: offset } : { from: offset, to: offset + width };
}

function editAtEdge(dir: -1 | 1): (view: ComposerViewLike) => boolean {
	return (view) => {
		const { state } = view;
		const { selection, doc } = state;
		if (atLiveTableGap(state)) {
			const tr = dir < 0 ? leaveTableGap(state) : null;
			if (tr) view.dispatch(tr);
			return true;
		}
		if (!selection.empty) {
			if (selectionWithinTextblock(selection)) return false;
			view.dispatch(replaceAcross(state, selection.from, selection.to, "").scrollIntoView());
			return true;
		}
		const $caret = selection.$from;
		if (!$caret.parent.isTextblock) return false;
		const edge = dir < 0 ? 0 : $caret.parent.content.size;
		if ($caret.parentOffset !== edge) return false;
		const inTable = isTableTextblock($caret.parent);
		const range = neighbourRange(toTextOffset(doc, $caret.pos), dir, state);
		if (!range) return inTable;
		const besideTable = doc.maybeChild($caret.index(0) + dir)?.type.name === COMPOSER_TABLE;
		if ((inTable || besideTable) && !showsTableSource(state, $caret.pos)) return true;
		view.dispatch(replaceComposerSource(state, range.from, range.to, "").scrollIntoView());
		return true;
	};
}

function deleteBackward(view: ComposerViewLike): boolean {
	return deleteChip(-1)(view) || editAtEdge(-1)(view);
}

function deleteForward(view: ComposerViewLike): boolean {
	return deleteChip(1)(view) || editAtEdge(1)(view);
}

export function deleteComposerWord(
	view: ComposerViewLike,
	dir: -1 | 1,
	caret: number,
	target: { from: number; to: number } | undefined,
): boolean {
	const { doc } = view.state;
	const $caret = doc.resolve(caret);
	if (isComposerChip(dir < 0 ? $caret.nodeBefore : $caret.nodeAfter)) {
		const pos = dir < 0 ? caret - 1 : caret;
		const tr = view.state.tr.delete(pos, pos + 1);
		dispatchIsolated(view, tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView());
		return true;
	}
	if (!target) return false;
	const far = dir < 0 ? Math.min(target.from, target.to) : Math.max(target.from, target.to);
	const [from, to] = dir < 0 ? [Math.max(0, far - 1), caret] : [caret, far + 1];
	if (from >= to) return false;
	let chip: number | null = null;
	doc.nodesBetween(from, Math.min(to, doc.content.size), (node, pos) => {
		if (isComposerChip(node) && (chip === null || (dir < 0 ? pos > chip : pos < chip))) chip = pos;
		return true;
	});
	if (chip === null) return false;
	const [start, end] = dir < 0 ? [chip + 1, caret] : [caret, chip];
	const tr = view.state.tr.delete(start, end);
	view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start)).scrollIntoView());
	return true;
}

function syncCaret(view: ComposerViewLike, pos: number): void {
	const { state } = view;
	if (state.selection.empty && state.selection.from === pos) return;
	view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos)));
}

function insertNewline({ state, dispatch }: ComposerViewLike): boolean {
	dispatch(insertComposerText(state, "\n", undefined, true).scrollIntoView());
	return true;
}

function leaveGap(view: ComposerViewLike): boolean {
	if (!atLiveTableGap(view.state)) return false;
	const tr = leaveTableGap(view.state);
	if (tr) view.dispatch(tr);
	return true;
}

function intoGap(dir: "right" | "down"): (view: ComposerViewLike) => boolean {
	return (view) => {
		if (atLiveTableGap(view.state)) return true;
		const { $head } = view.state.selection;
		const end =
			dir === "right"
				? $head.parentOffset === $head.parent.content.size
				: (view.endOfTextblock?.("down") ?? false);
		const tr = enterTableGap(view.state, end, dir === "right");
		if (!tr) return false;
		view.dispatch(tr);
		return true;
	};
}

export const composerKeyBindings: Readonly<Record<string, (view: ComposerViewLike) => boolean>> = {
	"Mod-z": ({ state, dispatch }) => undo(state, dispatch),
	"Shift-Mod-z": ({ state, dispatch }) => redo(state, dispatch),
	"Mod-y": ({ state, dispatch }) => redo(state, dispatch),
	"Mod-a": ({ state, dispatch }) => selectAll(state, dispatch),
	Enter: insertNewline,
	"Shift-Enter": insertNewline,
	"Mod-Enter": () => true,
	F2: revealChipNearCaret,
	Backspace: deleteBackward,
	"Shift-Backspace": deleteBackward,
	Delete: deleteForward,
	"Mod-Backspace": deleteBackward,
	"Alt-Backspace": deleteBackward,
	"Mod-Delete": deleteForward,
	"Alt-Delete": deleteForward,
	ArrowLeft: (view) => leaveGap(view) || moveOverChip(-1, false)(view),
	ArrowRight: (view) => moveOverChip(1, false)(view) || intoGap("right")(view),
	ArrowUp: leaveGap,
	ArrowDown: intoGap("down"),
	"Shift-ArrowLeft": moveOverChip(-1, true),
	"Shift-ArrowRight": moveOverChip(1, true),
};

function selectedSource(state: EditorState): ComposerRange {
	const { selection, doc } = state;
	const { from, to } = liveGridRange(state, selection.from, selection.to) ?? selection;
	return { from: toTextOffset(doc, from), to: toTextOffset(doc, to) };
}

function selectedText(state: EditorState): string {
	const { from, to } = selectedSource(state);
	return readComposerDoc(state.doc).text.slice(from, to);
}

function writePlainText(view: EditorView, event: ClipboardEvent): boolean {
	const { selection } = view.state;
	if (selection.empty || !event.clipboardData) return false;
	event.clipboardData.clearData();
	event.clipboardData.setData("text/plain", selectedText(view.state));
	event.preventDefault();
	return true;
}

export function composerDOMRange(view: EditorView, target?: StaticRange) {
	const selection = view.dom.ownerDocument.getSelection();
	const range = target ?? (selection?.rangeCount ? selection.getRangeAt(0) : null);
	if (!range || !view.dom.contains(range.startContainer) || !view.dom.contains(range.endContainer))
		return;
	const { doc } = view.state;
	const pos = (node: globalThis.Node, offset: number) =>
		toDocPos(doc, toTextOffset(doc, view.posAtDOM(node, offset)));
	return {
		from: pos(range.startContainer, range.startOffset),
		to: pos(range.endContainer, range.endOffset),
	};
}

const SOURCE_EDITS = new Set([
	"insertText",
	"insertReplacementText",
	"insertFromYank",
	"deleteContent",
	"deleteContentBackward",
	"deleteContentForward",
]);

export function moveDraggedText(view: ComposerViewLike, at: number): boolean {
	const { state } = view;
	const { selection, doc } = state;
	const inLine = (pos: number) => doc.resolve(pos).parent.type.name === COMPOSER_LINE;
	if (selectionWithinTextblock(selection) && inLine(selection.from) && inLine(at)) return false;
	const { from, to } = selectedSource(state);
	const drop = toTextOffset(doc, at);
	if (drop >= from && drop <= to) return true;
	const draft = readComposerDoc(doc);
	const text = draft.text.slice(from, to);
	const prefix = tableGapPrefix(state, at);
	const shift = prefix.length - from;
	const chips = draft.chips
		.filter((chip) => chip.from >= from && chip.to <= to)
		.map((chip) => ({ kind: chip.kind, from: chip.from + shift, to: chip.to + shift }));
	const grid = liveGridReplace(state, selection.from, selection.to, "");
	const removed = grid ?? replaceComposerDraft(state.tr, editDraft(draft, from, to, ""));
	const target = grid
		? toTextOffset(grid.doc, grid.mapping.map(at))
		: drop > to
			? drop - text.length
			: drop;
	const next = editDraft(readComposerDoc(removed.doc), target, target, prefix + text, chips);
	const tr = replaceComposerDraft(removed, next);
	const start = target + prefix.length;
	tr.setSelection(
		TextSelection.create(tr.doc, toDocPos(tr.doc, start), toDocPos(tr.doc, start + text.length)),
	);
	dispatchIsolated(view, tr.scrollIntoView().setMeta("uiEvent", "drop"));
	return true;
}

function isLineBreakInput(event: InputEvent): boolean {
	return (
		event.inputType === "insertParagraph" ||
		event.inputType === "insertLineBreak" ||
		(event.inputType === "insertText" && /[\r\n]/.test(event.data ?? ""))
	);
}

function insertionAfterBreakPlugin(): Plugin {
	let afterBreak = false;
	return new Plugin({
		props: {
			handleDOMEvents: {
				beforeinput(view, event) {
					const { data } = event;
					if (!afterBreak || event.inputType !== "insertText" || !data) return false;
					if (event.isComposing || view.composing || event.defaultPrevented) return false;
					if (!event.cancelable || !view.editable) return false;
					const range = composerDOMRange(view, event.getTargetRanges()[0]) ?? view.state.selection;
					event.preventDefault();
					if (!typeComposerText(view, data, range))
						view.dispatch(insertComposerText(view.state, data, range).scrollIntoView());
					return true;
				},
			},
		},
		view(view) {
			const settle = (event: Event) => {
				afterBreak =
					event instanceof InputEvent &&
					event.type === "beforeinput" &&
					event.defaultPrevented &&
					isLineBreakInput(event);
			};
			const types = ["beforeinput", "keydown", "compositionstart", "pointerdown", "blur"];
			for (const type of types) view.dom.addEventListener(type, settle);
			return {
				destroy: () => {
					for (const type of types) view.dom.removeEventListener(type, settle);
				},
			};
		},
	});
}

export function composerPlugins(
	tokens?: CodeTokenDeps,
	math?: ComposerMathDeps,
	paste?: PasteConvert,
): Plugin[] {
	return [
		history(),
		keymap(
			Object.fromEntries(
				Object.entries(composerKeyBindings).map(([key, run]): [string, Command] => [
					key,
					(_state, _dispatch, view) => (view ? run(view) : false),
				]),
			),
		),
		new Plugin({
			props: {
				clipboardTextSerializer: (slice, view) =>
					slice.eq(view.state.selection.content())
						? selectedText(view.state)
						: composerSliceText(slice),
				handleTextInput(view, from, to, text) {
					if (view.composing) return false;
					return typeComposerText(view, text, { from, to });
				},
				handleClick(view, _pos, event) {
					const gap = finalTableGap(view.state.doc);
					const table = gap === null ? null : view.state.doc.lastChild;
					if (gap === null || !table || !isLiveMarkdown(view.state)) return false;
					const dom = view.nodeDOM(gap - table.nodeSize);
					if (!(dom instanceof HTMLElement)) return false;
					if (event.clientY <= dom.getBoundingClientRect().bottom) return false;
					view.dispatch(view.state.tr.setSelection(new GapCursor(view.state.doc.resolve(gap))));
					return true;
				},
				handlePaste(view, _event, slice) {
					return pasteComposerText(view, composerSliceText(slice));
				},
				handleDrop(view, event, _slice, moved) {
					if (moved) {
						const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
						return !!at && moveDraggedText(view, at.pos);
					}
					const data = event.dataTransfer;
					if (!data || data.types.includes("Files")) return true;
					const text = normalizeLineEndings(data.getData("text/plain"));
					const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
					if (!text || !at) return true;
					const tr = insertComposerText(view.state, text, { from: at.pos, to: at.pos });
					dispatchIsolated(view, tr.scrollIntoView().setMeta("uiEvent", "drop"));
					view.focus();
					return true;
				},
				handleDOMEvents: {
					paste(view, event) {
						if (!event.clipboardData || !view.editable) return false;
						event.preventDefault();
						const { clipboardData } = event;
						pasteComposerText(
							view,
							clipboardData.getData("text/plain"),
							clipboardData.getData("text/html") || null,
						);
						return true;
					},
					copy: (view, event) => writePlainText(view, event),
					cut(view, event) {
						if (!view.editable || !writePlainText(view, event)) return false;
						view.dispatch(
							insertComposerText(view.state, "").scrollIntoView().setMeta("uiEvent", "cut"),
						);
						return true;
					},
					compositionstart(view) {
						const { selection } = view.state;
						const gap = insertAtTableGap(view.state, selection, "");
						if (gap) view.dispatch(startGapComposition(gap, readComposerDoc(view.state.doc)));
						else if (!selection.empty && !selectionWithinTextblock(selection))
							view.dispatch(replaceAcross(view.state, selection.from, selection.to, ""));
						return false;
					},
					beforeinput(view, event) {
						if (!view.editable || !event.cancelable) return false;
						if (!view.hasFocus()) {
							event.preventDefault();
							return true;
						}
						if (event.isComposing) return false;
						if (
							(event.inputType === "insertText" && event.data && /[\r\n]/.test(event.data)) ||
							event.inputType === "insertParagraph" ||
							event.inputType === "insertLineBreak"
						) {
							event.preventDefault();
							const text = event.data ? normalizeLineEndings(event.data) : "\n";
							const gap = atLiveTableGap(view.state);
							const range = gap ? undefined : composerDOMRange(view, event.getTargetRanges()[0]);
							view.dispatch(insertComposerText(view.state, text, range, true).scrollIntoView());
							return true;
						}
						if (atLiveTableGap(view.state) && SOURCE_EDITS.has(event.inputType)) {
							event.preventDefault();
							if (event.inputType.startsWith("delete")) editAtEdge(-1)(view);
							else if (event.data) typeComposerText(view, event.data, view.state.selection);
							return true;
						}
						if (
							event.inputType === "deleteWordBackward" ||
							event.inputType === "deleteWordForward"
						) {
							const caret = composerDOMRange(view) ?? view.state.selection;
							if (caret.from !== caret.to) return false;
							const [range] = event.getTargetRanges();
							const dir = event.inputType === "deleteWordBackward" ? -1 : 1;
							const target = range ? composerDOMRange(view, range) : undefined;
							if (deleteComposerWord(view, dir, caret.from, target)) {
								event.preventDefault();
								return true;
							}
							if (!target || withinTextblock(view.state.doc, target.from, target.to)) return false;
							event.preventDefault();
							syncCaret(view, caret.from);
							if (editAtEdge(dir)(view)) return true;
							const $caret = view.state.doc.resolve(caret.from);
							const [from, to] =
								dir < 0
									? [Math.max($caret.start(), Math.min(target.from, target.to)), caret.from]
									: [caret.from, Math.min($caret.end(), Math.max(target.from, target.to))];
							if (from < to) view.dispatch(view.state.tr.delete(from, to).scrollIntoView());
							return true;
						}
						const data = event.inputType.startsWith("delete") ? "" : event.data;
						if (SOURCE_EDITS.has(event.inputType) && data !== null) {
							const range = composerDOMRange(view, event.getTargetRanges()[0]);
							const caret = composerDOMRange(view) ?? view.state.selection;
							if (range && !withinTextblock(view.state.doc, range.from, range.to)) {
								event.preventDefault();
								const dir = event.inputType === "deleteContentForward" ? 1 : -1;
								if (caret.from === caret.to && event.inputType.startsWith("deleteContent")) {
									syncCaret(view, caret.from);
									editAtEdge(dir)(view);
								} else if (event.inputType === "insertText") typeComposerText(view, data, range);
								else
									view.dispatch(
										replaceAcross(view.state, range.from, range.to, data).scrollIntoView(),
									);
								return true;
							}
						}
						const command =
							event.inputType === "historyUndo"
								? undo
								: event.inputType === "historyRedo"
									? redo
									: null;
						if (!command) return false;
						event.preventDefault();
						return command(view.state, view.dispatch);
					},
				},
			},
		}),
		insertionAfterBreakPlugin(),
		composerStructurePlugin(),
		composerPresentationPlugin(),
		composerMarkdownPlugin(math),
		composerContextPlugin(),
		composerCodeTokensPlugin(tokens),
		composerPastePlugin(paste),
		composerChunksPlugin(),
	];
}

function fileName(text: string): string {
	const path = text.startsWith("@") ? text.slice(1) : text;
	return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function composerChipLabel(node: PMNode): { label: string; title: string } {
	const text = chipText(node);
	if (node.attrs.kind === "file") {
		return { label: fileName(text), title: translate("chat.composer.chip.file", { path: text }) };
	}
	const lines = text.split("\n").length;
	const size =
		lines > 1
			? translate("chat.composer.chip.pasteLines", { count: lines })
			: translate("chat.composer.chip.pasteChars", { count: text.length });
	return { label: size, title: translate("chat.composer.chip.paste", { size }) };
}

export function renderComposerChip(node: PMNode, doc: Document): HTMLElement {
	const kind: ComposerChipKind = node.attrs.kind === "file" ? "file" : "paste";
	const { label, title } = composerChipLabel(node);
	const dom = doc.createElement("span");
	dom.className = `${CHIP_BASE} ${CHIP_TONE[kind]}`;
	dom.setAttribute("contenteditable", "false");
	dom.dataset.composerChip = kind;
	dom.setAttribute("role", "button");
	dom.setAttribute("aria-label", title);
	dom.setAttribute("aria-keyshortcuts", "F2");
	dom.title = title;
	dom.textContent = label;
	return dom;
}

const TABLE_CLASS = "block max-w-full overflow-x-auto border-collapse";
const ROW_CLASS =
	"table-row in-data-[composer-source=true]:block in-data-[live-markdown=false]:block";
const DELIMITER_ROW_CLASS =
	"hidden in-data-[composer-source=true]:block in-data-[live-markdown=false]:block";
const CELL_CLASS = [
	"table-cell border border-border-default px-8 py-2 align-top [overflow-wrap:normal]",
	"in-data-[live-markdown=false]:inline in-data-[live-markdown=false]:border-0 in-data-[live-markdown=false]:bg-transparent in-data-[live-markdown=false]:p-0 in-data-[live-markdown=false]:[overflow-wrap:anywhere] in-data-[live-markdown=false]:[&>br.ProseMirror-trailingBreak]:hidden",
	"in-data-[composer-source=true]:inline in-data-[composer-source=true]:border-0 in-data-[composer-source=true]:bg-transparent in-data-[composer-source=true]:p-0 in-data-[composer-source=true]:[overflow-wrap:anywhere] in-data-[composer-source=true]:[&>br.ProseMirror-trailingBreak]:hidden",
].join(" ");
const HEADER_CELL_CLASS = "bg-container-elevated-bg";
const CELL_ALIGN: Record<string, string> = {
	left: "text-left",
	center: "text-center",
	right: "text-right",
};
const SYNTAX_CLASS =
	"hidden in-data-[composer-source=true]:inline in-data-[composer-source=true]:text-text-muted in-data-[live-markdown=false]:inline in-data-[live-markdown=false]:text-text-muted";

const CODE_CLASS = [
	"@container group relative my-4 rounded-sm border-border-default border-l-2 bg-container-elevated-bg px-8 py-4 tr-code-block",
	"after:hidden after:text-text-muted after:content-[attr(data-code-folded)] data-[code-folded]:after:block",
].join(" ");
const CODE_HEADER_CLASS = "pointer-events-none hidden select-none in-data-[code]:block";
const CODE_CONTENT_CLASS = "overflow-x-auto whitespace-pre";

const ComposerDoc = Node.create({ name: "doc", topNode: true, content: `${COMPOSER_BLOCK}+` });

const ComposerText = Node.create({ name: "text", group: "inline" });

const ComposerLine = Node.create({
	name: COMPOSER_LINE,
	group: COMPOSER_BLOCK,
	content: "inline*",
	marks: "",
	code: true,
	whitespace: "pre",
	renderHTML: () => ["div", { class: "whitespace-pre-wrap break-words" }, 0],
});

const ComposerCode = Node.create({
	name: COMPOSER_CODE,
	group: COMPOSER_BLOCK,
	content: "inline*",
	marks: "",
	code: true,
	whitespace: "pre",
	renderHTML: () => ["div", { "data-composer-code": "", class: CODE_CLASS }, 0],
	addNodeView:
		() =>
		({ view }): NodeView => {
			const doc = view.dom.ownerDocument;
			const dom = doc.createElement("div");
			dom.dataset.composerCode = "";
			dom.className = CODE_CLASS;
			const header = doc.createElement("div");
			header.contentEditable = "false";
			header.dataset.codeHeader = "";
			header.className = CODE_HEADER_CLASS;
			const contentDOM = doc.createElement("div");
			contentDOM.dataset.codeContent = "";
			contentDOM.className = CODE_CONTENT_CLASS;
			dom.append(header, contentDOM);
			return {
				dom,
				contentDOM,
				ignoreMutation: (mutation) => header.contains(mutation.target),
				stopEvent: (event) =>
					event.target instanceof globalThis.Node && header.contains(event.target),
			};
		},
});

const ComposerTable = Node.create({
	name: COMPOSER_TABLE,
	group: COMPOSER_BLOCK,
	content: `${COMPOSER_ROW}+`,
	selectable: false,
	renderHTML: () => ["div", { "data-composer-table": "", class: TABLE_CLASS }, 0],
});

const ComposerTableRow = Node.create({
	name: COMPOSER_ROW,
	content: `(${COMPOSER_CELL} | ${COMPOSER_SYNTAX})+`,
	selectable: false,
	addAttributes: () => ({ kind: { default: "body", rendered: false } }),
	renderHTML: ({ node }) => [
		"div",
		{
			"data-composer-row": node.attrs.kind,
			class: node.attrs.kind === "delimiter" ? DELIMITER_ROW_CLASS : ROW_CLASS,
		},
		0,
	],
});

const ComposerTableCell = Node.create({
	name: COMPOSER_CELL,
	content: "inline*",
	marks: "",
	code: true,
	whitespace: "pre",
	isolating: true,
	selectable: false,
	addAttributes: () => ({
		align: { default: null, rendered: false },
		header: { default: false, rendered: false },
	}),
	renderHTML: ({ node }) => [
		"div",
		{
			"data-composer-cell": node.attrs.header ? "header" : "body",
			class: [
				CELL_CLASS,
				node.attrs.header ? HEADER_CELL_CLASS : "",
				CELL_ALIGN[String(node.attrs.align)] ?? "",
			]
				.filter(Boolean)
				.join(" "),
		},
		0,
	],
});

const ComposerTableSyntax = Node.create({
	name: COMPOSER_SYNTAX,
	content: "inline*",
	marks: "",
	code: true,
	whitespace: "pre",
	isolating: true,
	selectable: false,
	renderHTML: () => ["div", { "data-composer-syntax": "", class: SYNTAX_CLASS }, 0],
});

const ComposerChipNode = Node.create({
	name: COMPOSER_CHIP,
	group: "inline",
	inline: true,
	atom: true,
	selectable: false,
	draggable: false,
	addAttributes: () => ({
		kind: { default: "paste", rendered: false },
		text: { default: "", rendered: false },
	}),
	renderHTML: ({ node }) => [
		"span",
		{ "data-composer-chip": node.attrs.kind },
		composerChipLabel(node).label,
	],
	renderText: ({ node }) => chipText(node),
	addNodeView:
		() =>
		({ node, view, getPos }): NodeView => {
			const dom = renderComposerChip(node, view.dom.ownerDocument);
			dom.addEventListener("mousedown", (event) => event.preventDefault());
			dom.addEventListener("click", (event) => {
				const pos = getPos();
				if (
					event.button !== 0 ||
					pos === undefined ||
					view.dom.getAttribute("aria-readonly") === "true"
				)
					return;
				event.preventDefault();
				if (revealComposerChip(view, pos)) view.focus();
			});
			return {
				dom,
				ignoreMutation: () => true,
				stopEvent: (event) => event.type.startsWith("mouse") || event.type === "click",
			};
		},
});

const ComposerBehavior = Extension.create({
	name: "composerBehavior",
	priority: 1000,
	addProseMirrorPlugins: () => composerPlugins(),
});

export function composerExtensions(): Extensions {
	return [
		ComposerDoc,
		ComposerText,
		ComposerLine,
		ComposerCode,
		ComposerTable,
		ComposerTableRow,
		ComposerTableCell,
		ComposerTableSyntax,
		ComposerChipNode,
		ComposerBehavior,
	];
}
