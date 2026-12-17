import type { ChipSegment, Segment, TriggerSuggestion } from "prompt-area";

export const SEGMENTS_CLIPBOARD_TYPE = "text/prompt-area-segments";

export function textSegments(text: string): Segment[] {
	return text === "" ? [] : [{ type: "text", text }];
}

function sourceOf(segment: Segment): string {
	return segment.type === "text" ? segment.text : `${segment.trigger}${segment.value}`;
}

function shownLength(segment: Segment): number {
	return segment.type === "text"
		? segment.text.length
		: segment.trigger.length + segment.displayText.length;
}

export function segmentsSource(segments: readonly Segment[]): string {
	return segments.map(sourceOf).join("");
}

function mapOffset(segments: readonly Segment[], offset: number, fromShown: boolean): number {
	let from = 0;
	let to = 0;
	for (const segment of segments) {
		const shown = shownLength(segment);
		const source = sourceOf(segment).length;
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

export interface MentionCandidate {
	path: string;
	name: string;
	kind: "file" | "dir";
}

export function mentionSuggestion(candidate: MentionCandidate): TriggerSuggestion {
	return {
		value: candidate.kind === "dir" ? `${candidate.path}/` : candidate.path,
		label: candidate.path,
	};
}

export function mentionChipText(path: string): string {
	return /[^/\\]+[/\\]?$/.exec(path)?.[0] ?? path;
}
