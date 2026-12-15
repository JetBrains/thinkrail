import { t as translate } from "@thinkrail/locales/react";
import { Extension, type Extensions, Node } from "@tiptap/core";
import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import type { Node as PMNode, Schema, Slice } from "@tiptap/pm/model";
import {
	type Command,
	type EditorState,
	Plugin,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import type { EditorView, NodeView } from "@tiptap/pm/view";

import type { ComposerChip } from "@/store";
import type { ComposerDraft } from "./composerDraft";

type ComposerChipKind = ComposerChip["kind"];

const COMPOSER_LINE = "composerLine";
const COMPOSER_CHIP = "composerChip";
const PASTE_COLLAPSE_LINES = 10;
const PASTE_COLLAPSE_LENGTH = 1000;

export const COMPOSER_EDITOR_OPTIONS = {
	injectCSS: false,
	enableInputRules: false,
	enablePasteRules: false,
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

function isChipKind(kind: unknown): kind is ComposerChipKind {
	return kind === "file" || kind === "paste";
}

export function normalizeComposerDraft(draft: ComposerDraft): ComposerDraft {
	const sorted = [...draft.chips].sort((a, b) => a.from - b.from || a.to - b.to);
	const chips: ComposerChip[] = [];
	let end = 0;
	for (const chip of sorted) {
		const valid =
			isChipKind(chip.kind) &&
			Number.isInteger(chip.from) &&
			Number.isInteger(chip.to) &&
			chip.from >= end &&
			chip.from < chip.to &&
			chip.to <= draft.text.length;
		if (!valid) continue;
		chips.push({ kind: chip.kind, from: chip.from, to: chip.to });
		end = chip.to;
	}
	return { text: draft.text, chips };
}

function isComposerChip(node: PMNode | null | undefined): node is PMNode {
	return node?.type.name === COMPOSER_CHIP;
}

function chipText(node: PMNode): string {
	return String(node.attrs.text ?? "");
}

export function composerSliceText(slice: Slice): string {
	return slice.content.textBetween(0, slice.content.size, "\n", (node) =>
		isComposerChip(node) ? chipText(node) : "",
	);
}

export function readComposerDoc(doc: PMNode): ComposerDraft {
	let text = "";
	const chips: ComposerChip[] = [];
	doc.descendants((node) => {
		if (node.isText) text += node.text ?? "";
		else if (isComposerChip(node)) {
			const value = chipText(node);
			if (value && isChipKind(node.attrs.kind)) {
				chips.push({ kind: node.attrs.kind, from: text.length, to: text.length + value.length });
			}
			text += value;
		}
		return true;
	});
	return { text, chips };
}

function composerChipNode(schema: Schema, kind: ComposerChipKind, text: string): PMNode {
	return schema.node(COMPOSER_CHIP, { kind, text });
}

export function composerContent(schema: Schema, draft: ComposerDraft): PMNode {
	const { text, chips } = normalizeComposerDraft(draft);
	const inline: PMNode[] = [];
	let at = 0;
	for (const chip of chips) {
		if (chip.from > at) inline.push(schema.text(text.slice(at, chip.from)));
		inline.push(composerChipNode(schema, chip.kind, text.slice(chip.from, chip.to)));
		at = chip.to;
	}
	if (at < text.length) inline.push(schema.text(text.slice(at)));
	return schema.topNodeType.create(null, schema.node(COMPOSER_LINE, null, inline));
}

export function toDocPos(draft: ComposerDraft, offset: number, bias: -1 | 1 = 1): number {
	const { text, chips } = draft;
	const target = Math.max(0, Math.min(offset, text.length));
	let collapsed = 0;
	for (const chip of chips) {
		if (target <= chip.from) break;
		const start = 1 + chip.from - collapsed;
		if (target < chip.to) return bias < 0 ? start : start + 1;
		collapsed += chip.to - chip.from - 1;
	}
	return 1 + target - collapsed;
}

export function toTextOffset(draft: ComposerDraft, pos: number): number {
	const { text, chips } = draft;
	let collapsed = 0;
	for (const chip of chips) {
		const start = 1 + chip.from - collapsed;
		if (pos <= start) break;
		collapsed += chip.to - chip.from - 1;
	}
	return Math.max(0, Math.min(pos - 1 + collapsed, text.length));
}

export function insertComposerText(
	state: EditorState,
	text: string,
	range?: { from: number; to: number },
): Transaction {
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
	const node = composerChipNode(state.schema, chip.kind, chip.text);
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

function insertNewline({ state, dispatch }: ComposerViewLike): boolean {
	dispatch(state.tr.insertText("\n").scrollIntoView());
	return true;
}

export const composerKeyBindings: Readonly<Record<string, (view: ComposerViewLike) => boolean>> = {
	"Mod-z": ({ state, dispatch }) => undo(state, dispatch),
	"Shift-Mod-z": ({ state, dispatch }) => redo(state, dispatch),
	"Mod-y": ({ state, dispatch }) => redo(state, dispatch),
	Enter: insertNewline,
	"Shift-Enter": insertNewline,
	F2: revealChipNearCaret,
	Backspace: deleteChip(-1),
	Delete: deleteChip(1),
	"Mod-Backspace": deleteChip(-1),
	"Alt-Backspace": deleteChip(-1),
	"Mod-Delete": deleteChip(1),
	"Alt-Delete": deleteChip(1),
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
	const pos = (node: globalThis.Node, offset: number) =>
		Math.max(1, Math.min(view.state.doc.content.size - 1, view.posAtDOM(node, offset)));
	return {
		from: pos(range.startContainer, range.startOffset),
		to: pos(range.endContainer, range.endOffset),
	};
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
					if (moved) return false;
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
							view.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"),
						);
						return true;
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
							if (!deleteComposerWord(view, dir, caret.from, target)) return false;
							event.preventDefault();
							return true;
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

const ComposerDoc = Node.create({ name: "doc", topNode: true, content: COMPOSER_LINE });

const ComposerText = Node.create({ name: "text", group: "inline" });

const ComposerLine = Node.create({
	name: COMPOSER_LINE,
	content: "inline*",
	marks: "",
	code: true,
	whitespace: "pre",
	renderHTML: () => ["div", { class: "whitespace-pre-wrap break-words" }, 0],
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
	return [ComposerDoc, ComposerText, ComposerLine, ComposerChipNode, ComposerBehavior];
}
