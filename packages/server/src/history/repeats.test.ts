import { describe, expect, test } from "bun:test";
import type { HistoryEntry } from "./extract";
import type { HistorySession } from "./historyIndex";
import {
	draftsOf,
	findRepeat,
	fingerprintOf,
	instructionOf,
	mutedRepeatOf,
	pickOf,
	REPEAT_MIN_WORDS,
} from "./repeats";

const DAY = 86_400_000;
const T0 = new Date(2026, 9, 5, 12).getTime();
const PR_REVIEW =
	"We need to review carefully PR. Check it, name workspace/chat related to the PR title.";

function session(id: string, texts: string[], at: number): HistorySession {
	const entries: HistoryEntry[] = texts.map((text, index) => ({
		text,
		role: "user",
		timestamp: at + index,
		messageIndex: index,
		entryId: `${id}-${index}`,
	}));
	return { sessionId: id, cwd: `/repo/${id}`, entries };
}

function find(
	text: string,
	sessions: HistorySession[],
	extra: Partial<Parameters<typeof findRepeat>[0]> = {},
) {
	return findRepeat({ text, sessions, muted: [], covered: [], ...extra });
}

const prSessions = (count: number, days = count) =>
	Array.from({ length: count }, (_, at) =>
		session(
			`s${at}`,
			[`${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`],
			T0 + (at % days) * DAY,
		),
	);

describe("instructionOf", () => {
	test("pulls URLs, paths, file names and #n out as variables, in order", () => {
		const result = instructionOf(
			"Fix #12 in src/app/main.ts, see https://example.com/issue/12. Then check ~/notes/todo and ./a/b.",
		);
		expect(result.variables).toEqual([
			"#12",
			"src/app/main.ts",
			"https://example.com/issue/12",
			"~/notes/todo",
			"./a/b",
		]);
		expect(result.kinds).toEqual(["number", "file", "url", "path", "path"]);
		expect(result.words).toEqual(["fix", "in", "see", "then", "check", "and"]);
	});

	test("keeps a single slash between words as instruction text", () => {
		const result = instructionOf(PR_REVIEW);
		expect(result.variables).toEqual([]);
		expect(result.words).toContain("workspace");
		expect(result.words).toContain("chat");
	});

	test("a bare URL, a path or a short nudge is never eligible", () => {
		for (const text of [
			"https://github.com/acme/app/pull/624",
			"packages/server/src/history/repeats.ts",
			"continue",
			"try again",
			"ok, go ahead and do it",
		])
			expect(instructionOf(text).eligible).toBe(false);
	});

	test("a slash command is never eligible, however long", () => {
		expect(instructionOf(`/review-pr ${PR_REVIEW}`).eligible).toBe(false);
	});

	test("code blocks and tagged blocks do not count as instruction", () => {
		const result = instructionOf(
			'```\nconst a = one two three four five six seven eight nine\n```\n<skill name="x">alpha beta gamma delta epsilon zeta eta theta</skill>\nshort',
		);
		expect(result.words).toEqual(["short"]);
		expect(result.eligible).toBe(false);
	});

	test(`needs ${REPEAT_MIN_WORDS} instruction words`, () => {
		expect(instructionOf("one two three four five six seven").eligible).toBe(false);
		expect(instructionOf("one two three four five six seven eight").eligible).toBe(true);
	});
});

describe("findRepeat", () => {
	test("fires for the instruction in 3 other sessions on 2+ days, ignoring the varying URL", () => {
		const match = find(`${PR_REVIEW} https://github.com/acme/app/pull/624`, prSessions(3));
		expect(match).not.toBeNull();
		expect(match?.sessions).toBe(3);
		expect(match?.since).toBe(T0);
		expect(match?.variables).toEqual(["https://github.com/acme/app/pull/624"]);
		expect(match?.pick).toBe("skill");
	});

	test("two other sessions are not enough", () => {
		expect(find(`${PR_REVIEW} https://x.dev/pull/1`, prSessions(2))).toBeNull();
	});

	test("three sessions on one day are not a habit", () => {
		expect(find(`${PR_REVIEW} https://x.dev/pull/1`, prSessions(3, 1))).toBeNull();
		expect(find(`${PR_REVIEW} https://x.dev/pull/1`, prSessions(3, 2))).not.toBeNull();
	});

	test("the current session does not count toward the repeat", () => {
		const sessions = prSessions(3);
		expect(find(`${PR_REVIEW} https://x.dev/pull/1`, sessions, { sessionId: "s0" })).toBeNull();
	});

	test("the same bare URL in many sessions never fires", () => {
		const url = "https://github.com/acme/app/pull/624";
		const sessions = Array.from({ length: 80 }, (_, at) => session(`u${at}`, [url], T0 + at * DAY));
		expect(find(url, sessions)).toBeNull();
	});

	test("a nudge like 'continue' or 'try again' in many sessions never fires", () => {
		for (const nudge of ["continue", "try again", "Please continue with the next step"]) {
			const sessions = Array.from({ length: 30 }, (_, at) =>
				session(`n${at}`, [nudge], T0 + at * DAY),
			);
			expect(find(nudge, sessions)).toBeNull();
		}
	});

	test("near-verbatim edits still match; a different instruction does not", () => {
		const sessions = prSessions(4);
		expect(
			find(
				"We need to review carefully this PR. Check it, name workspace/chat related to the PR title. https://x.dev/pull/9",
				sessions,
			),
		).not.toBeNull();
		expect(
			find(
				"Summarize the failing tests in this CI run and propose a minimal fix for each of them. https://x.dev/run/9",
				sessions,
			),
		).toBeNull();
	});

	test("a muted text never fires, nor a near-verbatim edit of it", () => {
		const text = `${PR_REVIEW} https://x.dev/pull/1`;
		const muted = [mutedRepeatOf(text)];
		expect(find(text, prSessions(4), { muted })).toBeNull();
		expect(
			find(
				`We need to review carefully this PR. ${PR_REVIEW.slice(31)} https://x.dev/2`,
				prSessions(4),
				{
					muted,
				},
			),
		).toBeNull();
		expect(
			find(text, prSessions(4), {
				muted: [mutedRepeatOf("Write release notes for the latest tag please now")],
			}),
		).not.toBeNull();
	});

	test("a muted entry keeps hashes only, never words", () => {
		const muted = mutedRepeatOf(`${PR_REVIEW} https://x.dev/pull/1`);
		expect(JSON.stringify(muted)).not.toMatch(/review|workspace|github/i);
		expect(muted.fingerprint).toBe(fingerprintOf(instructionOf(PR_REVIEW).words));
	});

	test("the fingerprint ignores the variable part", () => {
		expect(fingerprintOf(instructionOf(`${PR_REVIEW} https://a.dev/1`).words)).toBe(
			fingerprintOf(instructionOf(`${PR_REVIEW} https://b.dev/2`).words),
		);
	});

	test("a text an existing skill or template already covers never fires", () => {
		const text = `${PR_REVIEW} https://x.dev/pull/1`;
		const match = find(text, prSessions(4));
		expect(match).not.toBeNull();
		const drafts = match?.drafts;
		expect(find(text, prSessions(4), { covered: [drafts?.skillBody ?? ""] })).toBeNull();
		expect(find(text, prSessions(4), { covered: [drafts?.templateBody ?? ""] })).toBeNull();
		expect(
			find(text, prSessions(4), { covered: ["Write release notes for the tag."] }),
		).not.toBeNull();
	});

	test("assistant entries never count", () => {
		const sessions = prSessions(3).map((s) => ({
			...s,
			entries: s.entries.map((entry) => ({ ...entry, role: "assistant" as const })),
		}));
		expect(find(`${PR_REVIEW} https://x.dev/pull/1`, sessions)).toBeNull();
	});
});

describe("pick and drafts", () => {
	test("a procedure with a variable is a skill, with the variable as the argument", () => {
		const text = `${PR_REVIEW} https://github.com/acme/app/pull/624`;
		const instruction = instructionOf(text);
		expect(pickOf(text, instruction)).toBe("skill");
		const drafts = draftsOf(text, instruction);
		expect(drafts.name).toBe("review-pr-check");
		expect(drafts.description).toBe("We need to review carefully PR.");
		expect(drafts.templateBody).toBe(`${PR_REVIEW} $1`);
		expect(drafts.argumentHint).toBe("<url>");
		expect(drafts.skillBody).toBe(
			`${PR_REVIEW}\n\nApply this to the <url> given after the command.`,
		);
		expect(drafts.rule).toBe(PR_REVIEW);
	});

	test("a one-shot prompt with a variable is a template; a repeated variable keeps one slot", () => {
		const text =
			"Write a conventional commit message for the staged diff of src/app.ts and keep src/app.ts short";
		const instruction = instructionOf(text);
		expect(pickOf(text, instruction)).toBe("template");
		expect(draftsOf(text, instruction).templateBody).toBe(
			"Write a conventional commit message for the staged diff of $1 and keep $1 short",
		);
	});

	test("a standing preference without a variable is a rule", () => {
		const text = "Always run bun run lint and typecheck before saying you are done with a change.";
		expect(pickOf(text, instructionOf(text))).toBe("rule");
	});

	test("rule wording with a variable is not a rule", () => {
		const text =
			"Never touch the generated files in packages/api/generated/client.ts when you refactor";
		expect(pickOf(text, instructionOf(text))).not.toBe("rule");
	});

	test("a numbered list is a procedure", () => {
		const text =
			"Release checklist:\n1. bump the version everywhere\n2. update the changelog file\n3. tag it";
		expect(pickOf(text, instructionOf(text))).toBe("skill");
	});

	test("a name that has no ASCII content words falls back to a valid placeholder", () => {
		const text = "Проверь внимательно этот пул реквест и назови чат по его заголовку";
		expect(draftsOf(text, instructionOf(text)).name).toBe("repeated-prompt");
	});
});

describe("drafts keep code verbatim", () => {
	test("a path inside backticks stays in the skill, rule and template text and is no argument", () => {
		const text =
			"Review the change against the checklist in `docs/review.md` and list every finding. https://x.dev/pull/7";
		const instruction = instructionOf(text);
		expect(instruction.variables).toEqual(["https://x.dev/pull/7"]);
		const drafts = draftsOf(text, instruction);
		expect(drafts.skillBody).toContain("`docs/review.md`");
		expect(drafts.rule).toContain("`docs/review.md`");
		expect(drafts.templateBody).toBe(
			"Review the change against the checklist in `docs/review.md` and list every finding. $1",
		);
	});
});

describe("drafts keep code byte for byte and never mangle pi syntax", () => {
	test("indentation inside a fenced block survives in the skill body", () => {
		const script = "```python\nfor row in rows:\n    if row:\n        print(row)\n```";
		const text = `Run this check on every file in the change and report each failure.\n${script}\nhttps://x.dev/pull/3`;
		const drafts = draftsOf(text, instructionOf(text));
		expect(drafts.skillBody).toContain(script);
	});

	test("a prompt that already holds pi argument syntax offers no template", () => {
		const text =
			'Review the shell snippet printf "%s\\n" "$1" for quoting bugs and suggest a safer version. https://x.dev/pull/4';
		const instruction = instructionOf(text);
		const drafts = draftsOf(text, instruction);
		expect(drafts.templateBody).toBeNull();
		expect(pickOf(text, instruction)).toBe("skill");
		expect(drafts.skillBody).toContain('"$1"');
	});
});

describe("bounded work", () => {
	const log = (bytes: number) => {
		const line =
			"error TS2322: Type 'Promise<string>' is not assignable, File \"x.py\", line 3, in <module>\n";
		return line.repeat(Math.ceil(bytes / line.length));
	};

	test("a pasted 250 KB log is ineligible without parsing", () => {
		const started = performance.now();
		expect(instructionOf(log(250_000)).eligible).toBe(false);
		expect(find(log(250_000), prSessions(4))).toBeNull();
		expect(performance.now() - started).toBeLessThan(50);
	});

	test("a long covered body with unmatched tags is parsed in linear time, once", () => {
		const body = log(500_000);
		const text = `${PR_REVIEW} https://x.dev/pull/1`;
		const started = performance.now();
		find(text, prSessions(4), { covered: [body] });
		const first = performance.now() - started;
		expect(first).toBeLessThan(1_500);
		const again = performance.now();
		find(text, prSessions(4), { covered: [body] });
		expect(performance.now() - again).toBeLessThan(first / 4 + 5);
	});

	test("tagged blocks still drop out of the instruction", () => {
		const text = `<skill name="x">${"alpha beta ".repeat(10)}</skill> ${PR_REVIEW}`;
		expect(instructionOf(text).words).toEqual(instructionOf(PR_REVIEW).words);
	});
});

describe("variables in the middle of a draft", () => {
	test("keep a label in the skill and description, and their value in the rule", () => {
		const text =
			"Read AGENTS.md and the relevant SPEC.md files before you change anything, then run the tests";
		const drafts = draftsOf(text, instructionOf(text));
		expect(drafts.description).toBe(
			"Read <file> and the relevant <file> files before you change anything, then run the tests",
		);
		expect(drafts.skillBody.startsWith("Read <file> and the relevant <file> files")).toBe(true);
		expect(drafts.rule).toBe(text);
	});

	test("a trailing variable still disappears from the prose drafts and the rule", () => {
		const text = `${PR_REVIEW} https://x.dev/pull/1 https://x.dev/pull/2.`;
		const drafts = draftsOf(text, instructionOf(text));
		expect(drafts.rule).toBe(PR_REVIEW);
		expect(drafts.description).toBe("We need to review carefully PR.");
	});
});

describe("drafts leave the rest of the prose as written", () => {
	test("a dot-leading word or path keeps its space, and nested list indentation survives", () => {
		for (const text of [
			"Never commit the .env file to the repository, always use the example file instead",
			"Always run ./scripts/check.sh before you commit anything to the main branch",
		]) {
			const drafts = draftsOf(text, instructionOf(text));
			expect(drafts.rule).toBe(text);
			expect(drafts.skillBody).not.toContain("the.env");
			expect(drafts.skillBody).not.toContain("run./");
		}
		const list =
			"Release checklist for every tag we ship:\n- bump the version\n    - in package.json too\n- update the changelog";
		expect(draftsOf(list, instructionOf(list)).skillBody).toContain("\n    - in <file> too");
	});
});

describe("scripts and paths beyond English on POSIX", () => {
	test("a Chinese or Japanese instruction is split into words and matches", () => {
		for (const base of [
			"请仔细审查这个拉取请求，检查测试和规范文档，并报告你发现的每一个问题",
			"このプルリクエストを丁寧にレビューして、テストと仕様書を確認し、見つけた問題をすべて報告してください",
		]) {
			const text = `${base} https://x.dev/pull/9`;
			expect(instructionOf(text).eligible).toBe(true);
			const sessions = Array.from({ length: 4 }, (_, at) =>
				session(`cjk${at}`, [`${base} https://x.dev/pull/${at}`], T0 + at * DAY),
			);
			expect(find(text, sessions)).not.toBeNull();
		}
	});

	test("a Windows path, drive or UNC share is one variable", () => {
		for (const path of [
			"packages\\shared\\lib\\codedError.ts",
			"C:\\work\\repo9\\src\\module9\\handler9.ts",
			"\\\\server\\share\\docs\\spec",
		]) {
			const text = `Read ${path} and explain what it does, then list its callers`;
			expect(instructionOf(text).variables).toEqual([path]);
		}
		const text =
			"Read packages\\shared\\lib\\codedError.ts and explain what it does, then list its callers";
		const sessions = Array.from({ length: 4 }, (_, at) =>
			session(
				`win${at}`,
				[
					`Read packages\\app${at}\\src\\file${at}.ts and explain what it does, then list its callers`,
				],
				T0 + at * DAY,
			),
		);
		expect(find(text, sessions)).not.toBeNull();
	});
});
