import { t as translate } from "@thinkrail/locales/react";
import { Extension, type Extensions, Node } from "@tiptap/core";
import { selectAll } from "@tiptap/pm/commands";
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
import { editDraft } from "./composerDraft";
import {
	COMPOSER_CELL,
	COMPOSER_CHIP,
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
	showsTableSource,
} from "./composerStructure";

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

type ComposerViewLike = Pick<EditorView, "state" | "dispatch">;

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

function replaceAcross(
	state: EditorState,
	from: number,
	to: number,
	text: string,
	chips?: readonly ComposerChip[],
): Transaction {
	const { doc } = state;
	return replaceComposerSource(state, toTextOffset(doc, from), toTextOffset(doc, to), text, chips);
}

export function insertComposerText(
	state: EditorState,
	text: string,
	range?: { from: number; to: number },
): Transaction {
	if (crossesTextblocks(state, range)) {
		const { from, to } = range ?? state.selection;
		return replaceAcross(state, from, to, text);
	}
	const tr = state.tr;
	if (!range) return text ? tr.insertText(text) : tr.deleteSelection();
	tr.insertText(text, range.from, range.to);
	return tr.setSelection(TextSelection.create(tr.doc, range.from + text.length));
}

export function insertComposerChip(
	state: EditorState,
	chip: { kind: ComposerChipKind; text: string },
	range?: { from: number; to: number },
): Transaction {
	if (crossesTextblocks(state, range)) {
		const { from, to } = range ?? state.selection;
		return replaceAcross(state, from, to, chip.text, [
			{ kind: chip.kind, from: 0, to: chip.text.length },
		]);
	}
	const node = state.schema.node(COMPOSER_CHIP, { kind: chip.kind, text: chip.text });
	const tr = state.tr;
	if (!range) return tr.replaceSelectionWith(node, false);
	tr.replaceWith(range.from, range.to, node);
	return tr.setSelection(TextSelection.create(tr.doc, range.from + 1));
}

function pasteTransaction(state: EditorState, raw: string): Transaction | null {
	const text = normalizeLineEndings(raw);
	if (!text) return null;
	const tr = isLongPaste(text)
		? insertComposerChip(state, { kind: "paste", text })
		: insertComposerText(state, text);
	return tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste");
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

export function pasteComposerText(view: ComposerViewLike, raw: string): boolean {
	const tr = pasteTransaction(view.state, raw);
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
	dispatch(insertComposerText(state, "\n").scrollIntoView());
	return true;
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
	ArrowLeft: moveOverChip(-1, false),
	ArrowRight: moveOverChip(1, false),
	"Shift-ArrowLeft": moveOverChip(-1, true),
	"Shift-ArrowRight": moveOverChip(1, true),
};

function writePlainText(view: EditorView, event: ClipboardEvent): boolean {
	const { selection } = view.state;
	if (selection.empty || !event.clipboardData) return false;
	event.clipboardData.clearData();
	event.clipboardData.setData("text/plain", composerSliceText(selection.content()));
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

function moveDraggedText(view: EditorView, at: number): boolean {
	const { state } = view;
	const { selection, doc } = state;
	const inLine = (pos: number) => doc.resolve(pos).parent.type.name === COMPOSER_LINE;
	if (selectionWithinTextblock(selection) && inLine(selection.from) && inLine(at)) return false;
	const from = toTextOffset(doc, selection.from);
	const to = toTextOffset(doc, selection.to);
	const drop = toTextOffset(doc, at);
	if (drop >= from && drop <= to) return true;
	const draft = readComposerDoc(doc);
	const text = draft.text.slice(from, to);
	const chips = draft.chips
		.filter((chip) => chip.from >= from && chip.to <= to)
		.map((chip) => ({ kind: chip.kind, from: chip.from - from, to: chip.to - from }));
	const target = drop > to ? drop - text.length : drop;
	const next = editDraft(editDraft(draft, from, to, ""), target, target, text, chips);
	const tr = replaceComposerDraft(state.tr, next);
	tr.setSelection(
		TextSelection.create(tr.doc, toDocPos(tr.doc, target), toDocPos(tr.doc, target + text.length)),
	);
	dispatchIsolated(view, tr.scrollIntoView().setMeta("uiEvent", "drop"));
	return true;
}

export function composerPlugins(): Plugin[] {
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
				clipboardTextSerializer: composerSliceText,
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
						pasteComposerText(view, event.clipboardData.getData("text/plain"));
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
						if (!selection.empty && !selectionWithinTextblock(selection))
							view.dispatch(replaceAcross(view.state, selection.from, selection.to, ""));
						return false;
					},
					beforeinput(view, event) {
						if (event.isComposing || !view.editable || !event.cancelable) return false;
						if (
							(event.inputType === "insertText" && event.data && /[\r\n]/.test(event.data)) ||
							event.inputType === "insertParagraph" ||
							event.inputType === "insertLineBreak"
						) {
							event.preventDefault();
							const text = event.data ? normalizeLineEndings(event.data) : "\n";
							const range = composerDOMRange(view, event.getTargetRanges()[0]);
							view.dispatch(insertComposerText(view.state, text, range).scrollIntoView());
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
								} else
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
		composerStructurePlugin(),
		composerPresentationPlugin(),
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

const TABLE_CLASS =
	"table border-collapse in-data-[live-markdown=false]:block data-[composer-source=true]:block";
const ROW_CLASS =
	"table-row in-data-[composer-source=true]:block in-data-[live-markdown=false]:block";
const DELIMITER_ROW_CLASS =
	"hidden in-data-[composer-source=true]:block in-data-[live-markdown=false]:block";
const CELL_CLASS = [
	"table-cell border border-border-default px-8 py-2 align-top",
	"in-data-[live-markdown=false]:inline in-data-[live-markdown=false]:border-0 in-data-[live-markdown=false]:bg-transparent in-data-[live-markdown=false]:p-0 in-data-[live-markdown=false]:[&>br.ProseMirror-trailingBreak]:hidden",
	"in-data-[composer-source=true]:inline in-data-[composer-source=true]:border-0 in-data-[composer-source=true]:bg-transparent in-data-[composer-source=true]:p-0 in-data-[composer-source=true]:[&>br.ProseMirror-trailingBreak]:hidden",
].join(" ");
const HEADER_CELL_CLASS = "bg-container-elevated-bg";
const CELL_ALIGN: Record<string, string> = {
	left: "text-left",
	center: "text-center",
	right: "text-right",
};
const SYNTAX_CLASS =
	"hidden in-data-[composer-source=true]:inline in-data-[composer-source=true]:text-text-muted in-data-[live-markdown=false]:inline in-data-[live-markdown=false]:text-text-muted";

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
		ComposerTable,
		ComposerTableRow,
		ComposerTableCell,
		ComposerTableSyntax,
		ComposerChipNode,
		ComposerBehavior,
	];
}
