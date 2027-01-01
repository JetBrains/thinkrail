import { describe, expect, test } from "bun:test";
import {
	FUZZY_SPAN_PER_CHAR,
	FUZZY_SPAN_SLACK,
	type HistoryRange,
	isEmptyHistoryQuery,
	matchHistoryQuery,
	parseHistoryQuery,
} from "./fuzzy";

const SCORE_MATCH = 16;
const SCORE_GAP_START = -3;
const SCORE_GAP_EXTENSION = -1;
const BONUS_BOUNDARY = 8;
const BONUS_CAMEL_123 = 7;
const BONUS_CONSECUTIVE = 4;

function match(query: string, text: string) {
	return matchHistoryQuery(parseHistoryQuery(query), text);
}

function score(query: string, text: string): number {
	const hit = match(query, text);
	if (!hit) throw new Error(`expected ${query} to match ${text}`);
	return hit.score;
}

function marked(text: string, ranges: readonly HistoryRange[]): string {
	let out = "";
	let at = 0;
	for (const [start, end] of ranges) {
		out += `${text.slice(at, start)}[${text.slice(start, end)}]`;
		at = end;
	}
	return out + text.slice(at);
}

describe("parseHistoryQuery", () => {
	test("reads fzf's extended-search tokens", () => {
		expect(
			parseHistoryQuery("gtcm 'exact ^prefix suffix$ ^whole$ !not !^head !tail$ !'fuzz"),
		).toEqual({
			groups: [
				[{ kind: "fuzzy", text: "gtcm", negate: false }],
				[{ kind: "exact", text: "exact", negate: false }],
				[{ kind: "prefix", text: "prefix", negate: false }],
				[{ kind: "suffix", text: "suffix", negate: false }],
				[{ kind: "equal", text: "whole", negate: false }],
				[{ kind: "exact", text: "not", negate: true }],
				[{ kind: "prefix", text: "head", negate: true }],
				[{ kind: "suffix", text: "tail", negate: true }],
				[{ kind: "fuzzy", text: "fuzz", negate: true }],
			],
		});
	});

	test("joins terms around a standalone | into one OR group", () => {
		expect(parseHistoryQuery("^core go$ | rb$ | py$").groups).toEqual([
			[{ kind: "prefix", text: "core", negate: false }],
			[
				{ kind: "suffix", text: "go", negate: false },
				{ kind: "suffix", text: "rb", negate: false },
				{ kind: "suffix", text: "py", negate: false },
			],
		]);
	});

	test("a leading or repeated | is a literal term, and bare operators are dropped", () => {
		expect(parseHistoryQuery("| a | | ! ' ^ $").groups).toEqual([
			[{ kind: "fuzzy", text: "|", negate: false }],
			[
				{ kind: "fuzzy", text: "a", negate: false },
				{ kind: "fuzzy", text: "|", negate: false },
			],
			[{ kind: "fuzzy", text: "$", negate: false }],
		]);
	});

	test("a trailing | is a literal term of its own", () => {
		const bar = [{ kind: "fuzzy", text: "|", negate: false }] as const;
		const foo = { kind: "fuzzy", text: "foo", negate: false } as const;
		expect(parseHistoryQuery("foo |").groups).toEqual([[foo], [...bar]]);
		expect(parseHistoryQuery("foo | bar |").groups).toEqual([
			[foo, { kind: "fuzzy", text: "bar", negate: false }],
			[...bar],
		]);
		expect(match("foo |", "plain foo")).toBeNull();
		const text = "foo | grep";
		expect(marked(text, match("foo |", text)?.ranges ?? [])).toBe("[foo] [|] grep");
	});

	test("folds case and diacritics, and a blank or operator-only query is empty", () => {
		expect(parseHistoryQuery("CAFÉ").groups).toEqual([
			[{ kind: "fuzzy", text: "cafe", negate: false }],
		]);
		expect(isEmptyHistoryQuery(parseHistoryQuery("   "))).toBe(true);
		expect(isEmptyHistoryQuery(parseHistoryQuery("! ^ '"))).toBe(true);
		expect(isEmptyHistoryQuery(parseHistoryQuery("x"))).toBe(false);
	});
});

describe("matchHistoryQuery", () => {
	test("matches a subsequence and reports the matched characters", () => {
		const text = "git commit -m wip";
		const hit = match("gtcm", text);
		expect(hit).not.toBeNull();
		expect(marked(text, hit?.ranges ?? [])).toBe("[g]i[t] [c]ommit -[m] wip");
		expect(match("gtcmx", text)).toBeNull();
	});

	test("ignores case and diacritics but reports ranges in the original text", () => {
		const composed = "Visit the Café";
		expect(marked(composed, match("cafe", composed)?.ranges ?? [])).toBe("Visit the [Café]");
		const decomposed = "Café au lait";
		expect(marked(decomposed, match("cafe", decomposed)?.ranges ?? [])).toBe("[Café] au lait");
		expect(match("CAFÉ", "cafe")).not.toBeNull();
	});

	test("matches whole characters outside the BMP, never halves of two", () => {
		expect(match("🚀", "😀🪀")).toBeNull();
		expect(match("!'🚀", "😀🪀")).not.toBeNull();
		const text = "😀 ship 🚀 it 🪀";
		expect(marked(text, match("🚀", text)?.ranges ?? [])).toBe("😀 ship [🚀] it 🪀");
		expect(marked(text, match("s🚀i", text)?.ranges ?? [])).toBe("😀 [s]hip [🚀] [i]t 🪀");
		expect(marked(text, match("🚀🪀", text)?.ranges ?? [])).toBe("😀 ship [🚀] it [🪀]");
		expect(match("🚀", text)?.focus).toEqual([8, 10]);
		const accented = "Café 🚀";
		expect(marked(accented, match("e🚀", accented)?.ranges ?? [])).toBe("Caf[é] [🚀]");
	});

	test("a fuzzy term's characters must fall within a bounded span", () => {
		const limit = 2 * FUZZY_SPAN_PER_CHAR + FUZZY_SPAN_SLACK;
		expect(match("ab", `a${"-".repeat(limit - 2)}b`)).not.toBeNull();
		expect(match("ab", `a${"-".repeat(limit - 1)}b`)).toBeNull();
		expect(match("ab", `a${"-".repeat(limit)}b then ab`)).not.toBeNull();
	});

	test("scores like fzf's history scheme", () => {
		expect(score("oBZ", "fooBarbaz1")).toBe(
			SCORE_MATCH * 3 + BONUS_CAMEL_123 + SCORE_GAP_START + SCORE_GAP_EXTENSION * 3,
		);
		expect(score("fbb", "foo bar baz")).toBe(
			SCORE_MATCH * 3 +
				BONUS_BOUNDARY * 2 +
				BONUS_BOUNDARY * 2 +
				2 * SCORE_GAP_START +
				4 * SCORE_GAP_EXTENSION,
		);
		expect(score("rdoc", "/AutomatorDocument.icns")).toBe(
			SCORE_MATCH * 4 + BONUS_CAMEL_123 + BONUS_CONSECUTIVE * 2,
		);
		expect(score("ab", "a xab")).toBe(SCORE_MATCH * 2 + BONUS_CONSECUTIVE);
	});

	test("prefers word boundaries and consecutive runs", () => {
		expect(score("fb", "foo bar")).toBeGreaterThan(score("fb", "xfxbx"));
		expect(score("login", "fix login")).toBeGreaterThan(score("login", "lo gin"));
		expect(score("login", "fix the login")).toBeGreaterThan(score("login", "relogging in"));
		expect(score("fb", "fooBar")).toBeGreaterThan(score("fb", "foobar"));
	});

	test("picks the best alignment, not the first", () => {
		const text = "gxxxxc then git commit";
		expect(marked(text, match("gc", text)?.ranges ?? [])).toBe("gxxxxc then [g]it [c]ommit");
	});

	test("'exact needs a contiguous run and picks its best occurrence", () => {
		expect(match("'gc", "git commit")).toBeNull();
		const text = "relog and login";
		expect(marked(text, match("'log", text)?.ranges ?? [])).toBe("relog and [log]in");
	});

	test("^prefix and suffix$ anchor at the trimmed ends, one whitespace-separated term each", () => {
		expect(marked("  Fix it", match("^fix", "  Fix it")?.ranges ?? [])).toBe("  [Fix] it");
		expect(match("^fix", "please fix")).toBeNull();
		expect(marked("ship it\n", match("it$", "ship it\n")?.ranges ?? [])).toBe("ship [it]\n");
		expect(match("ship$", "ship it")).toBeNull();
		expect(match("^ship it$", "ship it")).not.toBeNull();
		expect(match("^ship$", " ship ")).not.toBeNull();
		expect(match("^ship$", "ship it")).toBeNull();
	});

	test("!negation excludes, and a negation-only query matches the rest with no ranges", () => {
		expect(match("deploy !staging", "deploy to staging")).toBeNull();
		expect(match("deploy !staging", "deploy to prod")).not.toBeNull();
		expect(match("!^wip", "wip: draft")).toBeNull();
		expect(match("!'zz", "fuzzy")).toBeNull();
		expect(match("!'zq", "fuzzy query")).toBeNull();
		expect(match("!zq", "fuzzy query")).not.toBeNull();
		expect(match("!staging", "deploy to prod")).toEqual({ score: 0, ranges: [], focus: null });
	});

	test("an OR group matches any of its terms and every group must match", () => {
		expect(match("deploy | ship", "ship it")).not.toBeNull();
		expect(match("deploy | ship", "roll back")).toBeNull();
		expect(match("prod deploy | ship", "ship it")).toBeNull();
		expect(match("prod deploy | ship", "ship it to prod")).not.toBeNull();
	});

	test("sums group scores and merges ranges; focus is the earliest group's span", () => {
		const text = "run tests then deploy";
		const hit = match("deploy tests", text);
		expect(hit?.score).toBe(score("deploy", text) + score("tests", text));
		expect(marked(text, hit?.ranges ?? [])).toBe("run [tests] then [deploy]");
		expect(hit?.focus).toEqual([4, 9]);
	});

	test("stays linear on long text", () => {
		const text = `${"lorem ipsum dolor sit amet ".repeat(4000)}gtcm`;
		const started = performance.now();
		expect(match("gtcm", text)).not.toBeNull();
		expect(match("zzzz", text)).toBeNull();
		expect(performance.now() - started).toBeLessThan(250);
	});
});
