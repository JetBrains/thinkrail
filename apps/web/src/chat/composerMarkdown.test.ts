import { describe, expect, it } from "bun:test";
import { composerMarkdown } from "./composerMarkdown";

function marks(text: string, chips: { kind: "file" | "paste"; from: number; to: number }[] = []) {
	return composerMarkdown({ text, chips }).map(({ from, to, attrs }) => [
		attrs["data-markdown"],
		text.slice(from, to),
	]);
}

describe("composerMarkdown", () => {
	it("keeps an open code fence across a chip without parsing the hidden text", () => {
		const text = "```ts\n```\n**literal**\n```\n**after**";
		expect(marks(text, [{ kind: "paste", from: 6, to: 9 }])).toEqual([
			["code", "```ts"],
			["code", "**literal**"],
			["code", "```"],
			["strong", "**after**"],
		]);
	});

	it("decorates literal syntax without changing the text", () => {
		const text = "# Title\n**bold** and *em* and `code` and [doc](https://x.dev)";
		expect(marks(text)).toEqual([
			["heading", "# Title"],
			["strong", "**bold**"],
			["em", "*em*"],
			["code", "`code`"],
			["link", "[doc](https://x.dev)"],
		]);
		for (const { attrs } of composerMarkdown({ text, chips: [] })) expect(attrs.class).toBeTruthy();
	});

	it("keeps code literal: no emphasis or links inside inline or fenced code", () => {
		expect(marks("`**no** [a](b)` _x_")).toEqual([
			["code", "`**no** [a](b)`"],
			["em", "_x_"],
		]);
		expect(marks("```ts\n# not heading **x**\n```\n# after")).toEqual([
			["code", "```ts"],
			["code", "# not heading **x**"],
			["code", "```"],
			["heading", "# after"],
		]);
	});

	it("leaves escaped markers alone and includes balanced parentheses in links", () => {
		expect(marks("\\*not italic* [label](https://example.org/f(x))")).toEqual([
			["link", "[label](https://example.org/f(x))"],
		]);
	});

	it("allows the other marker inside strong text", () => {
		expect(marks("**snake_case** __a*b__")).toEqual([
			["strong", "**snake_case**"],
			["strong", "__a*b__"],
		]);
	});

	it("keeps UTF-16 offsets with astral characters", () => {
		expect(marks("😀 `ок` **🙂**")).toEqual([
			["code", "`ок`"],
			["strong", "**🙂**"],
		]);
	});

	it("only treats real line starts as headings", () => {
		const text = "see @a.ts # not heading";
		expect(marks(text, [{ kind: "file", from: 4, to: 9 }])).toEqual([]);
	});

	it("does not treat identifiers or URLs as emphasis", () => {
		expect(marks("snake_case_name and https://a.dev/x_y_z")).toEqual([
			["link", "https://a.dev/x_y_z"],
		]);
	});

	it("skips chip ranges and keeps highlights on both sides of a folded paste", () => {
		const folded = `**${"a\n".repeat(50_000)}**`;
		const text = `**before** ${folded} \`after\``;
		const from = "**before** ".length;
		const chips = [{ kind: "paste" as const, from, to: from + folded.length }];
		expect(marks(text, chips)).toEqual([
			["strong", "**before**"],
			["code", "`after`"],
		]);
	});

	it("does not pair code across a file chip", () => {
		const text = "`a @src/x.ts b`";
		expect(marks(text, [{ kind: "file", from: 3, to: 12 }])).toEqual([]);
	});

	it("stays fast and bounded on pathological input", () => {
		const inputs = [
			"`".repeat(200_000),
			"*a".repeat(100_000),
			"**".repeat(100_000),
			`${"[".repeat(100_000)}${"](".repeat(50_000)}`,
			"_".repeat(200_000),
			"# x\n".repeat(50_000),
		];
		const started = performance.now();
		for (const text of inputs) {
			const result = composerMarkdown({ text, chips: [] });
			expect(result.length).toBeLessThanOrEqual(1000);
		}
		expect(performance.now() - started).toBeLessThan(1000);
	});
});
