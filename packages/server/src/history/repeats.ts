import type { RepeatDrafts, RepeatMatch, RepeatPick } from "@thinkrail/contracts";
import {
	isValidSkillName,
	REPEAT_MAX_TEXT_LENGTH,
	SKILL_NAME_MAX_LENGTH,
} from "@thinkrail/contracts";
import type { HistoryEntry } from "./extract";
import type { HistorySession } from "./historyIndex";

export const REPEAT_MIN_WORDS = 8;
export const REPEAT_SIMILARITY = 0.6;
export const REPEAT_MIN_SESSIONS = 3;
export const REPEAT_MIN_DAYS = 2;

const SHINGLE = 3;
const PROCEDURE_WORDS = 60;
const DESCRIPTION_CHARS = 200;
const NAME_WORDS = 3;

type VariableKind = "url" | "path" | "file" | "number";

export interface Instruction {
	eligible: boolean;
	words: readonly string[];
	variables: readonly string[];
	kinds: readonly VariableKind[];
}

const FENCE = /```[\s\S]*?(?:```|$)/g;
const INLINE_CODE = /`[^`\n]*`/g;
const OPEN_TAG = /<([A-Za-z][\w-]*)(?:\s[^<>\n]{0,200})?>/g;
const CLOSE_TAG = /<\/([A-Za-z][\w-]*)>/g;
const FILE_EXT =
	"ts|tsx|js|jsx|mjs|cjs|json|jsonl|md|mdx|py|rs|go|java|kt|swift|rb|php|c|h|cpp|hpp|cs|css|scss|html|vue|svelte|yml|yaml|toml|txt|sh|sql|lock|log|png|jpg|jpeg|gif|svg|pdf|csv|xml";
const SEP = String.raw`[\/\\]`;
const SEGMENT = String.raw`[\w.@-]`;
const VARIABLE = new RegExp(
	[
		String.raw`(?<url>\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'\`]+)`,
		String.raw`(?<file>(?<![\w@/\\])(?:[a-z]:${SEP}|\\\\)?${SEGMENT}+(?:${SEP}${SEGMENT}+)*\.(?:${FILE_EXT})\b)`,
		String.raw`(?<path>(?<![\w@])(?:~|\.{1,2}|[a-z]:|\\)?${SEP}${SEGMENT}+(?:${SEP}${SEGMENT}*)*|(?<![\w@/\\])${SEGMENT}+(?:${SEP}${SEGMENT}+){2,}${SEP}?)`,
		String.raw`(?<number>#\d+\b)`,
	].join("|"),
	"gi",
);
const TRAILING = /[.,;:!?)\]]+$/;
const WORD = /\p{L}[\p{L}\p{M}'’-]*/gu;
const STOPWORDS = new Set(
	"a also an and are as at be by can carefully could do for from had has have i in is it its just me my need needs now of on or our please really should so that the then this to us very we will with would you your".split(
		" ",
	),
);
const RULE_WORDING =
	/(?:^|[.!?]\s+|\n)\s*(?:please\s+)?(?:always|never|don['’]t|do not|prefer|avoid|make sure|from now on)\b/i;
const STEP_WORDING = /\b(?:then|after that|afterwards|first|finally|step \d|next,)\b/i;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/gm;

interface Range {
	start: number;
	end: number;
}

/** `<tag …>…</tag>` blocks in one pass: each opening tag takes the next closing tag of its name. */
function tagRanges(text: string): Range[] {
	const closes = new Map<string, number[]>();
	for (const match of text.matchAll(CLOSE_TAG)) {
		const list = closes.get(match[1] ?? "") ?? [];
		list.push(match.index ?? 0);
		closes.set(match[1] ?? "", list);
	}
	const cursor = new Map<string, number>();
	const ranges: Range[] = [];
	let consumed = 0;
	for (const match of text.matchAll(OPEN_TAG)) {
		const start = match.index ?? 0;
		const name = match[1] ?? "";
		const list = closes.get(name);
		if (start < consumed || !list) continue;
		const openEnd = start + match[0].length;
		let at = cursor.get(name) ?? 0;
		while (at < list.length && (list[at] ?? 0) < openEnd) at += 1;
		cursor.set(name, at);
		const close = list[at];
		if (close === undefined) continue;
		const end = close + name.length + 3;
		ranges.push({ start, end });
		consumed = end;
		cursor.set(name, at + 1);
	}
	return ranges;
}

/** Code and tagged blocks, merged and in order, found in linear time. */
function blockRanges(text: string): Range[] {
	const ranges = [
		...[...text.matchAll(FENCE)].map((m) => ({
			start: m.index ?? 0,
			end: (m.index ?? 0) + m[0].length,
		})),
		...tagRanges(text),
		...[...text.matchAll(INLINE_CODE)].map((m) => ({
			start: m.index ?? 0,
			end: (m.index ?? 0) + m[0].length,
		})),
	].sort((a, b) => a.start - b.start);
	const merged: Range[] = [];
	for (const range of ranges) {
		const last = merged.at(-1);
		if (last && range.start < last.end) last.end = Math.max(last.end, range.end);
		else merged.push({ ...range });
	}
	return merged;
}

function stripBlocks(text: string): string {
	let out = "";
	let at = 0;
	for (const block of blockRanges(text)) {
		out += `${text.slice(at, block.start)} `;
		at = block.end;
	}
	return out + text.slice(at);
}

function variableKind(groups: Record<string, string | undefined>): VariableKind {
	if (groups.url) return "url";
	if (groups.file) return "file";
	if (groups.number) return "number";
	return "path";
}

interface Span {
	start: number;
	end: number;
	value: string;
	kind: VariableKind;
}

function variableSpans(text: string): Span[] {
	const spans: Span[] = [];
	for (const match of text.matchAll(VARIABLE)) {
		const raw = match[0];
		const value = raw.replace(TRAILING, "");
		if (!value) continue;
		const start = match.index ?? 0;
		spans.push({
			start,
			end: start + value.length,
			value,
			kind: variableKind(match.groups ?? {}),
		});
	}
	return spans;
}

function maskSpans(text: string, spans: readonly Span[]): string {
	let out = "";
	let at = 0;
	for (const span of spans) {
		out += `${text.slice(at, span.start)} `;
		at = span.end;
	}
	return out + text.slice(at);
}

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/** Letter words; a run in a script written without spaces (Chinese, Japanese) is split into words. */
function wordsOf(text: string): string[] {
	const words: string[] = [];
	for (const run of text.toLowerCase().match(WORD) ?? []) {
		if (!UNSPACED.test(run)) {
			words.push(run.replace(/['’-]+$/, ""));
			continue;
		}
		for (const part of segmenter.segment(run)) if (part.isWordLike) words.push(part.segment);
	}
	return words;
}

const TOO_LONG: Instruction = { eligible: false, words: [], variables: [], kinds: [] };

/**
 * A prompt's instruction words and its variable parts (URLs, paths, file names, `#n`), in order. A text
 * over `REPEAT_MAX_TEXT_LENGTH` (a pasted log, not an instruction) is ineligible before any parsing.
 */
export function instructionOf(text: string): Instruction {
	return text.length > REPEAT_MAX_TEXT_LENGTH ? TOO_LONG : parseInstruction(text);
}

function parseInstruction(text: string): Instruction {
	const prose = stripBlocks(text);
	const spans = variableSpans(prose);
	const words = wordsOf(maskSpans(prose, spans));
	const variables: string[] = [];
	const kinds: VariableKind[] = [];
	for (const span of spans) {
		if (variables.includes(span.value)) continue;
		variables.push(span.value);
		kinds.push(span.kind);
	}
	const eligible = !text.trimStart().startsWith("/") && words.length >= REPEAT_MIN_WORDS;
	return { eligible, words, variables, kinds };
}

function fnv(text: string): number {
	let hash = 0x811c9dc5;
	for (let at = 0; at < text.length; at++) {
		hash ^= text.charCodeAt(at);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

function shingles(words: readonly string[]): Set<number> {
	const out = new Set<number>();
	for (let at = 0; at + SHINGLE <= words.length; at++)
		out.add(fnv(words.slice(at, at + SHINGLE).join(" ")));
	return out;
}

function overlap(a: ReadonlySet<number>, b: ReadonlySet<number>): number {
	let common = 0;
	const [small, large] = a.size <= b.size ? [a, b] : [b, a];
	for (const item of small) if (large.has(item)) common += 1;
	return common;
}

export function jaccard(a: ReadonlySet<number>, b: ReadonlySet<number>): number {
	if (a.size === 0 || b.size === 0) return 0;
	const common = overlap(a, b);
	return common / (a.size + b.size - common);
}

function containedIn(part: ReadonlySet<number>, whole: ReadonlySet<number>): number {
	return part.size === 0 ? 0 : overlap(part, whole) / part.size;
}

/** An opaque hash of the instruction words, naming one wording of it on the wire. */
export function fingerprintOf(words: readonly string[]): string {
	return `r${fnv(words.join(" ")).toString(36)}${words.length.toString(36)}`;
}

/** A prompt remembered as hashes only: "Don't suggest", or already saved from the hint. */
export interface MutedRepeat {
	fingerprint: string;
	shingles: readonly number[];
}

/** The hashed 3-word shingles of a prompt's instruction, to remember it without its text. */
export function mutedRepeatOf(text: string): MutedRepeat {
	const instruction = instructionOf(text);
	return {
		fingerprint: fingerprintOf(instruction.words),
		shingles: [...shingles(instruction.words)].sort((a, b) => a - b),
	};
}

const entryShingles = new WeakMap<HistoryEntry, Set<number> | null>();
const COVERED_CACHE = 256;
const coveredCache = new Map<string, Set<number>>();

/** A saved body's shingles, parsed once per body text (bodies rarely change between checks). */
function coveredShingles(body: string): Set<number> {
	const cached = coveredCache.get(body);
	if (cached) return cached;
	const value = shingles(parseInstruction(body).words);
	coveredCache.set(body, value);
	if (coveredCache.size > COVERED_CACHE) {
		const oldest = coveredCache.keys().next().value;
		if (oldest !== undefined) coveredCache.delete(oldest);
	}
	return value;
}

function shinglesOfEntry(entry: HistoryEntry): Set<number> | null {
	const cached = entryShingles.get(entry);
	if (cached !== undefined) return cached;
	const instruction = instructionOf(entry.text);
	const value = instruction.eligible ? shingles(instruction.words) : null;
	entryShingles.set(entry, value);
	return value;
}

function localDay(timestamp: number): string {
	const date = new Date(timestamp);
	return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function sentencesOf(text: string): string[] {
	return text
		.split(/(?<=[.!?])\s+|\n+/)
		.map((sentence) => sentence.trim())
		.filter((sentence) => wordsOf(sentence).length >= 3);
}

function proseSpans(text: string): Span[] {
	const blocks = blockRanges(text);
	return variableSpans(text).filter(
		(span) => !blocks.some((block) => span.start < block.end && block.start < span.end),
	);
}

function tidyProse(text: string): string {
	return text
		.replace(/[ \t]+([.,;:!?])/g, "$1")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/[ \t]+(?=\n)/g, "");
}

const TAIL = /^[\s.,;:!?)\]"'`]*$/;

/**
 * Rewrites the prose variables outside code and tagged blocks, which stay byte for byte. The trailing
 * run of variables (and the punctuation between them) is cut — they are the command's arguments; a
 * variable in the middle of the text becomes `middle(span)`, so the sentence stays whole. Only a
 * blank rewrite (`gaps`) tidies the spacing it leaves; a label or value rewrite changes nothing else.
 */
function rewriteVariables(full: string, middle: (span: Span) => string, gaps = false): string {
	const all = proseSpans(full);
	let cut = full.length;
	let rest = "";
	for (let at = all.length - 1; at >= 0; at--) {
		const span = all[at];
		if (!span) continue;
		rest = full.slice(span.end, cut) + rest;
		if (!TAIL.test(rest)) break;
		cut = span.start;
		rest = "";
	}
	const text = full.slice(0, cut);
	const spans = all.filter((span) => span.end <= cut);
	let out = "";
	let at = 0;
	for (const block of [...blockRanges(text), { start: text.length, end: text.length }]) {
		let segment = "";
		let from = at;
		for (const span of spans) {
			if (span.start < at || span.end > block.start) continue;
			segment += `${text.slice(from, span.start)}${middle(span)}`;
			from = span.end;
		}
		const prose = segment + text.slice(from, block.start);
		out += gaps ? tidyProse(prose) : prose;
		out += text.slice(block.start, block.end);
		at = block.end;
	}
	return out.trim();
}

function withoutVariables(text: string): string {
	return rewriteVariables(text, () => " ", true);
}

const PI_PLACEHOLDER = /\$(?:\d|@|ARGUMENTS|\{)/;

/** Whether pi's template expansion would change `text` (mirrors `substituteArgs`, pinned by a parity test). */
export function holdsPiArgumentSyntax(text: string): boolean {
	return PI_PLACEHOLDER.test(text);
}

export function pickOf(text: string, instruction: Instruction): RepeatPick {
	const plain = withoutVariables(text);
	if (instruction.variables.length === 0 && RULE_WORDING.test(plain)) return "rule";
	const listItems = plain.match(LIST_ITEM)?.length ?? 0;
	if (
		listItems >= 2 ||
		sentencesOf(plain).length >= 2 ||
		instruction.words.length >= PROCEDURE_WORDS ||
		STEP_WORDING.test(plain) ||
		holdsPiArgumentSyntax(text)
	)
		return "skill";
	return "template";
}

function nameOf(words: readonly string[]): string {
	const picked: string[] = [];
	for (const word of words) {
		const slug = word.normalize("NFKD").replace(/[^a-z0-9]/g, "");
		if (!slug || STOPWORDS.has(slug) || picked.includes(slug)) continue;
		picked.push(slug);
		if (picked.length === NAME_WORDS) break;
	}
	const name = picked.join("-").slice(0, SKILL_NAME_MAX_LENGTH).replace(/-+$/, "");
	return isValidSkillName(name) ? name : "repeated-prompt";
}

const ARGUMENT_LABEL: Record<VariableKind, string> = {
	url: "<url>",
	path: "<path>",
	file: "<file>",
	number: "<number>",
};

function templateBodyOf(text: string, variables: readonly string[]): string {
	let out = "";
	let at = 0;
	for (const span of proseSpans(text)) {
		const index = variables.indexOf(span.value);
		if (index < 0) continue;
		out += `${text.slice(at, span.start)}$${index + 1}`;
		at = span.end;
	}
	return (out + text.slice(at)).trim();
}

export function draftsOf(text: string, instruction: Instruction): RepeatDrafts {
	const plain = rewriteVariables(text, (span) => ARGUMENT_LABEL[span.kind]);
	const first = sentencesOf(plain)[0] ?? plain;
	const description = first.replace(/\s+/g, " ").slice(0, DESCRIPTION_CHARS).trim();
	const argumentHint = instruction.kinds.map((kind) => ARGUMENT_LABEL[kind]).join(" ");
	const skillBody = argumentHint
		? `${plain}\n\nApply this to the ${argumentHint} given after the command.`
		: plain;
	return {
		name: nameOf(instruction.words),
		description,
		skillBody,
		templateBody: holdsPiArgumentSyntax(text) ? null : templateBodyOf(text, instruction.variables),
		argumentHint,
		rule: rewriteVariables(text, (span) => span.value)
			.replace(/\s+/g, " ")
			.trim(),
	};
}

export interface FindRepeatInput {
	text: string;
	sessionId?: string;
	sessions: readonly HistorySession[];
	/** Asked only for a session that repeats the text: an answer can cost a lookup. */
	mayRead?: (sessionId: string) => boolean;
	muted: readonly MutedRepeat[];
	covered: readonly string[];
}

/**
 * Whether `text` repeats an instruction sent in at least `REPEAT_MIN_SESSIONS` other sessions on
 * `REPEAT_MIN_DAYS` distinct days, and is neither muted nor already covered by a saved body.
 */
export function findRepeat(input: FindRepeatInput): RepeatMatch | null {
	const instruction = instructionOf(input.text);
	if (!instruction.eligible) return null;
	const fingerprint = fingerprintOf(instruction.words);
	const own = shingles(instruction.words);
	for (const muted of input.muted) {
		if (muted.fingerprint === fingerprint) return null;
		if (jaccard(own, new Set(muted.shingles)) >= REPEAT_SIMILARITY) return null;
	}
	for (const body of input.covered) {
		if (containedIn(own, coveredShingles(body)) >= REPEAT_SIMILARITY) return null;
	}
	const sessions = new Set<string>();
	const days = new Set<string>();
	let since = Number.POSITIVE_INFINITY;
	for (const session of input.sessions) {
		if (session.sessionId === input.sessionId) continue;
		for (const entry of session.entries) {
			if (entry.role !== "user") continue;
			const other = shinglesOfEntry(entry);
			if (!other) continue;
			const ratio = Math.min(other.size, own.size) / Math.max(other.size, own.size);
			if (ratio < REPEAT_SIMILARITY) continue;
			if (jaccard(own, other) < REPEAT_SIMILARITY) continue;
			if (!sessions.has(session.sessionId) && input.mayRead?.(session.sessionId) === false) break;
			sessions.add(session.sessionId);
			days.add(localDay(entry.timestamp));
			since = Math.min(since, entry.timestamp);
		}
	}
	if (sessions.size < REPEAT_MIN_SESSIONS || days.size < REPEAT_MIN_DAYS) return null;
	return {
		fingerprint,
		sessions: sessions.size,
		since,
		pick: pickOf(input.text, instruction),
		variables: [...instruction.variables],
		drafts: draftsOf(input.text, instruction),
	};
}
