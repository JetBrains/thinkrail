import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CHIP_PLACEHOLDER } from "./composerFence";
import { wrapComposerFormula } from "./composerFormat";
import { itemFormulas } from "./composerItems";
import { applyComposerList } from "./composerList";
import { gapAfter, gapBefore } from "./composerPaste";
import {
	COMPOSER_CELL,
	COMPOSER_LINE,
	readComposerDoc,
	replaceComposerRange,
	toDocPos,
	toTextOffset,
} from "./composerSource";

export const COMPOSER_INSERTS = [
	"bulletList",
	"orderedList",
	"taskList",
	"table",
	"formula",
] as const;
export type ComposerInsert = (typeof COMPOSER_INSERTS)[number];

const TABLE = "|  |  |\n|---|---|\n|  |  |";
const FIRST_CELL = 2;

function lineEnd(text: string, at: number): number {
	const end = text.indexOf("\n", at);
	return end < 0 ? text.length : end;
}

function lineEndAfter(doc: PMNode, pos: number, from: number): number {
	const $pos = doc.resolve(pos);
	if ($pos.depth === 0) return doc.content.size;
	if ($pos.node(1).type.name !== COMPOSER_LINE) return $pos.end(1);
	const block = $pos.parent;
	const text = block.textBetween(0, block.content.size, undefined, CHIP_PLACEHOLDER);
	let at = pos - $pos.start();
	if (from < pos && at === 0 && $pos.index(0) > 0)
		return lineEndAfter(doc, $pos.before(1) - 1, from);
	if (from < pos && text[at - 1] === "\n") at--;
	let end = lineEnd(text, at);
	for (const formula of itemFormulas(text))
		if (formula.from < end && end < formula.to) end = lineEnd(text, formula.to);
	return $pos.start() + end;
}

function insertTable(state: EditorState): Transaction | null {
	const { doc, selection } = state;
	const { text } = readComposerDoc(doc);
	const at = toTextOffset(doc, lineEndAfter(doc, selection.to, selection.from));
	const lead = gapBefore(text, at);
	const start = at + lead.length;
	const tr = replaceComposerRange(state.tr, at, at, lead + TABLE + gapAfter(text, at, false));
	const $cell = tr.doc.resolve(toDocPos(tr.doc, start + FIRST_CELL));
	const placed =
		$cell.parent.type.name === COMPOSER_CELL &&
		$cell.index(1) === 0 &&
		$cell.index(2) === 1 &&
		$cell.node(1).childCount === 3 &&
		toTextOffset(tr.doc, $cell.end(1)) === start + TABLE.length;
	return placed ? tr.setSelection(TextSelection.create(tr.doc, $cell.pos)).scrollIntoView() : null;
}

export function insertComposer(state: EditorState, kind: ComposerInsert): Transaction | null {
	switch (kind) {
		case "bulletList":
			return applyComposerList(state, "bullet");
		case "orderedList":
			return applyComposerList(state, "ordered");
		case "taskList":
			return applyComposerList(state, "task");
		case "table":
			return insertTable(state);
		case "formula":
			return wrapComposerFormula(state)?.scrollIntoView() ?? null;
	}
}

export function composerInsertState(
	state: EditorState,
	session: boolean,
): readonly ComposerInsert[] {
	return COMPOSER_INSERTS.filter(
		(kind) => (session && kind !== "formula") || insertComposer(state, kind) === null,
	);
}
