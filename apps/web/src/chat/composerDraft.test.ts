import { expect, test } from "bun:test";
import { finalizeTemplateSlotSession } from "@/prompt";
import {
	activeMention,
	editDraft,
	finalizeDraft,
	restoreDraft,
	submissionDraft,
	submissionText,
	trackTemplateChips,
} from "./composerDraft";

test("finalization maps both file references through a backward mirror and two untouched markers", () => {
	const tracked = trackTemplateChips([{ kind: "file", from: 6, to: 11 }]);
	const text = finalizeTemplateSlotSession(
		"X Y Z @file",
		{
			activeIndex: 3,
			slots: [
				{ start: 0, end: 1, group: 0, filled: false },
				{ start: 2, end: 3, group: 1, filled: false },
				{ start: 4, end: 5, group: 2, filled: false },
				{ start: 6, end: 11, group: 1, filled: true, edited: true },
			],
		},
		{ preserveSpacing: true, onEdit: tracked.onEdit },
	);
	expect({ text, chips: tracked.chips }).toEqual({
		text: " @file @file",
		chips: [
			{ kind: "file", from: 1, to: 6 },
			{ kind: "file", from: 7, to: 12 },
		],
	});
});

test("one finalization mirrors template chips, drops unfilled markers and trims only a known command", () => {
	const session = {
		activeIndex: 3,
		slots: [
			{ start: 0, end: 1, group: 0, filled: false },
			{ start: 2, end: 3, group: 1, filled: false },
			{ start: 4, end: 5, group: 2, filled: false },
			{ start: 6, end: 11, group: 1, filled: true, edited: true },
		],
	};
	expect(
		finalizeDraft({ text: "X Y Z @file", chips: [{ kind: "file", from: 6, to: 11 }] }, session, []),
	).toEqual({
		text: " @file @file",
		chips: [
			{ kind: "file", from: 1, to: 6 },
			{ kind: "file", from: 7, to: 12 },
		],
	});
	expect(
		finalizeDraft(
			{ text: "  /review X @a ", chips: [{ kind: "file", from: 12, to: 14 }] },
			{ activeIndex: 0, slots: [{ start: 10, end: 11, group: 0, filled: false }] },
			[{ name: "review" }],
		),
	).toEqual({ text: "/review @a", chips: [{ kind: "file", from: 8, to: 10 }] });
	const folded = { text: "  /log x\n", chips: [{ kind: "paste", from: 7, to: 9 }] } as const;
	expect(finalizeDraft(folded, null, [{ name: "log" }])).toEqual(folded);
});

test("removing a marker never joins away the leading space of a folded paste right after it", () => {
	const paste = "  trace | line\n  trace | line\n";
	const template = "Compare ⟨old⟩ with ⟨new⟩";
	const session = {
		activeIndex: 0,
		slots: [
			{ start: 8, end: 13, group: 0, filled: false },
			{ start: 19, end: 24, group: 1, filled: false },
		],
	};
	const draft = {
		text: `${template}${paste} done`,
		chips: [{ kind: "paste", from: template.length, to: template.length + paste.length }],
	} as const;
	expect(finalizeDraft(draft, session, [])).toEqual({
		text: `Compare with ${paste} done`,
		chips: [{ kind: "paste", from: 13, to: 13 + paste.length }],
	});
	const plain = { text: `${template} done`, chips: [] };
	expect(finalizeDraft(plain, session, [])).toEqual({ text: "Compare with done", chips: [] });
});

test("submission keeps file ranges aligned with a trimmed slash command", () => {
	expect(
		submissionDraft({ text: "   /review @a  ", chips: [{ kind: "file", from: 11, to: 13 }] }, [
			{ name: "review" },
		]),
	).toEqual({ text: "/review @a", chips: [{ kind: "file", from: 8, to: 10 }] });
});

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

test("a mention is never recognized inside fenced code", () => {
	const text = "```ts\nconst a = @b\n```\n@c";
	expect(activeMention({ text, chips: [] }, text.indexOf("@b") + 2)).toBeNull();
	expect(activeMention({ text, chips: [] }, text.length)).toEqual({
		start: text.length - 2,
		query: "c",
	});
	expect(activeMention({ text: "~~~\n@open", chips: [] }, 10)).toBeNull();
});

test("a mention is never recognized inside the inline code around the caret, only beside it", () => {
	const text = "use `abc @READ` here";
	const code = { from: 4, to: 15 };
	expect(activeMention({ text, chips: [] }, 14, code)).toBeNull();
	expect(activeMention({ text, chips: [] }, 14, null)).toEqual({ start: 9, query: "READ" });
	const beside = "`code` @REA";
	expect(activeMention({ text: beside, chips: [] }, beside.length, { from: 0, to: 6 })).toEqual({
		start: 7,
		query: "REA",
	});
});
