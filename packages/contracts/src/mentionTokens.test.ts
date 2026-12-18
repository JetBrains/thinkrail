import { expect, test } from "bun:test";
import { formatMentionToken, mentionSpans, unquoteMentionToken } from "./mentionTokens";

const spellings = (text: string) => mentionSpans(text).map((span) => span.spelling);

test("a name that is one token is written bare, any other spellable name quoted", () => {
	expect(formatMentionToken("scout")).toBe("scout");
	expect(formatMentionToken("c++-windows-adept")).toBe("c++-windows-adept");
	expect(formatMentionToken("pi/reviewer")).toBe("pi/reviewer");
	expect(formatMentionToken("scout dev")).toBe('"scout dev"');
	expect(formatMentionToken("pi/scout dev")).toBe('"pi/scout dev"');
	expect(formatMentionToken('say "hi"')).toBeUndefined();
	expect(formatMentionToken(" padded")).toBeUndefined();
	expect(formatMentionToken("")).toBeUndefined();
	expect(unquoteMentionToken('"scout dev"')).toBe("scout dev");
	expect(unquoteMentionToken("scout")).toBe("scout");
});

test("a mention ends only on a complete boundary, so paths never read as a shorter agent", () => {
	expect(spellings("@worker/.env and @worker\\x and @scout's and a@b.c")).toEqual([]);
	expect(spellings("@scout. @scout, (@pi/reviewer) @scout! end @worker")).toEqual([
		"scout",
		"scout",
		"pi/reviewer",
		"scout",
		"worker",
	]);
	expect(spellings("see @scout.md and @./scout")).toEqual(["scout.md"]);
	expect(spellings('@"scout dev" look, @"scout dev"x')).toEqual(['"scout dev"']);
});

test("spans point at the whole written tag", () => {
	const text = 'go @"scout dev" now';
	const [span] = mentionSpans(text);
	expect(span).toEqual({ start: 3, end: 15, spelling: '"scout dev"' });
	expect(text.slice(span?.start, span?.end)).toBe('@"scout dev"');
});
