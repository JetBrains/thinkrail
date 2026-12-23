import { expect, test } from "bun:test";
import { OutputTail, tail } from "./output";

test("tail keeps exactly maxLines newline-terminated lines without truncating", () => {
	expect(tail("a\nb\n", 50 * 1024, 2)).toEqual({ text: "a\nb\n", truncated: false });
	expect(tail("a\n", 50 * 1024, 1)).toEqual({ text: "a\n", truncated: false });
});

test("tail drops only the lines beyond maxLines when output ends with a newline", () => {
	expect(tail("a\nb\nc\n", 50 * 1024, 2)).toEqual({ text: "b\nc\n", truncated: true });
});

test("tail line counting without a trailing newline is unchanged", () => {
	expect(tail("a\nb", 50 * 1024, 2)).toEqual({ text: "a\nb", truncated: false });
	expect(tail("a\nb\nc", 50 * 1024, 2)).toEqual({ text: "b\nc", truncated: true });
	expect(tail("", 50 * 1024, 2)).toEqual({ text: "", truncated: false });
});

test("output tail retains 2000 newline-terminated lines and truncates the 2001st", () => {
	const lines = Array.from({ length: 2000 }, (_, i) => `${i + 1}\n`).join("");
	const output = new OutputTail();
	output.append(Buffer.from(lines));
	output.finish();
	expect(output.snapshot).toEqual({ text: lines, truncated: false });

	const overflow = new OutputTail();
	overflow.append(Buffer.from(`0\n${lines}`));
	overflow.finish();
	expect(overflow.snapshot).toEqual({ text: lines, truncated: true });
});
