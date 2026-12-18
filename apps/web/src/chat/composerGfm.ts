import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { type ComposerFence, type ComposerSourceLine, sourceLines } from "./composerFence";

export type GfmRoot = ReturnType<typeof fromMarkdown>;

export interface ComposerRun {
	from: number;
	start: number;
	to: number;
	firstLine: number;
	endLine: number;
}

export interface GfmParser {
	parse(source: string): GfmRoot;
	peek(source: string): GfmRoot | undefined;
	sweep(): void;
}

const PARSE_OPTIONS = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
const INDENTED = /^[ \t]/;
const GENERATION_LIMIT = 256;
const parsers = new WeakMap<object, GfmParser>();

export function parseGfm(source: string): GfmRoot {
	return fromMarkdown(source, PARSE_OPTIONS);
}

function createParser(): GfmParser {
	let current = new Map<string, GfmRoot>();
	let previous = new Map<string, GfmRoot>();
	const sweep = () => {
		previous = current;
		current = new Map();
	};
	const peek = (source: string) => {
		const kept = current.get(source);
		if (kept) return kept;
		const old = previous.get(source);
		if (old) current.set(source, old);
		return old;
	};
	return {
		peek,
		sweep,
		parse(source) {
			const known = peek(source);
			if (known) return known;
			if (current.size >= GENERATION_LIMIT) sweep();
			const root = parseGfm(source);
			current.set(source, root);
			return root;
		},
	};
}

export function gfmParser(owner: object): GfmParser {
	const known = parsers.get(owner);
	if (known) return known;
	const parser = createParser();
	parsers.set(owner, parser);
	return parser;
}

export function composerRuns(
	text: string,
	fences: readonly ComposerFence[],
	lines: readonly ComposerSourceLine[] = sourceLines(text),
): ComposerRun[] {
	const runs: ComposerRun[] = [];
	let fence = 0;
	let owner = 0;
	let runStart = -1;
	let runOwner = 0;
	const flush = (end: number) => {
		if (runStart < 0) return;
		const firstLine = runStart;
		runStart = -1;
		const first = lines[firstLine];
		const last = lines[end - 1];
		if (!first || !last) return;
		const from = INDENTED.test(first.text) ? (lines[runOwner]?.from ?? first.from) : first.from;
		runs.push({ from, start: first.from, to: last.to, firstLine, endLine: end });
	};
	for (const [index, { from, to, text: line }] of lines.entries()) {
		const code = fences[fence];
		if (code && from >= code.from) {
			if (from === code.from) flush(index);
			if (to >= code.to) fence++;
			owner = index + 1;
			continue;
		}
		if (!line.trim()) {
			flush(index);
			continue;
		}
		if (runStart < 0) {
			runStart = index;
			runOwner = owner;
		}
		if (!INDENTED.test(line)) owner = index;
	}
	flush(lines.length);
	return runs;
}
