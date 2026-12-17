import type { ComposerSourceLine } from "./composerFence";
import { type ComposerFormula, insideFormula } from "./composerMath";

export const LIST_QUOTE = /^(?:[ \t]*>[ \t]?)*/;
export const LIST_ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+|$)(\[[ xX]\](?:[ \t]+|$))?/;
export const LIST_RULE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
export const LIST_BREAK = /^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|`{3}|~{3})/;
const QUOTED = /^[ \t]{0,3}>/;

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
