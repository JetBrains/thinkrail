import { describe, expect, test } from "bun:test";
import { plainTextToSegments, type Segment } from "prompt-area";
import {
	clipboardSource,
	editorOffset,
	literalPasteText,
	mentionChipText,
	mentionSuggestion,
	SEGMENTS_CLIPBOARD_TYPE,
	segmentsSource,
	sourceOffset,
} from "./composerSegments";

const chip = (value: string): Segment => ({
	type: "chip",
	trigger: "@",
	value,
	displayText: mentionChipText(value),
});

const draft: Segment[] = [
	{ type: "text", text: "see " },
	chip("src/chat/index.ts"),
	{ type: "text", text: " and\n\t  - keep " },
];

function clipboard(flavours: Record<string, string>): Pick<DataTransfer, "types" | "getData"> {
	return { types: Object.keys(flavours), getData: (type: string) => flavours[type] ?? "" };
}

describe("segmentsSource", () => {
	test("sends a chip as its full path, not the basename it shows", () => {
		expect(segmentsSource(draft)).toBe("see @src/chat/index.ts and\n\t  - keep ");
	});

	test("keeps leading and trailing whitespace verbatim", () => {
		expect(segmentsSource(plainTextToSegments("  \n\tindented\n  "))).toBe("  \n\tindented\n  ");
	});

	test("an empty draft has no segments", () => {
		expect(plainTextToSegments("")).toEqual([]);
		expect(segmentsSource([])).toBe("");
	});
});

describe("offset mapping", () => {
	const shownChipEnd = "see @index.ts".length;
	const sourceChipEnd = "see @src/chat/index.ts".length;

	test("text before a chip maps one to one", () => {
		expect(sourceOffset(draft, 2)).toBe(2);
		expect(editorOffset(draft, 2)).toBe(2);
		expect(sourceOffset(draft, 4)).toBe(4);
	});

	test("the chip end maps between its shown and sent lengths", () => {
		expect(sourceOffset(draft, shownChipEnd)).toBe(sourceChipEnd);
		expect(editorOffset(draft, sourceChipEnd)).toBe(shownChipEnd);
	});

	test("an offset inside a chip snaps to its end", () => {
		expect(editorOffset(draft, sourceChipEnd - 3)).toBe(shownChipEnd);
		expect(sourceOffset(draft, shownChipEnd - 2)).toBe(sourceChipEnd);
	});

	test("text after a chip shifts by the path difference", () => {
		const end = segmentsSource(draft).length;
		expect(editorOffset(draft, end)).toBe(end - (sourceChipEnd - shownChipEnd));
		expect(sourceOffset(draft, editorOffset(draft, end - 3))).toBe(end - 3);
	});

	test("offsets past the end clamp to the end", () => {
		expect(sourceOffset(draft, 999)).toBe(segmentsSource(draft).length);
	});
});

describe("clipboardSource", () => {
	test("rebuilds full paths from the library's segment flavour", () => {
		expect(clipboardSource(JSON.stringify(draft))).toBe(segmentsSource(draft));
	});

	test("ignores anything that is not a segment list", () => {
		expect(clipboardSource("")).toBeNull();
		expect(clipboardSource("{")).toBeNull();
		expect(clipboardSource(JSON.stringify([{ type: "chip", trigger: "@" }]))).toBeNull();
	});
});

describe("literalPasteText", () => {
	test("takes text/plain over Markdown and HTML, so LaTeX keeps its backslashes", () => {
		expect(
			literalPasteText(
				clipboard({
					"text/markdown": "(x^2)",
					"text/html": "<p>\\(x^2\\)</p>",
					"text/plain": "Area \\(x^2\\) and $$\\frac{a}{b}$$",
				}),
			),
		).toBe("Area \\(x^2\\) and $$\\frac{a}{b}$$");
	});

	test("keeps list markers, tabs and indentation, normalizing only line endings", () => {
		expect(literalPasteText(clipboard({ "text/plain": "- one\r\n  * two\r\n\t3. three\r" }))).toBe(
			"- one\n  * two\n\t3. three\n",
		);
	});

	test("leaves the library's own chip flavour and empty clipboards alone", () => {
		expect(
			literalPasteText(clipboard({ [SEGMENTS_CLIPBOARD_TYPE]: "[]", "text/plain": "@index.ts" })),
		).toBeNull();
		expect(literalPasteText(clipboard({ "text/html": "<b>x</b>" }))).toBeNull();
	});
});

describe("mentions", () => {
	test("a file chip shows its basename and sends its path", () => {
		const suggestion = mentionSuggestion({
			path: "src/chat/index.ts",
			name: "index.ts",
			kind: "file",
		});
		expect(suggestion.value).toBe("src/chat/index.ts");
		expect(mentionChipText(suggestion.value)).toBe("index.ts");
	});

	test("a folder chip keeps its trailing separator", () => {
		const suggestion = mentionSuggestion({ path: "src/chat", name: "chat", kind: "dir" });
		expect(suggestion.value).toBe("src/chat/");
		expect(mentionChipText(suggestion.value)).toBe("chat/");
		expect(mentionChipText("README.md")).toBe("README.md");
	});
});
