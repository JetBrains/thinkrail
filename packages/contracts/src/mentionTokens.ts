const WORD = String.raw`[\p{L}\p{N}_+-]`;
const BARE = new RegExp(`^${WORD}+(?:[./]${WORD}+)*$`, "u");
const MENTION = new RegExp(String.raw`(^|[\s(])@("[^"\n]+"|${WORD}+(?:[./]${WORD}+)*)`, "gu");
const TRAILING_PUNCTUATION = /[,;:!?)]/u;

export interface MentionSpan {
	start: number;
	end: number;
	spelling: string;
}

/** How an agent name is written after `@`: bare when it is one token, quoted otherwise, `undefined` when it cannot be written. */
export function formatMentionToken(name: string): string | undefined {
	if (BARE.test(name)) return name;
	if (name.trim() === "" || name !== name.trim() || /["\r\n]/u.test(name)) return undefined;
	return `"${name}"`;
}

export function unquoteMentionToken(spelling: string): string {
	return spelling.length >= 2 && spelling.startsWith('"') && spelling.endsWith('"')
		? spelling.slice(1, -1)
		: spelling;
}

function endsMention(text: string, end: number): boolean {
	const next = text[end];
	if (next === undefined || /\s/u.test(next) || TRAILING_PUNCTUATION.test(next)) return true;
	if (next !== ".") return false;
	const after = text[end + 1];
	return after === undefined || /\s/u.test(after);
}

/** Every `@spelling` that ends on a complete boundary, so a path such as `@worker/.env` is never read as `@worker`. */
export function mentionSpans(text: string): MentionSpan[] {
	const spans: MentionSpan[] = [];
	for (const match of text.matchAll(MENTION)) {
		const spelling = match[2] ?? "";
		const start = (match.index ?? 0) + (match[1]?.length ?? 0);
		const end = start + 1 + spelling.length;
		if (endsMention(text, end)) spans.push({ start, end, spelling });
	}
	return spans;
}
