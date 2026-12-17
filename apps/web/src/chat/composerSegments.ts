import {
	type ChipSegment,
	detectActiveTrigger,
	mergeAdjacentTextSegments,
	type Segment,
	type TriggerConfig,
} from "prompt-area";

export const SEGMENTS_CLIPBOARD_TYPE = "text/prompt-area-segments";
export const FILE_TRIGGER = "@";
export const COMMAND_TRIGGER = "/";
export const PR_TRIGGER = "#";
export const PASTE_TRIGGER = "¶";

const SENT_WITHOUT_TRIGGER: ReadonlySet<string> = new Set([PR_TRIGGER, PASTE_TRIGGER]);
const LINE_BULLET = /(^|\n)([ \t]*)•(?= )/g;
const CHIP_PLACEHOLDER = "\uFFFC";

function chipSource(chip: ChipSegment): string {
	return SENT_WITHOUT_TRIGGER.has(chip.trigger) ? chip.value : `${chip.trigger}${chip.value}`;
}

function sourceLength(segment: Segment): number {
	return segment.type === "text" ? segment.text.length : chipSource(segment).length;
}

function shownLength(segment: Segment): number {
	return segment.type === "text"
		? segment.text.length
		: segment.trigger.length + segment.displayText.length;
}

export function segmentsSource(segments: readonly Segment[]): string {
	let source = "";
	let lineStart = true;
	for (const segment of segments) {
		if (segment.type === "chip") {
			source += chipSource(segment);
			lineStart = false;
			continue;
		}
		const atStart = lineStart;
		source += segment.text.replace(LINE_BULLET, (match, newline: string, indent: string, at) =>
			newline === "" && (at !== 0 || !atStart) ? match : `${newline}${indent}-`,
		);
		if (segment.text !== "") lineStart = segment.text.endsWith("\n");
	}
	return source;
}

function mapOffset(segments: readonly Segment[], offset: number, fromShown: boolean): number {
	let from = 0;
	let to = 0;
	for (const segment of segments) {
		const shown = shownLength(segment);
		const source = sourceLength(segment);
		const [fromLength, toLength] = fromShown ? [shown, source] : [source, shown];
		if (offset <= from + fromLength) {
			return segment.type === "text" ? to + (offset - from) : offset === from ? to : to + toLength;
		}
		from += fromLength;
		to += toLength;
	}
	return to;
}

export function sourceOffset(segments: readonly Segment[], editorOffset: number): number {
	return mapOffset(segments, editorOffset, true);
}

export function editorOffset(segments: readonly Segment[], sourceOffset: number): number {
	return mapOffset(segments, sourceOffset, false);
}

export function replaceEditorRange(
	segments: readonly Segment[],
	start: number,
	end: number,
	inserted: readonly Segment[],
): Segment[] {
	const out: Segment[] = [];
	let placed = false;
	const place = () => {
		if (placed) return;
		out.push(...inserted);
		placed = true;
	};
	let offset = 0;
	for (const segment of segments) {
		const segmentStart = offset;
		offset += shownLength(segment);
		if (offset <= start) {
			out.push(segment);
		} else if (segmentStart >= end) {
			place();
			out.push(segment);
		} else if (segment.type === "chip") {
			if (start === end) out.push(segment);
			place();
		} else {
			const head = segment.text.slice(0, Math.max(0, start - segmentStart));
			const tail = segment.text.slice(Math.max(0, end - segmentStart));
			if (head) out.push({ type: "text", text: head });
			place();
			if (tail) out.push({ type: "text", text: tail });
		}
	}
	place();
	return mergeAdjacentTextSegments(out);
}

const BOLD = "**";

export function toggleBold(
	segments: readonly Segment[],
	start: number,
	end: number,
): { segments: Segment[]; start: number; end: number } {
	const shown = segments
		.map((segment) =>
			segment.type === "text" ? segment.text : CHIP_PLACEHOLDER.repeat(shownLength(segment)),
		)
		.join("");
	const marker: Segment[] = [{ type: "text", text: BOLD }];
	if (
		shown.slice(start - BOLD.length, start) === BOLD &&
		shown.slice(end, end + BOLD.length) === BOLD
	) {
		const inner = replaceEditorRange(segments, end, end + BOLD.length, []);
		return {
			segments: replaceEditorRange(inner, start - BOLD.length, start, []),
			start: start - BOLD.length,
			end: end - BOLD.length,
		};
	}
	const closed = replaceEditorRange(segments, end, end, marker);
	return {
		segments: replaceEditorRange(closed, start, start, marker),
		start: start + BOLD.length,
		end: end + BOLD.length,
	};
}

export function chipEditorRange(
	segments: readonly Segment[],
	index: number,
): { start: number; end: number } {
	const start = segments.slice(0, index).reduce((sum, segment) => sum + shownLength(segment), 0);
	const segment = segments[index];
	return { start, end: start + (segment ? shownLength(segment) : 0) };
}

export function editorLength(segments: readonly Segment[]): number {
	return segments.reduce((sum, segment) => sum + shownLength(segment), 0);
}

const MENU_TRIGGERS: TriggerConfig[] = [
	{ char: FILE_TRIGGER, position: "any", mode: "callback" },
	{ char: PR_TRIGGER, position: "any", mode: "callback" },
];

export interface TypedTrigger {
	char: string;
	query: string;
	start: number;
	end: number;
}

export function typedTrigger(segments: readonly Segment[], caret: number): TypedTrigger | null {
	const text = segments
		.map((segment) =>
			segment.type === "text" ? segment.text : CHIP_PLACEHOLDER.repeat(shownLength(segment)),
		)
		.join("");
	const active = detectActiveTrigger(text, caret, MENU_TRIGGERS);
	if (!active) return null;
	const { char } = active.config;
	if (char === PR_TRIGGER && !/^[^\s#]/.test(active.query)) return null;
	return {
		char,
		query: active.query,
		start: active.startOffset,
		end: active.startOffset + char.length + active.query.length,
	};
}

function isChip(value: unknown): value is ChipSegment {
	if (typeof value !== "object" || value === null) return false;
	const chip = value as Record<string, unknown>;
	return (
		chip.type === "chip" &&
		typeof chip.trigger === "string" &&
		typeof chip.value === "string" &&
		typeof chip.displayText === "string"
	);
}

function isSegment(value: unknown): value is Segment {
	if (isChip(value)) return true;
	if (typeof value !== "object" || value === null) return false;
	const text = value as Record<string, unknown>;
	return text.type === "text" && typeof text.text === "string";
}

export function clipboardSource(json: string): string | null {
	if (json === "") return null;
	try {
		const parsed: unknown = JSON.parse(json);
		return Array.isArray(parsed) && parsed.every(isSegment) ? segmentsSource(parsed) : null;
	} catch {
		return null;
	}
}

export function literalPasteText(data: Pick<DataTransfer, "types" | "getData">): string | null {
	if (data.types.includes(SEGMENTS_CLIPBOARD_TYPE)) return null;
	const text = data.getData("text/plain");
	return text === "" ? null : text.replace(/\r\n?/g, "\n");
}

export function isLongPaste(text: string): boolean {
	return text.length > 1000 || text.split("\n").length > 10;
}

export function pasteLineCount(text: string): number {
	return text.replace(/\n$/, "").split("\n").length;
}

export interface MentionCandidate {
	path: string;
	name: string;
	kind: "file" | "dir";
}

export function mentionChipText(path: string): string {
	return /[^/\\]+[/\\]?$/.exec(path)?.[0] ?? path;
}

export function fileChip(path: string): ChipSegment {
	return { type: "chip", trigger: FILE_TRIGGER, value: path, displayText: mentionChipText(path) };
}

export function commandChip(name: string): ChipSegment {
	return { type: "chip", trigger: COMMAND_TRIGGER, value: name, displayText: name };
}

export function pullRequestChip(pr: { number: number; title: string; url: string }): ChipSegment {
	return {
		type: "chip",
		trigger: PR_TRIGGER,
		value: pr.url,
		displayText: `${pr.number} ${pr.title}`,
	};
}

export function pasteChip(text: string, label: string): ChipSegment {
	return { type: "chip", trigger: PASTE_TRIGGER, value: text, displayText: ` ${label}` };
}
