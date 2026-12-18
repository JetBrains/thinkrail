import { describe, expect, test } from "bun:test";
import { plainTextToSegments, type Segment } from "prompt-area";
import {
	chipEditorRange,
	clipboardSource,
	commandChip,
	editorLength,
	editorOffset,
	fileChip,
	isLongPaste,
	markdownSpans,
	mentionChipText,
	pasteChip,
	pasteLineCount,
	plainPasteText,
	pullRequestChip,
	replaceEditorRange,
	segmentsSource,
	sourceOffset,
	toggleBold,
	typedTrigger,
} from "./composerSegments";

const text = (value: string): Segment => ({ type: "text", text: value });

const draft: Segment[] = [text("see "), fileChip("src/chat/index.ts"), text(" and\n\t  - keep ")];

function clipboard(flavours: Record<string, string>): Pick<DataTransfer, "types" | "getData"> {
	return { types: Object.keys(flavours), getData: (type: string) => flavours[type] ?? "" };
}

describe("segmentsSource", () => {
	test("sends a file chip as its full path, not the basename it shows", () => {
		expect(segmentsSource(draft)).toBe("see @src/chat/index.ts and\n\t  - keep ");
	});

	test("sends a pull request chip as its link and a paste chip as its text", () => {
		const pr = pullRequestChip({ number: 42, title: "Fix it", url: "https://x/pull/42" });
		const log = pasteChip("line 1\n• raw\nline 3", "Pasted · 3 lines");
		expect(segmentsSource([text("see "), pr, text(" and "), log])).toBe(
			"see https://x/pull/42 and line 1\n• raw\nline 3",
		);
		expect(segmentsSource([commandChip("skill:review"), text(" now")])).toBe("/skill:review now");
	});

	test("in Rich, sends a bullet the library drew as a Markdown dash, like its normalizer reads lines", () => {
		const rich = (segments: Segment[]) => segmentsSource(segments, true);
		expect(rich(plainTextToSegments("• one\n  • two\nmid • dot\n•tight"))).toBe(
			"- one\n  - two\nmid • dot\n•tight",
		);
		expect(rich([fileChip("a.ts"), text(" • old one\n• next")])).toBe("@a.ts - old one\n- next");
	});

	test("in Raw, sends a typed or pasted • as it is", () => {
		expect(segmentsSource(plainTextToSegments("• from Slack\n  • nested"))).toBe(
			"• from Slack\n  • nested",
		);
	});

	test("keeps leading and trailing whitespace verbatim", () => {
		expect(segmentsSource(plainTextToSegments("  \n\tindented\n  "))).toBe("  \n\tindented\n  ");
	});
});

describe("offset mapping", () => {
	const shownChipEnd = "see @index.ts".length;
	const sourceChipEnd = "see @src/chat/index.ts".length;

	test("maps the chip end between its shown and sent lengths", () => {
		expect(sourceOffset(draft, 2)).toBe(2);
		expect(sourceOffset(draft, shownChipEnd)).toBe(sourceChipEnd);
		expect(editorOffset(draft, sourceChipEnd)).toBe(shownChipEnd);
	});

	test("snaps an offset inside a chip to its end and clamps past the end", () => {
		expect(editorOffset(draft, sourceChipEnd - 3)).toBe(shownChipEnd);
		expect(sourceOffset(draft, shownChipEnd - 2)).toBe(sourceChipEnd);
		expect(sourceOffset(draft, 999)).toBe(segmentsSource(draft).length);
	});

	test("maps through a paste chip whose sent text differs from its label", () => {
		const chip = pasteChip("x".repeat(50), "Pasted");
		const segments = [text("a"), chip, text("b")];
		expect(sourceOffset(segments, editorLength(segments))).toBe(52);
		expect(editorOffset(segments, 51)).toBe(1 + "¶ Pasted".length);
	});
});

describe("replaceEditorRange", () => {
	const chipEnd = "see @index.ts".length;

	test("inserts into a text segment and merges the text around it", () => {
		expect(replaceEditorRange([text("hello world")], 6, 6, [text("big ")])).toEqual([
			text("hello big world"),
		]);
	});

	test("replaces a typed trigger with a chip", () => {
		const typed = [text("read @sty")];
		expect(replaceEditorRange(typed, 5, 9, [fileChip("styles/"), text(" ")])).toEqual([
			text("read "),
			fileChip("styles/"),
			text(" "),
		]);
	});

	test("replaces a whole chip in place", () => {
		const { start, end } = chipEditorRange(draft, 1);
		expect([start, end]).toEqual([4, chipEnd]);
		expect(segmentsSource(replaceEditorRange(draft, start, end, [fileChip("README.md")]))).toBe(
			"see @README.md and\n\t  - keep ",
		);
	});

	test("never splits a chip: a caret inside it inserts after it", () => {
		expect(segmentsSource(replaceEditorRange(draft, 6, 6, [text("!")]))).toBe(
			"see @src/chat/index.ts! and\n\t  - keep ",
		);
		expect(segmentsSource(replaceEditorRange(draft, 4, 4, [text("[")]))).toBe(
			"see [@src/chat/index.ts and\n\t  - keep ",
		);
	});
});

describe("toggleBold", () => {
	test("wraps a selection in ** and keeps the selection on the same words", () => {
		const bold = toggleBold([text("make this loud")], 5, 9);
		expect(segmentsSource(bold.segments)).toBe("make **this** loud");
		expect([bold.start, bold.end]).toEqual([7, 11]);
	});

	test("unwraps a selection that is already bold", () => {
		const plain = toggleBold([text("make **this** loud")], 7, 11);
		expect(segmentsSource(plain.segments)).toBe("make this loud");
		expect([plain.start, plain.end]).toEqual([5, 9]);
	});

	test("wraps around a chip without splitting it", () => {
		const bold = toggleBold([text("see "), fileChip("a.md"), text(" now")], 0, 3);
		expect(segmentsSource(bold.segments)).toBe("**see** @a.md now");
	});
});

describe("typedTrigger", () => {
	test("finds the @ query before the caret", () => {
		expect(typedTrigger([text("read @src/ch")], 12)).toEqual({
			char: "@",
			query: "src/ch",
			start: 5,
			end: 12,
		});
		expect(typedTrigger([text("mail a@b")], 8)).toBeNull();
	});

	test("never reads a chip's own text as a trigger", () => {
		expect(typedTrigger([fileChip("a.md")], editorLength([fileChip("a.md")]))).toBeNull();
	});

	test("opens # on a bare # inside a line, but needs a character at a line start", () => {
		expect(typedTrigger([text("fixes #4")], 8)?.query).toBe("4");
		expect(typedTrigger([text("fixes #")], 7)?.query).toBe("");
		expect(typedTrigger([text("#")], 1)).toBeNull();
		expect(typedTrigger([text("one\n#")], 5)).toBeNull();
		expect(typedTrigger([text("#4")], 2)?.query).toBe("4");
		expect(typedTrigger([text("##")], 2)).toBeNull();
	});
});

describe("markdownSpans", () => {
	test("marks inline code and fenced blocks, including their backticks", () => {
		const draft = "run `bun test` now\n```ts\nconst a = `x`;\n```\nafter";
		const spans = markdownSpans(draft).map(({ kind, start, end }) => [
			kind,
			draft.slice(start, end),
		]);
		expect(spans).toEqual([
			["code", "```ts\nconst a = `x`;\n```"],
			["code", "`bun test`"],
		]);
	});

	test("an unclosed fence runs to the end of the draft", () => {
		const draft = "intro\n```\nstill code";
		expect(markdownSpans(draft)).toEqual([{ kind: "code", start: 6, end: draft.length }]);
	});

	test("marks a Markdown link's text with its url, but not inside code", () => {
		const draft = "see [the docs](https://x.dev/a) and `[no](link)`";
		const [code, link] = markdownSpans(draft);
		expect(code?.kind).toBe("code");
		expect(link).toEqual({ kind: "link", start: 5, end: 13, url: "https://x.dev/a" });
		expect(draft.slice(5, 13)).toBe("the docs");
	});
});

describe("clipboard and paste", () => {
	test("rebuilds full paths from the library's segment flavour", () => {
		expect(clipboardSource(JSON.stringify(draft))).toBe(segmentsSource(draft));
		expect(clipboardSource(JSON.stringify([text("• a")]), true)).toBe("- a");
		expect(clipboardSource("{")).toBeNull();
		expect(clipboardSource(JSON.stringify([{ type: "chip", trigger: "@" }]))).toBeNull();
	});

	test("takes text/plain literally for the raw view, normalizing only line endings", () => {
		expect(
			plainPasteText(
				clipboard({ "text/markdown": "(x^2)", "text/plain": "Area \\(x^2\\)\r\n- one\r\n\tcode" }),
			),
		).toBe("Area \\(x^2\\)\n- one\n\tcode");
		expect(plainPasteText(clipboard({ "text/html": "<b>x</b>" }))).toBe("");
	});

	test("collapses a paste past pi's thresholds: more than 10 lines or 1000 characters", () => {
		expect(isLongPaste(Array.from({ length: 10 }, () => "x").join("\n"))).toBe(false);
		expect(isLongPaste(Array.from({ length: 11 }, () => "x").join("\n"))).toBe(true);
		expect(isLongPaste("x".repeat(1000))).toBe(false);
		expect(isLongPaste("x".repeat(1001))).toBe(true);
		expect(pasteLineCount("a\nb\nc\n")).toBe(3);
	});
});

describe("chips", () => {
	test("a file chip shows its basename; a folder chip keeps its separator", () => {
		expect(fileChip("src/chat/index.ts").displayText).toBe("index.ts");
		expect(mentionChipText("src/chat/")).toBe("chat/");
		expect(mentionChipText("README.md")).toBe("README.md");
	});

	test("a pull request chip shows its number and title", () => {
		const chip = pullRequestChip({ number: 7, title: "Add search", url: "u" });
		expect(`${chip.trigger}${chip.displayText}`).toBe("#7 Add search");
	});
});
