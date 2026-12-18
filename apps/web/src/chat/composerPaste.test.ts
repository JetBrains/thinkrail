import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { closeHistory, redo, undo } from "@tiptap/pm/history";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import {
	composerExtensions,
	composerPlugins,
	insertComposerText,
	pasteComposerText,
} from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { parseGfm } from "./composerGfm";
import { COMPOSER_SYNC, composerMetaPlugin, withComposerMeta } from "./composerHistory";
import {
	convertPaste,
	dismissPaste,
	PASTE_PROBE_LIMIT,
	type PasteConvert,
	type PasteWorker,
	pasteOfferOf,
	pasteProbe,
	pasteWorker,
} from "./composerPaste";
import type { PasteMarkdown, PasteRequest } from "./composerPasteMarkdown";
import { composerContent, readComposerDoc, toDocPos, toTextOffset } from "./composerSource";
import { resetComposerState, setLiveMarkdown } from "./composerStructure";

const schema = getSchema(composerExtensions());

interface Probe {
	request: PasteRequest;
	signal: AbortSignal;
	resolve(markdown: PasteMarkdown | null): void;
}

async function settle() {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

function harness(source: string | ComposerDraft = "", caret?: number, live = true) {
	const draft = typeof source === "string" ? { text: source, chips: [] } : source;
	const probes: Probe[] = [];
	const convert: PasteConvert = (request, signal) =>
		new Promise((resolve) => {
			probes.push({ request, signal, resolve });
		});
	const doc = composerContent(schema, draft);
	const view = {
		state: EditorState.create({
			doc,
			plugins: composerPlugins(undefined, undefined, convert),
			selection: TextSelection.create(doc, toDocPos(doc, caret ?? draft.text.length)),
		}),
		dispatch(tr: Transaction) {
			view.state = view.state.apply(tr);
			probe.update();
		},
	};
	if (!live) view.state = view.state.apply(setLiveMarkdown(view.state.tr, false));
	const probe = pasteProbe(view, convert);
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
	const act = (tr: Transaction | null) => {
		if (!tr) throw new Error("no transaction");
		view.dispatch(tr);
	};
	return {
		view,
		probes,
		probe,
		select,
		act,
		draft: () => readComposerDoc(view.state.doc),
		caret: () => toTextOffset(view.state.doc, view.state.selection.head),
		offer: () => pasteOfferOf(view.state),
		paste: (text: string, html: string | null = null) => pasteComposerText(view, text, html),
		type: (text: string) => view.dispatch(view.state.tr.insertText(text)),
		write: (text: string) => view.dispatch(closeHistory(insertComposerText(view.state, text))),
		gap: () => view.state.selection instanceof GapCursor,
		inTable: () => view.state.selection.$head.depth >= 3,
		undo: () => undo(view.state, view.dispatch),
		redo: () => redo(view.state, view.dispatch),
	};
}

const lines = (count: number, prefix = "line") =>
	Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join("\n");

const TABLE = "| Name | Cost |\n| - | - |\n| Green | 15 |\n| Pink | 20 |";
const TSV = "Name\tCost\nGreen\t15\nPink\t20";
const table = (markdown = TABLE): PasteMarkdown => ({
	markdown,
	open: true,
	close: true,
	table: true,
});

async function converted(h: ReturnType<typeof harness>, markdown: PasteMarkdown) {
	h.probes.at(-1)?.resolve(markdown);
	await settle();
	h.act(convertPaste(h.view.state, "markdown"));
}

const blocks = (text: string) => parseGfm(text).children.map((node) => node.type);

describe("ordinary paste", () => {
	test("stays literal: short text inline, over ten lines or 1000 units one folded chip", () => {
		const short = harness("Log: ");
		short.paste("a\nb");
		expect(short.draft()).toEqual({ text: "Log: a\nb", chips: [] });

		const tall = harness("Log: ");
		tall.paste(lines(11));
		expect(tall.draft().chips).toEqual([{ kind: "paste", from: 5, to: 5 + lines(11).length }]);

		const wide = harness();
		wide.paste("x".repeat(1001));
		expect(wide.draft().chips).toEqual([{ kind: "paste", from: 0, to: 1001 }]);
		const edge = harness();
		edge.paste("x".repeat(1000));
		expect(edge.draft().chips).toEqual([]);
	});

	test("a single plain line offers nothing and asks for no conversion", () => {
		const h = harness("Say ");
		h.paste("hello");
		expect(h.offer()).toBeNull();
		expect(h.probes).toHaveLength(0);
	});
});

describe("as code", () => {
	test("a multi-line paste offers code; the conversion fences only the paste as one undo step", () => {
		const h = harness("Fix this:\n");
		h.paste("if (a) {\n  b();\n}\n");
		expect(h.offer()).toMatchObject({ code: "wrap", markdown: null, pending: false });
		h.act(convertPaste(h.view.state, "code"));
		expect(h.draft()).toEqual({ text: "Fix this:\n```\nif (a) {\n  b();\n}\n```\n", chips: [] });
		expect(h.caret()).toBe("Fix this:\n```\nif (a) {\n  b();\n}".length);
		expect(h.offer()).toBeNull();
		h.undo();
		expect(h.draft()).toEqual({ text: "Fix this:\nif (a) {\n  b();\n}\n", chips: [] });
		expect(h.offer()).toBeNull();
	});

	test("a folded paste shows its full text in the block, never a chip, and undo folds it again", () => {
		const log = lines(12, "trace");
		const h = harness("See ");
		h.paste(log);
		const folded = h.draft();
		expect(folded.chips).toHaveLength(1);
		expect(h.offer()?.code).toBe("wrap");
		h.act(convertPaste(h.view.state, "code"));
		expect(h.draft()).toEqual({ text: `See \n\`\`\`\n${log}\n\`\`\``, chips: [] });
		h.undo();
		expect(h.draft()).toEqual(folded);
	});

	test("a fence inside the pasted text gets a longer fence, so the sent text stays one block", () => {
		const h = harness();
		h.paste("```ts\nconst a = 1;\n```");
		h.act(convertPaste(h.view.state, "code"));
		expect(h.draft().text).toBe("````\n```ts\nconst a = 1;\n```\n````");
	});

	test("code is offered only where wrapping holds: not for blank lines, on a fence line, or for a fence the paste leaves open", () => {
		const blank = harness("A ");
		blank.paste("\n \n");
		expect(blank.offer()).toBeNull();

		const fence = "```ts\nconst a = 1;\n```";
		const opening = harness(fence, 3);
		opening.paste("x\ny");
		expect(opening.offer()).toBeNull();
		const closing = harness(fence, fence.length);
		closing.paste("x\ny");
		expect(closing.offer()).toBeNull();

		const open = harness("Before\n\nAfter", "Before\n".length);
		open.paste("```\nleft open\n");
		expect(open.offer()).toBeNull();
		const atEnd = harness("Before\n");
		atEnd.paste("```\nleft open\n");
		expect(atEnd.offer()).toBeNull();
		const closed = harness("Before\n");
		closed.paste("```\nclosed\n```\n");
		expect(closed.offer()?.code).toBe("wrap");
		closed.act(convertPaste(closed.view.state, "code"));
		expect(closed.draft().text).toBe("Before\n````\n```\nclosed\n```\n````\n");

		const paired = "```js\nx\n```";
		for (const [source, caret, pasted, offered] of [
			["See:  end", 5, paired, false],
			["See:\n\n end", 6, paired, false],
			["See:  \nend", 5, `a\n${paired}`, false],
			["See:  \nend", 5, `a\n${paired}\n`, true],
			["See: \nend", 5, `a\n${paired}`, true],
			["    ", 4, "```\nleft open", true],
		] as const) {
			const h = harness(source, caret);
			h.paste(pasted);
			expect(h.offer()?.code ?? null).toBe(offered ? "wrap" : null);
			expect(convertPaste(h.view.state, "code") !== null).toBe(offered);
		}
	});

	test("a folded paste is judged by its literal text, as the conversion reveals it: fences inside it count", () => {
		const log = lines(30);
		for (const [source, caret, pasted, offered] of [
			["Before\n", 7, `\`\`\`\n${log}\n`, false],
			["See:  end", 5, `\`\`\`js\n${log}\n\`\`\``, false],
			["See:\n\nend", 5, `\`\`\`js\n${log}\n\`\`\``, true],
			["", 0, `${log}\n\`\`\``, true],
			["See ", 4, log, true],
		] as const) {
			const h = harness(source, caret);
			h.paste(pasted);
			expect(h.draft().chips).toHaveLength(1);
			expect(h.offer()?.code ?? null).toBe(offered ? "wrap" : null);
			const converted = convertPaste(h.view.state, "code");
			expect(converted !== null).toBe(offered);
			if (!converted) continue;
			h.act(converted);
			expect(h.draft().chips).toEqual([]);
			expect(h.draft().text).toContain(pasted);
		}
	});

	test("inside an open code block a folded paste is revealed in place, never fenced again", () => {
		const fence = "```\nbefore\n\n```";
		const log = lines(11);
		const h = harness(fence, "```\nbefore\n".length);
		h.paste(log);
		expect(h.offer()).toMatchObject({ code: "reveal", markdown: null, pending: false });
		h.act(convertPaste(h.view.state, "code"));
		expect(h.draft()).toEqual({ text: `\`\`\`\nbefore\n${log}\n\`\`\``, chips: [] });
		expect(h.draft().text.match(/```/g)).toHaveLength(2);

		const short = harness(fence, "```\nbefore\n".length);
		short.paste("a\nb");
		expect(short.offer()).toBeNull();
	});

	test("a paste into a table cell offers nothing", () => {
		const cells = "| k | v |\n|---|---|\n| x | y |";
		const h = harness(cells, cells.indexOf("x") + 1);
		h.paste(lines(11));
		expect(h.offer()).toBeNull();
	});
});

describe("as Markdown", () => {
	test("captured HTML is converted off the paste and offered once the result is still current", async () => {
		const h = harness("Notes: ");
		h.paste("Title\nBold text", "<h1>Title</h1><p><b>Bold</b> text</p>");
		expect(h.offer()).toMatchObject({ code: "wrap", markdown: null, pending: true });
		expect(h.probes).toHaveLength(1);
		expect(h.probes[0]?.request).toEqual({
			text: "Title\nBold text",
			whole: true,
			html: "<h1>Title</h1><p><b>Bold</b> text</p>",
			folded: false,
		});
		h.probes[0]?.resolve({
			markdown: "# Title\n\n**Bold** text",
			open: true,
			close: false,
			table: false,
		});
		await settle();
		expect(h.offer()).toMatchObject({ pending: false, html: null, text: null });
		h.act(convertPaste(h.view.state, "markdown"));
		expect(h.draft()).toEqual({ text: "Notes: \n\n# Title\n\n**Bold** text", chips: [] });
		expect(blocks(h.draft().text)).toEqual(["paragraph", "heading", "paragraph"]);
		expect(h.caret()).toBe(h.draft().text.length);
		h.undo();
		expect(h.draft()).toEqual({ text: "Notes: Title\nBold text", chips: [] });
	});

	test("a table pasted mid-line becomes its own block, keeping the text on both sides exactly, in one undo", async () => {
		const h = harness("Please compare:  in appendix.", 16);
		h.paste(TSV);
		await converted(h, table());
		const text = `Please compare: \n\n${TABLE}\n\n in appendix.`;
		expect(h.draft()).toEqual({ text, chips: [] });
		expect(blocks(text)).toEqual(["paragraph", "table", "paragraph"]);
		const rows = parseGfm(text).children.find((node) => node.type === "table");
		expect(rows && "children" in rows ? rows.children : []).toHaveLength(3);
		expect(h.view.state.doc.child(1).type.name).toBe("composerTable");
		expect(h.caret()).toBe(`Please compare: \n\n${TABLE}\n\n`.length);
		expect(h.inTable()).toBe(false);
		h.write("Next");
		const typed = `Please compare: \n\n${TABLE}\n\nNext in appendix.`;
		expect(h.draft().text).toBe(typed);
		expect(blocks(typed)).toEqual(["paragraph", "table", "paragraph"]);
		h.undo();
		expect(h.draft().text).toBe(text);
		h.undo();
		expect(h.draft()).toEqual({ text: `Please compare: ${TSV} in appendix.`, chips: [] });
	});

	test("a result ending in a fenced block leaves the caret at its body's end, so typing never edits the closing fence", async () => {
		const code = { markdown: "Run:\n\n```\nbun i\n```", open: false, close: true, table: false };
		const end = harness("Setup ");
		end.paste("Run:\nbun i", "<p>Run:</p><pre>bun i</pre>");
		await converted(end, code);
		expect(end.draft().text).toBe("Setup Run:\n\n```\nbun i\n```");
		expect(end.caret()).toBe("Setup Run:\n\n```\nbun i".length);
		end.write(" --frozen");
		expect(end.draft().text).toBe("Setup Run:\n\n```\nbun i --frozen\n```");
		expect(end.view.state.doc.lastChild?.type.name).toBe("composerCode");

		const middle = harness("Setup  then test", 6);
		middle.paste("Run:\nbun i", "<p>Run:</p><pre>bun i</pre>");
		await converted(middle, code);
		expect(middle.draft().text).toBe("Setup Run:\n\n```\nbun i\n```\n\n then test");
		expect(middle.caret()).toBe("Setup Run:\n\n```\nbun i".length);

		const empty = harness("Setup ");
		empty.paste("x", "<pre></pre>");
		await converted(empty, { markdown: "```\n```", open: true, close: true, table: false });
		expect(empty.caret()).toBe(empty.draft().text.length);
	});

	test("one line break on either side is completed to a blank line, so the next line is not read into the block", async () => {
		const h = harness("Data:\n\nNext item", "Data:\n".length);
		h.paste("a\nb", "<ul><li>a</li><li>b</li></ul>");
		await converted(h, { markdown: "- a\n- b", open: true, close: true, table: false });
		expect(h.draft().text).toBe("Data:\n\n- a\n- b\n\nNext item");
		expect(blocks(h.draft().text)).toEqual(["paragraph", "list", "paragraph"]);
		expect(h.caret()).toBe("Data:\n\n- a\n- b".length);

		const tight = harness("Data:\nNext item", "Data:\n".length);
		tight.paste(`${TSV}\n`);
		await converted(tight, table());
		expect(tight.draft().text).toBe(`Data:\n\n${TABLE}\n\nNext item`);
		expect(blocks(tight.draft().text)).toEqual(["paragraph", "table", "paragraph"]);
	});

	test("lists, quotes, code and rules are set apart the same way; inline results and standalone data get nothing added", async () => {
		const list = harness("Steps:  done", 7);
		list.paste("a\nb", "<ul><li>a</li><li>b</li></ul>");
		await converted(list, { markdown: "- a\n- b", open: true, close: true, table: false });
		expect(list.draft().text).toBe("Steps: \n\n- a\n- b\n\n done");
		expect(blocks(list.draft().text)).toEqual(["paragraph", "list", "paragraph"]);

		const inline = harness("Say  now", 4);
		inline.paste("hello", "<strong>hello</strong>");
		await converted(inline, { markdown: "**hello**", open: false, close: false, table: false });
		expect(inline.draft().text).toBe("Say **hello** now");

		const alone = harness();
		alone.paste(TSV);
		await converted(alone, table());
		expect(alone.draft().text).toBe(TABLE);

		const spaced = harness("A\n\n\n\nB", 3);
		spaced.paste("Title", "<h1>Title</h1>");
		await converted(spaced, { markdown: "# Title", open: true, close: true, table: false });
		expect(spaced.draft().text).toBe("A\n\n# Title\n\nB");
	});

	test("chips beside the paste stay whole and in place", async () => {
		const file = "@src/a.ts";
		const h = harness(
			{ text: `See ${file} later`, chips: [{ kind: "file", from: 4, to: 13 }] },
			13,
		);
		h.paste(TSV);
		await converted(h, table());
		const text = `See ${file}\n\n${TABLE}\n\n later`;
		expect(h.draft()).toEqual({ text, chips: [{ kind: "file", from: 4, to: 13 }] });
		h.write("Next");
		expect(h.draft()).toEqual({
			text: `See ${file}\n\n${TABLE}\n\nNext later`,
			chips: [{ kind: "file", from: 4, to: 13 }],
		});

		const before = harness({ text: `See ${file}`, chips: [{ kind: "file", from: 4, to: 13 }] }, 4);
		before.paste(TSV);
		await converted(before, table());
		const at = `See \n\n${TABLE}\n\n`.length;
		expect(before.draft()).toEqual({
			text: `See \n\n${TABLE}\n\n${file}`,
			chips: [{ kind: "file", from: at, to: at + file.length }],
		});
		expect(before.caret()).toBe(at);
		before.write("Next");
		expect(before.draft()).toEqual({
			text: `See \n\n${TABLE}\n\nNext${file}`,
			chips: [{ kind: "file", from: at + 4, to: at + 4 + file.length }],
		});
	});

	test("tabular text and a folded paste are probed; nothing suitable leaves only the code offer", async () => {
		const tsv = harness();
		tsv.paste("a\tb\n1\t2");
		expect(tsv.probes[0]?.request).toEqual({
			text: "a\tb\n1\t2",
			whole: true,
			html: null,
			folded: false,
		});

		const log = harness();
		log.paste(lines(11));
		expect(log.probes[0]?.request.folded).toBe(true);
		log.probes[0]?.resolve(null);
		await settle();
		expect(log.offer()).toMatchObject({ code: "wrap", markdown: null, pending: false });

		const word = harness();
		word.paste("word", "<span>word</span>");
		expect(word.offer()).toMatchObject({ code: null, pending: true });
		word.probes[0]?.resolve(null);
		await settle();
		expect(word.offer()).toBeNull();
	});

	test("only HTML within the limit is captured, and a folded paste past it sends its head alone", () => {
		const h = harness();
		h.paste("a\tb\n1\t2", `<b>x</b>${" ".repeat(PASTE_PROBE_LIMIT)}`);
		expect(h.probes[0]?.request.html).toBeNull();

		const long = harness();
		const text = `# Plan\n${"x".repeat(PASTE_PROBE_LIMIT)}`;
		long.paste(text);
		expect(long.probes[0]?.request.whole).toBe(false);
		expect(long.probes[0]?.request.text).toHaveLength(PASTE_PROBE_LIMIT);
		expect(text.startsWith(long.probes[0]?.request.text ?? "-")).toBe(true);
	});

	test("a folded Markdown paste converted as Markdown is shown in full, one undo from the chip", async () => {
		const doc = `# Plan\n\n${lines(11, "- step")}`;
		const h = harness("See: ");
		h.paste(doc);
		const folded = h.draft();
		expect(folded.chips).toHaveLength(1);
		await converted(h, "literal");
		expect(h.draft()).toEqual({ text: `See: ${doc}`, chips: [] });
		h.undo();
		expect(h.draft()).toEqual(folded);
	});

	test("inside fenced or inline code no Markdown is offered; a folded paste there is only revealed", () => {
		const fenced = harness("```\n", 4);
		fenced.paste("<b>x</b>", "<b>x</b>");
		expect(fenced.offer()).toBeNull();
		expect(fenced.probes).toHaveLength(0);

		const inline = harness("Example: `a b` text.", 11);
		inline.paste("hello", "<strong>hello</strong>");
		expect(inline.offer()).toBeNull();
		expect(inline.probes).toHaveLength(0);

		const folded = harness("Example: `a b` text.", 11);
		folded.paste(lines(11), `<p><b>${lines(11)}</b></p>`);
		expect(folded.offer()).toMatchObject({ code: "reveal", pending: false, markdown: null });
		expect(folded.probes).toHaveLength(0);

		const after = harness("Example: `a b` text.", 14);
		after.paste("hello", "<strong>hello</strong>");
		expect(after.offer()?.pending).toBe(true);
	});
});

describe("a converted table lands outside itself", () => {
	test("ending the draft, alone or after text, the caret takes the gap below the table; typing starts a paragraph, and undo and redo keep both", async () => {
		const alone = harness();
		alone.paste(TSV);
		await converted(alone, table());
		expect(alone.draft().text).toBe(TABLE);
		expect(alone.gap()).toBe(true);
		alone.write("Next");
		expect(alone.draft().text).toBe(`${TABLE}\n\nNext`);
		alone.undo();
		expect(alone.draft().text).toBe(TABLE);
		expect(alone.gap()).toBe(true);
		alone.undo();
		expect(alone.draft()).toEqual({ text: TSV, chips: [] });
		expect(alone.caret()).toBe(TSV.length);
		alone.redo();
		expect(alone.draft().text).toBe(TABLE);
		expect(alone.gap()).toBe(true);

		const after = harness("Compare:   ", "Compare: ".length);
		after.paste(TSV);
		await converted(after, table());
		expect(after.draft().text).toBe(`Compare: \n\n${TABLE}  `);
		expect(after.gap()).toBe(true);
		after.write("Next");
		expect(after.draft().text).toBe(`Compare: \n\n${TABLE}  \n\nNext`);
		expect(blocks(after.draft().text)).toEqual(["paragraph", "table", "paragraph"]);

		const folded = harness("Rows:\n");
		const rows = ["k\tv", ...Array.from({ length: 11 }, (_, i) => `${i}\tx`)].join("\n");
		folded.paste(rows);
		expect(folded.draft().chips).toHaveLength(1);
		await converted(folded, table("| k | v |\n| - | - |\n| 0 | x |"));
		expect(folded.draft()).toEqual({ text: "Rows:\n\n| k | v |\n| - | - |\n| 0 | x |", chips: [] });
		expect(folded.gap()).toBe(true);
	});

	test("before more text the replacement ends with a blank line and the caret stays on the paste's own line, never in the text after it", async () => {
		const cases = [
			[
				"Data:\nNext item",
				5,
				`Data:\n\n${TABLE}\n\n\nNext item`,
				`Data:\n\n${TABLE}\n\nNext\nNext item`,
			],
			["A\n\n\n\nB", 3, `A\n\n${TABLE}\n\n\n\nB`, `A\n\n${TABLE}\n\nNext\n\nB`],
			["Data:\n", 5, `Data:\n\n${TABLE}\n\n\n`, `Data:\n\n${TABLE}\n\nNext\n`],
			["Data: \n", 5, `Data:\n\n${TABLE}\n\n \n`, `Data:\n\n${TABLE}\n\nNext \n`],
		] as const;
		for (const [source, at, converted_, typed] of cases) {
			const h = harness(source, at);
			h.paste(TSV);
			await converted(h, table());
			expect(h.draft().text).toBe(converted_);
			expect(h.caret()).toBe(typed.indexOf("Next"));
			expect(h.inTable()).toBe(false);
			expect(h.gap()).toBe(false);
			h.write("Next");
			expect(h.draft().text).toBe(typed);
			const parsed = parseGfm(typed).children;
			expect(parsed.map((node) => node.type)).toContain("paragraph");
			const grid = parsed.find((node) => node.type === "table");
			expect(grid && "children" in grid ? grid.children : []).toHaveLength(3);
		}
	});

	test("with Live Markdown off the caret rests at the exact literal offset: the draft's end, or after the separators", async () => {
		const end = harness("Compare: ", undefined, false);
		end.paste(TSV);
		await converted(end, table());
		expect(end.draft().text).toBe(`Compare: \n\n${TABLE}`);
		expect(end.gap()).toBe(false);
		expect(end.view.state.selection).toBeInstanceOf(TextSelection);
		expect(end.caret()).toBe(end.draft().text.length);

		const mid = harness("Please compare:  in appendix.", 16, false);
		mid.paste(TSV);
		await converted(mid, table());
		expect(mid.caret()).toBe(`Please compare: \n\n${TABLE}\n\n`.length);
	});

	test("spaces or tabs indenting the paste four columns move the block to its own line; fewer stay in front of it", async () => {
		const cases = [
			["    ", `    \n${TABLE}`],
			["\t", `\t\n${TABLE}`],
			["  \t", `  \t\n${TABLE}`],
			["Intro\n\n    ", `Intro\n\n    \n${TABLE}`],
			["Intro\n    ", `Intro\n    \n${TABLE}`],
			["   ", `   ${TABLE}`],
			["Intro\n\n  ", `Intro\n\n  ${TABLE}`],
		] as const;
		for (const [source, text] of cases) {
			const h = harness(source);
			h.paste(TSV);
			await converted(h, table());
			expect(h.draft().text).toBe(text);
			expect(h.view.state.doc.lastChild?.type.name).toBe("composerTable");
			expect(blocks(text).at(-1)).toBe("table");
			expect(h.gap()).toBe(true);
		}

		const heading = harness("    ");
		heading.paste("Title", "<h1>Title</h1>");
		await converted(heading, { markdown: "# Title", open: true, close: true, table: false });
		expect(heading.draft().text).toBe("    \n# Title");
		expect(blocks(heading.draft().text)).toEqual(["heading"]);

		const wide = harness("Say:\u00a0", "Say:\u00a0".length);
		wide.paste(TSV);
		await converted(wide, table());
		expect(wide.draft().text).toBe(`Say:\u00a0\n\n${TABLE}`);
	});

	test("a folded Markdown paste revealed at the draft's end rests like a paste, at the gap below its final table", async () => {
		const doc = [
			"| k | v |",
			"|---|---|",
			...Array.from({ length: 10 }, (_, i) => `| ${i} | x |`),
		].join("\n");
		const h = harness("See:\n");
		h.paste(doc);
		expect(h.draft().chips).toHaveLength(1);
		await converted(h, "literal");
		expect(h.draft()).toEqual({ text: `See:\n${doc}`, chips: [] });
		expect(h.gap()).toBe(true);
	});
});

describe("lifetime", () => {
	test("the offer survives selection, presentation and structure, and ends with the next edit", () => {
		const h = harness("Intro\n");
		h.paste("| a | b |\n|---|---|\n| 1 | 2 |");
		expect(h.view.state.doc.lastChild?.type.name).toBe("composerTable");
		expect(h.offer()?.code).toBe("wrap");
		h.select(0, 3);
		h.view.dispatch(setLiveMarkdown(h.view.state.tr, false));
		h.view.dispatch(setLiveMarkdown(h.view.state.tr, true));
		expect(h.offer()?.code).toBe("wrap");
		h.select(h.draft().text.length);
		h.type("!");
		expect(h.offer()).toBeNull();
		expect(convertPaste(h.view.state, "code")).toBeNull();
	});

	test("the metadata step a slot session appends after a navigation keeps the offer; a real edit, even to the same text, ends it", () => {
		const doc = composerContent(schema, { text: "Rename ", chips: [] });
		const view = {
			state: EditorState.create({
				doc,
				plugins: [
					...composerPlugins(undefined, undefined, () => new Promise(() => {})),
					composerMetaPlugin<string | null>((meta) => meta),
				],
				selection: TextSelection.atEnd(doc),
			}),
			dispatch(tr: Transaction) {
				view.state = view.state.apply(tr);
			},
		};
		const navigate = (meta: string | null) =>
			view.dispatch(
				withComposerMeta(view.state, view.state.tr, meta)
					.setMeta("addToHistory", false)
					.setMeta(COMPOSER_SYNC, true),
			);
		navigate("slots");
		navigate(null);
		pasteComposerText(view, "x\ny");
		expect(readComposerDoc(view.state.doc).text).toBe("Rename x\ny");
		expect(pasteOfferOf(view.state)?.code).toBe("wrap");
		const end = view.state.doc.content.size - 1;
		view.dispatch(view.state.tr.insertText("y", end - 1, end));
		expect(readComposerDoc(view.state.doc).text).toBe("Rename x\ny");
		expect(pasteOfferOf(view.state)).toBeNull();
	});

	test("undo, a reset and dismissal end the offer; dismissal adds no history", () => {
		const undone = harness("A ");
		undone.paste("x\ny");
		undone.undo();
		expect(undone.offer()).toBeNull();
		expect(undone.draft().text).toBe("A ");

		const reset = harness("A ");
		reset.paste("x\ny");
		reset.view.state = resetComposerState(
			reset.view.state,
			composerContent(schema, reset.draft()),
			true,
		);
		expect(reset.offer()).toBeNull();

		const dismissed = harness("A ");
		dismissed.paste("x\ny");
		dismissed.act(dismissPaste(dismissed.view.state));
		expect(dismissed.offer()).toBeNull();
		dismissed.undo();
		expect(dismissed.draft().text).toBe("A ");
	});

	test("whatever ends a pending offer cancels its conversion at once", () => {
		const signal = (end: (h: ReturnType<typeof harness>) => void) => {
			const h = harness("Notes: ");
			h.paste("Title", "<h1>Title</h1>");
			const probe = h.probes[0];
			if (!probe) throw new Error("not probed");
			expect(probe.signal.aborted).toBe(false);
			end(h);
			return probe.signal.aborted;
		};
		expect(signal((h) => h.type("x"))).toBe(true);
		expect(signal((h) => h.undo())).toBe(true);
		expect(signal((h) => h.act(dismissPaste(h.view.state)))).toBe(true);
		expect(signal((h) => h.probe.destroy())).toBe(true);
		expect(
			signal((h) => {
				h.view.state = resetComposerState(h.view.state, composerContent(schema, h.draft()), true);
				h.probe.update();
			}),
		).toBe(true);
		expect(signal((h) => h.select(0))).toBe(false);
	});

	test("a late result never applies after an edit, even one that restores the same text", async () => {
		const h = harness("Notes: ");
		h.paste("Title", "<h1>Title</h1>");
		h.type("x");
		const end = h.draft().text.length;
		h.view.dispatch(
			h.view.state.tr.delete(toDocPos(h.view.state.doc, end - 1), toDocPos(h.view.state.doc, end)),
		);
		expect(h.draft().text).toBe("Notes: Title");
		h.probes[0]?.resolve({ markdown: "# Title", open: true, close: true, table: false });
		await settle();
		expect(h.offer()).toBeNull();
		expect(h.draft().text).toBe("Notes: Title");
	});

	test("a result after the editor is gone or replaced does nothing", async () => {
		const h = harness();
		h.paste("Title", "<h1>Title</h1>");
		const state = h.view.state;
		h.probe.destroy();
		h.probes[0]?.resolve({ markdown: "# Title", open: true, close: true, table: false });
		await settle();
		expect(h.view.state).toBe(state);
		expect(h.offer()?.markdown).toBeNull();
	});
});

describe("worker", () => {
	function fakeWorker() {
		const listeners = new Map<string, (event: MessageEvent) => void>();
		const worker = {
			posted: [] as unknown[],
			terminated: false,
			postMessage(message: unknown) {
				worker.posted.push(message);
			},
			terminate() {
				worker.terminated = true;
			},
			addEventListener(type: string, listener: (event: MessageEvent) => void) {
				listeners.set(type, listener);
			},
			emit(type: string, data?: unknown) {
				listeners.get(type)?.(new MessageEvent(type, { data }));
			},
		};
		return worker;
	}
	const request: PasteRequest = { text: "a\tb\n1\t2", whole: true, html: null, folded: false };

	test("each probe gets its own worker, which ends with its answer", async () => {
		const worker = fakeWorker();
		const convert = pasteWorker(() => worker satisfies PasteWorker);
		const result = convert(request, new AbortController().signal);
		expect(worker.posted).toEqual([request]);
		worker.emit("message", table());
		expect(await result).toEqual(table());
		expect(worker.terminated).toBe(true);
	});

	test("a cancelled probe terminates its worker and ignores a late answer; one cancelled first never starts", async () => {
		const worker = fakeWorker();
		const abort = new AbortController();
		const result = pasteWorker(() => worker)(request, abort.signal);
		abort.abort();
		expect(worker.terminated).toBe(true);
		worker.emit("message", table());
		expect(await result).toBeNull();

		let spawned = 0;
		const cancelled = new AbortController();
		cancelled.abort();
		const never = pasteWorker(() => {
			spawned++;
			return fakeWorker();
		})(request, cancelled.signal);
		expect(await never).toBeNull();
		expect(spawned).toBe(0);
	});

	test("no worker or a failing one leaves the paste literal", async () => {
		expect(await pasteWorker(() => null)(request, new AbortController().signal)).toBeNull();
		const worker = fakeWorker();
		const failed = pasteWorker(() => worker)(request, new AbortController().signal);
		worker.emit("error");
		expect(await failed).toBeNull();
		expect(worker.terminated).toBe(true);
	});
});
