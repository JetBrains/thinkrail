import { describe, expect, it } from "bun:test";
import { getSchema } from "@tiptap/core";
import { redo, undo } from "@tiptap/pm/history";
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
import {
	composerPresentationPlugin,
	revealRange,
	setComposerFocus,
	setLiveMarkdown,
} from "./composerStructure";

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

	it("never reads a plus or minus line inside a formula as a list item; a real item after it stays one", () => {
		expect(syntax("$$\nL = a\n  + b\n  - c\n$$")).toEqual([
			["math", "$$\nL = a\n  + b\n  - c\n$$", ["!$$", "!$$"]],
		]);
		expect(marks("\\[\nx\n- [ ] y\n1. z\n\\]\n- real")).toEqual([
			["math", "\\[\nx\n- [ ] y\n1. z\n\\]"],
			["item", "- "],
		]);
		expect(marks("- $$a\n+ b$$")).toEqual([
			["item", "- "],
			["math", "$$a\n+ b$$"],
		]);
	});

	it("marks task boxes with their state and list markers, nested ordered items included", () => {
		const text = "- [x] done\n- [ ] todo\n  1. nested\n  2. two\n\n10) ten";
		expect(syntax(text)).toEqual([
			["task", "- [x] ", ["- [x] "]],
			["task", "- [ ] ", ["- [ ] "]],
			["item", "1. ", ["  ", "1. "]],
			["item", "2. ", ["  ", "2. "]],
			["item", "10) ", ["10) "]],
		]);
		const { spans } = markdownSpans({ text, chips: [] });
		expect(spans.map((span) => span.level)).toEqual([0, 0, 1, 1, 0]);
		const tasks = spans.filter((span) => span.kind === "task");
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
			["task", "- [X] ", ["  ", "- [X] "]],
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
			["item", "- ", ["- "]],
			["strong", "**tight**", ["**", "**"]],
			["item", "- ", ["- "]],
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
		scrolled: 0,
		hasFocus: () => true,
		dom: { ownerDocument: { defaultView: clock.win } },
		dispatch(tr: Transaction) {
			if (tr.scrolledIntoView) view.scrolled++;
			const previous = view.state;
			view.state = view.state.apply(tr);
			pluginView?.update?.(view as never, previous);
		},
	};
	const markdown = plugins.find((plugin) => plugin.spec.key === MARKDOWN_KEY);
	const pluginView = markdown?.spec.view?.(view as never);
	view.dispatch(setComposerFocus(view.state.tr, true));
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

	it("replaces a task's marker with a checkbox while the caret edits its text, and shows its source only with the caret in the marker", () => {
		const text = "- [x] done\n\nend";
		const { view, markdown } = editor(text);
		expect(hiddenMarks(view.state, markdown)).toEqual(["- [x] "]);
		expect(widgets(view.state, markdown)).toEqual(["task:true:0:4:done"]);
		for (const at of [6, 7, 10]) {
			moveTo(view, at);
			expect(widgets(view.state, markdown)).toEqual(["task:true:0:4:done"]);
		}
		for (const at of [0, 3, 5]) {
			moveTo(view, at);
			expect(widgets(view.state, markdown)).toEqual([]);
			expect(hiddenMarks(view.state, markdown)).toEqual([]);
		}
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
				.map((decoration) => String(decoration.spec.key).split(":").slice(4).join(":"));
		const bounded = `${"word ".repeat(16).trimEnd()}…`;
		expect(labels()).toEqual(["Build the api docs now @README.md", bounded, "", "Line"]);
		const at = toDocPos(view.state.doc, text.indexOf("Line"));
		view.dispatch(view.state.tr.insertText("Next ", at));
		expect(labels()).toEqual(["Build the api docs now @README.md", bounded, "", "Next Line"]);
		moveTo(view, 3);
		expect(labels()).toEqual([bounded, "", "Next Line"]);
	});

	it("draws a named box for an idle task whose text starts with inline syntax, nested and quoted too, that toggles its own box and keeps it while the caret edits the text", () => {
		const text =
			"- [ ] **Build** the project\n  - [x] `npm` update\n\n> 1. [ ] [Read](docs) it\n\nend";
		const { view, markdown } = editor(text);
		const boxes = () =>
			decorations(view.state, markdown).filter((decoration) =>
				String(decoration.spec.key).startsWith("task:"),
			);
		expect(widgets(view.state, markdown)).toEqual([
			"task:false:0:4:Build the project",
			"anchor:end",
			"task:true:1:4:npm update",
			"anchor:end",
			"task:false:0:4:Read it",
			"anchor:end",
		]);
		expect(hiddenMarks(view.state, markdown)).toEqual([
			"- [ ] ",
			"**",
			"**",
			"  ",
			"- [x] ",
			"`",
			"`",
			"> ",
			"1. [ ] ",
			"[",
			"](docs)",
		]);
		for (const { from, spec } of boxes().reverse()) {
			const offset = Number(String(spec.key).split(":")[3]);
			const tr = toggleComposerTask(view.state, from - offset);
			if (!tr) throw new Error(`no box at ${from - offset}`);
			view.dispatch(tr);
		}
		const toggled = text
			.replace("[ ] **", "[x] **")
			.replace("[x] `", "[ ] `")
			.replace("[ ] [", "[x] [");
		expect(readComposerDoc(view.state.doc).text).toBe(toggled);
		moveTo(view, toggled.indexOf("Build"));
		expect(widgets(view.state, markdown)).toEqual([
			"task:true:0:4:**Build** the project",
			"task:false:1:4:npm update",
			"anchor:end",
			"task:true:0:4:Read it",
			"anchor:end",
		]);
		expect(hiddenMarks(view.state, markdown).slice(0, 4)).toEqual(["- [x] ", "  ", "- [ ] ", "`"]);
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
		expect(widgets(view.state, markdown)).toEqual(["anchor:start", "anchor:end"]);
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
		expect(widgets(view.state, markdown)).toEqual([
			...["anchor:start", "anchor:end", "anchor:start", "anchor:end", "anchor:end", "anchor:end"],
			"math:I:y",
			"task:false:0:4:task one",
			"anchor:end",
		]);
	});

	it("renders an idle formula once math is ready, keeps invalid ones and loads lazily", () => {
		const math = mathDeps(false);
		const text = "a \\(x^2\\) b \\(\\bad\\)\n\nend";
		const { view, markdown } = editor(text, undefined, math.deps);
		expect(math.loads()).toBe(1);
		expect(widgets(view.state, markdown)).toEqual([]);
		const scrolled = view.scrolled;
		math.finish();
		expect(widgets(view.state, markdown)).toEqual(["math:I:x^2"]);
		expect(view.scrolled).toBe(scrolled + 1);
		expect(hiddenMarks(view.state, markdown)).toEqual(["\\(x^2\\)"]);
		moveTo(view, 3);
		expect(widgets(view.state, markdown)).toEqual([]);
	});

	it("maps decorations while an IME composition edits and rebuilds after the structure pass", () => {
		const text = "first **bold**\n\nsecond";
		const { view, markdown } = editor(text);
		const before = hiddenMarks(view.state, markdown);
		expect(before).toEqual(["**", "**"]);
		const at = toDocPos(view.state.doc, text.indexOf("bold") + 2);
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

function placedWidgets(state: EditorState, plugin: Plugin | undefined) {
	return decorations(state, plugin)
		.filter((decoration) => decoration.from === decoration.to)
		.map((decoration) => [
			String(decoration.spec.key),
			toTextOffset(state.doc, decoration.from),
			(decoration as unknown as { type: { side: number } }).type.side,
		]);
}

function press(
	{ view, markdown }: ReturnType<typeof editor>,
	key: string,
	modifiers: Partial<Record<"shiftKey" | "altKey" | "ctrlKey" | "metaKey", boolean>> = {},
): boolean {
	if (!markdown) throw new Error("no Markdown plugin");
	const event = { key, isComposing: false, ...modifiers } as KeyboardEvent;
	return markdown.props.handleKeyDown?.call(markdown, view as never, event) === true;
}

function keydown({ view }: ReturnType<typeof editor>, key: string): boolean {
	const event = {
		key,
		keyCode: 0,
		isComposing: false,
		shiftKey: false,
		altKey: false,
		ctrlKey: false,
		metaKey: false,
	} as unknown as KeyboardEvent;
	return view.state.plugins.some(
		(plugin) => plugin.props.handleKeyDown?.call(plugin, view as never, event) === true,
	);
}

const selection = (state: EditorState) => ({
	anchor: toTextOffset(state.doc, state.selection.anchor),
	head: toTextOffset(state.doc, state.selection.head),
});

describe("fragment reveal and syntax boundaries", () => {
	it("reveals only the construct the caret is inside, not the rest of its line, and leaves it rendered with the caret on either edge", () => {
		const text = "say **bold** and `code` and [docs](https://x.dev)\n\nend";
		const { view, markdown } = editor(text, text.indexOf("bold") + 2);
		expect(hiddenMarks(view.state, markdown)).toEqual(["`", "`", "[", "](https://x.dev)"]);
		moveTo(view, text.indexOf("code") + 1);
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**", "[", "](https://x.dev)"]);
		const everything = ["**", "**", "`", "`", "[", "](https://x.dev)"];
		for (const at of [text.indexOf("**"), text.indexOf(" and"), text.indexOf("`code`") + 6]) {
			moveTo(view, at);
			expect(hiddenMarks(view.state, markdown)).toEqual(everything);
		}
		view.dispatch(
			view.state.tr.setSelection(
				TextSelection.create(
					view.state.doc,
					toDocPos(view.state.doc, text.indexOf("old")),
					toDocPos(view.state.doc, text.indexOf("ode")),
				),
			),
		);
		expect(hiddenMarks(view.state, markdown)).toEqual(["[", "](https://x.dev)"]);
	});

	it("reveals a heading or quote prefix anywhere on its line, and a list marker only with the caret in its indentation or marker", () => {
		const text = "## Title **b**\n- item one\n  1. nested `x`\n> quote\n\nend";
		const { view, markdown } = editor(text, text.indexOf("Title") + 2);
		expect(hiddenMarks(view.state, markdown)).toEqual([
			"**",
			"**",
			"- ",
			"  ",
			"1. ",
			"`",
			"`",
			"> ",
		]);
		moveTo(view, text.indexOf("quote"));
		expect(hiddenMarks(view.state, markdown)).toEqual([
			"## ",
			"**",
			"**",
			"- ",
			"  ",
			"1. ",
			"`",
			"`",
		]);
		const nested = text.indexOf("  1. ");
		for (const at of [text.indexOf("item"), text.indexOf("nested"), text.indexOf("one") + 3]) {
			moveTo(view, at);
			expect(hiddenMarks(view.state, markdown)).toContain("- ");
			expect(hiddenMarks(view.state, markdown)).toContain("1. ");
		}
		for (const at of [nested, nested + 2, nested + 4]) {
			moveTo(view, at);
			expect(hiddenMarks(view.state, markdown)).toContain("- ");
			expect(hiddenMarks(view.state, markdown)).not.toContain("1. ");
			expect(hiddenMarks(view.state, markdown)).not.toContain("  ");
		}
	});

	it("draws bullets for bullet items and the written number for ordered ones, indented by depth, and drops the widget while its marker shows", () => {
		const text = "Plan\n- one\n  * two\n    + three\n7) seven\n10. ten\n\nend";
		const { view, markdown } = editor(text);
		expect(placedWidgets(view.state, markdown)).toEqual([
			["marker:0:\u2022", text.indexOf("one"), -1],
			["marker:1:\u2022", text.indexOf("two"), -1],
			["marker:2:\u2022", text.indexOf("three"), -1],
			["marker:0:7)", text.indexOf("seven"), -1],
			["marker:0:10.", text.indexOf("ten"), -1],
		]);
		moveTo(view, text.indexOf("* two"));
		expect(placedWidgets(view.state, markdown).map(([key]) => key)).toEqual([
			"marker:0:\u2022",
			"marker:2:\u2022",
			"marker:0:7)",
			"marker:0:10.",
		]);
		expect(readComposerDoc(view.state.doc).text).toBe(text);
	});

	it("hangs each list item's wrapped and continuing lines at its text, by depth, in its own block, live only", () => {
		const text = "Plan\n- one\n  more\n  1. two\n- [ ] three\n\nend";
		const { view, markdown } = editor(text);
		const hanging = () =>
			decorations(view.state, markdown)
				.filter((decoration) => decoration.from !== decoration.to && !("hidden" in decoration.spec))
				.map((decoration) => [
					view.state.doc.nodeAt(decoration.from)?.textContent,
					(decoration as unknown as { type: { attrs: { class?: string } } }).type.attrs.class,
				])
				.filter(([, className]) => className?.includes("hanging"));
		const expected = [
			["- one\n  more", "indent-[20px_hanging]"],
			["  1. two", "indent-[40px_hanging]"],
			["- [ ] three", "indent-[20px_hanging]"],
		];
		expect(hanging()).toEqual(expected);
		moveTo(view, text.indexOf("1. two"));
		expect(hanging()).toEqual(expected);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		expect(hanging()).toEqual([]);
	});

	it("hangs only an item that starts its own block, never a quoted item's block or the lines after it", () => {
		const hanging = (text: string) => {
			const { view, markdown } = editor(text, 0);
			view.dispatch(setComposerFocus(view.state.tr, false));
			return decorations(view.state, markdown)
				.filter((decoration) =>
					(
						decoration as unknown as { type: { attrs?: { class?: string } } }
					).type.attrs?.class?.includes("hanging"),
				)
				.map((decoration) => view.state.doc.nodeAt(decoration.from)?.textContent);
		};
		expect(hanging("> - quoted item\n\nA plain paragraph")).toEqual([]);
		expect(hanging("- a\n> - b\nplain")).toEqual(["- a"]);
		expect(hanging("  - nested\nmore")).toEqual(["  - nested\nmore"]);
	});

	it("gives each item it draws its own hanging block when inline code holds a dollar pair, \\( or \\[, and keeps a formula's lines with the item it continues", () => {
		const drawn = (text: string) => {
			const { view, markdown } = editor(text, 0);
			view.dispatch(setComposerFocus(view.state.tr, false));
			const hung = decorations(view.state, markdown)
				.filter((decoration) =>
					(
						decoration as unknown as { type: { attrs?: { class?: string } } }
					).type.attrs?.class?.includes("hanging"),
				)
				.map((decoration) => view.state.doc.nodeAt(decoration.from)?.textContent);
			const items = markdownSpans({ text, chips: [] })
				.spans.filter((span) => span.kind === "item" || span.kind === "task")
				.map((span) => text.slice(text.lastIndexOf("\n", span.from - 1) + 1, span.from + 1));
			return { hung, items };
		};
		const pid = "Use `$$` for the PID:\n1. run `echo $$`\n2. then `kill $$`";
		const tex = "- write `\\(` or `\\[`\n- then `\\)` or `\\]`";
		for (const [text, hung, items] of [
			["- run `echo $$`\n- then `kill $$`", ["- run `echo $$`", "- then `kill $$`"], ["-", "-"]],
			[pid, ["1. run `echo $$`", "2. then `kill $$`"], ["1", "2"]],
			["- set `$$HOME`\n  - and `$$PATH`", ["- set `$$HOME`", "  - and `$$PATH`"], ["-", "  -"]],
			[tex, tex.split("\n"), ["-", "-"]],
			["- a `x $$\n  - b $$`", ["- a `x $$\n  - b $$`"], ["-"]],
			["Para `x $$a\n- b$$ `\n- c", ["- c"], ["-"]],
			["- `x` $$a\n- b$$", ["- `x` $$a\n- b$$"], ["-"]],
		] as const) {
			expect(drawn(text)).toEqual({ hung: [...hung], items: [...items] });
		}
	});

	it("draws a formula holding plus and minus lines as a formula, with no item markers, hidden marks or hanging, the caret inside or outside it", () => {
		const text = "Loss:\n$$\nL = a\n  + b\n  - c\n$$\n\nend";
		const { view, markdown } = editor(text);
		let blocks = 0;
		view.state.doc.forEach(() => {
			blocks++;
		});
		expect(blocks).toBe(1);
		const block = text.indexOf("$$\nL");
		const formula = text.slice(block + 2, text.indexOf("$$\n\nend"));
		expect(placedWidgets(view.state, markdown)).toEqual([
			["anchor:start", block, 1],
			[`math:B:${formula}`, text.indexOf("\n\nend"), -1],
		]);
		const lineClasses = () =>
			decorations(view.state, markdown)
				.map(
					(decoration) =>
						(decoration as unknown as { type: { attrs?: { class?: string } } }).type.attrs?.class,
				)
				.filter((className) => className?.includes("hanging"));
		expect(lineClasses()).toEqual([]);
		moveTo(view, text.indexOf("+ b") + 2);
		expect(placedWidgets(view.state, markdown)).toEqual([]);
		expect(hiddenMarks(view.state, markdown)).toEqual([]);
		expect(lineClasses()).toEqual([]);
		expect(readComposerDoc(view.state.doc).text).toBe(text);
	});

	it("shows every construct finished when the field loses focus, and reveals the caret's fragment again on focus", () => {
		const text = "a **bold** b\n## Head\n\nend";
		const { view, markdown } = editor(text, text.indexOf("bold") + 1);
		expect(hiddenMarks(view.state, markdown)).toEqual(["## "]);
		view.dispatch(setComposerFocus(view.state.tr, false));
		expect(revealRange(view.state)).toBeNull();
		expect(hiddenMarks(view.state, markdown)).toEqual(["**", "**", "## "]);
		expect(selection(view.state)).toEqual({
			anchor: text.indexOf("bold") + 1,
			head: text.indexOf("bold") + 1,
		});
		view.dispatch(setComposerFocus(view.state.tr, true));
		expect(hiddenMarks(view.state, markdown)).toEqual(["## "]);
	});

	it("renders a complete formula with the caret right after it: a display formula mid-sentence keeps display style inline, one on its own lines is a block, and the widget follows the hidden source", () => {
		const text = "vs $$\\frac{1}{2}$$ end\n$$\nx^2\n$$\n\\(a\\) last $$y$$";
		const { view, markdown } = editor(text);
		expect(placedWidgets(view.state, markdown)).toEqual([
			["math:D:\\frac{1}{2}", text.indexOf(" end"), -1],
			["anchor:start", text.indexOf("$$\nx^2"), 1],
			["math:B:\nx^2\n", text.indexOf("\n\\(a"), -1],
			["anchor:start", text.indexOf("\\(a"), 1],
			["math:I:a", text.indexOf(" last"), -1],
			["math:D:y", text.length, -1],
		]);
		moveTo(view, text.length - 2);
		expect(placedWidgets(view.state, markdown).map(([key]) => key)).not.toContain("math:D:y");
	});

	it("fences hidden syntax with zero-width anchors: one after each hidden closing run, however many constructs close there, and one before an opening run at a line start", () => {
		const text = "**Bold** start\nmid `c` and *em*\nsay **bold _em_** ok\n\nend";
		const { view, markdown } = editor(text);
		expect(placedWidgets(view.state, markdown)).toEqual([
			["anchor:start", 0, 1],
			["anchor:end", "**Bold**".length, -1],
			["anchor:end", text.indexOf(" and"), -1],
			["anchor:end", text.indexOf("\nsay"), -1],
			["anchor:end", text.indexOf(" ok"), -1],
		]);
		moveTo(view, 3);
		expect(placedWidgets(view.state, markdown).map(([, at]) => at)).toEqual([
			text.indexOf(" and"),
			text.indexOf("\nsay"),
			text.indexOf(" ok"),
		]);
		moveTo(view, text.indexOf("bold") + 1);
		expect(placedWidgets(view.state, markdown).map(([, at]) => at)).toEqual([
			0,
			"**Bold**".length,
			text.indexOf(" and"),
			text.indexOf("\nsay"),
			text.indexOf("_**") + 1,
		]);
	});

	it("steps into a rendered construct across its hidden syntax with an arrow key, Backspace or Delete, changing no text", () => {
		const text = "a **bold** b $$x^2$$ c\n- item\n\nend";
		const at = (offset: number) => ({ anchor: offset, head: offset });
		const field = editor(text, text.indexOf(" b"));
		const { view } = field;
		expect(press(field, "ArrowLeft")).toBe(true);
		expect(selection(view.state)).toEqual(at(text.indexOf("**", 4)));
		moveTo(view, text.indexOf(" b"));
		expect(press(field, "Backspace")).toBe(true);
		expect(selection(view.state)).toEqual(at(text.indexOf("**", 4)));
		moveTo(view, text.indexOf("**"));
		expect(press(field, "ArrowRight")).toBe(true);
		expect(selection(view.state)).toEqual(at(text.indexOf("bold")));
		moveTo(view, text.indexOf("**"));
		expect(press(field, "Delete")).toBe(true);
		expect(selection(view.state)).toEqual(at(text.indexOf("bold")));
		moveTo(view, text.indexOf(" c"));
		expect(press(field, "ArrowLeft", { shiftKey: true })).toBe(true);
		expect(selection(view.state)).toEqual({
			anchor: text.indexOf(" c"),
			head: text.indexOf(" c") - 2,
		});
		moveTo(view, text.indexOf(" c"));
		expect(press(field, "Backspace")).toBe(true);
		expect(selection(view.state)).toEqual(at(text.indexOf(" c") - 2));
		moveTo(view, text.indexOf("$$"));
		expect(press(field, "ArrowRight")).toBe(true);
		expect(selection(view.state)).toEqual(at(text.indexOf("x^2")));
		moveTo(view, text.indexOf("item"));
		expect(press(field, "ArrowLeft")).toBe(true);
		expect(selection(view.state)).toEqual(at(text.indexOf("- item")));
		for (const [offset, key, modifiers] of [
			[text.indexOf("bold") + 2, "ArrowLeft", {}],
			[text.indexOf(" b") + 1, "ArrowLeft", {}],
			[text.indexOf(" b"), "ArrowLeft", { altKey: true }],
			[text.indexOf(" b"), "ArrowRight", {}],
		] as const) {
			moveTo(view, offset);
			expect(press(field, key, modifiers)).toBe(false);
		}
		expect(readComposerDoc(view.state.doc).text).toBe(text);
	});
});

describe("Backspace at a list item's text", () => {
	const text = (view: { state: EditorState }) => readComposerDoc(view.state.doc).text;
	const caret = (view: { state: EditorState }) =>
		toTextOffset(view.state.doc, view.state.selection.head);

	it("through the keymap removes the marker of a new item, and the next Backspace joins the line above", () => {
		const field = editor("- first\n- ");
		expect(keydown(field, "Backspace")).toBe(true);
		expect([text(field.view), caret(field.view)]).toEqual(["- first\n", 8]);
		expect(keydown(field, "Backspace")).toBe(true);
		expect([text(field.view), caret(field.view)]).toEqual(["- first", 7]);
	});

	it("removes exactly a bullet, number, task box or nested marker, keeping the text, its line and the quote, as one undo step", () => {
		for (const [source, word, expected] of [
			["- first\n- second", "second", "- first\nsecond"],
			["intro\n- [ ] task **b**\n\nend", "task", "intro\ntask **b**\n\nend"],
			["- a\n  * nested\n\nend", "nested", "- a\n  nested\n\nend"],
			["7) seven\n\nend", "seven", "seven\n\nend"],
			["> - quoted\n\nend", "quoted", "> quoted\n\nend"],
		] as const) {
			const field = editor(source, source.indexOf(word));
			const { view } = field;
			expect(keydown(field, "Backspace")).toBe(true);
			const at = expected.indexOf(word);
			expect([text(view), caret(view)]).toEqual([expected, at]);
			view.dispatch(view.state.tr.insertText("x"));
			expect(text(view)).toBe(`${expected.slice(0, at)}x${expected.slice(at)}`);
			undo(view.state, view.dispatch);
			expect(text(view)).toBe(expected);
			undo(view.state, view.dispatch);
			expect(text(view)).toBe(source);
			redo(view.state, view.dispatch);
			expect(text(view)).toBe(expected);
		}
	});

	it("leaves ArrowLeft stepping to the line start, and revealed source and off mode to the browser", () => {
		const source = "- first\n- second";
		const field = editor(source, source.indexOf("second"));
		const { view } = field;
		expect(keydown(field, "ArrowLeft")).toBe(true);
		expect(caret(view)).toBe(source.indexOf("- second"));
		moveTo(view, source.indexOf("- second") + 1);
		expect(keydown(field, "Backspace")).toBe(false);
		view.dispatch(setLiveMarkdown(view.state.tr, false));
		moveTo(view, source.indexOf("second"));
		expect(keydown(field, "Backspace")).toBe(false);
		expect(text(view)).toBe(source);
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
			get listeners() {
				return listeners.filter((entry) => !entry.type.startsWith("pointer"));
			},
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

	it("shows nothing revealed while blurred, also through a press that focuses the field, until the press lands", () => {
		const p = pointer(source, source.indexOf("bold") + 1);
		expect(p.hidden()).toEqual([]);
		p.view.dispatch(setComposerFocus(p.view.state.tr, false));
		expect(p.range()).toBeNull();
		expect(p.hidden()).toEqual(["**", "**"]);
		p.down(1);
		p.view.dispatch(setComposerFocus(p.view.state.tr, true));
		moveTo(p.view, 2);
		expect(p.range()).toBeNull();
		expect(p.hidden()).toEqual(["**", "**"]);
		p.fire("mouseup", { detail: 1 });
		p.elapse();
		expect(p.range()).toEqual(p.selected());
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
