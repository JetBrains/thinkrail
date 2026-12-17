import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CODE_TOKEN_MAX_CHARS, type CodeTokenRange } from "@/lib/highlightCode";
import {
	type CodeTokenDeps,
	codeTokenDecorations,
	codeTokenSync,
	nativeRange,
	withNativeSelection,
} from "./composerCodeTokens";
import { composerExtensions, composerPlugins, pasteComposerText } from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import {
	CODE_BLOCK_LIMIT,
	composerContent,
	liveCodeBlocks,
	readComposerDoc,
	toDocPos,
} from "./composerSource";
import { resetComposerState } from "./composerStructure";

const schema = getSchema(composerExtensions());

interface Call {
	code: string;
	lang: string;
	key: string;
	resolve(ranges: readonly CodeTokenRange[] | null): void;
}

async function settle() {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

function harness(source: string | ComposerDraft) {
	const draft = typeof source === "string" ? { text: source, chips: [] } : source;
	const calls: Call[] = [];
	const released: string[] = [];
	const deps: CodeTokenDeps = {
		highlight: (code, lang, key) =>
			new Promise((resolve) => {
				calls.push({ code, lang, key, resolve });
			}),
		release: (key) => {
			released.push(key);
		},
	};
	const doc = composerContent(schema, draft);
	let dispatched = 0;
	let updating = false;
	const view = {
		state: EditorState.create({ doc, plugins: composerPlugins(deps) }),
		composing: false,
		dispatch(tr: Transaction) {
			if (updating) throw new Error("dispatch inside a view update");
			dispatched++;
			const previous = view.state;
			view.state = view.state.apply(tr);
			update(previous);
		},
	};
	let sync = codeTokenSync(view, deps);
	const update = (previous: EditorState) => {
		updating = true;
		try {
			sync.update(view, previous);
		} finally {
			updating = false;
		}
	};
	const select = (from: number, to = from) =>
		view.dispatch(
			view.state.tr.setSelection(
				TextSelection.create(
					view.state.doc,
					toDocPos(view.state.doc, from),
					toDocPos(view.state.doc, to),
				),
			),
		);
	const type = (offset: number, text: string) => {
		select(offset);
		view.dispatch(view.state.tr.insertText(text));
	};
	const remount = (state: EditorState) => {
		sync.destroy();
		view.state = state;
		sync = codeTokenSync(view, deps);
	};
	return {
		view,
		calls,
		released,
		update,
		select,
		type,
		remount,
		destroy: () => sync.destroy(),
		dispatched: () => dispatched,
	};
}

function coloredUnits(state: EditorState): number {
	return codeTokenDecorations(state)
		.find()
		.reduce((sum, decoration) => sum + decoration.to - decoration.from, 0);
}

function coloredBlocks(state: EditorState): number[] {
	const blocks = codeTokenDecorations(state)
		.find()
		.map((decoration) => state.doc.resolve(decoration.from).index(0));
	return [...new Set(blocks)].sort((a, b) => a - b);
}

const upTo = (count: number) => Array.from({ length: count }, (_, index) => index);
const whole = (call: Call | undefined) => call?.resolve([[0, call.code.length, "keyword"]]);

function colored(state: EditorState): [string, string][] {
	return codeTokenDecorations(state)
		.find()
		.map((decoration) => [
			state.doc.textBetween(decoration.from, decoration.to, undefined, "\uFFFC"),
			String(decoration.spec.token),
		]);
}

describe("composer code tokens", () => {
	test("colors a body with the semantic ranges highlighted for its exact text, empty lines included", async () => {
		const { view, calls } = harness("x\n```ts\nlet a = 1\n\nb\n```");
		expect(calls.map(({ code, lang }) => [code, lang])).toEqual([["let a = 1\n\nb", "ts"]]);
		calls[0]?.resolve([
			[0, 4, "keyword"],
			[4, 5, "variable"],
			[11, 12, "variable"],
		]);
		await settle();
		expect(colored(view.state)).toEqual([
			["let ", "keyword"],
			["a", "variable"],
			["b", "variable"],
		]);
		expect(readComposerDoc(view.state.doc).text).toBe("x\n```ts\nlet a = 1\n\nb\n```");
	});

	test("ranges follow an edit until the next reply, and a reply for text that changed is dropped", async () => {
		const { view, calls, type } = harness("```ts\nlet a\n```");
		calls[0]?.resolve([[0, 3, "keyword"]]);
		await settle();
		type(6, "  ");
		expect(colored(view.state)).toEqual([["let", "keyword"]]);
		expect(calls.map(({ code }) => code)).toEqual(["let a", "  let a"]);
		type(8, "x");
		calls[1]?.resolve([[0, 9, "comment"]]);
		await settle();
		expect(colored(view.state)).toEqual([["let", "keyword"]]);
		calls[2]?.resolve([[2, 6, "string"]]);
		await settle();
		expect(colored(view.state)).toEqual([["xlet", "string"]]);
	});

	test("a plain, unknown or failed language clears the block's colors", async () => {
		const { view, calls, type } = harness("```ts\nlet a\n```");
		calls[0]?.resolve([[0, 3, "keyword"]]);
		await settle();
		type(3, "x");
		expect(calls.at(-1)?.lang).toBe("xts");
		calls.at(-1)?.resolve(null);
		await settle();
		expect(colored(view.state)).toEqual([]);
	});

	test("pasting the same text over a colored body keeps its colors without asking the worker again", async () => {
		const { view, calls, select } = harness("```ts\nlet a = 5;\n```");
		calls[0]?.resolve([
			[0, 3, "keyword"],
			[4, 5, "variable"],
			[8, 9, "number"],
		]);
		await settle();
		expect(colored(view.state)).toHaveLength(3);
		select(6, 16);
		pasteComposerText(view, "let a = 5;");
		await settle();
		expect(readComposerDoc(view.state.doc).text).toBe("```ts\nlet a = 5;\n```");
		expect(colored(view.state)).toEqual([
			["let", "keyword"],
			["a", "variable"],
			["5", "number"],
		]);
		expect(calls).toHaveLength(1);
	});

	test("a reply held by an IME composition is published after it, re-resolved to where the block moved, never inside an update", async () => {
		const { view, calls, update, type, dispatched } = harness("intro\n```ts\nlet a\n```");
		view.composing = true;
		calls[0]?.resolve([[0, 3, "keyword"]]);
		await settle();
		expect(colored(view.state)).toEqual([]);
		type(0, "more ");
		expect(calls).toHaveLength(1);
		view.composing = false;
		const before = dispatched();
		update(view.state);
		expect(dispatched()).toBe(before);
		await settle();
		expect(colored(view.state)).toEqual([["let", "keyword"]]);
	});

	test("replies that arrive together are published as one transaction, and an empty reply for a plain block publishes nothing", async () => {
		const { view, calls, dispatched } = harness("```ts\na\n```\n```py\nb\n```\n```js\nc\n```");
		expect(calls).toHaveLength(3);
		const before = dispatched();
		calls[0]?.resolve([[0, 1, "variable"]]);
		calls[1]?.resolve(null);
		calls[2]?.resolve([[0, 1, "variable"]]);
		await settle();
		expect(dispatched() - before).toBe(1);
		expect(colored(view.state)).toEqual([
			["a", "variable"],
			["c", "variable"],
		]);
	});

	test("work is bounded per draft: requests for the live blocks only, and their replies published at once", async () => {
		const { view, calls, dispatched } = harness("```ts\nconst a=1\n```\n".repeat(1000));
		expect(calls).toHaveLength(CODE_BLOCK_LIMIT);
		const before = dispatched();
		for (const call of calls) call.resolve([[0, 5, "keyword"]]);
		await settle();
		expect(dispatched() - before).toBe(1);
		expect(codeTokenDecorations(view.state).find()).toHaveLength(CODE_BLOCK_LIMIT);
	});

	test("bodies are colored in order within the draft's unit budget, and an edit that frees room resumes the rest", async () => {
		const body = (size: number, mark: string) => `${mark}${"x".repeat(size - 1)}`;
		const first = body(CODE_TOKEN_MAX_CHARS - 6_000, "a");
		const second = body(7_000, "b");
		const third = body(5_000, "c");
		const block = (code: string) => `\`\`\`ts\n${code}\n\`\`\``;
		const source = [block(first), block(second), block(third)].join("\n");
		const { view, calls } = harness(source);
		expect(calls.map(({ code }) => code[0])).toEqual(["a", "c"]);
		view.dispatch(view.state.tr.delete(0, view.state.doc.child(0).nodeSize));
		expect(calls.map(({ code }) => code[0])).toEqual(["a", "c", "b", "c"]);
		const capped = harness("```ts\nconst a=1\n```\n".repeat(CODE_BLOCK_LIMIT + 1));
		expect(capped.calls).toHaveLength(CODE_BLOCK_LIMIT);
		for (const call of capped.calls) call.resolve([[0, 5, "keyword"]]);
		await settle();
		capped.view.dispatch(capped.view.state.tr.delete(0, capped.view.state.doc.child(0).nodeSize));
		await settle();
		expect(codeTokenDecorations(capped.view.state).find()).toHaveLength(CODE_BLOCK_LIMIT);
		expect(capped.calls).toHaveLength(CODE_BLOCK_LIMIT);
	});

	test("an edit that pushes untouched blocks out of the unit budget uncolors them at once, drops their late replies and asks again only when they fit", async () => {
		const body = (index: number) => `${index}`.padEnd(1_000, "a");
		const source = upTo(20)
			.map((index) => `\`\`\`ts\n${body(index)}\n\`\`\``)
			.join("\n");
		const { view, calls } = harness(source);
		expect(calls).toHaveLength(20);
		for (const call of calls.slice(0, 19)) whole(call);
		await settle();
		expect(coloredUnits(view.state)).toBe(19_000);
		view.dispatch(view.state.tr.insertText("X".repeat(18_000), 7));
		await settle();
		expect(calls).toHaveLength(21);
		expect(coloredBlocks(view.state)).toEqual([0, 1]);
		expect(coloredUnits(view.state)).toBe(2_000);
		whole(calls[19]);
		await settle();
		expect(coloredBlocks(view.state)).toEqual([0, 1]);
		whole(calls[20]);
		await settle();
		expect(coloredUnits(view.state)).toBe(CODE_TOKEN_MAX_CHARS);
		view.dispatch(view.state.tr.delete(7, 18_007));
		await settle();
		expect(coloredBlocks(view.state)).toEqual([0, 1]);
		expect(calls.slice(21).map(({ code }) => code)).toEqual(
			upTo(20)
				.filter((index) => index !== 1)
				.map(body),
		);
		for (const call of calls.slice(21)) whole(call);
		await settle();
		expect(coloredBlocks(view.state)).toEqual(upTo(20));
		expect(coloredUnits(view.state)).toBe(CODE_TOKEN_MAX_CHARS);
	});

	test("growing blocks from the last to the first keeps the colored units and decorations within the budget", async () => {
		const { view, calls } = harness("```ts\na\n```\n".repeat(CODE_BLOCK_LIMIT));
		for (const call of calls) whole(call);
		await settle();
		const tokens = upTo(2_000).map(
			(index): CodeTokenRange => [index * 2, index * 2 + 1, "keyword"],
		);
		const grown = 4;
		for (let index = CODE_BLOCK_LIMIT - 1; index >= CODE_BLOCK_LIMIT - grown; index--) {
			const block = liveCodeBlocks(view.state.doc)[index];
			if (!block) throw new Error(`no block ${index}`);
			view.dispatch(view.state.tr.insertText(`${index}`.padEnd(18_999, "b"), block.pos + 7));
			calls.at(-1)?.resolve(tokens);
			await settle();
			expect(coloredUnits(view.state)).toBeLessThanOrEqual(CODE_TOKEN_MAX_CHARS);
		}
		expect(codeTokenDecorations(view.state).find()).toHaveLength(2_000 + CODE_BLOCK_LIMIT - grown);
		expect(calls).toHaveLength(CODE_BLOCK_LIMIT + grown);
	});

	test("blocks moving across the 32-block budget keep colors only inside it, from cached replies, without asking again", async () => {
		const same = harness("```ts\na\n```\n".repeat(CODE_BLOCK_LIMIT));
		for (const call of same.calls) whole(call);
		await settle();
		const first = same.view.state.doc.firstChild;
		if (!first) throw new Error("no block");
		same.view.dispatch(same.view.state.tr.insert(0, first));
		await settle();
		expect(coloredBlocks(same.view.state)).toEqual(upTo(CODE_BLOCK_LIMIT));
		same.view.dispatch(same.view.state.tr.delete(0, first.nodeSize));
		await settle();
		expect(coloredBlocks(same.view.state)).toEqual(upTo(CODE_BLOCK_LIMIT));
		expect(same.calls).toHaveLength(CODE_BLOCK_LIMIT);

		const source = upTo(CODE_BLOCK_LIMIT)
			.map((index) => `\`\`\`ts\nlet v${index}\n\`\`\``)
			.join("\n");
		const { view, calls } = harness(source);
		for (const call of calls) whole(call);
		await settle();
		const added = composerContent(schema, { text: "```ts\nlet top\n```", chips: [] }).firstChild;
		if (!added) throw new Error("no block");
		view.dispatch(view.state.tr.insert(0, added));
		await settle();
		expect(calls.slice(CODE_BLOCK_LIMIT).map(({ code }) => code)).toEqual(["let top"]);
		expect(coloredBlocks(view.state)).toEqual(upTo(CODE_BLOCK_LIMIT).slice(1));
		whole(calls.at(-1));
		await settle();
		expect(coloredBlocks(view.state)).toEqual(upTo(CODE_BLOCK_LIMIT));
		view.dispatch(view.state.tr.delete(0, added.nodeSize));
		await settle();
		expect(calls.slice(CODE_BLOCK_LIMIT + 1).map(({ code }) => code)).toEqual([
			`let v${CODE_BLOCK_LIMIT - 1}`,
		]);
		whole(calls.at(-1));
		await settle();
		expect(coloredBlocks(view.state)).toEqual(upTo(CODE_BLOCK_LIMIT));
	});

	test("an opaque or oversized tag asks for nothing", () => {
		const file = "@README.md";
		const text = `\`\`\`${file}\nx\n\`\`\`\n\`\`\`${"a".repeat(65)}\ny\n\`\`\``;
		const { calls } = harness({ text, chips: [{ kind: "file", from: 3, to: 3 + file.length }] });
		expect(calls).toEqual([]);
	});

	test("teardown releases every block's key and ignores late replies", async () => {
		const { view, calls, released, destroy, dispatched } = harness(
			"```ts\na\n```\n\n~~~py\nb\n~~~",
		);
		expect(calls.map(({ code, lang }) => [code, lang])).toEqual([
			["a", "ts"],
			["b", "py"],
		]);
		expect(new Set(calls.map(({ key }) => key)).size).toBe(2);
		destroy();
		expect(released.sort()).toEqual(calls.map(({ key }) => key).sort());
		const before = dispatched();
		for (const call of calls) call.resolve([[0, 1, "variable"]]);
		await settle();
		expect(dispatched()).toBe(before);
		expect(colored(view.state)).toEqual([]);
	});

	test("a reset replaces the plugin view: the old one releases its keys and drops late replies, the new one asks again", async () => {
		const file = "@README.md";
		const text = `\`\`\`ts\nimport ${file}\n\`\`\`\n\`\`\`py\nb\n\`\`\``;
		const from = text.indexOf(file);
		const { view, calls, released, remount } = harness({
			text,
			chips: [{ kind: "file", from, to: from + file.length }],
		});
		expect(calls.map(({ code }) => code)).toEqual(["import \uFFFC", "b"]);
		calls[0]?.resolve([[0, 6, "keyword"]]);
		await settle();
		remount(resetComposerState(view.state, view.state.doc, true));
		expect(released.sort()).toEqual(
			calls
				.slice(0, 2)
				.map(({ key }) => key)
				.sort(),
		);
		expect(calls).toHaveLength(4);
		calls[1]?.resolve([[0, 1, "variable"]]);
		await settle();
		expect(colored(view.state)).toEqual([]);
		calls[2]?.resolve([[0, 6, "keyword"]]);
		await settle();
		expect(colored(view.state)).toEqual([["import", "keyword"]]);
	});

	test("a publication takes a native selection moved in the focused editor since its last render, with its direction, and nothing else", () => {
		const text = "```ts\nconst a = 1;\n```\nnote";
		const state = EditorState.create({ doc: composerContent(schema, { text, chips: [] }) });
		const end = toDocPos(state.doc, text.length);
		const nodes = { anchorNode: {}, focusNode: {} };
		let reads = 0;
		const native = (anchor: number, head = anchor, focused = true, inside = true) => {
			const getSelection = () => {
				reads++;
				return { ...nodes, anchorOffset: anchor, focusOffset: head };
			};
			const view = {
				dom: { ownerDocument: { getSelection }, contains: () => inside },
				hasFocus: () => focused,
				posAtDOM: (_node: unknown, offset: number) => offset,
			};
			return view as unknown as Parameters<typeof nativeRange>[0];
		};
		const rendered = nativeRange(native(end));
		const caret = () => state.tr.setSelection(TextSelection.create(state.doc, end));
		const publish = (view: Parameters<typeof nativeRange>[0], tr = caret(), synced = rendered) => {
			const { selection } = withNativeSelection(view, tr, synced);
			return [selection.anchor, selection.head, selection instanceof GapCursor];
		};
		expect(publish(native(end - 1))).toEqual([end - 1, end - 1, false]);
		expect(publish(native(end, end - 2))).toEqual([end, end - 2, false]);
		const before = reads;
		expect(publish(native(end - 1, end - 1, false))).toEqual([end, end, false]);
		expect(reads).toBe(before);
		expect(nativeRange(native(end, end, false))).toBeUndefined();
		expect(withNativeSelection(native(end - 1), caret(), undefined).selection.head).toBe(end);
		const stale = nativeRange(native(end - 3));
		expect(publish(native(end - 3), caret(), stale)).toEqual([end, end, false]);
		expect(publish(native(end - 1, end - 1, true, false))).toEqual([end, end, false]);
		expect(publish(native(state.doc.content.size))).toEqual([end, end, false]);
		expect(publish(native(-1))).toEqual([end, end, false]);
		const after = state.doc.content.size;
		const gap = state.tr.setSelection(new GapCursor(state.doc.resolve(after)));
		expect(publish(native(end - 1), gap)).toEqual([after, after, true]);
	});
});
