import type { RepeatDrafts, RepeatMatch, RepeatPick } from "@thinkrail/contracts";
import { isValidSkillName, SKILL_NAME_MAX_LENGTH } from "@thinkrail/contracts";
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

const BLOCKS = /```[\s\S]*?(?:```|$)|<([A-Za-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/g;
const INLINE_CODE = /`[^`\n]*`/g;
const FILE_EXT =
	"ts|tsx|js|jsx|mjs|cjs|json|jsonl|md|mdx|py|rs|go|java|kt|swift|rb|php|c|h|cpp|hpp|cs|css|scss|html|vue|svelte|yml|yaml|toml|txt|sh|sql|lock|log|png|jpg|jpeg|gif|svg|pdf|csv|xml";
const VARIABLE = new RegExp(
	[
		"(?<url>\\b[a-z][a-z0-9+.-]*:\\/\\/[^\\s<>\"'`]+)",
		`(?<file>(?<![\\w@/])[\\w.@-]+(?:\\/[\\w.@-]+)*\\.(?:${FILE_EXT})\\b)`,
		"(?<path>(?<![\\w@])(?:~|\\.{1,2})?\\/[\\w.@-]+(?:\\/[\\w.@-]*)*|(?<![\\w@/])[\\w.@-]+(?:\\/[\\w.@-]+){2,}\\/?)",
		"(?<number>#\\d+\\b)",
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

function stripBlocks(text: string): string {
	return text.replace(BLOCKS, " ").replace(INLINE_CODE, " ");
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

function wordsOf(text: string): string[] {
	return (text.toLowerCase().match(WORD) ?? []).map((word) => word.replace(/['’-]+$/, ""));
}

/** A prompt's instruction words and its variable parts (URLs, paths, file names, `#n`), in order. */
export function instructionOf(text: string): Instruction {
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

interface Range {
	start: number;
	end: number;
}

/** Code and tagged blocks, merged and in order: authored text keeps them byte for byte. */
function blockRanges(text: string): Range[] {
	const ranges = [...text.matchAll(BLOCKS), ...text.matchAll(INLINE_CODE)]
		.map((match) => ({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }))
		.sort((a, b) => a.start - b.start);
	const merged: Range[] = [];
	for (const range of ranges) {
		const last = merged.at(-1);
		if (last && range.start < last.end) last.end = Math.max(last.end, range.end);
		else merged.push({ ...range });
	}
	return merged;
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

function withoutVariables(text: string): string {
	const spans = proseSpans(text);
	let out = "";
	let at = 0;
	for (const block of [...blockRanges(text), { start: text.length, end: text.length }]) {
		const inside = spans
			.filter((span) => span.start >= at && span.end <= block.start)
			.map((span) => ({ ...span, start: span.start - at, end: span.end - at }));
		out += tidyProse(maskSpans(text.slice(at, block.start), inside));
		out += text.slice(block.start, block.end);
		at = block.end;
	}
	return out.trim();
}

/** pi's own argument syntax, which a template would expand: such text cannot be saved losslessly. */
const PI_PLACEHOLDER = /\$(?:\d|@|ARGUMENTS|\{)/;

export function pickOf(text: string, instruction: Instruction): RepeatPick {
	const plain = withoutVariables(text);
	if (instruction.variables.length === 0 && RULE_WORDING.test(plain)) return "rule";
	const listItems = plain.match(LIST_ITEM)?.length ?? 0;
	if (
		listItems >= 2 ||
		sentencesOf(plain).length >= 2 ||
		instruction.words.length >= PROCEDURE_WORDS ||
		STEP_WORDING.test(plain) ||
		PI_PLACEHOLDER.test(text)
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
	const plain = withoutVariables(text);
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
		templateBody: PI_PLACEHOLDER.test(text) ? null : templateBodyOf(text, instruction.variables),
		argumentHint,
		rule: plain.replace(/\s+/g, " ").trim(),
	};
}

export interface FindRepeatInput {
	text: string;
	sessionId?: string;
	sessions: readonly HistorySession[];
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
		const saved = instructionOf(body);
		if (containedIn(own, shingles(saved.words)) >= REPEAT_SIMILARITY) return null;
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
