import { expect, test } from "bun:test";
import { markdownArticleClassName, markdownMeasure } from "./markdownMeasure";

test("the document measure is the file line width in ch", () => {
	expect(markdownMeasure(40)).toBe("40ch");
	expect(markdownMeasure(120)).toBe("120ch");
});

test("a bounded document fits the pane without exceeding the measure", () => {
	expect(markdownArticleClassName(true)).toContain("w-full");
	expect(markdownArticleClassName(true)).toContain("max-w-[var(--markdown-measure)]");
});

test("an unbounded document keeps the measure and lets wide blocks overflow", () => {
	expect(markdownArticleClassName(false)).toContain("w-[var(--markdown-measure)]");
	expect(markdownArticleClassName(false)).toContain("max-w-none");
});
