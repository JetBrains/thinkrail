import { expect, test } from "bun:test";
import { activeMention, editDraft, restoreDraft, submissionText } from "./composerDraft";

test("only command boundaries are trimmed, not pasted code or log lines", () => {
	expect(submissionText("  /skill:review \n", [], [{ name: "skill:review" }])).toBe(
		"/skill:review",
	);
	expect(submissionText("  if (ok)\n  done\n", [], [])).toBe("  if (ok)\n  done\n");
	expect(
		submissionText("/log   content\n", [{ kind: "paste", from: 5, to: 15 }], [{ name: "log" }]),
	).toBe("/log   content\n");
	expect(submissionText("  ", [], [])).toBe("");
});

const draft = {
	text: "@a @b @c",
	chips: [
		{ kind: "file", from: 0, to: 2 },
		{ kind: "paste", from: 3, to: 5 },
		{ kind: "file", from: 6, to: 8 },
	],
} as const;

test("a programmatic edit keeps only untouched chips and translates inserted ranges", () => {
	expect(editDraft(draft, 3, 5, "@🚂 x", [{ kind: "file", from: 0, to: 5 }])).toEqual({
		text: "@a @🚂 x @c",
		chips: [draft.chips[0], { kind: "file", from: 3, to: 8 }, { kind: "file", from: 9, to: 11 }],
	});
	expect(editDraft(draft, 0, 8, draft.text).chips).toEqual([]);
	expect(editDraft(draft, 2, 2, "!").chips[0]).toEqual(draft.chips[0]);
});

test("queue restore and failed sends prepend without flattening the new draft", () => {
	expect(restoreDraft(draft, draft).chips).toEqual([
		...draft.chips,
		...draft.chips.map(({ from, to, kind }) => ({ from: from + 10, to: to + 10, kind })),
	]);
	expect(restoreDraft(draft, { text: " ", chips: [] })).toEqual(draft);
});

test("mention completion never searches a hidden token or replaces the preceding chip", () => {
	expect(activeMention(draft, 2)).toBeNull();
	expect(activeMention(draft, 5)).toBeNull();
	expect(activeMention(editDraft(draft, 5, 5, "@п"), 7)).toEqual({ start: 5, query: "п" });
	expect(activeMention({ text: "a@b", chips: [] }, 3)).toBeNull();
	expect(activeMention({ text: `${"a".repeat(100_000)} @`, chips: [] }, 100_002)).toEqual({
		start: 100_001,
		query: "",
	});
});
