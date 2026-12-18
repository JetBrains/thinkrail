import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { composerChunks } from "./composerChunks";
import { composerExtensions, composerPlugins } from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { composerContent, readComposerDoc, toDocPos } from "./composerSource";

const schema = getSchema(composerExtensions());
const log = (count: number) =>
	Array.from(
		{ length: count },
		(_, i) => `${i} | build:server:exec reading dependencies from ./path-${i}/file.ts`,
	).join("\n");

function stateOf(draft: ComposerDraft): EditorState {
	const doc = composerContent(schema, draft);
	return EditorState.create({
		doc,
		plugins: composerPlugins(),
		selection: TextSelection.atEnd(doc),
	});
}

const textOf = (doc: PMNode, from: number, to: number) =>
	doc.textBetween(from, to, undefined, "\uFFFC");

function expectTiled(state: EditorState, blockPos = 0): { from: number; to: number }[] {
	const block = state.doc.nodeAt(blockPos);
	if (!block) throw new Error("no block");
	const start = blockPos + 1;
	const end = start + block.content.size;
	const chunks = composerChunks(state).filter((c) => c.from >= start && c.to <= end);
	expect(chunks.length).toBeGreaterThan(1);
	let at = start;
	for (const chunk of chunks) {
		expect(chunk.from).toBe(at);
		expect(textOf(state.doc, chunk.to - 1, chunk.to)).toBe("\n");
		at = chunk.to;
	}
	expect(at).toBeLessThan(end);
	return chunks;
}

describe("long text chunks", () => {
	test("leave an ordinary draft as one text run", () => {
		const state = stateOf({ text: log(800), chips: [] });
		expect(composerChunks(state)).toEqual([]);
	});

	test("split a very long text block into contiguous runs that end after a line feed", () => {
		const text = log(9000);
		const state = stateOf({ text, chips: [] });
		const chunks = expectTiled(state);
		for (const chunk of chunks) expect(chunk.to - chunk.from).toBeLessThan(64_200);
		expect(readComposerDoc(state.doc).text).toBe(text);
	});

	test("keep every boundary through typing, including at a run's first line", () => {
		let state = stateOf({ text: log(9000), chips: [] });
		const before = expectTiled(state);
		const middle = before[3];
		if (!middle) throw new Error("too few chunks");
		state = state.apply(state.tr.insertText("typed", middle.from + 10));
		state = state.apply(state.tr.insertText("seam", middle.to + "typed".length));
		state = state.apply(state.tr.insertText("\n\n", middle.from + 20));
		const after = expectTiled(state);
		expect(after.length).toBe(before.length);
		const shift = "typed".length + "seam".length + 2;
		expect(after[3]).toEqual({ from: middle.from, to: middle.to + "typed".length + 2 });
		expect(after[4]?.from).toBe(middle.to + "typed".length + 2);
		expect(after.at(-1)?.to).toBe((before.at(-1)?.to ?? 0) + shift);
	});

	test("re-tile only around a deleted seam and keep the rest", () => {
		let state = stateOf({ text: log(9000), chips: [] });
		const before = expectTiled(state);
		const seam = before[5]?.to ?? 0;
		state = state.apply(state.tr.delete(seam - 1, seam));
		const after = expectTiled(state);
		expect(after.slice(0, 5)).toEqual(before.slice(0, 5));
		expect(after.slice(-5)).toEqual(
			before.slice(-5).map((c) => ({ from: c.from - 1, to: c.to - 1 })),
		);
	});

	test("split a run that grows past its bound and drop runs once the block is short", () => {
		let state = stateOf({ text: log(9000), chips: [] });
		const before = expectTiled(state);
		const first = before[0];
		if (!first) throw new Error("no chunk");
		state = state.apply(state.tr.insertText(`${log(2000)}\n`, first.from + 1));
		const grown = expectTiled(state);
		expect(grown.length).toBeGreaterThan(before.length);
		for (const chunk of grown) expect(chunk.to - chunk.from).toBeLessThan(64_200);
		const end = state.doc.content.size - 1;
		state = state.apply(state.tr.delete(2, end - 50));
		expect(composerChunks(state)).toEqual([]);
	});

	test("keep one line longer than a run whole, and split after it once a line feed follows", () => {
		const line = "x".repeat(100_000);
		let state = stateOf({ text: line, chips: [] });
		expect(composerChunks(state)).toEqual([]);
		state = state.apply(state.tr.insertText("y", 50));
		expect(composerChunks(state)).toEqual([]);
		state = state.apply(state.tr.insertText(`\n${log(1000)}`));
		expect(composerChunks(state)[0]).toEqual({ from: 1, to: line.length + 3 });
	});

	test("map without re-tiling while an IME composition is open, then repair", () => {
		let state = stateOf({ text: log(9000), chips: [] });
		const before = expectTiled(state);
		const seam = before[2]?.to ?? 0;
		state = state.apply(state.tr.delete(seam - 1, seam).setMeta("composition", 7));
		expect(composerChunks(state).length).toBe(before.length);
		state = state.apply(state.tr.setMeta("composition", 7));
		expect(composerChunks(state).length).toBe(before.length);
		state = state.apply(state.tr.setMeta("composerStructure", true));
		expectTiled(state);
	});

	test("count a chip as one position and chunk long code blocks", () => {
		const body = log(9000);
		const text = `intro @a.ts\n\n\`\`\`text\n${body}\n\`\`\`\n\nend`;
		const from = text.indexOf("@a.ts");
		const state = stateOf({ text, chips: [{ kind: "file", from, to: from + 5 }] });
		let code = -1;
		state.doc.forEach((node, pos) => {
			if (node.type.name === "composerCode") code = pos;
		});
		expect(code).toBeGreaterThan(-1);
		expectTiled(state, code);
		expect(readComposerDoc(state.doc).text).toBe(text);
		const caret = toDocPos(state.doc, text.indexOf("intro") + 2);
		const typed = state.apply(state.tr.insertText("x", caret));
		expect(composerChunks(typed)).toEqual(
			composerChunks(state).map((c) => ({ from: c.from + 1, to: c.to + 1 })),
		);
	});
});
