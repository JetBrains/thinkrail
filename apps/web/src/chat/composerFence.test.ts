import { describe, expect, test } from "bun:test";
import { composerFences, draftFences, fenceParts } from "./composerFence";

const pieces = (text: string) =>
	composerFences(text).map(({ from, to, openTo, closeFrom, marker, info }) => ({
		block: text.slice(from, to),
		open: text.slice(from, openTo),
		close: closeFrom === null ? null : text.slice(closeFrom, to),
		marker,
		info,
	}));

describe("composerFences", () => {
	test("finds top-level fences with their opening and closing lines, info and blank lines", () => {
		const text = "a\n```ts title\nx\n\n  y\n```\nb\n~~~~\n```\n~~~~~ \n   ```\nopen";
		expect(pieces(text)).toEqual([
			{
				block: "```ts title\nx\n\n  y\n```",
				open: "```ts title",
				close: "```",
				marker: "```",
				info: "ts title",
			},
			{ block: "~~~~\n```\n~~~~~ ", open: "~~~~", close: "~~~~~ ", marker: "~~~~", info: "" },
			{ block: "   ```\nopen", open: "   ```", close: null, marker: "```", info: "" },
		]);
	});

	test("a closer uses the same character, is at least as long and carries no info", () => {
		expect(pieces("````\n```\n~~~~\n```` x\n````")).toEqual([
			{
				block: "````\n```\n~~~~\n```` x\n````",
				open: "````",
				close: "````",
				marker: "````",
				info: "",
			},
		]);
	});

	test("a backtick info string with a backtick, four spaces or inline code open nothing", () => {
		expect(composerFences("``` a`b\nx\n    ```\n```x```")).toEqual([]);
		expect(composerFences("no fence here")).toEqual([]);
	});

	test("a lone opening line or an empty block is still a block", () => {
		expect(pieces("```")).toEqual([
			{ block: "```", open: "```", close: null, marker: "```", info: "" },
		]);
		expect(pieces("```\n```")[0]?.close).toBe("```");
	});

	test("a chip is one character, so a folded paste neither opens nor closes a fence", () => {
		const folded = "```\nnot code\n```";
		const text = `\`\`\`ts\n${folded}\nend\n\`\`\`\n${folded}`;
		const first = text.indexOf(folded);
		const second = text.lastIndexOf(folded);
		const chips = [
			{ kind: "paste" as const, from: first, to: first + folded.length },
			{ kind: "paste" as const, from: second, to: second + folded.length },
		];
		const fences = draftFences({ text, chips });
		expect(fences.map(({ from, to }) => text.slice(from, to))).toEqual([
			`\`\`\`ts\n${folded}\nend\n\`\`\``,
		]);
		expect(fences[0]?.closeFrom).toBe(text.indexOf("\n```\n", first + folded.length) + 1);
	});

	test("scans many lines once", () => {
		const text = "```\nx\n```\n".repeat(30_000);
		const started = performance.now();
		expect(composerFences(text)).toHaveLength(30_000);
		expect(performance.now() - started).toBeLessThan(1000);
	});
});

describe("fenceParts", () => {
	test("splits one block into opening line, body and closing line", () => {
		expect(fenceParts("```ts x\na\n\nb\n```")).toEqual({
			marker: "```",
			info: "ts x",
			tag: "ts",
			openTo: 7,
			bodyFrom: 8,
			bodyTo: 12,
			closeFrom: 13,
			lines: 3,
		});
		expect(fenceParts("```\n```")).toMatchObject({
			bodyFrom: 4,
			bodyTo: 4,
			closeFrom: 4,
			lines: 0,
		});
		expect(fenceParts("```\n\n```")).toMatchObject({
			bodyFrom: 4,
			bodyTo: 4,
			closeFrom: 5,
			lines: 1,
		});
		expect(fenceParts("~~~py\nopen")).toMatchObject({ tag: "py", closeFrom: null, lines: 1 });
		expect(fenceParts("```")).toMatchObject({ bodyFrom: 3, bodyTo: 3, closeFrom: null, lines: 0 });
		expect(fenceParts("```ts\uFFFC x\na")).toMatchObject({ info: "ts\uFFFC x", tag: "" });
		expect(fenceParts(`\`\`\`${"a".repeat(65)}\na`)).toMatchObject({ tag: "" });
		expect(fenceParts(`\`\`\`${"a".repeat(64)}\na`)?.tag).toHaveLength(64);
		expect(fenceParts("plain")).toBeNull();
	});
});
