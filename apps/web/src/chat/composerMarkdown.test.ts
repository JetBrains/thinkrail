import { describe, expect, it } from "bun:test";
import { getSchema } from "@tiptap/core";
import { undoDepth } from "@tiptap/pm/history";
import { EditorState, type Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { type Decoration, DecorationSet } from "@tiptap/pm/view";
import { composerExtensions, composerPlugins } from "./composerDocument";
import type { ComposerDraft } from "./composerDraft";
import { type GfmParser, gfmParser, parseGfm } from "./composerGfm";
import { toggleComposerTask } from "./composerList";
import {
	composerMarkdownPlugin,
	MARKDOWN_SYNC_UNITS,
	markdownAround,
	markdownCodeAt,
	markdownSpans,
	suppressMarkdown,
} from "./composerMarkdown";
import type { ComposerMathDeps } from "./composerMath";
import { composerContent, readComposerDoc, toDocPos, toTextOffset } from "./composerSource";
import { composerPresentationPlugin, revealRange, setLiveMarkdown } from "./composerStructure";

type Chip = { kind: "file" | "paste"; from: number; to: number };

function marks(text: string, chips: Chip[] = []) {
	return markdownSpans({ text, chips }).spans.map(({ kind, from, to }) => [
		kind,
		text.slice(from, to),
	]);
}

function countingParser() {
	const seen: string[] = [];
	const parser: GfmParser = {
		parse(source) {
			seen.push(source);
			return parseGfm(source);
		},
		peek: () => undefined,
		sweep() {},
	};
	return {
		parser,
		units: () => seen.reduce((sum, source) => sum + source.length, 0),
		sources: () => seen,
	};
}

function syntax(text: string, chips: Chip[] = []) {
	return markdownSpans({ text, chips }).spans.map(({ kind, from, to, marks: pieces }) => [
		kind,
		text.slice(from, to),
		pieces.map((piece) => `${piece.hide ? "" : "!"}${text.slice(piece.from, piece.to)}`),
	]);
}

describe("markdownSpans", () => {
	it("leaves a fence to its code block: a chip inside it neither closes it nor is parsed", () => {
		const text = "```ts\n```\n**literal**\n```\n**after**";
		expect(marks(text, [{ kind: "paste", from: 6, to: 9 }])).toEqual([["strong", "**after**"]]);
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
	});

	it("keeps code literal: no emphasis or links inside inline or fenced code", () => {
		expect(marks("`**no** [a](b)` _x_")).toEqual([
			["code", "`**no** [a](b)`"],
			["em", "_x_"],
		]);
		expect(marks("```ts\n# not heading **x** [a](b)\n```\n# after")).toEqual([
			["heading", "# after"],
		]);
		expect(marks("~~~\n**open** to the end")).toEqual([]);
	});

	it("leaves escaped markers alone and includes balanced parentheses in links", () => {
		expect(marks("\\*not italic* [label](https://example.org/f(x))")).toEqual([
			["link", "[label](https://example.org/f(x))"],
		]);
		expect(marks("\\# not heading \\[a](b) \\~~no~~ \\`no`")).toEqual([]);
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

	it("does not pair code across a file chip, but a heading keeps one", () => {
		expect(marks("`a @src/x.ts b`", [{ kind: "file", from: 3, to: 12 }])).toEqual([]);
		expect(marks("# see @src/x.ts", [{ kind: "file", from: 6, to: 15 }])).toEqual([
			["heading", "# see @src/x.ts"],
		]);
	});

	it("marks heading syntax: ATX markers hide, a setext underline only mutes", () => {
		expect(syntax("## Retry ##\nTitle\n===")).toEqual([
			["heading", "## Retry ##", ["## ", " ##"]],
			["heading", "Title\n===", ["!\n==="]],
		]);
		expect(markdownSpans({ text: "### a", chips: [] }).spans[0]?.level).toBe(3);
	});

	it("marks quotes per line, nested quotes inside them, and thematic breaks", () => {
		expect(syntax("> quote **b**\n> > nested\n\n***\nTitle\n---")).toEqual([
			["quote", "> quote **b**", ["> "]],
			["strong", "**b**", ["**", "**"]],
			["quote", "> > nested", ["> "]],
			["quote", "> nested", ["> "]],
			["rule", "***", []],
			["heading", "Title\n---", ["!\n---"]],
		]);
	});

	it("nests emphasis, strong and strikethrough with their own delimiters", () => {
		expect(syntax("***both*** **bold _em_** ~~s **b**~~ ~one~")).toEqual([
			["em", "***both***", ["*", "*"]],
			["strong", "**both**", ["**", "**"]],
			["strong", "**bold _em_**", ["**", "**"]],
			["em", "_em_", ["_", "_"]],
			["strike", "~~s **b**~~", ["~~", "~~"]],
			["strong", "**b**", ["**", "**"]],
			["strike", "~one~", ["~", "~"]],
		]);
	});

	it("marks link syntax, keeps label-less links and images visible, and resolves references across runs", () => {
		expect(
			syntax('[l](u "t") https://a.dev <https://b.dev> [](u) ![i](p) [x][r]\n\n[r]: https://r.dev'),
		).toEqual([
			["link", '[l](u "t")', ["[", '](u "t")']],
			["link", "https://a.dev", []],
			["link", "<https://b.dev>", ["<", ">"]],
			["link", "[](u)", ["![](u)"]],
			["link", "![i](p)", ["!![i](p)"]],
			["link", "[x][r]", ["[", "][r]"]],
		]);
	});

	it("keeps code spans literal and marks their whole backtick runs", () => {
		expect(syntax("`` a`b `` and `**literal**`")).toEqual([
			["code", "`` a`b ``", ["``", "``"]],
			["code", "`**literal**`", ["`", "`"]],
		]);
	});

	it("marks footnote references that have a definition, and the definition's label", () => {
		expect(syntax("Ref[^1] and [^nope]\n\n[^1]: Note *here*")).toEqual([
			["footnote", "[^1]", ["[^", "]"]],
			["note", "[^1]: ", ["![^1]: "]],
			["em", "*here*", ["*", "*"]],
		]);
	});

	it("finds formulas in \\(…\\), \\[…\\] and $$…$$ but never a single $, inside code or after an escape", () => {
		const text =
			"a \\(x^2\\) b \\[y\\] c $$z$$ d $5 and $10 `\\(no\\)` \\\\(lit\\\\) \\(a*b*c\\)\n\n$$\nE = mc^2\n$$";
		expect(syntax(text)).toEqual([
			["math", "\\(x^2\\)", ["!\\(", "!\\)"]],
			["math", "\\[y\\]", ["!\\[", "!\\]"]],
			["math", "$$z$$", ["!$$", "!$$"]],
			["code", "`\\(no\\)`", ["`", "`"]],
			["math", "\\(a*b*c\\)", ["!\\(", "!\\)"]],
			["math", "$$\nE = mc^2\n$$", ["!$$", "!$$"]],
		]);
		const spans = markdownSpans({ text, chips: [] }).spans.filter((span) => span.kind === "math");
		expect(spans.map(({ formula, display }) => [formula, display])).toEqual([
			["x^2", false],
			["y", true],
			["z", true],
			["a*b*c", false],
			["\nE = mc^2\n", true],
		]);
	});

	it("marks task boxes with their state and list markers, nested ordered items included", () => {
		const text = "- [x] done\n- [ ] todo\n  1. nested\n  2. two\n\n10) ten";
		expect(syntax(text)).toEqual([
			["task", "- [x] ", ["- [x] "]],
			["task", "- [ ] ", ["- [ ] "]],
			["item", "1. ", ["!1. "]],
			["item", "2. ", ["!2. "]],
			["item", "10) ", ["!10) "]],
		]);
		const tasks = markdownSpans({ text, chips: [] }).spans.filter((span) => span.kind === "task");
		expect(tasks.map((span) => span.checked)).toEqual([true, false]);
	});

	it("marks a task whose text starts with inline syntax, nested, quoted and ordered too, at its real box, keeping malformed boxes and lazy lines as they are", () => {
		const text = [
			"- [ ] **Build** the project",
			"- [x] *Test* the results",
			"- [ ] `npm` update",
			"- [ ] [Read](docs) it",
			"- [x] ~~Clean~~",
			"  - [X] **child** nested",
			"",
			"1. [ ] *ordered*",
			"",
			"> - [x] `q` quoted",
			"",
			"- [ ] **lazy** start",
			"**b** continued",
			"",
			"- [ ]",
			"  **next** line",
			"",
			"- [ ]**tight**",
			"",
			"- [y] **odd**",
		].join("\n");
		expect(syntax(text)).toEqual([
			["task", "- [ ] ", ["- [ ] "]],
			["strong", "**Build**", ["**", "**"]],
			["task", "- [x] ", ["- [x] "]],
			["em", "*Test*", ["*", "*"]],
			["task", "- [ ] ", ["- [ ] "]],
			["code", "`npm`", ["`", "`"]],
			["task", "- [ ] ", ["- [ ] "]],
			["link", "[Read](docs)", ["[", "](docs)"]],
			["task", "- [x] ", ["- [x] "]],
			["strike", "~~Clean~~", ["~~", "~~"]],
			["task", "- [X] ", ["- [X] "]],
			["strong", "**child**", ["**", "**"]],
			["task", "1. [ ] ", ["1. [ ] "]],
			["em", "*ordered*", ["*", "*"]],
			["quote", "> - [x] `q` quoted", ["> "]],
			["task", "- [x] ", ["- [x] "]],
			["code", "`q`", ["`", "`"]],
			["task", "- [ ] ", ["- [ ] "]],
			["strong", "**lazy**", ["**", "**"]],
			["strong", "**b**", ["**", "**"]],
			["task", "- [ ]", ["- [ ]"]],
			["strong", "**next**", ["**", "**"]],
			["item", "- ", ["!- "]],
			["strong", "**tight**", ["**", "**"]],
			["item", "- ", ["!- "]],
			["strong", "**odd**", ["**", "**"]],
		]);
		const tasks = markdownSpans({ text, chips: [] }).spans.filter((span) => span.kind === "task");
		expect(tasks.map((span) => span.checked)).toEqual([
			false,
			true,
			false,
			false,
			true,
			true,
			false,
			true,
			false,
			false,
		]);
		expect(tasks.map((span) => text.slice(span.box, (span.box ?? 0) + 3))).toEqual([
			"[ ]",
			"[x]",
			"[ ]",
			"[ ]",
			"[x]",
			"[X]",
			"[ ]",
			"[x]",
			"[ ]",
			"[ ]",
		]);
	});

	it("decorates inline syntax inside table cells", () => {
		expect(marks("| a | **b** |\n|---|---|\n| `c` | d |")).toEqual([
			["strong", "**b**"],
			["code", "`c`"],
		]);
	});

	it("stays fast and bounded on pathological input", () => {
		const inputs = [
			"`".repeat(200_000),
			"*a".repeat(100_000),
			"**".repeat(100_000),
			`${"[".repeat(100_000)}${"](".repeat(50_000)}`,
			"_".repeat(200_000),
			"# x\n".repeat(50_000),
			"\\(".repeat(100_000),
			"$$".repeat(100_000),
		];
		const started = performance.now();
		for (const text of inputs) {
			const result = markdownSpans({ text, chips: [] }).spans;
			expect(result.length).toBeLessThanOrEqual(1000);
		}
		expect(performance.now() - started).toBeLessThan(1000);
	});

	it("bounds the parse of pathological runs that fit the budget", () => {
		const runs = (unit: string, length = 3_990) =>
			Array.from({ length: 4 }, () => unit.repeat(Math.floor(length / unit.length))).join("\n\n");
		const dense = (unit: string) =>
			`${unit.repeat(Math.floor(1_000 / unit.length))}${"x".repeat(2_900)}`;
		const inputs = [
			runs("*_"),
			runs("*a"),
			runs("_*a"),
			runs("**a"),
			runs("a*"),
			runs("~a"),
			runs("*a **b ***c "),
			runs("*a\n"),
			runs("[a]("),
			runs("[^a]"),
			runs("<a"),
			[dense("*a"), dense("_*a"), dense("*_"), dense("~~a")].join("\n\n"),
		];
		const started = performance.now();
		for (const text of inputs) {
			const { parser, units } = countingParser();
			const result = markdownSpans({ text, chips: [] }, parser).spans;
			expect(result.length).toBeLessThanOrEqual(1000);
			expect(units()).toBeLessThanOrEqual(16_000);
		}
		expect(performance.now() - started).toBeLessThan(1000);
	});

	it("parses only the visible budget, splits a long run at line ends and skips an overlong line", () => {
		const line = "**x**\n";
		const text = `${line.repeat(1_000)}\n${"y".repeat(4_001)} **z**\n\n**w**`;
		const result = marks(text);
		expect(result.length).toBeGreaterThan(0);
		expect(result.every(([kind]) => kind === "strong")).toBe(true);
		expect(result.some(([, source]) => source === "**z**")).toBe(false);
		const far = `${"plain words here\n".repeat(1_100)}\n**far**`;
		expect(marks(far)).toEqual([]);
	});

	it("counts an indented run's owner and its definitions against the budget", () => {
		const owned = `- a${Array.from({ length: 1_000 }, (_, i) => `\n\n  para **${i}**`).join("")}`;
		const { parser, units } = countingParser();
		markdownSpans({ text: owned, chips: [] }, parser);
		expect(units()).toBeLessThanOrEqual(16_000);
		const defined = Array.from({ length: 300 }, (_, i) => `[r${i}]: /p${i}`).join("\n");
		const cited = Array.from({ length: 100 }, (_, i) => `see [x][r${i}]`).join("\n\n");
		const counted = countingParser();
		const spans = markdownSpans({ text: `${defined}\n\n${cited}`, chips: [] }, counted.parser);
		expect(counted.units()).toBeLessThanOrEqual(16_000);
		expect(counted.sources()[0]).toBe(defined);
		expect(counted.sources()[1]).toBe("see [x][r0]\n\n[r0]: .");
		expect(spans.spans.filter((span) => span.kind === "link")).toHaveLength(100);
		const many = `${Array.from({ length: 3_000 }, (_, i) => `[r${i}]: /p${i}`).join("\n")}\n\n${cited}`;
		const bounded = countingParser();
		markdownSpans({ text: many, chips: [] }, bounded.parser);
		expect(bounded.units()).toBeLessThanOrEqual(16_000);
	});

	it("stops at a fixed number of runs, leaving the rest literal", () => {
		const text = Array.from({ length: 1_000 }, (_, i) => `**test${i}**`).join("\n\n");
		const shown = marks(text);
		expect(shown.length).toBeGreaterThanOrEqual(100);
		expect(shown.length).toBeLessThan(1_000);
		expect(shown[0]).toEqual(["strong", "**test0**"]);
		expect(shown.some(([, source]) => source === "**test999**")).toBe(false);
	});
});

describe("references, definitions and formulas across runs", () => {
	it("never reads a definition from fenced code", () => {
		expect(marks("```ts\n[id]: https://example.com\n```\n[abc][id]")).toEqual([]);
		expect(marks("```\n[^1]: foo\n```\nnote[^1]")).toEqual([]);
	});

	it("resolves a reference only to a real definition", () => {
		expect(marks("[foo][ref]\n\n[ref]:")).toEqual([]);
		expect(marks("[foo][ref]\n\n[ref]: invalid destination")).toEqual([]);
		expect(marks("[foo][ref]\n\ntext\n[ref]: /url")).toEqual([]);
		expect(marks("[foo][Ref  One]\n\n[ref one]: /url")).toEqual([["link", "[foo][Ref  One]"]]);
	});

	it("resolves a footnote and a link cited in one run and defined in two others", () => {
		const text = "see [x] and [^n]\n\n[^n]: note\n\n[x]: https://a.dev";
		expect(marks(text)).toEqual([
			["link", "[x]"],
			["footnote", "[^n]"],
			["note", "[^n]: "],
		]);
	});

	it("never finds a formula inside link syntax", () => {
		expect(marks("[foo](https://example.com/$$a$$) <https://x.dev/$$b$$>")).toEqual([
			["link", "[foo](https://example.com/$$a$$)"],
			["link", "<https://x.dev/$$b$$>"],
		]);
		expect(marks("[$$a$$](u)")).toEqual([
			["link", "[$$a$$](u)"],
			["math", "$$a$$"],
		]);
	});

	it("parses nothing more for definitions inside a fence, however many", () => {
		const runs = `see [x][ref7]\n\n${"abc\n\n".repeat(1_000)}`;
		const body = Array.from({ length: 5_000 }, (_, i) => `[ref${i}]: path`).join("\n");
		const full = countingParser();
		markdownSpans({ text: `${runs}\`\`\`\n${body}\n\`\`\``, chips: [] }, full.parser);
		const empty = countingParser();
		markdownSpans({ text: `${runs}\`\`\`\n\n\`\`\``, chips: [] }, empty.parser);
		expect(full.units()).toBe(empty.units());
	});
});

describe("the editor's run cache", () => {
	it("is per owner, reuses a run's parse and forgets runs two passes old", () => {
		const owner = {};
		const parser = gfmParser(owner);
		expect(gfmParser(owner)).toBe(parser);
		expect(gfmParser({})).not.toBe(parser);
		const first = parser.parse("**a**");
		expect(parser.parse("**a**")).toBe(first);
		parser.sweep();
		expect(parser.parse("**a**")).toBe(first);
		parser.sweep();
		parser.sweep();
		expect(parser.parse("**a**")).not.toBe(first);
	});

	it("parses at most the sync budget of new runs and leaves the rest pending", () => {
		const parser = gfmParser({});
		const run = `${"word ".repeat(150)}**x**`;
		const text = [run, run.replace("x", "y"), run.replace("x", "z")].join("\n\n");
		const first = markdownSpans({ text, chips: [] }, parser, MARKDOWN_SYNC_UNITS);
		expect(first.pending.length).toBeGreaterThan(0);
		for (const { source } of first.pending) parser.parse(source);
		const second = markdownSpans({ text, chips: [] }, parser, MARKDOWN_SYNC_UNITS);
		expect(second.pending).toEqual([]);
		expect(second.spans.filter((span) => span.kind === "strong")).toHaveLength(3);
	});
});

const schema = getSchema(composerExtensions());

function mathDeps(ready = true) {
	const listeners = new Set<() => void>();
	let loaded = ready;
	let loads = 0;
	const deps: ComposerMathDeps = {
		renderer: () =>
			loaded
				? {
						valid: (tex) => !tex.includes("\\bad"),
						render: (tex, display, into) => {
							into.textContent = `${display ? "D" : "I"}:${tex}`;
						},
					}
				: null,
		load: () => {
			loads++;
		},
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	return {
		deps,
		loads: () => loads,
		finish() {
			loaded = true;
			for (const listener of listeners) listener();
		},
		listeners,
	};
}

function testClock() {
	const timers = new Map<number, () => void>();
	let next = 0;
	const win = {
		setTimeout(run: () => void) {
			next++;
			timers.set(next, run);
			return next;
		},
		clearTimeout(id: number) {
			timers.delete(id);
		},
	};
	return {
		win,
		queued: () => timers.size,
		drain(limit = 64) {
			let tasks = 0;
			for (const [id, run] of timers) {
				if (tasks >= limit) break;
				timers.delete(id);
				run();
				tasks++;
			}
			return tasks;
		},
	};
}

function editor(source: string | ComposerDraft, caret?: number, math = mathDeps().deps) {
	const draft = typeof source === "string" ? { text: source, chips: [] } : source;
	const doc = composerContent(schema, draft);
	const plugins = composerPlugins(undefined, math);
	const clock = testClock();
	const view = {
		state: EditorState.create({
			doc,
			plugins,
			selection: TextSelection.create(doc, toDocPos(doc, caret ?? draft.text.length)),
		}),
		composing: false,
		isDestroyed: false,
		dom: { ownerDocument: { defaultView: clock.win } },
		dispatch(tr: Transaction) {
			const previous = view.state;
			view.state = view.state.apply(tr);
			pluginView?.update?.(view as never, previous);
		},
	};
	const markdown = plugins.find((plugin) => plugin.spec.key === MARKDOWN_KEY);
	const pluginView = markdown?.spec.view?.(view as never);
	return { view, markdown, pluginView, clock };
}

function countParses(): { units: () => number; restore: () => void } {
	const parser = gfmParser(schema);
	const original = parser.parse;
	let units = 0;
	parser.parse = (source) => {
		units += source.length;
		return original(source);
	};
	return { units: () => units, restore: () => Object.assign(parser, { parse: original }) };
}

const MARKDOWN_KEY = composerMarkdownPlugin().spec.key;

function decorations(state: EditorState, plugin: Plugin | undefined): Decoration[] {
	const set = plugin?.props.decorations?.call(plugin, state);
	return set instanceof DecorationSet ? set.find() : [];
}

function hiddenMarks(state: EditorState, plugin: Plugin | undefined): string[] {
	const text = readComposerDoc(state.doc).text;
	return decorations(state, plugin)
		.filter((decoration) => decoration.spec.hidden === true)
		.map((decoration) =>
			text.slice(toTextOffset(state.doc, decoration.from), toTextOffset(state.doc, decoration.to)),
		);
}

function widgets(state: EditorState, plugin: Plugin | undefined): string[] {
	return decorations(state, plugin)
		.filter((decoration) => decoration.from === decoration.to)
		.map((decoration) => String(decoration.spec.key ?? ""));
}

const moveTo = (view: { state: EditorState; dispatch(tr: Transaction): void }, offset: number) =>
	view.dispatch(
		view.state.tr.setSelection(
			TextSelection.create(view.state.doc, toDocPos(view.state.doc, offset)),
		),
	);

describe("live Markdown presentation", () => {
	it("hides syntax away from the caret's lines and shows it on them", () => {
		const text = "# Title\nsome **bold** text\n\nend";
		const { view, markdown } = editor(text);
		expect(hiddenMarks(view.state, markdown)).toEqual(["# ", "**", "**"]);
		moveTo(view, text.indexOf("bold"));
		expect(hiddenMarks(view.state, markdown)).toEqual(["# "]);
		moveTo(view, 3);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**"]);
	});

	it("shows every character with Live Markdown off, and no widgets", () => {
		const text = "- [ ] task **b**\n\n\\(x\\)\n\nend";
		const { view, markdown } = editor(text);
		expect(widgets(view.state, markdown).length).toBeGreaterThan(0);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(hiddenMarks(view.state, markdown)).toEqual([]);
		expect(widgets(view.state, markdown)).toEqual([]);
		expect(decorations(view.state, markdown).length).toBeGreaterThan(0);
	});

	it("replaces an idle task's marker with a checkbox and a revealed one with its source", () => {
		const text = "- [x] done\n\nend";
		const { view, markdown } = editor(text);
		expect(hiddenMarks(view.state, markdown)).toEqual(["- [x] "]);
		expect(widgets(view.state, markdown)).toEqual(["task:true:done"]);
		moveTo(view, 7);
		expect(widgets(view.state, markdown)).toEqual([]);
		expect(hiddenMarks(view.state, markdown)).toEqual([]);
	});

	it("names an idle task box by the text its line shows, bounded, without hidden syntax or a folded paste, and renames it on edits", () => {
		const words = "word ".repeat(40);
		const first = "- [ ] Build the `api` [docs](https://x.dev)  ~~now~~ @README.md";
		const pasted = "- [ ] ";
		const text = `${first}\n- [x] ${words}\n${pasted}LOG\n- [x] Line\n\nend`;
		const file = first.indexOf("@README.md");
		const log = text.indexOf("LOG");
		const draft = {
			text,
			chips: [
				{ kind: "file" as const, from: file, to: file + "@README.md".length },
				{ kind: "paste" as const, from: log, to: log + 3 },
			],
		};
		const { view, markdown } = editor(draft);
		const labels = () =>
			decorations(view.state, markdown)
				.filter((decoration) => String(decoration.spec.key).startsWith("task:"))
				.map((decoration) => String(decoration.spec.key).split(":").slice(2).join(":"));
		const bounded = `${"word ".repeat(16).trimEnd()}…`;
		expect(labels()).toEqual(["Build the api docs now @README.md", bounded, "", "Line"]);
		const at = toDocPos(view.state.doc, text.indexOf("Line"));
		view.dispatch(view.state.tr.insertText("Next ", at));
		expect(labels()).toEqual(["Build the api docs now @README.md", bounded, "", "Next Line"]);
		moveTo(view, 3);
		expect(labels()).toEqual([bounded, "", "Next Line"]);
	});

	it("draws a named box for an idle task whose text starts with inline syntax, nested and quoted too, that toggles its own box, and reveals its source on the caret's line", () => {
		const text =
			"- [ ] **Build** the project\n  - [x] `npm` update\n\n> 1. [ ] [Read](docs) it\n\nend";
		const { view, markdown } = editor(text);
		const boxes = () =>
			decorations(view.state, markdown).filter((decoration) =>
				String(decoration.spec.key).startsWith("task:"),
			);
		expect(widgets(view.state, markdown)).toEqual([
			"task:false:Build the project",
			"task:true:npm update",
			"task:false:Read it",
		]);
		expect(hiddenMarks(view.state, markdown)).toEqual([
			"- [ ] ",
			"**",
			"**",
			"- [x] ",
			"`",
			"`",
			"> ",
			"1. [ ] ",
			"[",
			"](docs)",
		]);
		for (const { from } of boxes().reverse()) {
			const tr = toggleComposerTask(view.state, from);
			if (!tr) throw new Error(`no box at ${from}`);
			view.dispatch(tr);
		}
		const toggled = text
			.replace("[ ] **", "[x] **")
			.replace("[x] `", "[ ] `")
			.replace("[ ] [", "[x] [");
		expect(readComposerDoc(view.state.doc).text).toBe(toggled);
		moveTo(view, toggled.indexOf("Build"));
		expect(widgets(view.state, markdown)).toEqual(["task:false:npm update", "task:true:Read it"]);
		expect(hiddenMarks(view.state, markdown)).not.toContain("- [x] ");
		expect(hiddenMarks(view.state, markdown).slice(0, 3)).toEqual(["- [ ] ", "`", "`"]);
	});

	it("shows a text block over 64,000 positions as literal source, live or off, while its constructs still count and other blocks keep their presentation", () => {
		const prefix = "**x** `@a` [d](u) \\(y\\)\n- [ ] **task** one\n\n";
		const log = Array.from({ length: 2_500 }, (_, i) => `${i} | trace ./path-${i}/file.ts`).join(
			"\n",
		);
		const head = "**short** tail\n```ts\nlet a = 1\n```\n";
		const text = `${head}${prefix}${log}\n\nend`;
		const { view, markdown } = editor(text);
		const longStart = toDocPos(view.state.doc, head.length);
		expect(view.state.doc.child(2).content.size).toBeGreaterThan(64_000);
		const inLong = () =>
			decorations(view.state, markdown).filter((decoration) => decoration.to > longStart);
		const at = (needle: string) => toDocPos(view.state.doc, text.indexOf(needle) + 1);
		expect(inLong()).toEqual([]);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**"]);
		expect(widgets(view.state, markdown)).toEqual([]);
		expect(markdownCodeAt(view.state, at("@a"))).toEqual({
			from: at("`@a`") - 1,
			to: at("`@a`") + 3,
		});
		expect(markdownAround(view.state, at("x**"), at("x**")).map(({ kind }) => kind)).toEqual([
			"strong",
		]);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(inLong()).toEqual([]);
		expect(decorations(view.state, markdown).length).toBeGreaterThan(0);
		view.dispatch(setLiveMarkdown(view.state.tr, true));
		const start = toDocPos(view.state.doc, (head + prefix).length);
		view.dispatch(view.state.tr.delete(start, start + log.length));
		expect(readComposerDoc(view.state.doc).text).toBe(text.replace(log, ""));
		expect(hiddenMarks(view.state, markdown).slice(0, 8)).toEqual([
			"**",
			"**",
			"**",
			"**",
			"`",
			"`",
			"[",
			"](u)",
		]);
		expect(widgets(view.state, markdown)).toEqual(["math:I:y", "task:false:task one"]);
	});

	it("renders an idle formula once math is ready, keeps invalid ones and loads lazily", () => {
		const math = mathDeps(false);
		const text = "a \\(x^2\\) b \\(\\bad\\)\n\nend";
		const { view, markdown } = editor(text, undefined, math.deps);
		expect(math.loads()).toBe(1);
		expect(widgets(view.state, markdown)).toEqual([]);
		math.finish();
		expect(widgets(view.state, markdown)).toEqual(["math:I:x^2"]);
		expect(hiddenMarks(view.state, markdown)).toEqual(["\\(x^2\\)"]);
		moveTo(view, 3);
		expect(widgets(view.state, markdown)).toEqual([]);
	});

	it("maps decorations while an IME composition edits and rebuilds after the structure pass", () => {
		const text = "first **bold**\n\nsecond";
		const { view, markdown } = editor(text);
		const before = hiddenMarks(view.state, markdown);
		expect(before).toEqual(["**", "**"]);
		const at = toDocPos(view.state.doc, 2);
		const tr = view.state.tr.insertText("ka", at);
		tr.setSelection(TextSelection.create(tr.doc, at + 2)).setMeta("composition", 1);
		view.dispatch(tr);
		expect(hiddenMarks(view.state, markdown)).toEqual(before);
		view.dispatch(view.state.tr.setSelection(view.state.selection).setMeta("composition", 1));
		expect(hiddenMarks(view.state, markdown)).toEqual(before);
		view.dispatch(view.state.tr.setMeta("composerStructure", true));
		expect(hiddenMarks(view.state, markdown)).toEqual([]);
	});

	it("gives way to template and slash tints while they are active", () => {
		const { view, markdown } = editor("a **b**\n\nend");
		view.dispatch(suppressMarkdown(view.state.tr, true));
		expect(decorations(view.state, markdown)).toEqual([]);
		view.dispatch(suppressMarkdown(view.state.tr, false));
		expect(decorations(view.state, markdown).length).toBeGreaterThan(0);
	});

	it("parses big new runs in a later task and keeps the old decorations meanwhile", () => {
		const run = `${"word ".repeat(300)}**x**`;
		const text = `${run}\n\n${run}\n\nend`;
		const { view, markdown, clock } = editor(text);
		clock.drain();
		expect(clock.queued()).toBe(0);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**", "**", "**"]);
		view.dispatch(view.state.tr.insertText("w", toDocPos(view.state.doc, 0)));
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**", "**", "**"]);
		expect(clock.queued()).toBe(1);
		clock.drain();
		expect(clock.queued()).toBe(0);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**", "**", "**"]);
		expect(readComposerDoc(view.state.doc).text.startsWith("wword")).toBe(true);
	});

	it("settles on many unique short runs in a bounded number of tasks, live or off", () => {
		const text = Array.from({ length: 1_000 }, (_, i) => `**test${i}**`).join("\n\n");
		const counted = countParses();
		try {
			const { view, markdown, clock } = editor(text, 0);
			let before = counted.units();
			let tasks = 0;
			while (clock.queued() && tasks < 64) {
				clock.drain(1);
				tasks++;
				expect(counted.units() - before).toBeLessThanOrEqual(4_000);
				before = counted.units();
			}
			expect(clock.queued()).toBe(0);
			expect(tasks).toBeLessThanOrEqual(8);
			const hidden = hiddenMarks(view.state, markdown);
			expect(hidden.length).toBeGreaterThanOrEqual(200);
			moveTo(view, 5);
			expect(clock.queued()).toBe(0);
			view.dispatch(setLiveMarkdown(view.state.tr, false));
			view.dispatch(view.state.tr.insertText("x", toDocPos(view.state.doc, text.length)));
			const settled = counted.units();
			clock.drain();
			expect(clock.queued()).toBe(0);
			view.dispatch(view.state.tr.setSelection(view.state.selection));
			expect(clock.queued()).toBe(0);
			expect(counted.units() - settled).toBeLessThanOrEqual(4_000);
		} finally {
			counted.restore();
		}
	});

	it("settles when indented runs overlap their owner, when edited mid-way and when torn down", () => {
		const owned = `- a${Array.from({ length: 400 }, (_, i) => `\n\n  para **p${i}**`).join("")}`;
		const counted = countParses();
		try {
			const { view, clock, pluginView } = editor(owned, 0);
			clock.drain(1);
			view.dispatch(view.state.tr.insertText("edit ", toDocPos(view.state.doc, 2)));
			clock.drain(32);
			expect(clock.queued()).toBe(0);
			expect(counted.units()).toBeLessThanOrEqual(3 * 16_000);
			view.dispatch(view.state.tr.insertText("more ", toDocPos(view.state.doc, 2)));
			expect(clock.queued()).toBe(1);
			pluginView?.destroy?.();
			expect(clock.queued()).toBe(0);
		} finally {
			counted.restore();
		}
	});

	it("never leaves a pending run's old syntax hidden on the caret's line or with Live Markdown off", () => {
		const text = `**hello** ${"x".repeat(980)}\n\nend`;
		const { view, markdown, clock } = editor(text);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**"]);
		view.dispatch(view.state.tr.insertText("q".repeat(30), toDocPos(view.state.doc, 20)));
		expect(clock.queued()).toBe(1);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**"]);
		moveTo(view, 4);
		expect(hiddenMarks(view.state, markdown)).toEqual([]);
		moveTo(view, text.length + 30);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**"]);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(hiddenMarks(view.state, markdown)).toEqual([]);
		expect(decorations(view.state, markdown).some((d) => d.spec.mark)).toBe(false);
		clock.drain();
		expect(clock.queued()).toBe(0);
		expect(hiddenMarks(view.state, markdown)).toEqual([]);
	});

	it("finds the inline code around a caret in both modes, but not a fenced block's", () => {
		const text = "use `abc @READ` here\n\n```\n@x\n```";
		const { view } = editor(text, 14);
		const around = () => {
			const found = markdownCodeAt(view.state, view.state.selection.head);
			return (
				found && [toTextOffset(view.state.doc, found.from), toTextOffset(view.state.doc, found.to)]
			);
		};
		expect(around()).toEqual([4, 15]);
		moveTo(view, 15);
		expect(around()).toEqual([4, 15]);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(around()).toEqual([4, 15]);
		moveTo(view, 4);
		expect(around()).toBeNull();
		moveTo(view, text.indexOf("@x") + 2);
		expect(around()).toBeNull();
	});
});

describe("the reveal range around pointer presses", () => {
	const PRESENTATION = composerPresentationPlugin().spec.key;

	function pointer(source: string, caret: number) {
		const { view, markdown } = editor(source, caret);
		const presentation = view.state.plugins.find((plugin) => plugin.spec.key === PRESENTATION);
		const press = presentation?.props.handleDOMEvents?.mousedown;
		if (!presentation?.spec.view || !press) throw new Error("no presentation pointer handling");
		const listeners: { type: string; listener: EventListener }[] = [];
		const timers = new Map<number, { run: () => void; delay: number }>();
		let next = 0;
		let collapsed = true;
		let composing = false;
		let placed: number | null = null;
		const win = {
			addEventListener(type: string, listener: EventListener) {
				listeners.push({ type, listener });
			},
			removeEventListener(type: string, listener: EventListener) {
				const at = listeners.findIndex(
					(entry) => entry.type === type && entry.listener === listener,
				);
				if (at >= 0) listeners.splice(at, 1);
			},
			setTimeout(run: () => void, delay: number) {
				next++;
				timers.set(next, { run, delay });
				return next;
			},
			clearTimeout(id: number) {
				timers.delete(id);
			},
		};
		const host = {
			get state() {
				return view.state;
			},
			dispatch: (tr: Transaction) => view.dispatch(tr),
			isDestroyed: false,
			get composing() {
				return composing;
			},
			posAtDOM: (_node: unknown, offset: number) => offset,
			dom: {
				contains: () => true,
				ownerDocument: {
					defaultView: win,
					getSelection: () => ({
						isCollapsed: collapsed,
						focusNode: placed === null ? null : {},
						focusOffset: placed ?? 0,
					}),
				},
			},
		};
		const pluginView = presentation.spec.view(host as never);
		return {
			view,
			hidden: () => hiddenMarks(view.state, markdown),
			listeners,
			timers,
			down: (detail: number, defaultPrevented = false) =>
				press.call(presentation, host as never, { button: 0, detail, defaultPrevented } as never),
			browserCaret(offset: number | null) {
				placed = offset === null ? null : toDocPos(view.state.doc, offset);
			},
			fire(type: string, init: Record<string, unknown> = {}) {
				for (const entry of [...listeners])
					if (entry.type === type) entry.listener(Object.assign(new Event(type), init));
			},
			elapse() {
				const pending = [...timers.values()];
				timers.clear();
				for (const timer of pending) timer.run();
			},
			drag(selected: boolean) {
				collapsed = !selected;
			},
			compose(open: boolean) {
				composing = open;
			},
			destroy: () => pluginView.destroy?.(),
			range: () => revealRange(view.state),
			selected: () => ({ from: view.state.selection.from, to: view.state.selection.to }),
		};
	}

	const source = "first **bold**\n\nsecond";

	it("keeps a click's reveal through the multi-click window, lands it on a key and at once after a drag", () => {
		const p = pointer(source, source.length);
		const held = p.range();
		p.down(1);
		moveTo(p.view, 8);
		p.fire("mouseup", { detail: 1 });
		expect(p.range()).toEqual(held);
		expect([...p.timers.values()].map((timer) => timer.delay)).toEqual([500]);
		p.fire("keydown", { key: "Shift" });
		expect(p.range()).toEqual(held);
		p.elapse();
		expect(p.range()).toEqual(p.selected());
		expect(p.listeners).toHaveLength(0);

		p.down(1);
		moveTo(p.view, 2);
		p.fire("mouseup", { detail: 1 });
		expect(p.range()).not.toEqual(p.selected());
		p.fire("keydown", { key: "a", keyCode: 65 });
		expect(p.range()).toEqual(p.selected());
		expect(p.timers.size).toBe(0);
		expect(p.listeners).toHaveLength(0);

		p.down(1);
		moveTo(p.view, 9);
		p.drag(true);
		p.fire("mouseup", { detail: 1 });
		expect(p.range()).toEqual(p.selected());
		expect(p.timers.size).toBe(0);
	});

	it("holds through a double-click and lets neither an IME key nor a lone modifier land it", () => {
		const p = pointer(source, source.length);
		const held = p.range();
		p.down(1);
		moveTo(p.view, 8);
		p.fire("mouseup", { detail: 1 });
		p.down(2);
		expect(p.timers.size).toBe(0);
		moveTo(p.view, 9);
		p.fire("mouseup", { detail: 2 });
		expect(p.range()).toEqual(held);
		p.fire("keydown", { key: "Process", keyCode: 229 });
		p.fire("keydown", { key: "a", isComposing: true });
		p.fire("keydown", { key: "Meta" });
		expect(p.range()).toEqual(held);
		p.elapse();
		expect(p.range()).toEqual(p.selected());
	});

	it("moves a click past a line's end after the hidden syntax ending that line at its release, as a selection-only step, while the reveal stays held", () => {
		for (const [line, inside, opening] of [
			["run `npm test`", "run `npm test", ["`"]],
			["see [docs](https://x.dev)", "see [docs", ["["]],
			["say **bold _em_**", "say **bold _em", ["**", "_"]],
			["## Title ##", "## Title", ["## "]],
		] as const) {
			const source = `${line}\n\nend`;
			const offset = (at: number) => toDocPos(p.view.state.doc, at);
			const p = pointer(source, source.length);
			const depth = undoDepth(p.view.state);
			const held = p.range();
			p.down(1);
			moveTo(p.view, inside.length);
			p.fire("mouseup", { detail: 1 });
			expect(p.selected()).toEqual({ from: offset(line.length), to: offset(line.length) });
			expect(p.range()).toEqual(held);
			expect(p.hidden()).toEqual([...opening]);
			p.elapse();
			expect(p.selected()).toEqual({ from: offset(line.length), to: offset(line.length) });
			expect(p.hidden()).toEqual([]);
			expect(undoDepth(p.view.state)).toBe(depth);

			p.down(1);
			moveTo(p.view, source.length);
			p.fire("mouseup", { detail: 1 });
			p.elapse();
			p.down(1);
			moveTo(p.view, inside.length);
			p.fire("mouseup", { detail: 1 });
			p.fire("keydown", { key: "n", keyCode: 78 });
			expect(p.selected()).toEqual({ from: offset(line.length), to: offset(line.length) });
		}
	});

	it("puts a moved click's caret back on a second press, so a double-click sees what the first click saw", () => {
		const line = "run `npm test`";
		const source = `${line}\n\nend`;
		const p = pointer(source, source.length);
		const at = (offset: number) => toDocPos(p.view.state.doc, offset);
		const depth = undoDepth(p.view.state);
		const clickPast = () => {
			p.down(1);
			moveTo(p.view, source.length);
			p.fire("mouseup", { detail: 1 });
			p.elapse();
			p.down(1);
			moveTo(p.view, "run `npm test".length);
			p.fire("mouseup", { detail: 1 });
			expect(p.selected()).toEqual({ from: at(line.length), to: at(line.length) });
		};
		clickPast();
		p.down(2);
		expect(p.selected()).toEqual({ from: at(line.length - 1), to: at(line.length - 1) });
		expect(p.hidden()).toEqual(["`", "`"]);
		expect(undoDepth(p.view.state)).toBe(depth);
		p.fire("mouseup", { detail: 2 });
		p.elapse();

		clickPast();
		p.down(1);
		expect(p.selected()).toEqual({ from: at(line.length), to: at(line.length) });
		p.fire("mouseup", { detail: 1 });
		p.elapse();
		clickPast();
		p.view.dispatch(p.view.state.tr.insertText("!"));
		p.down(2);
		expect(p.selected()).toEqual({ from: at(line.length + 1), to: at(line.length + 1) });
	});

	it("reads at the release a caret the browser placed itself (a tap), never one ProseMirror placed", () => {
		const line = "run `npm test`";
		const source = `${line}\n\nend`;
		const p = pointer(source, source.length);
		const at = (offset: number) => toDocPos(p.view.state.doc, offset);
		const held = p.range();
		p.browserCaret("run `npm test".length);
		p.down(1, true);
		p.fire("mouseup", { detail: 1 });
		expect(p.selected()).toEqual({ from: at(source.length), to: at(source.length) });
		p.elapse();
		p.down(1);
		p.fire("mouseup", { detail: 1 });
		expect(p.selected()).toEqual({ from: at(line.length), to: at(line.length) });
		expect(p.range()).toEqual(held);
		expect(p.hidden()).toEqual(["`"]);
		p.elapse();
		p.browserCaret(2);
		p.down(1);
		p.fire("mouseup", { detail: 1 });
		expect(p.selected()).toEqual({ from: at(2), to: at(2) });
		p.elapse();
		p.browserCaret(5);
		p.drag(true);
		p.down(1);
		p.fire("mouseup", { detail: 1 });
		expect(p.selected()).toEqual({ from: at(2), to: at(2) });
	});

	it("shows the hidden syntax running up to a selection head at a line's end while the reveal is held, and nothing else", () => {
		const line = "run `npm test` and **x**";
		const source = `${line}\n\nend`;
		const p = pointer(source, source.length);
		expect(p.hidden()).toEqual(["`", "`", "**", "**"]);
		p.down(1);
		moveTo(p.view, line.length);
		expect(p.hidden()).toEqual(["`", "`", "**"]);
		moveTo(p.view, "run `npm test".length);
		expect(p.hidden()).toEqual(["`", "`", "**", "**"]);
		p.view.dispatch(
			p.view.state.tr.setSelection(
				TextSelection.create(
					p.view.state.doc,
					toDocPos(p.view.state.doc, line.indexOf("x")),
					toDocPos(p.view.state.doc, line.length),
				),
			),
		);
		expect(p.hidden()).toEqual(["`", "`", "**"]);
		p.view.dispatch(setLiveMarkdown(p.view.state.tr, false));
		expect(p.hidden()).toEqual([]);
	});

	it("leaves a click inside a construct, a drag, a double-click, an IME and the keyboard's caret where they land", () => {
		const source = "run `npm test`\n\nend";
		const inside = (at: number) => toDocPos(p.view.state.doc, at);
		const p = pointer(source, source.length);
		const landsAt = (at: number, act: () => void) => {
			p.down(1);
			moveTo(p.view, at);
			act();
			p.elapse();
			expect(p.selected()).toEqual({ from: inside(at), to: inside(at) });
			p.down(1);
			moveTo(p.view, source.length);
			p.fire("mouseup", { detail: 1 });
			p.elapse();
		};
		landsAt(8, () => p.fire("mouseup", { detail: 1 }));
		landsAt(13, () => {
			p.compose(true);
			p.fire("mouseup", { detail: 1 });
		});
		p.compose(false);
		p.down(1);
		p.view.dispatch(
			p.view.state.tr.setSelection(TextSelection.create(p.view.state.doc, inside(9), inside(13))),
		);
		p.drag(true);
		p.fire("mouseup", { detail: 1 });
		expect(p.selected()).toEqual({ from: inside(9), to: inside(13) });
		p.drag(false);
		p.down(1);
		p.fire("mouseup", { detail: 1 });
		p.down(2);
		p.view.dispatch(
			p.view.state.tr.setSelection(TextSelection.create(p.view.state.doc, inside(9), inside(13))),
		);
		p.fire("mouseup", { detail: 2 });
		p.elapse();
		expect(p.selected()).toEqual({ from: inside(9), to: inside(13) });
		moveTo(p.view, source.length);
		moveTo(p.view, 13);
		expect(p.selected()).toEqual({ from: inside(13), to: inside(13) });
	});

	it("ends a press on contextmenu and drops a waiting landing on teardown", () => {
		const p = pointer(source, source.length);
		p.down(1);
		moveTo(p.view, 8);
		p.fire("contextmenu");
		expect(p.range()).toEqual(p.selected());
		expect(p.listeners).toHaveLength(0);
		p.down(1);
		p.fire("mouseup", { detail: 1 });
		expect(p.timers.size).toBe(1);
		p.destroy();
		expect(p.timers.size).toBe(0);
		expect(p.listeners).toHaveLength(0);
	});
});
