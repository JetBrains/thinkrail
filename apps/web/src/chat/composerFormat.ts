import { AllSelection, type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { canFenceCode, wrapComposerCode } from "./composerCode";
import { CHIP_PLACEHOLDER } from "./composerFence";
import { itemFormulas } from "./composerItems";
import {
	type MarkdownConstruct,
	type MarkdownKind,
	markdownAround,
	markdownOverlapping,
} from "./composerMarkdown";
import { escaped } from "./composerMath";
import { COMPOSER_CELL, COMPOSER_LINE, readComposerDoc, toTextOffset } from "./composerSource";

export const COMPOSER_FORMATS = ["strong", "em", "strike", "link", "code", "codeBlock"] as const;
export type ComposerFormat = (typeof COMPOSER_FORMATS)[number];

export interface ComposerFormatState {
	pressed: readonly ComposerFormat[];
	disabled: readonly ComposerFormat[];
}

type InlineFormat = Exclude<ComposerFormat, "codeBlock">;

const INLINE_FORMATS = COMPOSER_FORMATS.filter(
	(format): format is InlineFormat => format !== "codeBlock",
);
const DELIMITER: Record<"strong" | "em" | "strike", string> = {
	strong: "**",
	em: "*",
	strike: "~~",
};
const LITERAL = new Set<MarkdownKind>(["code", "math"]);
const ADDRESS = /^(?:https?:\/\/|www\.)\S+$/;
const BLANK_LINE = /\n[ \t]*\n/;

interface Target {
	from: number;
	to: number;
	text: string;
}

function selectedRange({ selection, doc }: EditorState): { from: number; to: number } | null {
	if (!(selection instanceof AllSelection)) return selection;
	const only = doc.childCount === 1 ? doc.firstChild : null;
	return only?.type.name === COMPOSER_LINE ? { from: 1, to: 1 + only.content.size } : null;
}

function inlineTarget(state: EditorState): Target | null {
	const { doc } = state;
	const range = selectedRange(state);
	if (!range) return null;
	const $from = doc.resolve(range.from);
	const parent = $from.parent;
	const editable = parent.type.name === COMPOSER_LINE || parent.type.name === COMPOSER_CELL;
	if (!editable || !$from.sameParent(doc.resolve(range.to))) return null;
	const raw = doc.textBetween(range.from, range.to, undefined, CHIP_PLACEHOLDER);
	if (BLANK_LINE.test(raw)) return null;
	let start = 0;
	let end = raw.length;
	while (start < end && /\s/.test(raw.charAt(start))) start++;
	while (end > start && /\s/.test(raw.charAt(end - 1))) end--;
	return { from: range.from + start, to: range.from + end, text: raw.slice(start, end) };
}

function around(state: EditorState, { from, to }: Target): readonly MarkdownConstruct[] {
	const constructs = markdownAround(state, from, to);
	return from < to
		? constructs
		: constructs.filter((construct) => construct.from < from && from < construct.to);
}

function crossesLiteral(state: EditorState, { from, to }: Target): boolean {
	return markdownOverlapping(state, from, to).some(
		(construct) =>
			LITERAL.has(construct.kind) && (construct.from < from || construct.to > to || from === to),
	);
}

function owning(constructs: readonly MarkdownConstruct[], kind: MarkdownKind) {
	return constructs.findLast(
		(construct) => construct.kind === kind && construct.marks.length === 2,
	);
}

function unwrap(state: EditorState, construct: MarkdownConstruct): Transaction {
	const [open, close] = construct.marks;
	const tr = state.tr;
	if (!open || !close) return tr;
	tr.delete(close.from, close.to).delete(open.from, open.to);
	const from = open.from;
	const to = close.from - (open.to - open.from);
	return tr.setSelection(TextSelection.create(tr.doc, from, Math.max(from, to)));
}

function insertPair(tr: Transaction, before: string, after: string, from: number, to: number) {
	if (from === to) return tr.insertText(before + after, from);
	return tr.insertText(after, to).insertText(before, from);
}

function wrapInline(state: EditorState, { from, to, text }: Target, kind: InlineFormat) {
	const tr = state.tr;
	if (kind === "link") {
		const address = ADDRESS.test(text);
		const [before, after] = address ? ["[](", ")"] : ["[", "]()"];
		insertPair(tr, before, after, from, to);
		const caret = address || from === to ? from + 1 : to + 3;
		return tr.setSelection(TextSelection.create(tr.doc, caret));
	}
	let before: string;
	let after: string;
	if (kind === "code") {
		let run = 0;
		for (const match of text.matchAll(/`+/g)) run = Math.max(run, match[0].length);
		const fence = "`".repeat(run + 1);
		const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
		before = `${fence}${pad}`;
		after = `${pad}${fence}`;
	} else {
		before = DELIMITER[kind];
		after = before;
	}
	insertPair(tr, before, after, from, to);
	return tr.setSelection(TextSelection.create(tr.doc, from + before.length, to + before.length));
}

function codeRange({ doc, selection }: EditorState): { from: number; to: number } {
	return { from: toTextOffset(doc, selection.from), to: toTextOffset(doc, selection.to) };
}

function canWrapCode(state: EditorState): boolean {
	const { doc, selection } = state;
	if (selection instanceof AllSelection) {
		const { from, to } = codeRange(state);
		return from < to && canFenceCode(readComposerDoc(doc), from, to);
	}
	const line = (pos: number) => doc.resolve(pos).parent.type.name === COMPOSER_LINE;
	return !selection.empty && line(selection.from) && line(selection.to);
}

export function formatComposer(state: EditorState, kind: ComposerFormat): Transaction | null {
	if (kind === "codeBlock") {
		const { from, to } = codeRange(state);
		return from < to ? wrapComposerCode(state, from, to) : null;
	}
	const target = inlineTarget(state);
	if (!target) return null;
	const own = owning(around(state, target), kind);
	if (own) return unwrap(state, own);
	if (crossesLiteral(state, target)) return null;
	return wrapInline(state, target, kind);
}

export function wrapComposerFormula(state: EditorState): Transaction | null {
	const target = inlineTarget(state);
	if (!target || crossesLiteral(state, target)) return null;
	const { from, to } = target;
	const $from = state.doc.resolve(from);
	const block = $from.parent.textBetween(0, $from.parent.content.size, undefined, CHIP_PLACEHOLDER);
	const start = from - $from.start();
	const end = to - $from.start();
	if (escaped(block, start)) return null;
	const body = from < to ? block.slice(start, end) : "x";
	const wrapped = `${block.slice(0, start)}$$${body}$$${block.slice(end)}`;
	const whole = (formula: { from: number; to: number }) =>
		formula.from === start && formula.to === start + body.length + 4;
	if (!itemFormulas(wrapped).some(whole)) return null;
	const tr = insertPair(state.tr, "$$", "$$", from, to);
	const [anchor, head] = state.selection.anchor > state.selection.head ? [to, from] : [from, to];
	return tr.setSelection(TextSelection.create(tr.doc, anchor + 2, head + 2));
}

export function composerFormatState(state: EditorState): ComposerFormatState {
	const target = inlineTarget(state);
	const constructs = target ? around(state, target) : [];
	const literal = target !== null && crossesLiteral(state, target);
	const pressed = INLINE_FORMATS.filter((kind) => owning(constructs, kind) !== undefined);
	const code = canWrapCode(state);
	const disabled = COMPOSER_FORMATS.filter((kind) =>
		kind === "codeBlock" ? !code : !target || (literal && !pressed.includes(kind)),
	);
	return { pressed, disabled };
}
