import { foldMatchText, type PreparedContent, prepareContent } from "@thinkrail/contracts";

export type HistoryRange = [start: number, end: number];

type TermKind = "fuzzy" | "exact" | "prefix" | "suffix" | "equal";

export interface HistoryTerm {
	readonly kind: TermKind;
	readonly text: string;
	readonly negate: boolean;
}

export interface HistoryQuery {
	readonly groups: readonly (readonly HistoryTerm[])[];
}

export interface HistoryMatch {
	readonly score: number;
	readonly ranges: HistoryRange[];
	readonly focus: HistoryRange | null;
}

const SCORE_MATCH = 16;
const SCORE_GAP_START = -3;
const SCORE_GAP_EXTENSION = -1;
const BONUS_BOUNDARY = SCORE_MATCH / 2;
const BONUS_NON_WORD = SCORE_MATCH / 2;
const BONUS_CAMEL_123 = BONUS_BOUNDARY + SCORE_GAP_EXTENSION;
const BONUS_CONSECUTIVE = -(SCORE_GAP_START + SCORE_GAP_EXTENSION);
const BONUS_FIRST_CHAR_MULTIPLIER = 2;

export const FUZZY_SPAN_PER_CHAR = 4;
export const FUZZY_SPAN_SLACK = 8;
const MAX_WINDOWS = 64;
const DP_CELL_BUDGET = 2048;

const CHAR_WHITE = 0;
const CHAR_NON_WORD = 1;
const CHAR_DELIMITER = 2;
const CHAR_LOWER = 3;
const CHAR_UPPER = 4;
const CHAR_LETTER = 5;
const CHAR_NUMBER = 6;

const WHITE = /\s/u;
const LOWER = /\p{Ll}/u;
const UPPER = /\p{Lu}/u;
const LETTER = /[\p{L}\p{M}]/u;
const NUMBER = /\p{N}/u;

function classOfCode(code: number): number {
	if (code < 0x80) {
		if (code >= 0x61 && code <= 0x7a) return CHAR_LOWER;
		if (code >= 0x41 && code <= 0x5a) return CHAR_UPPER;
		if (code >= 0x30 && code <= 0x39) return CHAR_NUMBER;
		if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) return CHAR_WHITE;
		if (code === 0x2f || code === 0x2c || code === 0x3a || code === 0x3b || code === 0x7c) {
			return CHAR_DELIMITER;
		}
		return CHAR_NON_WORD;
	}
	const char = String.fromCharCode(code);
	if (WHITE.test(char)) return CHAR_WHITE;
	if (LOWER.test(char)) return CHAR_LOWER;
	if (UPPER.test(char)) return CHAR_UPPER;
	if (NUMBER.test(char)) return CHAR_NUMBER;
	if (LETTER.test(char)) return CHAR_LETTER;
	return CHAR_NON_WORD;
}

function bonusFor(previous: number, current: number): number {
	if (current > CHAR_NON_WORD && previous <= CHAR_DELIMITER) return BONUS_BOUNDARY;
	if (
		(previous === CHAR_LOWER && current === CHAR_UPPER) ||
		(previous !== CHAR_NUMBER && current === CHAR_NUMBER)
	) {
		return BONUS_CAMEL_123;
	}
	if (current === CHAR_NON_WORD || current === CHAR_DELIMITER) return BONUS_NON_WORD;
	if (current === CHAR_WHITE) return BONUS_BOUNDARY;
	return 0;
}

class Subject {
	readonly folded: string;
	private readonly raw: string;
	private readonly at: (index: number) => number;

	constructor(raw: string, folded: string, at: (index: number) => number) {
		this.raw = raw;
		this.folded = folded;
		this.at = at;
	}

	static of(content: PreparedContent): Subject {
		return new Subject(content.raw, content.fold.text, content.fold.at);
	}

	/** The same text under a one-unit-per-character encoding; `starts` maps its indices to `folded`'s. */
	encoded(text: string, starts: readonly number[]): Subject {
		return new Subject(this.raw, text, (index) => this.at(starts[index] ?? this.folded.length));
	}

	rawIndex(index: number): number {
		return this.at(index);
	}

	private classAt(rawIndex: number): number {
		return rawIndex < 0 ? CHAR_WHITE : classOfCode(this.raw.charCodeAt(rawIndex));
	}

	bonusAt(index: number): number {
		const raw = this.at(index);
		return bonusFor(this.classAt(raw - 1), this.classAt(raw));
	}
}

export function parseHistoryQuery(query: string): HistoryQuery {
	const groups: HistoryTerm[][] = [];
	let current: HistoryTerm[] = [];
	let afterBar = false;
	let joinNext = false;
	for (const token of query.split(/\s+/)) {
		if (!token) continue;
		if (token === "|" && current.length > 0 && !afterBar) {
			afterBar = true;
			joinNext = true;
			continue;
		}
		afterBar = false;
		let text = token;
		let kind: TermKind = "fuzzy";
		let negate = false;
		if (text.startsWith("!")) {
			negate = true;
			kind = "exact";
			text = text.slice(1);
		}
		if (text !== "$" && text.endsWith("$")) {
			kind = "suffix";
			text = text.slice(0, -1);
		}
		if (text.startsWith("'")) {
			kind = negate ? "fuzzy" : "exact";
			text = text.slice(1);
		} else if (text.startsWith("^")) {
			kind = kind === "suffix" ? "equal" : "prefix";
			text = text.slice(1);
		}
		const folded = foldMatchText(text);
		if (!folded) continue;
		const term: HistoryTerm = { kind, text: folded, negate };
		if (joinNext) current.push(term);
		else {
			if (current.length > 0) groups.push(current);
			current = [term];
		}
		joinNext = false;
	}
	if (current.length > 0) groups.push(current);
	if (joinNext) groups.push([{ kind: "fuzzy", text: "|", negate: false }]);
	return { groups };
}

interface TermHit {
	readonly score: number;
	readonly positions: readonly number[];
}

function maxSpan(length: number): number {
	return length * FUZZY_SPAN_PER_CHAR + FUZZY_SPAN_SLACK;
}

function calculateScore(subject: Subject, term: string, from: number, to: number): TermHit {
	const text = subject.folded;
	const positions: number[] = [];
	let score = 0;
	let inGap = false;
	let consecutive = 0;
	let firstBonus = 0;
	for (let index = from; index < to && positions.length < term.length; index++) {
		if (text.charCodeAt(index) !== term.charCodeAt(positions.length)) {
			score += inGap ? SCORE_GAP_EXTENSION : SCORE_GAP_START;
			inGap = true;
			consecutive = 0;
			firstBonus = 0;
			continue;
		}
		let bonus = subject.bonusAt(index);
		if (consecutive === 0) firstBonus = bonus;
		else {
			if (bonus >= BONUS_BOUNDARY && bonus > firstBonus) firstBonus = bonus;
			bonus = Math.max(bonus, firstBonus, BONUS_CONSECUTIVE);
		}
		score += SCORE_MATCH + (positions.length === 0 ? bonus * BONUS_FIRST_CHAR_MULTIPLIER : bonus);
		positions.push(index);
		inGap = false;
		consecutive++;
	}
	return { score, positions };
}

function runHit(subject: Subject, term: string, start: number): TermHit {
	return calculateScore(subject, term, start, start + term.length);
}

function leadingWhite(text: string): number {
	let index = 0;
	while (index < text.length && classOfCode(text.charCodeAt(index)) === CHAR_WHITE) index++;
	return index;
}

function trailingWhite(text: string): number {
	let index = text.length;
	while (index > 0 && classOfCode(text.charCodeAt(index - 1)) === CHAR_WHITE) index--;
	return text.length - index;
}

function matchExact(subject: Subject, term: string): TermHit | null {
	const text = subject.folded;
	let best: TermHit | null = null;
	let tried = 0;
	for (let index = text.indexOf(term); index >= 0 && tried < MAX_WINDOWS; tried++) {
		const hit = runHit(subject, term, index);
		if (!best || hit.score > best.score) best = hit;
		index = text.indexOf(term, index + 1);
	}
	return best;
}

function matchPrefix(subject: Subject, term: string): TermHit | null {
	const start = leadingWhite(subject.folded);
	return subject.folded.startsWith(term, start) ? runHit(subject, term, start) : null;
}

function matchSuffix(subject: Subject, term: string): TermHit | null {
	const text = subject.folded;
	const start = text.length - trailingWhite(text) - term.length;
	return start >= 0 && text.startsWith(term, start) ? runHit(subject, term, start) : null;
}

function matchEqual(subject: Subject, term: string): TermHit | null {
	const text = subject.folded;
	const start = leadingWhite(text);
	const end = text.length - trailingWhite(text);
	return end - start === term.length && text.startsWith(term, start)
		? runHit(subject, term, start)
		: null;
}

function greedyEnd(text: string, term: string): number {
	let index = -1;
	for (let j = 0; j < term.length; j++) {
		index = text.indexOf(term.charAt(j), index + 1);
		if (index < 0) return -1;
	}
	return index;
}

function perfectScore(length: number): number {
	return SCORE_MATCH * length + BONUS_BOUNDARY * (BONUS_FIRST_CHAR_MULTIPLIER + length - 1);
}

function tightStart(text: string, term: string, end: number, floor: number): number {
	let at = end;
	for (let j = term.length - 2; j >= 0; j--) {
		const code = term.charCodeAt(j);
		do at--;
		while (at >= floor && text.charCodeAt(at) !== code);
		if (at < floor) return -1;
	}
	return at;
}

let scoreRows = new Int32Array(256);
let runRows = new Int32Array(256);
let bonusRow = new Int16Array(64);

function alignWindow(subject: Subject, term: string, lo: number, hi: number): TermHit | null {
	const text = subject.folded;
	const m = term.length;
	const first: number[] = [];
	let cursor = lo;
	for (let j = 0; j < m; j++) {
		const at = text.indexOf(term.charAt(j), cursor);
		if (at < 0 || at > hi) return null;
		first.push(at);
		cursor = at + 1;
	}
	const f0 = first[0] ?? lo;
	const width = hi - f0 + 1;
	const cells = width * m;
	if (scoreRows.length < cells) {
		scoreRows = new Int32Array(cells * 2);
		runRows = new Int32Array(cells * 2);
	}
	if (bonusRow.length < width) bonusRow = new Int16Array(width * 2);
	const H = scoreRows;
	const C = runRows;
	const bonus = bonusRow;
	H.fill(0, 0, cells);
	C.fill(0, 0, cells);
	for (let col = 0; col < width; col++) bonus[col] = subject.bonusAt(f0 + col);

	let maxScore = 0;
	let maxPos = -1;
	let prevH = 0;
	let inGap = false;
	const p0 = term.charCodeAt(0);
	for (let col = 0; col < width; col++) {
		if (text.charCodeAt(f0 + col) === p0) {
			const score = SCORE_MATCH + (bonus[col] ?? 0) * BONUS_FIRST_CHAR_MULTIPLIER;
			H[col] = score;
			C[col] = 1;
			if (m === 1 && score > maxScore) {
				maxScore = score;
				maxPos = col;
			}
			inGap = false;
		} else {
			H[col] = Math.max(prevH + (inGap ? SCORE_GAP_EXTENSION : SCORE_GAP_START), 0);
			inGap = true;
		}
		prevH = H[col] ?? 0;
	}

	for (let j = 1; j < m; j++) {
		const pj = term.charCodeAt(j);
		const row = j * width;
		const start = (first[j] ?? f0) - f0;
		inGap = false;
		for (let col = start; col < width; col++) {
			const left: number = col > start ? (H[row + col - 1] ?? 0) : 0;
			const s2: number = left + (inGap ? SCORE_GAP_EXTENSION : SCORE_GAP_START);
			let s1 = 0;
			let consecutive = 0;
			if (text.charCodeAt(f0 + col) === pj) {
				s1 = (H[row - width + col - 1] ?? 0) + SCORE_MATCH;
				let b = bonus[col] ?? 0;
				consecutive = (C[row - width + col - 1] ?? 0) + 1;
				if (consecutive > 1) {
					const fb = bonus[col - consecutive + 1] ?? 0;
					if (b >= BONUS_BOUNDARY && b > fb) consecutive = 1;
					else b = Math.max(b, BONUS_CONSECUTIVE, fb);
				}
				if (s1 + b < s2) {
					s1 += bonus[col] ?? 0;
					consecutive = 0;
				} else s1 += b;
			}
			C[row + col] = consecutive;
			inGap = s1 < s2;
			const score = Math.max(s1, s2, 0);
			if (j === m - 1 && score > maxScore) {
				maxScore = score;
				maxPos = col;
			}
			H[row + col] = score;
		}
	}
	if (maxPos < 0) return null;

	const positions: number[] = [];
	let i = m - 1;
	let col = maxPos;
	let preferMatch = true;
	while (col >= 0) {
		const row = i * width;
		const start = (first[i] ?? f0) - f0;
		const s = H[row + col] ?? 0;
		const diag = i > 0 && col >= start ? (H[row - width + col - 1] ?? 0) : 0;
		const left = col > start ? (H[row + col - 1] ?? 0) : 0;
		if (s > diag && (s > left || (s === left && preferMatch))) {
			positions.push(f0 + col);
			if (i === 0) break;
			i--;
		}
		const below = row + width + col + 1;
		preferMatch = (C[row + col] ?? 0) > 1 || (below < cells && (C[below] ?? 0) > 0);
		col--;
	}
	if (positions.length !== m) return null;
	positions.reverse();
	return { score: maxScore, positions };
}

function spanOf(hit: TermHit): number {
	return (hit.positions[hit.positions.length - 1] ?? 0) - (hit.positions[0] ?? 0) + 1;
}

function matchFuzzy(subject: Subject, term: string): TermHit | null {
	const text = subject.folded;
	const firstEnd = greedyEnd(text, term);
	if (firstEnd < 0) return null;
	const span = maxSpan(term.length);
	const ceiling = perfectScore(term.length);
	const last = term.charAt(term.length - 1);
	let best: TermHit | null = null;
	let bestEnd = -1;
	let regionStart = -1;
	let regionEnd = -1;
	let windows = 0;
	for (let end = firstEnd; end >= 0; end = text.indexOf(last, end + 1)) {
		const floor = Math.max(0, end - span + 1);
		const start = tightStart(text, term, end, floor);
		if (start < 0) continue;
		if (regionStart < 0) regionStart = floor;
		regionEnd = end;
		const hit = calculateScore(subject, term, start, end + 1);
		if (!best || hit.score > best.score) {
			best = hit;
			bestEnd = end;
		}
		if (best.score >= ceiling) return best;
		if (++windows >= MAX_WINDOWS) break;
	}
	if (!best) return null;
	if ((regionEnd - regionStart + 1) * term.length <= DP_CELL_BUDGET) {
		const region = alignWindow(subject, term, regionStart, regionEnd);
		if (region && region.score >= best.score && spanOf(region) <= span) return region;
	}
	const window = alignWindow(subject, term, Math.max(0, bestEnd - span + 1), bestEnd);
	return window && window.score > best.score ? window : best;
}

const SURROGATE = /[\ud800-\udfff]/;
const CHARACTER_TOKEN_BASE = 0xdc00;
const OTHER_CHARACTER = "\ud800";

/**
 * A character outside the BMP is two code units, and the passes above step unit by unit. Such a term is
 * matched under an encoding where each of its surrogate characters is one lone surrogate (the text's
 * other ones share a filler), so no pass can take half a character.
 */
function matchFuzzyCharacters(subject: Subject, term: string): TermHit | null {
	const tokens = new Map<string, string>();
	let encodedTerm = "";
	for (const character of term) {
		let token = character;
		if (SURROGATE.test(character)) {
			if (!subject.folded.includes(character)) return null;
			token = tokens.get(character) ?? String.fromCharCode(CHARACTER_TOKEN_BASE + tokens.size);
			tokens.set(character, token);
		}
		encodedTerm += token;
	}
	const starts: number[] = [];
	const parts: string[] = [];
	let at = 0;
	for (const character of subject.folded) {
		starts.push(at);
		parts.push(SURROGATE.test(character) ? (tokens.get(character) ?? OTHER_CHARACTER) : character);
		at += character.length;
	}
	starts.push(at);
	const hit = matchFuzzy(subject.encoded(parts.join(""), starts), encodedTerm);
	if (!hit) return null;
	const positions = hit.positions.flatMap((position) => {
		const start = starts[position] ?? 0;
		return (starts[position + 1] ?? at) - start === 2 ? [start, start + 1] : [start];
	});
	return { score: hit.score, positions };
}

function matchTerm(subject: Subject, term: HistoryTerm): TermHit | null {
	switch (term.kind) {
		case "fuzzy":
			return SURROGATE.test(term.text)
				? matchFuzzyCharacters(subject, term.text)
				: matchFuzzy(subject, term.text);
		case "exact":
			return matchExact(subject, term.text);
		case "prefix":
			return matchPrefix(subject, term.text);
		case "suffix":
			return matchSuffix(subject, term.text);
		case "equal":
			return matchEqual(subject, term.text);
	}
}

function toRawRanges(subject: Subject, positions: readonly number[]): HistoryRange[] {
	const ranges: HistoryRange[] = [];
	for (const position of [...positions].sort((a, b) => a - b)) {
		const start = subject.rawIndex(position);
		const end = subject.rawIndex(position + 1);
		if (end <= start) continue;
		const previous = ranges[ranges.length - 1];
		if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end);
		else ranges.push([start, end]);
	}
	return ranges;
}

export function isEmptyHistoryQuery(query: HistoryQuery): boolean {
	return query.groups.length === 0;
}

export function matchHistoryQuery(query: HistoryQuery, text: string): HistoryMatch | null {
	const subject = Subject.of(prepareContent(text));
	let score = 0;
	const positions = new Set<number>();
	let focus: HistoryRange | null = null;
	for (const group of query.groups) {
		let groupHit: TermHit | null = null;
		let matched = false;
		for (const term of group) {
			const hit = matchTerm(subject, term);
			if (term.negate) {
				if (!hit) matched = true;
				continue;
			}
			if (hit && (!groupHit || hit.score > groupHit.score)) groupHit = hit;
		}
		if (!groupHit && !matched) return null;
		if (!groupHit) continue;
		score += groupHit.score;
		for (const position of groupHit.positions) positions.add(position);
		const first = groupHit.positions[0] ?? 0;
		const last = groupHit.positions[groupHit.positions.length - 1] ?? first;
		const from = subject.rawIndex(first);
		if (!focus || from < focus[0]) focus = [from, Math.max(from, subject.rawIndex(last + 1))];
	}
	return { score, ranges: toRawRanges(subject, [...positions]), focus };
}
