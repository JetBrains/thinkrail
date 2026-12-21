export interface TemplateSlot {
	start: number;
	end: number;
	group: number;
	filled: boolean;
	edited?: boolean;
}

export interface ParsedTemplate {
	text: string;
	slots: TemplateSlot[];
}

const SLOT_PATTERN = /\$\{(\d+):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g;

const ARGUMENTS_MARKER = "⟨arguments⟩";

function hintMarkerWord(argumentHint: string | undefined, n: number): string {
	const word = argumentHint?.trim().split(/\s+/).filter(Boolean)[n - 1];
	const stripped = word?.replace(/[[\]]/g, "");
	return stripped || `arg${n}`;
}

function groupFor(key: string, seen: Map<string, number>): number {
	const existing = seen.get(key);
	if (existing !== undefined) return existing;
	const group = seen.size;
	seen.set(key, group);
	return group;
}

function rangeKey(rangeN: string, rangeL: string | undefined): string {
	if (rangeL !== undefined) return `args:${rangeN}:${rangeL}`;
	return Number(rangeN) <= 1 ? "args" : `args:${rangeN}`;
}

export function parseTemplateSlots(body: string, argumentHint?: string): ParsedTemplate {
	let text = "";
	let cursor = 0;
	const slots: TemplateSlot[] = [];
	const groups = new Map<string, number>();

	for (const match of body.matchAll(SLOT_PATTERN)) {
		const [full = "", defN, defValue = "", rangeN, rangeL, simple] = match;
		text += body.slice(cursor, match.index);
		cursor = match.index + full.length;

		if (defN !== undefined) {
			const start = text.length;
			text += defValue;
			const group = groupFor(`pos:${defN}`, groups);
			slots.push({ start, end: start + defValue.length, group, filled: true });
		} else if (rangeN !== undefined) {
			const start = text.length;
			text += ARGUMENTS_MARKER;
			const group = groupFor(rangeKey(rangeN, rangeL), groups);
			slots.push({ start, end: start + ARGUMENTS_MARKER.length, group, filled: false });
		} else if (simple === "ARGUMENTS" || simple === "@") {
			const start = text.length;
			text += ARGUMENTS_MARKER;
			const group = groupFor("args", groups);
			slots.push({ start, end: start + ARGUMENTS_MARKER.length, group, filled: false });
		} else if (simple !== undefined) {
			const marker = `⟨${hintMarkerWord(argumentHint, Number(simple))}⟩`;
			const start = text.length;
			text += marker;
			const group = groupFor(`pos:${simple}`, groups);
			slots.push({ start, end: start + marker.length, group, filled: false });
		}
	}
	text += body.slice(cursor);
	return { text, slots };
}

export function stripUntouchedSlots(
	text: string,
	slots: TemplateSlot[],
	preserveSpacing = false,
	onEdit?: SlotEdit,
	joinable: (at: number) => boolean = () => true,
): string {
	const cuts = slots
		.filter((slot) => !slot.filled)
		.slice()
		.sort((a, b) => a.start - b.start);

	let out = "";
	let cursor = 0;
	for (const cut of cuts) {
		if (cut.start < cursor) continue;
		out += text.slice(cursor, cut.start);
		cursor = Math.max(cursor, cut.end);
		if (
			preserveSpacing &&
			/[ \t]$/.test(out) &&
			/[ \t]/.test(text.charAt(cursor)) &&
			joinable(out.length + cursor - cut.start)
		)
			cursor++;
		onEdit?.(out.length, out.length + cursor - cut.start);
	}
	out += text.slice(cursor);

	return preserveSpacing ? out : out.replace(/[ \t]{2,}/g, " ");
}

function mapOffset(
	pos: number,
	editStart: number,
	editEnd: number,
	insertedLen: number,
	isSlotStart: boolean,
): number {
	if (isSlotStart && pos === editStart && editStart === editEnd && insertedLen > 0) {
		return pos + insertedLen;
	}
	if (pos <= editStart) return pos;
	if (pos >= editEnd) return pos + insertedLen - (editEnd - editStart);
	return editStart + insertedLen;
}

export function shiftSlots(
	slots: TemplateSlot[],
	editStart: number,
	removedLen: number,
	insertedLen: number,
): TemplateSlot[] {
	const editEnd = editStart + removedLen;
	return slots.map((slot) => ({
		...slot,
		start: mapOffset(slot.start, editStart, editEnd, insertedLen, true),
		end: mapOffset(slot.end, editStart, editEnd, insertedLen, false),
	}));
}

function shiftAround(
	slots: TemplateSlot[],
	editStart: number,
	removedLen: number,
	insertedLen: number,
	owner: number,
): TemplateSlot[] {
	const editEnd = editStart + removedLen;
	return slots.map((slot, index) => {
		if (index === owner) return { ...slot, end: editStart + insertedLen };
		const start = mapOffset(slot.start, editStart, editEnd, insertedLen, true);
		const end = mapOffset(slot.end, editStart, editEnd, insertedLen, false);
		if (start <= end) return { ...slot, start, end };
		const at = index < owner ? editStart : start;
		return { ...slot, start: at, end: at };
	});
}

type SlotEdit = (from: number, to: number, source?: TemplateSlot) => void;

export function mirrorSlotGroup(
	value: string,
	slots: TemplateSlot[],
	sourceIdx: number,
	onEdit?: SlotEdit,
): { value: string; slots: TemplateSlot[] } {
	const source = slots[sourceIdx];
	if (!source) return { value, slots };
	const text = value.slice(source.start, source.end);
	let nextValue = value;
	let nextSlots = slots;
	for (let i = 0; i < nextSlots.length; i++) {
		if (i === sourceIdx) continue;
		const sib = nextSlots[i];
		if (!sib || sib.group !== source.group) continue;
		if (nextValue.slice(sib.start, sib.end) === text) continue;
		onEdit?.(sib.start, sib.end, nextSlots[sourceIdx]);
		nextValue = nextValue.slice(0, sib.start) + text + nextValue.slice(sib.end);
		const shifted = onEdit
			? shiftAround(nextSlots, sib.start, sib.end - sib.start, text.length, i)
			: shiftSlots(nextSlots, sib.start, sib.end - sib.start, text.length);
		nextSlots = shifted.map((s, si) => (si === i ? { ...s, filled: true } : s));
	}
	return { value: nextValue, slots: nextSlots };
}

export type SlotHighlightState = "plain" | "unfilled" | "filled" | "active";

export interface SlotSegment {
	text: string;
	state: SlotHighlightState;
}

export function highlightSegments(
	value: string,
	slots: TemplateSlot[],
	activeIdx: number,
): SlotSegment[] {
	const ordered = slots
		.map((slot, index) => ({ slot, index }))
		.sort((a, b) => a.slot.start - b.slot.start);

	const segments: SlotSegment[] = [];
	let cursor = 0;
	for (const { slot, index } of ordered) {
		if (slot.start > cursor) {
			segments.push({ text: value.slice(cursor, slot.start), state: "plain" });
		}
		const state: SlotHighlightState =
			index === activeIdx ? "active" : slot.filled ? "filled" : "unfilled";
		segments.push({ text: value.slice(slot.start, slot.end), state });
		cursor = Math.max(cursor, slot.end);
	}
	if (cursor < value.length || segments.length === 0) {
		segments.push({ text: value.slice(cursor), state: "plain" });
	}
	return segments;
}

export function mirrorAllGroups(
	value: string,
	slots: TemplateSlot[],
	onEdit?: SlotEdit,
): { value: string; slots: TemplateSlot[] } {
	let nextValue = value;
	let nextSlots = slots;
	for (let i = 0; i < nextSlots.length; i++) {
		if (nextSlots[i]?.edited) {
			({ value: nextValue, slots: nextSlots } = mirrorSlotGroup(nextValue, nextSlots, i, onEdit));
		}
	}
	return { value: nextValue, slots: nextSlots };
}

export interface TemplateSlotSessionState {
	slots: TemplateSlot[];
	activeIndex: number;
}

export interface TemplateSlotSessionTransition {
	value: string;
	session: TemplateSlotSessionState | null;
	selection: { start: number; end: number };
}

export interface TemplateTextEdit {
	start: number;
	removed: number;
	inserted: number;
}

function diffValues(oldValue: string, newValue: string, caret: number): TemplateTextEdit {
	const maxPrefix = Math.min(caret, oldValue.length, newValue.length);
	let prefix = 0;
	while (prefix < maxPrefix && oldValue[prefix] === newValue[prefix]) prefix++;

	const maxSuffix = Math.min(oldValue.length - prefix, newValue.length - prefix);
	let suffix = 0;
	while (
		suffix < maxSuffix &&
		oldValue[oldValue.length - 1 - suffix] === newValue[newValue.length - 1 - suffix]
	) {
		suffix++;
	}

	return {
		start: prefix,
		removed: oldValue.length - prefix - suffix,
		inserted: newValue.length - prefix - suffix,
	};
}

function editsOf(
	oldValue: string,
	newValue: string,
	edit: number | readonly TemplateTextEdit[],
): readonly TemplateTextEdit[] {
	if (typeof edit === "number") return [diffValues(oldValue, newValue, edit)];
	let length = oldValue.length;
	for (const { start, removed, inserted } of edit) {
		if (start < 0 || removed < 0 || inserted < 0 || start + removed > length) length = -1;
		else length += inserted - removed;
	}
	const last = edit.at(-1);
	if (last && length === newValue.length) return edit;
	return [diffValues(oldValue, newValue, last ? last.start + last.inserted : newValue.length)];
}

function touches(slot: TemplateSlot, editStart: number, editEnd: number): boolean {
	return editStart < slot.end && editEnd > slot.start;
}

export function beginTemplateSlotSession(parsed: ParsedTemplate): TemplateSlotSessionTransition {
	const first = parsed.slots[0];
	return {
		value: parsed.text,
		session: first ? { slots: parsed.slots, activeIndex: 0 } : null,
		selection: first
			? { start: first.start, end: first.end }
			: { start: parsed.text.length, end: parsed.text.length },
	};
}

function editSlots(
	slots: TemplateSlot[],
	activeIndex: number,
	{ start, removed, inserted }: TemplateTextEdit,
	typing: boolean,
	explicit: boolean,
): TemplateSlot[] {
	const end = start + removed;
	const growing = typing && removed === 0 && inserted > 0 && slots[activeIndex]?.end === start;
	const owner = growing ? activeIndex : -1;
	const shifted = explicit
		? shiftAround(slots, start, removed, inserted, owner)
		: shiftSlots(slots, start, removed, inserted);
	return shifted.map((slot, index) => {
		if (index === owner) return { ...slot, end: start + inserted, filled: true, edited: true };
		const original = slots[index];
		return original && touches(original, start, end)
			? { ...slot, filled: true, edited: true }
			: slot;
	});
}

export function applyTemplateSlotEdit(
	oldValue: string,
	newValue: string,
	edit: number | readonly TemplateTextEdit[],
	session: TemplateSlotSessionState,
): TemplateSlotSessionState | null {
	const edits = editsOf(oldValue, newValue, edit);
	let length = oldValue.length;
	let slots = session.slots;
	const explicit = typeof edit !== "number";
	for (const each of edits) {
		if (each.start === 0 && each.removed === length) return null;
		slots = editSlots(slots, session.activeIndex, each, edits.length === 1, explicit);
		length += each.inserted - each.removed;
	}
	return { ...session, slots };
}

function leaveActiveSlot(
	value: string,
	{ slots, activeIndex }: TemplateSlotSessionState,
	onEdit?: SlotEdit,
): { value: string; slots: TemplateSlot[] } {
	return slots[activeIndex]?.edited
		? mirrorSlotGroup(value, slots, activeIndex, onEdit)
		: { value, slots };
}

export function stepTemplateSlotSession(
	value: string,
	session: TemplateSlotSessionState,
	direction: 1 | -1,
	onEdit?: SlotEdit,
): TemplateSlotSessionTransition {
	const mirrored = leaveActiveSlot(value, session, onEdit);
	const activeIndex =
		(((session.activeIndex + direction) % mirrored.slots.length) + mirrored.slots.length) %
		mirrored.slots.length;
	const target = mirrored.slots[activeIndex];
	return {
		value: mirrored.value,
		session: { slots: mirrored.slots, activeIndex },
		selection: target
			? { start: target.start, end: target.end }
			: { start: mirrored.value.length, end: mirrored.value.length },
	};
}

export function finalizeTemplateSlotSession(
	value: string,
	session: TemplateSlotSessionState | null,
	options?: {
		preserveSpacing: boolean;
		onEdit?: SlotEdit;
		joinable?: (at: number) => boolean;
	},
): string {
	if (!session) return value;
	const onEdit = options?.onEdit;
	const left = onEdit ? leaveActiveSlot(value, session, onEdit) : { value, slots: session.slots };
	const mirrored = mirrorAllGroups(left.value, left.slots, onEdit);
	return stripUntouchedSlots(
		mirrored.value,
		mirrored.slots,
		options?.preserveSpacing,
		onEdit,
		options?.joinable,
	);
}
