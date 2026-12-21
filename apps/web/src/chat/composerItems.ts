import { type ComposerSourceLine, sourceLines } from "./composerFence";
import { type ComposerFormula, composerFormulas, escaped, insideFormula } from "./composerMath";

export const LIST_QUOTE = /^(?:[ \t]*>[ \t]?)*/;
export const LIST_ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+|$)(\[[ xX]\](?:[ \t]+|$))?/;
export const LIST_RULE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
export const LIST_BREAK = /^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|`{3}|~{3})/;
const QUOTED = /^[ \t]{0,3}>/;
const SETEXT = /^[ \t]{0,3}(?:=+|-+)[ \t]*$/;

export function indentColumns(indent: string): number {
	let width = 0;
	for (const char of indent) width = char === "\t" ? width + 4 - (width % 4) : width + 1;
	return width;
}

export function listItemLines(
	lines: readonly ComposerSourceLine[],
	limit: number,
	formulas: readonly ComposerFormula[] = [],
) {
	const items: { from: number; to: number }[] = [];
	let open: { from: number; to: number } | null = null;
	let paragraph = false;
	let inList = false;
	const close = () => {
		if (open) items.push(open);
		open = null;
	};
	for (const { from, to, text } of lines) {
		if (insideFormula(formulas, from)) {
			if (open) open.to = to;
			else paragraph = true;
			continue;
		}
		const match = items.length < limit && !LIST_RULE.test(text) ? LIST_ITEM.exec(text) : null;
		if (match) {
			const [whole, indent = "", , digits] = match;
			const empty = !text.slice(whole.length).trim() && !match[6];
			const code = indentColumns(indent) >= 4 && !inList;
			const interrupts = paragraph && !open;
			if (!code && (!interrupts || (!empty && (digits === undefined || Number(digits) === 1)))) {
				close();
				open = { from, to };
				inList = true;
				paragraph = false;
				continue;
			}
		}
		if (!text.trim()) {
			close();
			paragraph = false;
			continue;
		}
		if (open && !LIST_BREAK.test(text) && !QUOTED.test(text) && !LIST_RULE.test(text)) {
			open.to = to;
			continue;
		}
		close();
		paragraph = true;
		inList = inList && /^[ \t]/.test(text);
	}
	close();
	return items;
}

function inlineBreaks(lines: readonly ComposerSourceLine[]): number[] {
	const items = new Set(listItemLines(lines, Number.POSITIVE_INFINITY).map(({ from }) => from));
	const breaks: number[] = [];
	let alone = false;
	let quoted = false;
	for (const { from, text } of lines) {
		const quote = QUOTED.test(text);
		const own = !text.trim() || LIST_BREAK.test(text) || SETEXT.test(text) || LIST_RULE.test(text);
		const item: boolean = items.has(from) || (quoted && !quote && LIST_ITEM.test(text));
		if (alone || own || item || (quote && !quoted)) breaks.push(from);
		alone = own;
		quoted = quote || (quoted && !own && !item);
	}
	return breaks;
}

function codeSpans(text: string): { from: number; to: number }[] {
	const runs = Array.from(text.matchAll(/`+/g), ({ index, 0: run }) => ({
		from: index,
		to: index + run.length,
	}));
	const closers = new Map<number, number[]>();
	runs.forEach(({ from, to }, index) => {
		const same = closers.get(to - from);
		if (same) same.push(index);
		else closers.set(to - from, [index]);
	});
	const passed = new Map<number, number>();
	const lines = sourceLines(text);
	let breaks: number[] | undefined;
	let line = 0;
	let region = 0;
	const spans: { from: number; to: number }[] = [];
	for (let index = 0; index < runs.length; index++) {
		const run = runs[index];
		if (!run) break;
		const from = escaped(text, run.from) ? run.from + 1 : run.from;
		const same = closers.get(run.to - from);
		if (!same) continue;
		let next = passed.get(run.to - from) ?? 0;
		while ((same[next] ?? runs.length) <= index) next++;
		passed.set(run.to - from, next);
		const close = runs[same[next] ?? runs.length];
		if (!close) continue;
		while ((lines[line]?.to ?? text.length) < from) line++;
		if ((lines[line]?.to ?? text.length) < close.from) {
			breaks ??= inlineBreaks(lines);
			while ((breaks[region] ?? text.length + 1) <= from) region++;
			if ((breaks[region] ?? text.length + 1) <= close.from) continue;
		}
		spans.push({ from, to: close.to });
		index = same[next] ?? index;
	}
	return spans;
}

export function itemFormulas(text: string): ComposerFormula[] {
	const formulas = composerFormulas(text);
	if (!formulas.length || !text.includes("`")) return formulas;
	return composerFormulas(text, codeSpans(text));
}
