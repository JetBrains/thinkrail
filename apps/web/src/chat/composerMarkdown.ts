import { Lexer } from "marked";
import type { ComposerDraft } from "./composerDraft";
import type { ComposerHighlight } from "./useComposerEditor";

const HEADING_CLASS = "tr-text-button text-primary";
const CLASSES = {
	heading: HEADING_CLASS,
	strong: "tr-text-button",
	em: "italic",
	code: "rounded-xs bg-container-elevated-bg tr-code-text",
	link: "text-primary underline underline-offset-2",
};

const MAX_HIGHLIGHTS = 1000;
const MAX_INLINE_LINE = 4000;
const MAX_VISIBLE_TEXT = 16_000;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?=[ \t]|$)/;

export function composerMarkdown({ text, chips }: ComposerDraft): ComposerHighlight[] {
	const highlights: ComposerHighlight[] = [];
	const mark = (kind: keyof typeof CLASSES, from: number, to: number) => {
		if (from < to && highlights.length < MAX_HIGHLIGHTS)
			highlights.push({ from, to, attrs: { class: CLASSES[kind], "data-markdown": kind } });
	};
	let start = 0;
	let budget = MAX_VISIBLE_TEXT;
	function segment(end: number) {
		if (end <= start || budget <= 0 || highlights.length >= MAX_HIGHLIGHTS) return;
		const visible = text.slice(start, Math.min(end, start + budget));
		budget -= visible.length;
		let fence: string | undefined;
		let offset = start;
		for (const line of visible.split("\n")) {
			if (highlights.length >= MAX_HIGHLIGHTS) break;
			const from = offset;
			offset += line.length + 1;
			const atLineStart = from === 0 || text[from - 1] === "\n";
			const delimiter = atLineStart ? FENCE.exec(line)?.[1] : undefined;
			if (fence || delimiter) {
				mark("code", from, from + line.length);
				if (!fence) fence = delimiter;
				else if (delimiter?.startsWith(fence) && line.trim() === delimiter) fence = undefined;
				continue;
			}
			if (atLineStart && HEADING.test(line)) mark("heading", from, from + line.length);
			if (line.length > MAX_INLINE_LINE || !/[*_`[:]/.test(line)) continue;
			let pos = from;
			for (const { type, raw } of Lexer.lexInline(line)) {
				const kind = type === "codespan" ? "code" : type;
				if (kind === "strong" || kind === "em" || kind === "link" || kind === "code")
					mark(kind, pos, pos + raw.length);
				pos += raw.length;
			}
		}
	}
	for (const chip of chips) {
		segment(chip.from);
		start = chip.to;
	}
	segment(text.length);
	return highlights;
}
