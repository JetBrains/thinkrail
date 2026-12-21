import { closeHistory } from "@tiptap/pm/history";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { AllSelection, type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CODE_LANGUAGES, codeLanguageId } from "@/lib/codeLanguages";
import { type ComposerDraft, editDraft } from "./composerDraft";
import { codeLanguageLabel, draftFences } from "./composerFence";
import {
	type ComposerCodeAt,
	codeBlockOf,
	editLines,
	type LineEdit,
	liveCodeBlocks,
	readComposerDoc,
	replaceComposerDraft,
	replaceComposerSource,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import { collapseCode, isCodeCollapsed, isLiveMarkdown, revealsCode } from "./composerStructure";

export interface ComposerCodeInfo {
	pos: number;
	language: string | null;
	label: string;
	suggestion: string | null;
	collapsed: boolean;
	active: boolean;
}

export type ComposerCodeAction =
	| { kind: "language"; language: string }
	| { kind: "collapse" }
	| { kind: "expand" };

interface LiveCode extends ComposerCodeAt {
	start: number;
}

export const PLAIN_CODE = "text";
export const CODE_LANGUAGE_CHOICES = CODE_LANGUAGES.map(({ id, aliases }) => ({
	id,
	label: aliases[0] ?? id,
})).sort((a, b) => a.label.localeCompare(b.label));

const PLAIN_TAGS = new Set(["plain", "plaintext", "text", "txt"]);
const LANGUAGE_UNIT: Record<string, string> = { go: "\t", python: "    " };
const OPENER = /[{[(][ \t]*$/;
const LEAD = /^[ \t]*/;
const GUESS_LIMIT = 4_000;
const guesses = new WeakMap<PMNode, string | null>();
const GUESSES: readonly (readonly [string, RegExp])[] = [
	[
		"typescript",
		/^[ \t]*(?:export[ \t]+)?(?:interface|enum)[ \t]+\w+|^[ \t]*(?:export[ \t]+)?type[ \t]+\w+[ \t]*=|[\w)?][ \t]*:[ \t]*(?:string|number|boolean|void)(?:\[\])?[ \t]*[;,)={|>]/m,
	],
	[
		"python",
		/^[ \t]*(?:def[ \t]+\w+[ \t]*\(.*\)[ \t]*(?:->[^:\n]+)?:[ \t]*$|class[ \t]+\w+(?:\(.*\))?:[ \t]*$|from[ \t]+[\w.]+[ \t]+import[ \t]|import[ \t]+\w+[ \t]*$)/m,
	],
	["shellscript", /^#![ \t]*\/(?:usr\/)?bin\/(?:env[ \t]+)?(?:ba|z)?sh\b/],
	["diff", /^(?:diff --git |@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/m],
	["html", /^\s*<(?:!doctype html|html[\s>])/i],
	["go", /^package[ \t]+\w+[ \t]*$/m],
	["rust", /^[ \t]*(?:pub[ \t]+)?fn[ \t]+\w+[ \t]*\(|^[ \t]*let[ \t]+mut[ \t]|^[ \t]*impl\b/m],
	[
		"sql",
		/^\s*(?:select\s[\s\S]+?\sfrom\s|insert\s+into\s|create\s+table\s|update\s+\w+\s+set\s)/i,
	],
];

function codeAtPos(state: EditorState, pos: number): LiveCode | null {
	if (!isLiveMarkdown(state)) return null;
	const node = state.doc.nodeAt(pos);
	const block = codeBlockOf(node);
	return node && block ? { ...block, pos, node, start: pos + 1 } : null;
}

function codeAt(state: EditorState, $pos: ResolvedPos): LiveCode | null {
	return $pos.depth === 1 ? codeAtPos(state, $pos.before(1)) : null;
}

function liveCode(state: EditorState): LiveCode | null {
	const { selection } = state;
	return selection instanceof AllSelection ? null : codeAt(state, selection.$head);
}

function bodySample({ text, parts }: ComposerCodeAt): string {
	return text.slice(parts.bodyFrom, Math.min(parts.bodyTo, parts.bodyFrom + GUESS_LIMIT));
}

export function inLiveCode(state: EditorState): boolean {
	return liveCode(state) !== null;
}

function lineStart(text: string, at: number): number {
	return text.lastIndexOf("\n", at - 1) + 1;
}

function lineEnd(text: string, at: number): number {
	const end = text.indexOf("\n", at);
	return end < 0 ? text.length : end;
}

function inBody({ parts }: LiveCode, at: number): boolean {
	return (
		parts.lines > 0 && at >= parts.bodyFrom && (parts.closeFrom === null || at < parts.closeFrom)
	);
}

function indentUnit(code: LiveCode): string {
	let spaces = 0;
	for (const line of bodySample(code).split("\n")) {
		const lead = LEAD.exec(line)?.[0] ?? "";
		if (lead.length === line.length) continue;
		if (lead.startsWith("\t")) return "\t";
		if (lead.length && (!spaces || lead.length < spaces)) spaces = lead.length;
	}
	if (spaces) return " ".repeat(Math.min(8, Math.max(2, spaces)));
	return LANGUAGE_UNIT[codeLanguageId(code.parts.tag) ?? ""] ?? "  ";
}

export function codeNewline(state: EditorState): Transaction | null {
	const code = liveCode(state);
	if (!code) return null;
	const { selection, doc } = state;
	const { text, parts, start } = code;
	const from = selection.from - start;
	if (from < 0 || selection.to - start > text.length) {
		const [at, to] = [toTextOffset(doc, selection.from), toTextOffset(doc, selection.to)];
		return replaceComposerSource(state, at, to, "\n").scrollIntoView();
	}
	if (selection.empty && from === parts.openTo && parts.openTo === text.length) {
		const indent = /^ */.exec(text)?.[0] ?? "";
		const tr = state.tr.insertText(`\n${indent}\n${indent}${parts.marker}`, selection.from);
		const caret = TextSelection.create(tr.doc, selection.from + 1 + indent.length);
		return tr.setSelection(caret).scrollIntoView();
	}
	const before = text.slice(lineStart(text, from), from);
	const extra = inBody(code, from) && OPENER.test(before) ? indentUnit(code) : "";
	const insert = `\n${LEAD.exec(before)?.[0] ?? ""}${extra}`;
	const tr = state.tr.insertText(insert, selection.from, selection.to);
	return tr
		.setSelection(TextSelection.create(tr.doc, selection.from + insert.length))
		.scrollIntoView();
}

export function indentCode(state: EditorState, dir: 1 | -1): Transaction | null {
	const code = liveCode(state);
	if (!code) return null;
	const { selection } = state;
	const { text, start } = code;
	const unit = indentUnit(code);
	const from = Math.max(0, selection.from - start);
	let to = Math.min(text.length, selection.to - start);
	if (selection.empty && dir > 0)
		return inBody(code, from) ? state.tr.insertText(unit, selection.from).scrollIntoView() : null;
	if (to > from && to === lineStart(text, to)) to--;
	const lines: number[] = [];
	for (let at = lineStart(text, from); at <= to; at = lineEnd(text, at) + 1) {
		if (inBody(code, at)) lines.push(at);
		if (lineEnd(text, at) === text.length) break;
	}
	if (!lines.length) return null;
	const width = unit === "\t" ? 4 : unit.length;
	const edits: LineEdit[] = [];
	for (const at of lines) {
		const lead = LEAD.exec(text.slice(at, lineEnd(text, at)))?.[0] ?? "";
		if (dir > 0) {
			if (lines.length === 1 || lead.length < lineEnd(text, at) - at)
				edits.push({ at: start + at, remove: 0, insert: unit });
			continue;
		}
		let remove = 0;
		while (remove < width && lead[remove] === " ") remove++;
		if (!remove && lead.startsWith("\t")) remove = 1;
		if (remove) edits.push({ at: start + at, remove, insert: "" });
	}
	return editLines(state.tr, edits).scrollIntoView();
}

export function guessCodeLanguage(code: string): string | null {
	const text = code.trim();
	if (!text) return null;
	if (/^[[{]/.test(text)) {
		try {
			JSON.parse(text);
			return "json";
		} catch {}
	}
	const matches = GUESSES.filter(([, pattern]) => pattern.test(text));
	return matches.length === 1 ? (matches[0]?.[0] ?? null) : null;
}

function suggestion(block: ComposerCodeAt): string | null {
	if (block.parts.tag || block.parts.info) return null;
	const cached = guesses.get(block.node);
	if (cached !== undefined) return cached;
	const guess = guessCodeLanguage(bodySample(block));
	guesses.set(block.node, guess);
	return guess;
}

export function composerCodeInfos(state: EditorState): ComposerCodeInfo[] {
	if (!isLiveMarkdown(state)) return [];
	return liveCodeBlocks(state.doc).map((block) => {
		const { tag } = block.parts;
		return {
			pos: block.pos,
			language: codeLanguageId(tag) ?? (PLAIN_TAGS.has(tag.toLowerCase()) ? PLAIN_CODE : null),
			label: codeLanguageLabel(tag),
			suggestion: suggestion(block),
			collapsed: isCodeCollapsed(state, block.pos),
			active: revealsCode(state, block),
		};
	});
}

export function composerCodeAction(
	state: EditorState,
	pos: number,
	action: ComposerCodeAction,
): Transaction | null {
	const code = codeAtPos(state, pos);
	if (!code) return null;
	if (action.kind === "expand") return collapseCode(state.tr, pos, false);
	if (action.kind === "collapse") {
		const tr = collapseCode(state.tr, pos, true);
		const end = code.start + code.parts.openTo;
		const { head } = state.selection;
		const inBody = head > end && head < pos + code.node.nodeSize;
		return inBody ? tr.setSelection(TextSelection.create(tr.doc, end)) : tr;
	}
	const { tag, info, marker, openTo } = code.parts;
	const open = code.text.slice(0, openTo);
	const after = open.indexOf(marker) + marker.length;
	if (!tag && info) {
		const gap = /\s/.test(open[after] ?? "") ? "" : " ";
		return closeHistory(state.tr.insertText(action.language + gap, code.start + after));
	}
	const from = code.start + (tag ? open.indexOf(tag, after) : after);
	return closeHistory(state.tr.insertText(action.language, from, from + tag.length));
}

export function composerCodeText(state: EditorState, pos: number): string | null {
	const code = codeAtPos(state, pos);
	if (!code) return null;
	const { doc } = state;
	const from = toTextOffset(doc, code.start + code.parts.bodyFrom);
	const to = toTextOffset(doc, code.start + code.parts.bodyTo);
	return readComposerDoc(doc).text.slice(from, to);
}

function fencedRange(
	draft: ComposerDraft,
	start: number,
	end: number,
): { from: number; to: number } | null {
	const { text, chips } = draft;
	const from = Math.max(0, Math.min(start, end));
	let to = Math.min(text.length, Math.max(start, end));
	const inside = (at: number) => chips.some((chip) => chip.from < at && at < chip.to);
	const folded = chips.some((chip) => chip.from < to && to <= chip.to);
	if (to > from && text[to - 1] === "\n" && !folded) to--;
	const nested = draftFences(draft).some(
		(fence) =>
			((fence.from < to && from < fence.to) || (fence.closeFrom === null && from >= fence.from)) &&
			(fence.from < from || fence.to > to),
	);
	return inside(from) || inside(to) || nested ? null : { from, to };
}

export function canFenceCode(draft: ComposerDraft, start: number, end: number): boolean {
	return fencedRange(draft, start, end) !== null;
}

export function fenceCodeDraft(
	draft: ComposerDraft,
	start: number,
	end: number,
	language = "",
): { draft: ComposerDraft; from: number; to: number } | null {
	const range = fencedRange(draft, start, end);
	if (!range) return null;
	const { text } = draft;
	const { from, to } = range;
	const content = text.slice(from, to);
	let run = 2;
	for (const match of content.matchAll(/^ {0,3}(`+)/gm)) run = Math.max(run, match[1]?.length ?? 0);
	const marker = "`".repeat(run + 1);
	const open = `${from > 0 && text[from - 1] !== "\n" ? "\n" : ""}${marker}${language}\n`;
	const close = `\n${marker}${to < text.length && text[to] !== "\n" ? "\n" : ""}`;
	const head = from + open.length;
	return {
		draft: editDraft(editDraft(draft, to, to, close), from, from, open),
		from: head,
		to: head + content.length,
	};
}

export function wrapComposerCode(
	state: EditorState,
	start: number,
	end: number,
	language = "",
): Transaction | null {
	const fenced = fenceCodeDraft(readComposerDoc(state.doc), start, end, language);
	if (!fenced) return null;
	const tr = replaceComposerDraft(state.tr, fenced.draft);
	const selection = TextSelection.create(
		tr.doc,
		toDocPos(tr.doc, fenced.from),
		toDocPos(tr.doc, fenced.to),
	);
	return closeHistory(tr.setSelection(selection).scrollIntoView());
}
