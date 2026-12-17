import { AllSelection, type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { wrapComposerCode } from "./composerCode";
import { CHIP_PLACEHOLDER } from "./composerFence";
import {
	type MarkdownConstruct,
	type MarkdownKind,
	markdownAround,
	markdownOverlapping,
} from "./composerMarkdown";
import { COMPOSER_CELL, COMPOSER_LINE, toTextOffset } from "./composerSource";
import { isLiveMarkdown } from "./composerStructure";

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

export function formatComposer(state: EditorState, kind: ComposerFormat): Transaction | null {
	if (kind === "codeBlock") {
		const { doc, selection } = state;
		const from = toTextOffset(doc, selection.from);
		const to = toTextOffset(doc, selection.to);
		return from < to ? wrapComposerCode(state, from, to) : null;
	}
	const target = inlineTarget(state);
	if (!target) return null;
	const own = owning(around(state, target), kind);
	if (own) return unwrap(state, own);
	if (crossesLiteral(state, target)) return null;
	return wrapInline(state, target, kind);
}

export function composerFormatState(state: EditorState): ComposerFormatState | null {
	const { doc, selection } = state;
	const range = selectedRange(state);
	if (!isLiveMarkdown(state) || !range || range.from >= range.to) return null;
	if (!(selection instanceof TextSelection || selection instanceof AllSelection)) return null;
	if (
		doc.resolve(range.from).parent.type.name !== COMPOSER_LINE ||
		doc.resolve(range.to).parent.type.name !== COMPOSER_LINE
	)
		return null;
	const target = inlineTarget(state);
	const constructs = target ? around(state, target) : [];
	const literal = target !== null && crossesLiteral(state, target);
	const pressed = INLINE_FORMATS.filter((kind) => owning(constructs, kind) !== undefined);
	const disabled = INLINE_FORMATS.filter((kind) => !target || (literal && !pressed.includes(kind)));
	return { pressed, disabled };
}
