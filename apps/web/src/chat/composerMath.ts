import type { KatexOptions } from "katex";
import { CHIP_PLACEHOLDER } from "./composerFence";

export const FORMULA_LIMIT = 2_000;

export interface ComposerFormula {
	from: number;
	to: number;
	display: boolean;
}

type Range = { from: number; to: number };

export interface ComposerMathRenderer {
	valid(tex: string, display: boolean): boolean;
	render(tex: string, display: boolean, into: HTMLElement): void;
}

export interface ComposerMathDeps {
	renderer(): ComposerMathRenderer | null;
	load(): void;
	subscribe(listener: () => void): () => void;
}

const OPTIONS: KatexOptions = {
	output: "mathml",
	throwOnError: true,
	trust: false,
	strict: "ignore",
	maxSize: 20,
	maxExpand: 1000,
};

export function escaped(text: string, at: number): boolean {
	let count = 0;
	while (at - 1 - count >= 0 && text[at - 1 - count] === "\\") count++;
	return count % 2 === 1;
}

function nextFrom(find: (from: number) => Range | null): (from: number) => Range | null {
	let found: Range | null | undefined;
	return (from) => {
		if (found === undefined || (found !== null && found.from < from)) found = find(from);
		return found;
	};
}

function searching(text: string, token: string, unescaped: boolean) {
	return nextFrom((from) => {
		let at = text.indexOf(token, from);
		while (unescaped && at >= 0 && escaped(text, at)) at = text.indexOf(token, at + 1);
		return at < 0 ? null : { from: at, to: at + token.length };
	});
}

function matching(text: string, pattern: RegExp) {
	return nextFrom((from) => {
		pattern.lastIndex = from;
		const match = pattern.exec(text);
		return match ? { from: match.index, to: match.index + match[0].length } : null;
	});
}

function disjoint(ranges: readonly Range[]): Range[] {
	const out: Range[] = [];
	for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from)) {
		const last = out.at(-1);
		if (last && from <= last.to) last.to = Math.max(last.to, to);
		else out.push({ from, to });
	}
	return out;
}

export function composerFormulas(text: string, guarded: readonly Range[] = []): ComposerFormula[] {
	const out: ComposerFormula[] = [];
	const guards = disjoint(guarded);
	let guard = 0;
	const closers: Record<string, (from: number) => Range | null> = {
		$: searching(text, "$$", true),
		"(": searching(text, "\\)", true),
		"[": searching(text, "\\]", true),
	};
	const filled = matching(text, /\S/g);
	const blank = matching(text, /\n[ \t]*\n/g);
	const chip = searching(text, CHIP_PLACEHOLDER, false);
	const candidate = /[$\\]/g;
	let at = 0;
	while (at < text.length - 1) {
		candidate.lastIndex = at;
		at = candidate.exec(text)?.index ?? text.length;
		const lead = text[at];
		const next = text[at + 1] ?? "";
		const bracket = lead === "\\" && (next === "(" || next === "[");
		if ((!bracket && !(lead === "$" && next === "$")) || escaped(text, at)) {
			at++;
			continue;
		}
		const body = at + 2;
		const end = closers[next]?.(body)?.from ?? -1;
		while ((guards[guard]?.to ?? text.length + 1) <= at) guard++;
		if (
			end < 0 ||
			end >= body + FORMULA_LIMIT ||
			(filled(body)?.from ?? end) >= end ||
			(blank(body)?.to ?? end + 1) <= end ||
			(chip(body)?.from ?? end) < end ||
			(guards[guard]?.from ?? end + 2) < end + 2
		) {
			at += 2;
			continue;
		}
		out.push({ from: at, to: end + 2, display: next !== "(" });
		at = end + 2;
	}
	return out;
}

export function insideFormula(formulas: readonly ComposerFormula[], at: number): boolean {
	let low = 0;
	let high = formulas.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((formulas[mid]?.from ?? 0) < at) low = mid;
		else high = mid - 1;
	}
	const formula = formulas[low];
	return !!formula && formula.from < at && at < formula.to;
}

let renderer: ComposerMathRenderer | null = null;
let loading = false;
const listeners = new Set<() => void>();

function load(): void {
	if (loading) return;
	loading = true;
	import("katex")
		.then(({ default: katex }) => {
			renderer = {
				valid(tex, display) {
					try {
						katex.renderToString(tex, { ...OPTIONS, displayMode: display });
						return true;
					} catch {
						return false;
					}
				},
				render(tex, display, into) {
					katex.render(tex, into, { ...OPTIONS, displayMode: display });
				},
			};
			for (const listener of listeners) listener();
		})
		.catch(() => {});
}

export const composerMath: ComposerMathDeps = {
	renderer: () => renderer,
	load,
	subscribe(listener) {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
};
