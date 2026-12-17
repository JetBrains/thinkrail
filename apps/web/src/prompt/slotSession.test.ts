import { expect, test } from "bun:test";
import type { TemplateSlot, TemplateSlotSessionState } from "./slotSession";
import {
	applyTemplateSlotEdit,
	beginTemplateSlotSession,
	finalizeTemplateSlotSession,
	highlightSegments,
	mirrorAllGroups,
	mirrorSlotGroup,
	parseTemplateSlots,
	shiftSlots,
	stepTemplateSlotSession,
	stripUntouchedSlots,
} from "./slotSession";

test("the shared slot session begins, tracks an edit, advances, and finalizes", () => {
	const begun = beginTemplateSlotSession(
		parseTemplateSlots(`Review $1 with \${2:-src/}`, "[file] [scope]"),
	);
	const session = begun.session;
	expect(session).not.toBeNull();
	if (!session) return;

	const replacement = "README.md";
	const nextValue =
		begun.value.slice(0, begun.selection.start) +
		replacement +
		begun.value.slice(begun.selection.end);
	const edited = applyTemplateSlotEdit(
		begun.value,
		nextValue,
		begun.selection.start + replacement.length,
		session,
	);
	expect(edited?.slots[0]).toMatchObject({ filled: true, edited: true });
	if (!edited) return;

	const stepped = stepTemplateSlotSession(nextValue, edited, 1);
	expect(stepped.value.slice(stepped.selection.start, stepped.selection.end)).toBe("src/");
	expect(finalizeTemplateSlotSession(stepped.value, stepped.session)).toBe(
		"Review README.md with src/",
	);
});

test("the shared slot session removes an untouched marker on finalization", () => {
	const begun = beginTemplateSlotSession(parseTemplateSlots("Review $1 now"));
	expect(finalizeTemplateSlotSession(begun.value, begun.session)).toBe("Review now");
});

test("a template without placeholders does not start a slot session", () => {
	const begun = beginTemplateSlotSession(parseTemplateSlots("Plain prompt"));
	expect(begun).toEqual({
		value: "Plain prompt",
		session: null,
		selection: { start: 12, end: 12 },
	});
});

test("$1 repeated shares one group; no argumentHint falls back to argN", () => {
	const { text, slots } = parseTemplateSlots("fix $1 then fix $1 again");
	expect(text).toBe("fix ⟨arg1⟩ then fix ⟨arg1⟩ again");
	expect(slots).toHaveLength(2);
	expect(slots[0]).toEqual({ start: 4, end: 10, group: 0, filled: false });
	expect(slots[1]).toEqual({ start: 20, end: 26, group: 0, filled: false });
	expect(slots[0]?.group).toBe(slots[1]?.group);
});

test(`\${2:-src/} pre-fills the default text and is marked filled`, () => {
	const { text, slots } = parseTemplateSlots(`copy to \${2:-src/}`);
	expect(text).toBe("copy to src/");
	expect(slots).toEqual([{ start: 8, end: 12, group: 0, filled: true }]);
});

test(`\${N:-default} with an empty default is a zero-length filled slot`, () => {
	const { text, slots } = parseTemplateSlots(`note: \${1:-}`);
	expect(text).toBe("note: ");
	expect(slots).toEqual([{ start: 6, end: 6, group: 0, filled: true }]);
});

test("$ARGUMENTS becomes one ⟨arguments⟩ marker slot", () => {
	const { text, slots } = parseTemplateSlots("run: $ARGUMENTS");
	expect(text).toBe("run: ⟨arguments⟩");
	expect(slots).toEqual([{ start: 5, end: 16, group: 0, filled: false }]);
});

test("$@ becomes one ⟨arguments⟩ marker slot, sharing $ARGUMENTS's group (they're aliases)", () => {
	const { text, slots } = parseTemplateSlots("run: $@");
	expect(text).toBe("run: ⟨arguments⟩");
	expect(slots).toEqual([{ start: 5, end: 16, group: 0, filled: false }]);
});

test(`\${@:2} becomes one ⟨arguments⟩ marker slot, grouped apart from $1 and from plain arguments`, () => {
	const { text, slots } = parseTemplateSlots(`send $1 and \${@:2}`);
	expect(text).toBe("send ⟨arg1⟩ and ⟨arguments⟩");
	expect(slots).toHaveLength(2);
	expect(slots[0]).toEqual({ start: 5, end: 11, group: 0, filled: false });
	expect(slots[1]).toEqual({ start: 16, end: 27, group: 1, filled: false });
	expect(slots[0]?.group).not.toBe(slots[1]?.group);
});

test(`\${@:2:3} still parses to one marker slot — a length limit changes its value-class, not the slot count`, () => {
	const { text, slots } = parseTemplateSlots(`send \${@:2:3}`);
	expect(text).toBe("send ⟨arguments⟩");
	expect(slots).toEqual([{ start: 5, end: 16, group: 0, filled: false }]);
});

test("a $ that never starts a recognized placeholder is a literal character, unconditionally", () => {
	const { text, slots } = parseTemplateSlots("just $$ dollars");
	expect(text).toBe("just $$ dollars");
	expect(slots).toEqual([]);
});

test("$$1 is a literal $ immediately followed by a live $1 slot — pi has no escape form for $", () => {
	const { text, slots } = parseTemplateSlots("cost is $$1 dollars");
	expect(text).toBe("cost is $⟨arg1⟩ dollars");
	expect(slots).toEqual([{ start: 9, end: 15, group: 0, filled: false }]);
	expect(text.slice(slots[0]?.start, slots[0]?.end)).toBe("⟨arg1⟩");
});

test("$0 and $ARGUMENTS get DISTINCT groups — $0 is its own positional slot, never an all-args alias", () => {
	const { slots } = parseTemplateSlots("arg0=$0 all=$ARGUMENTS");
	expect(slots).toHaveLength(2);
	expect(slots[0]?.group).not.toBe(slots[1]?.group);
});

test(`$@, $ARGUMENTS, and \${@:1} share one group — pi clamps N <= 1 to the same 'from the start' value`, () => {
	const { slots } = parseTemplateSlots(`a=$@ b=$ARGUMENTS c=\${@:1}`);
	expect(slots).toHaveLength(3);
	expect(new Set(slots.map((s) => s.group)).size).toBe(1);
});

test(`\${@:2} repeated shares one group, same as any repeated placeholder`, () => {
	const { slots } = parseTemplateSlots(`x=\${@:2} y=\${@:2}`);
	expect(slots).toHaveLength(2);
	expect(slots[0]?.group).toBe(slots[1]?.group);
});

test(`\${@:2} and \${@:3} get DISTINCT groups — a different start position is a different value`, () => {
	const { slots } = parseTemplateSlots(`x=\${@:2} y=\${@:3}`);
	expect(slots).toHaveLength(2);
	expect(slots[0]?.group).not.toBe(slots[1]?.group);
});

test(`\${@:2} and \${@:2:3} get DISTINCT groups too — a length limit always makes its own class`, () => {
	const { slots } = parseTemplateSlots(`x=\${@:2} y=\${@:2:3}`);
	expect(slots).toHaveLength(2);
	expect(slots[0]?.group).not.toBe(slots[1]?.group);
});

test("docs example: 'Create a React component named $1 with features: $@'", () => {
	const { text, slots } = parseTemplateSlots("Create a React component named $1 with features: $@");
	expect(text).toBe("Create a React component named ⟨arg1⟩ with features: ⟨arguments⟩");
	expect(slots).toEqual([
		{ start: 31, end: 37, group: 0, filled: false },
		{ start: 53, end: 64, group: 1, filled: false },
	]);
});

test(`docs example: 'Summarize the current state in \${1:-7} bullet points.'`, () => {
	const { text, slots } = parseTemplateSlots(
		`Summarize the current state in \${1:-7} bullet points.`,
	);
	expect(text).toBe("Summarize the current state in 7 bullet points.");
	expect(slots).toEqual([{ start: 31, end: 32, group: 0, filled: true }]);
});

test("marker text uses the Nth argumentHint word, stripped of []-brackets", () => {
	const { text, slots } = parseTemplateSlots("$1 at $2 severity", "[file] [severity]");
	expect(text).toBe("⟨file⟩ at ⟨severity⟩ severity");
	expect(slots).toHaveLength(2);
});

test("a $N beyond the hint's word count falls back to argN", () => {
	const { text } = parseTemplateSlots("$1 $2", "[file]");
	expect(text).toBe("⟨file⟩ ⟨arg2⟩");
});

test("a blank/whitespace-only argumentHint behaves like no hint at all", () => {
	const { text } = parseTemplateSlots("$1", "   ");
	expect(text).toBe("⟨arg1⟩");
});

test("a hint word that strips down to nothing (a bare bracket pair) falls back to argN too", () => {
	const { text } = parseTemplateSlots("$1", "[]");
	expect(text).toBe("⟨arg1⟩");
});

test("stripUntouchedSlots removes an unfilled marker and collapses the doubled whitespace it leaves", () => {
	const { text, slots } = parseTemplateSlots("a $1 b");
	expect(text).toBe("a ⟨arg1⟩ b");
	expect(stripUntouchedSlots(text, slots)).toBe("a b");
});

test("chat submission only joins whitespace beside removed markers, leaving pasted indentation intact", () => {
	const { text, slots } = parseTemplateSlots("a $1 b\n    keep  spaces\n\t\tend\n");
	const session = { slots, activeIndex: 0 };
	expect(finalizeTemplateSlotSession(text, session, { preserveSpacing: true })).toBe(
		"a b\n    keep  spaces\n\t\tend\n",
	);
	expect(finalizeTemplateSlotSession(text, session)).toBe("a b\n keep spaces\n end\n");
});

test("chat submission keeps a space beside a removed marker that the caller marks as not joinable", () => {
	const { text, slots } = parseTemplateSlots("a $1 $2 b");
	const session = { slots, activeIndex: 0 };
	const asked: number[] = [];
	const joinable = (at: number) => {
		asked.push(at);
		return asked.length === 1;
	};
	expect(finalizeTemplateSlotSession(text, session, { preserveSpacing: true, joinable })).toBe(
		"a  b",
	);
	expect(asked).toEqual(["a ⟨arg1⟩".length, "a ⟨arg2⟩".length]);
});

test("stripUntouchedSlots leaves a filled default slot untouched", () => {
	const { text, slots } = parseTemplateSlots(`a \${1:-x} b`);
	expect(stripUntouchedSlots(text, slots)).toBe("a x b");
});

test("stripUntouchedSlots strips only the unfilled slot among a mix of filled + unfilled", () => {
	const { text, slots } = parseTemplateSlots(`\${1:-keep} then $2`);
	expect(stripUntouchedSlots(text, slots)).toBe("keep then ");
});

test("stripUntouchedSlots preserves a blank line left by a slot alone on its own line", () => {
	const { text, slots } = parseTemplateSlots("line one\n$1\nline two");
	expect(text).toBe("line one\n⟨arg1⟩\nline two");
	expect(stripUntouchedSlots(text, slots)).toBe("line one\n\nline two");
});

test("stripUntouchedSlots collapses only runs of spaces/tabs, not a lone space next to a newline", () => {
	const { text, slots } = parseTemplateSlots("a $1\nb");
	expect(text).toBe("a ⟨arg1⟩\nb");
	expect(stripUntouchedSlots(text, slots)).toBe("a \nb");
});

const slot = (start: number, end: number): TemplateSlot => ({
	start,
	end,
	group: 1,
	filled: false,
});

test("shiftSlots: an edit before a slot shifts it, leaving its length unchanged", () => {
	const [shifted] = shiftSlots([slot(5, 8)], 0, 0, 3);
	expect(shifted).toEqual({ start: 8, end: 11, group: 1, filled: false });
});

test("shiftSlots: an edit inside a slot grows it by the inserted length", () => {
	const [shifted] = shiftSlots([slot(5, 8)], 6, 0, 4);
	expect(shifted).toEqual({ start: 5, end: 12, group: 1, filled: false });
});

test("shiftSlots: an edit after a slot leaves it untouched", () => {
	const [shifted] = shiftSlots([slot(5, 8)], 10, 0, 5);
	expect(shifted).toEqual({ start: 5, end: 8, group: 1, filled: false });
});

test("shiftSlots: typing over a fully-selected marker resizes the slot to the typed text", () => {
	const [shifted] = shiftSlots([slot(5, 11)], 5, 6, 9);
	expect(shifted).toEqual({ start: 5, end: 14, group: 1, filled: false });
});

test("shiftSlots: a deletion before a slot shifts it left", () => {
	const [shifted] = shiftSlots([slot(5, 8)], 0, 2, 0);
	expect(shifted).toEqual({ start: 3, end: 6, group: 1, filled: false });
});

test("shiftSlots does not mutate its input", () => {
	const original = slot(5, 8);
	const slots = [original];
	shiftSlots(slots, 0, 0, 1);
	expect(slots[0]).toEqual(original);
});

test("shiftSlots re-tracks every slot in the array independently", () => {
	const shifted = shiftSlots([slot(5, 8), slot(20, 24)], 0, 0, 2);
	expect(shifted[0]).toEqual({ start: 7, end: 10, group: 1, filled: false });
	expect(shifted[1]).toEqual({ start: 22, end: 26, group: 1, filled: false });
});

test("shiftSlots keeps filled/group as-is — it is purely geometric, not a fill-tracking decision", () => {
	const filledSlot: TemplateSlot = { start: 5, end: 8, group: 3, filled: true };
	const [shifted] = shiftSlots([filledSlot], 6, 0, 2);
	expect(shifted).toEqual({ start: 5, end: 10, group: 3, filled: true });
});

test("shiftSlots: a zero-width insert at a zero-gap boundary pushes the following slot's start forward, never letting it absorb the inserted text", () => {
	const first = slot(0, 6);
	const second = slot(6, 12);
	const [shiftedFirst, shiftedSecond] = shiftSlots([first, second], 6, 0, 3);
	expect(shiftedFirst).toEqual({ start: 0, end: 6, group: 1, filled: false });
	expect(shiftedSecond).toEqual({ start: 9, end: 15, group: 1, filled: false });
	expect(shiftedSecond?.start).toBeGreaterThanOrEqual(shiftedFirst?.end ?? 0);
});

test("shiftSlots composes with the composer's own active-slot growth to stay non-overlapping across several keystrokes", () => {
	const grow = (slots: TemplateSlot[], editStart: number, insertedLen: number): TemplateSlot[] =>
		shiftSlots(slots, editStart, 0, insertedLen).map((s, i) =>
			i === 0 ? { ...s, end: s.end + insertedLen } : s,
		);

	let slots: TemplateSlot[] = [slot(0, 6), slot(6, 12)];
	slots = grow(slots, 6, 1);
	expect(slots).toEqual([
		{ start: 0, end: 7, group: 1, filled: false },
		{ start: 7, end: 13, group: 1, filled: false },
	]);
	expect(slots[1]?.start).toBeGreaterThanOrEqual(slots[0]?.end ?? 0);

	slots = grow(slots, 7, 1);
	slots = grow(slots, 8, 1);
	expect(slots).toEqual([
		{ start: 0, end: 9, group: 1, filled: false },
		{ start: 9, end: 15, group: 1, filled: false },
	]);
	expect(slots[1]?.start).toBeGreaterThanOrEqual(slots[0]?.end ?? 0);
});

const gslot = (
	start: number,
	end: number,
	group: number,
	filled: boolean,
	edited = false,
): TemplateSlot => ({ start, end, group, filled, ...(edited ? { edited: true } : {}) });

test("mirrorSlotGroup propagates the source's text into a differing same-group sibling, marking it filled", () => {
	const value = "a=X b=Y";
	const slots = [gslot(2, 3, 0, true), gslot(6, 7, 0, false)];
	const { value: next, slots: nextSlots } = mirrorSlotGroup(value, slots, 0);
	expect(next).toBe("a=X b=X");
	expect(nextSlots[0]).toEqual({ start: 2, end: 3, group: 0, filled: true });
	expect(nextSlots[1]).toEqual({ start: 6, end: 7, group: 0, filled: true });
});

test("mirrorSlotGroup never touches a sibling in a different group", () => {
	const value = "a=X b=Y";
	const slots = [gslot(2, 3, 0, true), gslot(6, 7, 1, false)];
	const { value: next, slots: nextSlots } = mirrorSlotGroup(value, slots, 0);
	expect(next).toBe(value);
	expect(nextSlots[1]).toEqual(slots[1]);
});

test("mirrorSlotGroup is a no-op once every member of a group already agrees — returns the same references", () => {
	const value = "a=X b=X";
	const slots = [gslot(2, 3, 0, true), gslot(6, 7, 0, true)];
	const { value: next, slots: nextSlots } = mirrorSlotGroup(value, slots, 0);
	expect(next).toBe(value);
	expect(nextSlots).toBe(slots);
});

test("mirrorSlotGroup propagates a MULTI-WORD value into every same-group sibling, re-tracking offsets", () => {
	const { text, slots } = parseTemplateSlots("update $1, then test $1, then ship $1");
	expect(slots).toHaveLength(3);
	expect(new Set(slots.map((s) => s.group)).size).toBe(1);
	const filled = "the auth module";
	const s0 = slots[0];
	if (!s0) throw new Error("expected a first slot");
	const value = text.slice(0, s0.start) + filled + text.slice(s0.end);
	const filledSlots = shiftSlots(slots, s0.start, s0.end - s0.start, filled.length).map((s, i) =>
		i === 0 ? { ...s, filled: true } : s,
	);
	const { value: next, slots: out } = mirrorSlotGroup(value, filledSlots, 0);
	expect(next).toBe("update the auth module, then test the auth module, then ship the auth module");
	for (const s of out) expect(next.slice(s.start, s.end)).toBe(filled);
});

test("mirrorAllGroups propagates every user-edited slot's text into its own group's siblings, and never touches a different group", () => {
	const value = "W.m.M";
	const slots = [gslot(0, 1, 0, true, true), gslot(2, 3, 1, false), gslot(4, 5, 0, false)];
	const { value: next, slots: nextSlots } = mirrorAllGroups(value, slots);
	expect(next).toBe("W.m.W");
	expect(nextSlots[0]).toEqual({ start: 0, end: 1, group: 0, filled: true, edited: true });
	expect(nextSlots[1]).toEqual({ start: 2, end: 3, group: 1, filled: false });
	expect(nextSlots[2]).toEqual({ start: 4, end: 5, group: 0, filled: true });
});

test("mirrorAllGroups: when two siblings are independently EDITED with different text, the earliest in array order wins", () => {
	const value = "a=X b=Y";
	const slots = [gslot(2, 3, 0, true, true), gslot(6, 7, 0, true, true)];
	const { value: next, slots: nextSlots } = mirrorAllGroups(value, slots);
	expect(next).toBe("a=X b=X");
	expect(nextSlots.every((s) => s.filled)).toBe(true);
});

test(`parseTemplateSlots marks a \${N:-default} filled but NOT edited`, () => {
	const { slots } = parseTemplateSlots(`copy to \${2:-src/}`);
	expect(slots).toHaveLength(1);
	expect(slots[0]?.filled).toBe(true);
	expect(slots[0]?.edited).toBeUndefined();
});

test("mirrorAllGroups leaves two differing UNTOUCHED defaults independent — no edit means no mirror", () => {
	const { text, slots } = parseTemplateSlots(`\${1:-foo} versus \${1:-bar}`);
	expect(text).toBe("foo versus bar");
	expect(slots).toHaveLength(2);
	expect(slots[0]?.group).toBe(slots[1]?.group);
	expect(slots.every((s) => s.filled && !s.edited)).toBe(true);
	const { value: next, slots: nextSlots } = mirrorAllGroups(text, slots);
	expect(next).toBe("foo versus bar");
	expect(nextSlots).toBe(slots);
});

test("mirrorAllGroups mirrors from an EDITED default into its group-mate (the user provided the argument)", () => {
	const { slots } = parseTemplateSlots(`\${1:-foo} versus \${1:-bar}`);
	const s0 = slots[0];
	if (!s0) throw new Error("expected a first slot");
	const typed = "cats";
	const value = `${typed} versus bar`;
	const editedSlots = shiftSlots(slots, s0.start, s0.end - s0.start, typed.length).map((s, i) =>
		i === 0 ? { ...s, filled: true, edited: true } : s,
	);
	const { value: next } = mirrorAllGroups(value, editedSlots);
	expect(next).toBe("cats versus cats");
});

const segText = (segs: { text: string }[]) => segs.map((s) => s.text).join("");

test("highlightSegments: no slots produces one plain segment spanning the whole value", () => {
	const value = "hello world";
	const segs = highlightSegments(value, [], 0);
	expect(segs).toEqual([{ text: "hello world", state: "plain" }]);
	expect(segText(segs)).toBe(value);
});

test("highlightSegments: no slots on an empty value still round-trips (one empty plain segment)", () => {
	const segs = highlightSegments("", [], 0);
	expect(segs).toEqual([{ text: "", state: "plain" }]);
	expect(segText(segs)).toBe("");
});

test("highlightSegments: a single unfilled slot renders plain/unfilled/plain around it", () => {
	const before = "fix ";
	const marker = "⟨arg1⟩";
	const after = " now";
	const value = before + marker + after;
	const slots = [gslot(before.length, before.length + marker.length, 0, false)];
	const segs = highlightSegments(value, slots, -1);
	expect(segs).toEqual([
		{ text: before, state: "plain" },
		{ text: marker, state: "unfilled" },
		{ text: after, state: "plain" },
	]);
	expect(segText(segs)).toBe(value);
});

test("highlightSegments: a filled slot renders as 'filled'", () => {
	const before = "copy to ";
	const filled = "src/";
	const value = before + filled;
	const slots = [gslot(before.length, before.length + filled.length, 0, true)];
	const segs = highlightSegments(value, slots, -1);
	expect(segs).toEqual([
		{ text: before, state: "plain" },
		{ text: filled, state: "filled" },
	]);
	expect(segText(segs)).toBe(value);
});

test("highlightSegments: activeIdx marks exactly the slot at that array index 'active', regardless of filled", () => {
	const value = "ab";
	const slots = [gslot(0, 1, 0, false), gslot(1, 2, 1, true)];
	const segs = highlightSegments(value, slots, 1);
	expect(segs).toEqual([
		{ text: "a", state: "unfilled" },
		{ text: "b", state: "active" },
	]);
	expect(segs.filter((s) => s.state === "active")).toHaveLength(1);
	expect(segText(segs)).toBe(value);
});

test("highlightSegments: zero-gap adjacent slots (the $1$2 shape) produce no empty plain segment between them", () => {
	const first = "⟨arg1⟩";
	const second = "⟨arg2⟩";
	const value = first + second;
	const slots = [
		gslot(0, first.length, 0, false),
		gslot(first.length, first.length + second.length, 1, false),
	];
	const segs = highlightSegments(value, slots, 0);
	expect(segs).toEqual([
		{ text: first, state: "active" },
		{ text: second, state: "unfilled" },
	]);
	expect(segs.some((s) => s.state === "plain")).toBe(false);
	expect(segText(segs)).toBe(value);
});

test("highlightSegments: a multi-word slot's text stays in one segment", () => {
	const before = "Rename ";
	const mid = "the auth module";
	const after = " now";
	const value = before + mid + after;
	const slots = [gslot(before.length, before.length + mid.length, 0, true)];
	const segs = highlightSegments(value, slots, -1);
	expect(segs).toEqual([
		{ text: before, state: "plain" },
		{ text: mid, state: "filled" },
		{ text: after, state: "plain" },
	]);
	expect(segs).toHaveLength(3);
	expect(segText(segs)).toBe(value);
});

test("an edit given by its range updates the slots there, wherever the caret is", () => {
	const begun = beginTemplateSlotSession(
		parseTemplateSlots(
			"Check $1 here\n```js\nlog(1)\n```\n- [ ] keep\nPlease review $1.",
			"[name]",
		),
	);
	const session = begun.session;
	if (!session) throw new Error("no session");
	const before = begun.value;
	const tag = before.indexOf("js");
	const language = `${before.slice(0, tag)}text${before.slice(tag + 2)}`;
	const relabeled = applyTemplateSlotEdit(
		before,
		language,
		[{ start: tag, removed: 2, inserted: 4 }],
		session,
	);
	expect(relabeled?.slots.map(({ start, end, edited }) => [start, end, edited])).toEqual([
		[6, 12, undefined],
		[language.lastIndexOf("⟨name⟩"), language.lastIndexOf("⟨name⟩") + 6, undefined],
	]);
	if (!relabeled) return;
	const box = language.indexOf("[ ]") + 1;
	const toggled = `${language.slice(0, box)}x${language.slice(box + 1)}`;
	const checked = applyTemplateSlotEdit(
		language,
		toggled,
		[{ start: box, removed: 1, inserted: 1 }],
		relabeled,
	);
	expect(checked?.slots).toEqual(relabeled.slots);
	expect(finalizeTemplateSlotSession(toggled, checked ?? null)).toBe(
		"Check here\n```text\nlog(1)\n```\n- [x] keep\nPlease review .",
	);
	const typed = `${toggled.slice(0, 6)}Widget${toggled.slice(12)}`;
	const filled = applyTemplateSlotEdit(
		toggled,
		typed,
		[{ start: 6, removed: 6, inserted: 6 }],
		checked ?? relabeled,
	);
	expect(filled?.slots[0]).toMatchObject({ start: 6, end: 12, filled: true, edited: true });
	expect(finalizeTemplateSlotSession(typed, filled ?? null)).toBe(
		"Check Widget here\n```text\nlog(1)\n```\n- [x] keep\nPlease review Widget.",
	);
});

test("an edit range typed at the active slot's end grows the slot, even where the text after it repeats the typed character", () => {
	const begun = beginTemplateSlotSession(parseTemplateSlots(`Use \${1:-foo}o bar`));
	const session = begun.session;
	if (!session) throw new Error("no session");
	const typed = `${begun.value.slice(0, 7)}o${begun.value.slice(7)}`;
	const grown = applyTemplateSlotEdit(
		begun.value,
		typed,
		[{ start: 7, removed: 0, inserted: 1 }],
		session,
	);
	expect(grown?.slots[0]).toMatchObject({ start: 4, end: 8, edited: true });
	expect(
		applyTemplateSlotEdit(begun.value, typed, [{ start: 7, removed: 1, inserted: 1 }], session),
	).toEqual(applyTemplateSlotEdit(begun.value, typed, 8, session));
});

test("separate edits of one change map in order, and only a lone insertion at the active slot's end grows it", () => {
	const begun = beginTemplateSlotSession(
		parseTemplateSlots("Rename $1 and update every $1 reference.", "[name]"),
	);
	if (!begun.session) throw new Error("no session");
	const value = begun.value.replace("⟨name⟩", "Widget");
	const session = applyTemplateSlotEdit(begun.value, value, 13, begun.session);
	if (!session) throw new Error("no session");
	expect(session.slots[0]).toMatchObject({ start: 7, end: 13, edited: true });
	const wrapped = `**${value.slice(0, 13)}**${value.slice(13)}`;
	const wrap = [
		{ start: 13, removed: 0, inserted: 2 },
		{ start: 0, removed: 0, inserted: 2 },
	];
	const kept = applyTemplateSlotEdit(value, wrapped, wrap, session);
	expect(kept?.slots.map(({ start, end }) => wrapped.slice(start, end))).toEqual([
		"Widget",
		"⟨name⟩",
	]);
	expect(finalizeTemplateSlotSession(wrapped, kept ?? null)).toBe(
		"**Rename Widget** and update every Widget reference.",
	);
	const unwrap = [
		{ start: 15, removed: 2, inserted: 0 },
		{ start: 0, removed: 2, inserted: 0 },
	];
	expect(applyTemplateSlotEdit(wrapped, value, unwrap, kept ?? session)?.slots).toEqual(
		session.slots,
	);
});

test("with explicit edits, typing into an emptied active slot fills it from its start, keeping a zero-gap slot after it outside", () => {
	const begun = beginTemplateSlotSession(parseTemplateSlots("$1$2 and $1", "[a] [b]"));
	if (!begun.session) throw new Error("no session");
	let value = begun.value;
	let session: TemplateSlotSessionState | null = begun.session;
	const edit = (start: number, removed: number, text: string) => {
		if (!session) throw new Error("no session");
		const next = value.slice(0, start) + text + value.slice(start + removed);
		session = applyTemplateSlotEdit(
			value,
			next,
			[{ start, removed, inserted: text.length }],
			session,
		);
		value = next;
	};
	edit(0, 3, "");
	expect(session?.slots.map(({ start, end }) => [start, end])).toEqual([
		[0, 0],
		[0, 3],
		[8, 11],
	]);
	edit(0, 0, "W");
	edit(1, 0, "i");
	expect(session?.slots.map(({ start, end }) => value.slice(start, end))).toEqual([
		"Wi",
		"⟨b⟩",
		"⟨a⟩",
	]);
	expect(finalizeTemplateSlotSession(value, session)).toBe("Wi and Wi");
});

test("with explicit edits, adjacent emptied slots keep their own text in template order, whichever is filled first", () => {
	for (const first of [0, 1] as const) {
		const begun = beginTemplateSlotSession(parseTemplateSlots(`\${1:-}\${2:-} end`));
		if (!begun.session) throw new Error("no session");
		let value = begun.value;
		let session: TemplateSlotSessionState = begun.session;
		const fill = (index: number, text: string) => {
			if (session.activeIndex !== index) {
				const stepped = stepTemplateSlotSession(value, session, 1);
				value = stepped.value;
				session = stepped.session ?? session;
			}
			for (const char of text) {
				const at = session.slots[index]?.end ?? 0;
				const next = value.slice(0, at) + char + value.slice(at);
				session =
					applyTemplateSlotEdit(value, next, [{ start: at, removed: 0, inserted: 1 }], session) ??
					session;
				value = next;
			}
		};
		fill(first, first === 0 ? "xx" : "yy");
		fill(1 - first, first === 0 ? "yy" : "xx");
		expect(value).toBe("xxyy end");
		expect(session.slots.map(({ start, end }) => value.slice(start, end))).toEqual(["xx", "yy"]);
		for (const slot of session.slots) expect(slot.start).toBeLessThanOrEqual(slot.end);
	}
});

test("with explicit edits, an insertion that lands on an empty slot without growing it moves the slot past it, never inverting it", () => {
	const parsed = parseTemplateSlots(`Call fn\${1:-}() then \${1:-} again.`);
	const begun = beginTemplateSlotSession(parsed);
	if (!begun.session) throw new Error("no session");
	const wrapped = "Call **fn**() then  again.";
	const wrap = [
		{ start: 7, removed: 0, inserted: 2 },
		{ start: 5, removed: 0, inserted: 2 },
	];
	const kept = applyTemplateSlotEdit(begun.value, wrapped, wrap, begun.session);
	expect(kept?.slots.map(({ start, end }) => [start, end])).toEqual([
		[11, 11],
		[19, 19],
	]);
});

function drive(template: string, hint = "", caret = false) {
	const begun = beginTemplateSlotSession(parseTemplateSlots(template, hint));
	if (!begun.session) throw new Error("no session");
	let value = begun.value;
	let session: TemplateSlotSessionState = begun.session;
	let selection = begun.selection;
	const settle = () => {
		let at = 0;
		for (const { start, end } of session.slots) {
			expect(start).toBeGreaterThanOrEqual(at);
			expect(start).toBeLessThanOrEqual(end);
			at = end;
		}
		expect(selection.start).toBeLessThanOrEqual(selection.end);
	};
	const replace = (start: number, end: number, text: string) => {
		const next = value.slice(0, start) + text + value.slice(end);
		const edit = caret
			? start + text.length
			: [{ start, removed: end - start, inserted: text.length }];
		const edited = applyTemplateSlotEdit(value, next, edit, session);
		if (!edited) throw new Error("the session ended");
		[value, session] = [next, edited];
		selection = { start: start + text.length, end: start + text.length };
		settle();
	};
	return {
		type(text: string) {
			for (const char of text) replace(selection.start, selection.end, char);
		},
		backspace() {
			const { start, end } = selection;
			replace(start === end ? start - 1 : start, end, "");
		},
		tab(direction: 1 | -1 = 1) {
			const left = session.slots[session.activeIndex];
			const stepped = stepTemplateSlotSession(value, session, direction);
			if (!stepped.session) throw new Error("the session ended");
			[value, session, selection] = [stepped.value, stepped.session, stepped.selection];
			settle();
			if (left?.edited) {
				const mates = session.slots.filter((slot) => slot.group === left.group);
				const copies = new Set(mates.map(({ start, end }) => value.slice(start, end)));
				expect(copies.size).toBe(1);
			}
		},
		get value() {
			return value;
		},
		texts: () => session.slots.map(({ start, end }) => value.slice(start, end)),
		selected: () => value.slice(selection.start, selection.end),
		send: () => finalizeTemplateSlotSession(value, session, { preserveSpacing: !caret }),
	};
}

const REPEATED = `Name \${1:-} then \${1:-} again.`;

test("Tab copies a value typed into an empty default into its empty group-mate exactly, selecting the copy, and the send keeps one copy per slot", () => {
	const draft = drive(REPEATED);
	draft.type("Widget");
	draft.tab();
	expect(draft.value).toBe("Name Widget then Widget again.");
	expect(draft.texts()).toEqual(["Widget", "Widget"]);
	expect(draft.selected()).toBe("Widget");
	expect(draft.send()).toBe("Name Widget then Widget again.");
});

test("Tab twice over a repeated empty default leaves both copies exact for the send", () => {
	const draft = drive(REPEATED);
	draft.type("Widget");
	draft.tab();
	draft.tab();
	expect(draft.texts()).toEqual(["Widget", "Widget"]);
	expect(draft.selected()).toBe("Widget");
	expect(draft.send()).toBe("Name Widget then Widget again.");
});

test("a value typed over the mirrored copy is the chosen one, sent directly or after Tab", () => {
	const draft = drive(REPEATED);
	draft.type("Widget");
	draft.tab();
	draft.type("Gadget");
	expect(draft.value).toBe("Name Widget then Gadget again.");
	expect(draft.texts()).toEqual(["Widget", "Gadget"]);
	expect(draft.send()).toBe("Name Gadget then Gadget again.");
	draft.tab();
	expect(draft.value).toBe("Name Gadget then Gadget again.");
	expect(draft.send()).toBe("Name Gadget then Gadget again.");
});

test("a cleared marker, its empty copy mirrored on Tab, refilled after Shift+Tab, mirrors exactly on the next Tab", () => {
	const draft = drive("Rename $1 and update every $1 reference.", "[name]");
	draft.backspace();
	draft.tab();
	expect(draft.texts()).toEqual(["", ""]);
	draft.tab(-1);
	draft.type("Widget");
	draft.tab();
	expect(draft.value).toBe("Rename Widget and update every Widget reference.");
	expect(draft.selected()).toBe("Widget");
	expect(draft.send()).toBe("Rename Widget and update every Widget reference.");
});

test("a value typed into the later empty default first mirrors back into the earlier one", () => {
	const draft = drive(REPEATED);
	draft.tab(-1);
	draft.type("Widget");
	draft.tab();
	expect(draft.value).toBe("Name Widget then Widget again.");
	expect(draft.selected()).toBe("Widget");
	expect(draft.send()).toBe("Name Widget then Widget again.");
});

test("zero-gap repeated empty defaults copy beside a non-empty source in either fill order", () => {
	for (const direction of [1, -1] as const) {
		const draft = drive(`Make \${1:-}\${1:-} now.`);
		if (direction < 0) draft.tab(-1);
		draft.type("ab");
		draft.tab();
		expect(draft.texts()).toEqual(["ab", "ab"]);
		expect(draft.selected()).toBe("ab");
		draft.tab();
		expect(draft.send()).toBe("Make abab now.");
	}
});

test("every empty copy of a repeated default receives the value exactly once", () => {
	const draft = drive(`\${1:-}, \${1:-} and \${1:-}.`);
	draft.type("x");
	draft.tab();
	expect(draft.value).toBe("x, x and x.");
	draft.tab();
	draft.tab();
	expect(draft.texts()).toEqual(["x", "x", "x"]);
	expect(draft.send()).toBe("x, x and x.");
});

test("an empty slot of another group between empty copies stays between them through the mirror", () => {
	for (const direction of [1, -1] as const) {
		const draft = drive(`\${1:-}\${2:-}\${1:-}.`);
		if (direction < 0) draft.tab(-1);
		draft.type("x");
		draft.tab();
		expect(draft.value).toBe("xx.");
		if (direction < 0) draft.tab();
		expect(draft.texts()).toEqual(["x", "", "x"]);
		draft.type("y");
		draft.tab();
		expect(draft.texts()).toEqual(["x", "y", "x"]);
		expect(draft.send()).toBe("xyx.");
	}
});

test("a mirrored copy deleted and refilled is the chosen value for both copies", () => {
	const draft = drive(REPEATED);
	draft.type("Widget");
	draft.tab();
	draft.backspace();
	expect(draft.texts()).toEqual(["Widget", ""]);
	draft.type("Gadget");
	expect(draft.send()).toBe("Name Gadget then Gadget again.");
	draft.tab();
	draft.backspace();
	draft.type("Doohickey");
	draft.tab();
	expect(draft.value).toBe("Name Doohickey then Doohickey again.");
	expect(draft.send()).toBe("Name Doohickey then Doohickey again.");
});

test("the caret form mirrors into an empty group-mate exactly and never inverts an empty neighbour", () => {
	const mirrored = drive(`\${1:-x} then \${1:-}`, "", true);
	mirrored.type("W");
	mirrored.tab();
	expect(mirrored.value).toBe("W then W");
	expect(mirrored.send()).toBe("W then W");
	const adjacent = drive(`\${1:-}\${2:-} end`, "", true);
	adjacent.type("x");
	adjacent.tab();
	expect(adjacent.selected()).toBe("");
});

test("shiftSlots gives its owner the replacement and keeps empty slots at the insertion point in template order", () => {
	const slots = [
		gslot(0, 2, 0, true),
		gslot(2, 2, 1, true),
		gslot(2, 2, 0, true),
		gslot(2, 2, 2, true),
		gslot(2, 5, 3, true),
	];
	expect(shiftSlots(slots, 2, 0, 3, 2).map(({ start, end }) => [start, end])).toEqual([
		[0, 2],
		[2, 2],
		[2, 5],
		[5, 5],
		[5, 8],
	]);
	expect(shiftSlots(slots, 2, 0, 3).map(({ start, end }) => [start, end])).toEqual([
		[0, 2],
		[5, 5],
		[5, 5],
		[5, 5],
		[5, 8],
	]);
});
