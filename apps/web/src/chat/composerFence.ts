import { CODE_LANGUAGES, codeLanguageId } from "@/lib/codeLanguages";
import type { ComposerDraft } from "./composerDraft";

export interface ComposerSourceLine {
	from: number;
	to: number;
	text: string;
}

export interface ComposerFence {
	from: number;
	to: number;
	openTo: number;
	closeFrom: number | null;
	marker: string;
	info: string;
}

export interface FenceParts {
	marker: string;
	info: string;
	tag: string;
	openTo: number;
	bodyFrom: number;
	bodyTo: number;
	closeFrom: number | null;
	lines: number;
}

const OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const TAG_LIMIT = 64;
export const CHIP_PLACEHOLDER = "\uFFFC";

export function sourceLines(text: string): ComposerSourceLine[] {
	const lines: ComposerSourceLine[] = [];
	let from = 0;
	for (;;) {
		const end = text.indexOf("\n", from);
		const to = end < 0 ? text.length : end;
		lines.push({ from, to, text: text.slice(from, to) });
		if (end < 0) return lines;
		from = end + 1;
	}
}

function openingFence(line: string): { marker: string; info: string } | null {
	const match = OPEN.exec(line);
	const marker = match?.[1];
	const info = match?.[2] ?? "";
	if (!marker || (marker.startsWith("`") && info.includes("`"))) return null;
	return { marker, info: info.trim() };
}

function closesFence(line: string, marker: string): boolean {
	const run = CLOSE.exec(line)?.[1];
	return !!run && run[0] === marker[0] && run.length >= marker.length;
}

export function composerFences(text: string): ComposerFence[] {
	if (!text.includes("```") && !text.includes("~~~")) return [];
	const fences: ComposerFence[] = [];
	let open: { line: ComposerSourceLine; marker: string; info: string } | null = null;
	for (const line of sourceLines(text)) {
		if (!open) {
			const fence = openingFence(line.text);
			if (fence) open = { line, ...fence };
			continue;
		}
		if (!closesFence(line.text, open.marker)) continue;
		const { marker, info } = open;
		fences.push({
			from: open.line.from,
			to: line.to,
			openTo: open.line.to,
			closeFrom: line.from,
			marker,
			info,
		});
		open = null;
	}
	if (open) {
		const { line, marker, info } = open;
		fences.push({
			from: line.from,
			to: text.length,
			openTo: line.to,
			closeFrom: null,
			marker,
			info,
		});
	}
	return fences;
}

export function placeholderSource({ text, chips }: ComposerDraft) {
	let placeholder = "";
	let at = 0;
	const starts: number[] = [];
	const shifts: number[] = [];
	let delta = 0;
	for (const chip of chips) {
		placeholder += text.slice(at, chip.from) + CHIP_PLACEHOLDER;
		at = chip.to;
		starts.push(chip.from - delta);
		delta += chip.to - chip.from - 1;
		shifts.push(delta);
	}
	placeholder += text.slice(at);
	const toSource = (offset: number) => {
		let low = 0;
		let high = starts.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if ((starts[mid] ?? 0) < offset) low = mid + 1;
			else high = mid;
		}
		return offset + (low ? (shifts[low - 1] ?? 0) : 0);
	};
	return { text: chips.length ? placeholder : text, toSource };
}

export function draftFences(draft: ComposerDraft): ComposerFence[] {
	const { text, toSource } = placeholderSource(draft);
	return composerFences(text).map((fence) => ({
		...fence,
		from: toSource(fence.from),
		to: toSource(fence.to),
		openTo: toSource(fence.openTo),
		closeFrom: fence.closeFrom === null ? null : toSource(fence.closeFrom),
	}));
}

export function fenceParts(text: string): FenceParts | null {
	const newline = text.indexOf("\n");
	const openTo = newline < 0 ? text.length : newline;
	const open = openingFence(text.slice(0, openTo));
	if (!open) return null;
	const last = text.lastIndexOf("\n") + 1;
	const closeFrom = last > openTo && closesFence(text.slice(last), open.marker) ? last : null;
	const bodyFrom = Math.min(openTo + 1, text.length);
	const bodyTo = closeFrom === null ? text.length : Math.max(bodyFrom, closeFrom - 1);
	const hasBody = closeFrom === null ? text.length > openTo : closeFrom > openTo + 1;
	const word = open.info.split(/\s/, 1)[0] ?? "";
	return {
		...open,
		tag: word.length > TAG_LIMIT || word.includes(CHIP_PLACEHOLDER) ? "" : word,
		openTo,
		bodyFrom,
		bodyTo,
		closeFrom,
		lines: hasBody ? text.slice(bodyFrom, bodyTo).split("\n").length : 0,
	};
}

export function codeLanguageLabel(tag: string): string {
	const id = codeLanguageId(tag);
	const language = id ? CODE_LANGUAGES.find((candidate) => candidate.id === id) : undefined;
	return language?.aliases[0] ?? tag;
}
