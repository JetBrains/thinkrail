import { t as translate } from "@thinkrail/locales/react";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
	type EditorState,
	Plugin,
	PluginKey,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { type Mappable, Mapping } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { isLongTextblock } from "./composerChunks";
import type { ComposerDraft } from "./composerDraft";
import {
	CHIP_PLACEHOLDER,
	type ComposerSourceLine,
	composerFences,
	placeholderSource,
	sourceLines,
} from "./composerFence";
import {
	type ComposerRun,
	composerRuns,
	type GfmParser,
	type GfmRoot,
	gfmParser,
	parseGfm,
} from "./composerGfm";
import { COMPOSER_STRUCTURE } from "./composerHistory";
import { toggleComposerTask } from "./composerList";
import { type ComposerMathDeps, composerMath } from "./composerMath";
import { dispatchWithNativeSelection } from "./composerNativeSelection";
import {
	COMPOSER_LINE,
	chipText,
	isComposerChip,
	readComposerDoc,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import { awaitingStructure, isLiveMarkdown, revealRange } from "./composerStructure";

export type MarkdownKind =
	| "heading"
	| "strong"
	| "em"
	| "strike"
	| "code"
	| "link"
	| "quote"
	| "rule"
	| "item"
	| "task"
	| "footnote"
	| "note"
	| "math";

export interface MarkdownMark {
	from: number;
	to: number;
	hide: boolean;
}

export interface MarkdownSpan {
	kind: MarkdownKind;
	from: number;
	to: number;
	marks: readonly MarkdownMark[];
	line: { from: number; to: number };
	typeset: boolean;
	level?: number;
	checked?: boolean;
	box?: number;
	formula?: string;
	display?: boolean;
}

export interface MarkdownPending {
	source: string;
	from: number;
	to: number;
}

export interface MarkdownPass {
	spans: MarkdownSpan[];
	pending: MarkdownPending[];
}

export interface MarkdownConstruct {
	kind: MarkdownKind;
	from: number;
	to: number;
	marks: readonly { from: number; to: number }[];
}

type MdNode = GfmRoot["children"][number];
type Range = { from: number; to: number };
type Raw = Omit<MarkdownSpan, "line" | "typeset"> & { ref?: string };

interface Derived {
	raws: readonly Raw[];
	defines: readonly string[];
}

interface Definitions {
	notes: Set<string>;
	links: Set<string>;
}

export const MARKDOWN_SYNC_UNITS = 1_000;
const SLICE_UNITS = 4_000;
const RUN_LIMIT = 4_000;
const VISIBLE_LIMIT = 16_000;
const RUN_COUNT = 200;
const ATTENTION_LIMIT = 1_000;
const SPAN_LIMIT = 1_000;
const FORMULA_LIMIT = 2_000;
const MATH_LIMIT = 64;
const TASK_LABEL_UNITS = 80;
const TASK_LABEL_SCAN = 1_000;
const INLINE = new Set<MarkdownKind>(["strong", "em", "strike", "code", "link", "footnote"]);
const LINE_KINDS = new Set<MarkdownKind>(["heading", "quote", "rule", "note"]);
const PREFIX_KINDS = new Set<MarkdownKind>(["item", "task"]);
const TYPESET = new Set<MarkdownKind>(["heading", "strong", "code", "footnote", "math"]);
const NOTE_DEFINITION = /^ {0,3}\[\^([^[\]\n]{1,200})\]:/;
const LINK_DEFINITION =
	/^ {0,3}\[([^[\]\n]{1,200})\]:[ \t]*(?:<[^<>\n]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*$/;
const LABEL = /\[(\^?)([^[\]\n]{1,200})\]/g;
const UNCACHED: GfmParser = { parse: parseGfm, peek: () => undefined, sweep() {} };
const derived = new WeakMap<GfmRoot, Derived>();
const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });

function offset(node: MdNode, edge: "start" | "end"): number | undefined {
	return node.position?.[edge].offset;
}

function childrenOf(node: MdNode): readonly MdNode[] {
	return "children" in node ? node.children : [];
}

function lineEndIn(body: string, at: number): number {
	const end = body.indexOf("\n", at);
	return end < 0 ? body.length : end;
}

function lineStartIn(body: string, at: number): number {
	return body.lastIndexOf("\n", at - 1) + 1;
}

function marked(from: number, to: number, hide: boolean): MarkdownMark[] {
	return from < to ? [{ from, to, hide }] : [];
}

function quoteLines(body: string, from: number, to: number, out: Raw[]): void {
	const column = from - lineStartIn(body, from);
	let line = lineStartIn(body, from);
	while (line < to) {
		const end = Math.min(lineEndIn(body, line), to);
		let at = line + Math.min(column, end - line);
		while (at < end && (body[at] === " " || body[at] === "\t")) at++;
		if (body[at] !== ">") {
			at = line;
			while (at < end && (body[at] === " " || body[at] === "\t")) at++;
		}
		const marker = body[at] === ">";
		const close = marker && (body[at + 1] === " " || body[at + 1] === "\t") ? at + 2 : at + 1;
		if (at < end)
			out.push({
				kind: "quote",
				from: at,
				to: end,
				marks: marker ? [{ from: at, to: close, hide: true }] : [],
			});
		line = end + 1;
	}
}

function collect(
	root: GfmRoot,
	body: string,
	out: Raw[],
	guarded: Range[],
	defines: string[],
): void {
	const visit = (node: MdNode, depth: number) => {
		const from = offset(node, "start");
		const to = offset(node, "end");
		if (from === undefined || to === undefined || from >= body.length) return;
		const kids = childrenOf(node);
		const first = kids[0];
		const last = kids.at(-1);
		const inner: [number, number] | null =
			first && last ? [offset(first, "start") ?? from, offset(last, "end") ?? to] : null;
		const span = (kind: MarkdownKind, marks: MarkdownMark[], extra: Partial<Raw> = {}) =>
			out.push({ kind, from, to, marks, ...extra });
		const edges = (kind: MarkdownKind) => {
			if (inner) span(kind, [...marked(from, inner[0], true), ...marked(inner[1], to, true)]);
		};
		switch (node.type) {
			case "heading": {
				const atx = body[from] === "#";
				span(
					"heading",
					inner
						? [...marked(from, inner[0], atx), ...marked(inner[1], to, atx)]
						: marked(from, to, false),
					{ level: node.depth },
				);
				break;
			}
			case "blockquote":
				quoteLines(body, from, to, out);
				break;
			case "thematicBreak":
				span("rule", []);
				break;
			case "listItem": {
				const lead =
					first && typeof node.checked === "boolean" ? (childrenOf(first)[0] ?? first) : first;
				const zone = Math.min(lead ? (offset(lead, "start") ?? to) : to, lineEndIn(body, from));
				const box = body.indexOf("[", from);
				const task = typeof node.checked === "boolean" && box >= from && box < zone;
				const start = lineStartIn(body, from);
				const indent = /^[ \t]*$/.test(body.slice(start, from)) ? marked(start, from, true) : [];
				out.push({
					kind: task ? "task" : "item",
					from,
					to: zone,
					marks: [...indent, ...marked(from, zone, true)],
					level: depth,
					...(task ? { checked: node.checked === true, box } : {}),
				});
				break;
			}
			case "strong":
				edges("strong");
				break;
			case "emphasis":
				edges("em");
				break;
			case "delete":
				edges("strike");
				break;
			case "inlineCode": {
				let run = 0;
				while (body[from + run] === "`") run++;
				span("code", [...marked(from, from + run, true), ...marked(to - run, to, true)]);
				guarded.push({ from, to });
				return;
			}
			case "link":
			case "linkReference": {
				const lead = body[from];
				const ref = node.type === "linkReference" ? { ref: node.identifier } : {};
				if (lead === "<")
					span("link", [...marked(from, from + 1, true), ...marked(to - 1, to, true)], ref);
				else if (lead !== "[") span("link", [], ref);
				else if (inner)
					span("link", [...marked(from, inner[0], true), ...marked(inner[1], to, true)], ref);
				else span("link", marked(from, to, false), ref);
				guarded.push(lead === "[" && inner ? { from: inner[1], to } : { from, to });
				break;
			}
			case "image":
			case "imageReference":
				span(
					"link",
					marked(from, to, false),
					node.type === "imageReference" ? { ref: node.identifier } : {},
				);
				guarded.push({ from, to });
				return;
			case "footnoteReference":
				span("footnote", [...marked(from, from + 2, true), ...marked(to - 1, to, true)], {
					ref: `^${node.identifier}`,
				});
				return;
			case "footnoteDefinition": {
				const zone = Math.min(first ? (offset(first, "start") ?? to) : to, lineEndIn(body, from));
				out.push({ kind: "note", from, to: zone, marks: marked(from, zone, false) });
				defines.push(`^${node.identifier}`);
				break;
			}
			case "definition":
				defines.push(node.identifier);
				guarded.push({ from, to });
				return;
			case "code":
			case "html":
				guarded.push({ from, to });
				return;
		}
		for (const child of kids) visit(child, node.type === "listItem" ? depth + 1 : depth);
	};
	for (const child of root.children) visit(child, 0);
}

function escaped(body: string, at: number): boolean {
	let count = 0;
	while (at - 1 - count >= 0 && body[at - 1 - count] === "\\") count++;
	return count % 2 === 1;
}

function formulas(body: string, guarded: readonly Range[]): Raw[] {
	const out: Raw[] = [];
	const blocked = (from: number, to: number) =>
		guarded.some((range) => range.from < to && from < range.to);
	let at = 0;
	while (at < body.length - 1) {
		const lead = body[at];
		const next = body[at + 1];
		const bracket = lead === "\\" && (next === "(" || next === "[");
		if ((!bracket && !(lead === "$" && next === "$")) || escaped(body, at)) {
			at++;
			continue;
		}
		const close = !bracket ? "$$" : next === "(" ? "\\)" : "\\]";
		const limit = at + 2 + FORMULA_LIMIT;
		let end = body.indexOf(close, at + 2);
		while (end >= 0 && end < limit && escaped(body, end)) end = body.indexOf(close, end + 1);
		const formula = end >= 0 && end < limit ? body.slice(at + 2, end) : "";
		if (
			!formula.trim() ||
			/\n[ \t]*\n/.test(formula) ||
			formula.includes(CHIP_PLACEHOLDER) ||
			blocked(at, end + 2)
		) {
			at += 2;
			continue;
		}
		out.push({
			kind: "math",
			from: at,
			to: end + 2,
			marks: [
				{ from: at, to: at + 2, hide: false },
				{ from: end, to: end + 2, hide: false },
			],
			formula,
			display: next !== "(",
		});
		at = end + 2;
	}
	return out;
}

function constructsOf(root: GfmRoot, body: string): Derived {
	const known = derived.get(root);
	if (known) return known;
	const found: Raw[] = [];
	const guarded: Range[] = [];
	const defines: string[] = [];
	collect(root, body, found, guarded, defines);
	const math = formulas(body, guarded);
	const overlaps = (raw: Raw) =>
		math.some(
			(formula) =>
				formula.from < raw.to &&
				raw.from < formula.to &&
				(raw.from > formula.from || raw.to < formula.to),
		);
	const kept = [...found, ...math].filter(
		(raw) =>
			raw.to <= body.length &&
			!(
				INLINE.has(raw.kind) &&
				(overlaps(raw) || body.slice(raw.from, raw.to).includes(CHIP_PLACEHOLDER))
			),
	);
	const result = { raws: kept, defines };
	derived.set(root, result);
	return result;
}

function chunkRun(run: ComposerRun, lines: readonly ComposerSourceLine[]): ComposerRun[] {
	if (run.to - run.from <= RUN_LIMIT) return [run];
	const chunks: ComposerRun[] = [];
	let first = -1;
	const flush = (end: number) => {
		const head = lines[first];
		const tail = lines[end - 1];
		if (first >= 0 && head && tail)
			chunks.push({
				from: head.from,
				start: head.from,
				to: tail.to,
				firstLine: first,
				endLine: end,
			});
		first = -1;
	};
	for (let index = run.firstLine; index < run.endLine; index++) {
		const line = lines[index];
		if (!line) break;
		if (line.to - line.from > RUN_LIMIT) {
			flush(index);
			continue;
		}
		if (first >= 0 && line.to - (lines[first]?.from ?? line.from) > RUN_LIMIT) flush(index);
		if (first < 0) first = index;
	}
	flush(run.endLine);
	return chunks;
}

function label(text: string): string {
	return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function scanDefinitions(lines: readonly ComposerSourceLine[], found: Definitions): void {
	for (const { text } of lines) {
		if (!text.includes("]:")) continue;
		const note = NOTE_DEFINITION.exec(text)?.[1];
		if (note) found.notes.add(label(note));
		const link = note ? undefined : LINK_DEFINITION.exec(text)?.[1];
		if (link) found.links.add(label(link));
	}
}

function definitionSuffix(body: string, { notes, links }: Definitions): string {
	if (!notes.size && !links.size) return "";
	const cited = new Map<string, string>();
	for (const match of body.matchAll(LABEL)) {
		const [whole, caret, raw = ""] = match;
		if (body[match.index + whole.length] === ":") continue;
		const key = `${caret}${label(raw)}`;
		if (!cited.has(key) && (caret ? notes : links).has(label(raw)))
			cited.set(key, `[${caret}${raw}]: .`);
	}
	const lines = [...cited].sort(
		([a], [b]) => Number(a.startsWith("^")) - Number(b.startsWith("^")),
	);
	return lines.map(([, line]) => `\n\n${line}`).join("");
}

function attentionDense(body: string): boolean {
	let count = 0;
	for (let at = 0; at < body.length; at++) {
		const char = body.charCodeAt(at);
		if ((char === 42 || char === 95 || char === 126) && ++count > ATTENTION_LIMIT) return true;
	}
	return false;
}

function lineAt(lines: readonly ComposerSourceLine[], at: number): ComposerSourceLine | undefined {
	let low = 0;
	let high = lines.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((lines[mid]?.from ?? 0) <= at) low = mid;
		else high = mid - 1;
	}
	return lines[low];
}

export function markdownSpans(
	draft: ComposerDraft,
	parser: GfmParser = UNCACHED,
	syncLimit = Number.POSITIVE_INFINITY,
): MarkdownPass {
	const { text, toSource } = placeholderSource(draft);
	const fences = composerFences(text);
	const lines = sourceLines(text);
	const chunks: ComposerRun[] = [];
	const definitions: Definitions = { notes: new Set(), links: new Set() };
	let visible = VISIBLE_LIMIT;
	for (const run of composerRuns(text, fences, lines)) {
		if (visible <= 0 || chunks.length >= RUN_COUNT) break;
		for (const chunk of chunkRun(run, lines)) {
			const length = chunk.to - chunk.start;
			if (length > visible || chunks.length >= RUN_COUNT) {
				visible = 0;
				break;
			}
			visible -= length;
			chunks.push(chunk);
			scanDefinitions(lines.slice(chunk.firstLine, chunk.endLine), definitions);
		}
	}
	const raws: Raw[] = [];
	const pending: MarkdownPending[] = [];
	const defined = new Set<string>();
	let work = VISIBLE_LIMIT;
	let sync = syncLimit;
	for (const chunk of chunks) {
		if (raws.length >= SPAN_LIMIT) break;
		const body = text.slice(chunk.from, chunk.to);
		if (attentionDense(body)) continue;
		const source = body + definitionSuffix(body, definitions);
		if (source.length > work) break;
		work -= source.length;
		let root = parser.peek(source);
		if (!root && source.length <= sync) {
			sync -= source.length;
			root = parser.parse(source);
		}
		if (!root) {
			pending.push({ source, from: toSource(chunk.start), to: toSource(chunk.to) });
			continue;
		}
		const { raws: found, defines } = constructsOf(root, body);
		for (const id of defines) defined.add(id);
		const by = chunk.from;
		for (const raw of found) {
			if (raw.from + by < chunk.start) continue;
			raws.push({
				...raw,
				from: raw.from + by,
				to: raw.to + by,
				marks: raw.marks.map((mark) => ({ ...mark, from: mark.from + by, to: mark.to + by })),
				...(raw.box === undefined ? {} : { box: raw.box + by }),
			});
		}
	}
	const resolved = raws.filter((raw) => raw.ref === undefined || defined.has(raw.ref));
	resolved.sort((a, b) => a.from - b.from || b.to - a.to);
	const stack: Raw[] = [];
	const spans = resolved.slice(0, SPAN_LIMIT).map((raw): MarkdownSpan => {
		while (stack.length && (stack.at(-1)?.to ?? 0) <= raw.from) stack.pop();
		const typeset = !stack.some((outer) => TYPESET.has(outer.kind));
		stack.push(raw);
		const first = lineAt(lines, raw.from);
		const last = lineAt(lines, raw.to);
		return {
			...raw,
			from: toSource(raw.from),
			to: toSource(raw.to),
			marks: raw.marks.map((mark) => ({
				...mark,
				from: toSource(mark.from),
				to: toSource(mark.to),
			})),
			line: { from: toSource(first?.from ?? raw.from), to: toSource(last?.to ?? raw.to) },
			typeset,
			...(raw.box === undefined ? {} : { box: toSource(raw.box) }),
		};
	});
	return { spans, pending };
}

interface Placed {
	span: MarkdownSpan;
	from: number;
	to: number;
	marks: readonly MarkdownMark[];
	lineFrom: number;
	lineTo: number;
	box: number | null;
	stale: boolean;
}

interface Model {
	doc: PMNode;
	placed: readonly Placed[];
	pending: readonly MarkdownPending[];
}

interface MarkdownState {
	model: Model;
	since: Mapping | null;
	suppressed: boolean;
	live: boolean;
	revealed: readonly number[];
	decorations: DecorationSet;
}

const NONE: readonly number[] = [];
const markdownKey = new PluginKey<MarkdownState>("composerMarkdown");
const schedulers = new WeakMap<EditorView, () => void>();

const RULE_CLASS =
	"relative inline-block w-full text-transparent after:pointer-events-none after:absolute after:inset-x-0 after:top-1/2 after:border-border-default after:border-t";
const QUOTE_RULE = "border-border-default border-l-2 pl-8 box-decoration-clone";
const TASK_CLASS =
	"relative inline-block size-12 cursor-pointer rounded-xs border align-middle after:absolute after:top-px after:left-[3px] after:h-6 after:w-4 after:rotate-45 after:border-current after:border-r-2 after:border-b-2";
const TASK_TONE = {
	on: "border-primary bg-primary text-text-on-primary",
	off: "border-text-muted bg-transparent text-transparent",
};
const MARKER_CLASS =
	"inline-block select-none pr-6 text-right text-text-muted before:content-[attr(data-composer-marker)]";
const MARKER_WIDTH = ["min-w-20", "min-w-40", "min-w-60", "min-w-80", "min-w-100", "min-w-120"];
const HANGING = [
	"indent-[20px_hanging]",
	"indent-[40px_hanging]",
	"indent-[60px_hanging]",
	"indent-[80px_hanging]",
	"indent-[100px_hanging]",
	"indent-[120px_hanging]",
];
const BULLET = "\u2022";
const ANCHOR_CLASS = "inline-block h-[1em] w-px -mr-px";
const MATH_INLINE_CLASS =
	"inline-block cursor-pointer rounded-xs align-middle hover:bg-control-bg-hovered";
const MATH_BLOCK_CLASS =
	"inline-block w-full cursor-pointer rounded-xs py-4 text-center tr-heading-lg hover:bg-control-bg-hovered";

function typeface({ kind, level, typeset }: MarkdownSpan, idle: boolean): string {
	if (!typeset) return "";
	if (kind === "heading") return (level ?? 1) <= 2 ? "tr-heading-sm" : "tr-text-button";
	if (kind === "strong") return "tr-text-button";
	if (kind === "code" || kind === "math") return "tr-code-text";
	return kind === "footnote" && idle ? "tr-text-metadata" : "";
}

function styleOf(span: MarkdownSpan, idle: boolean): string {
	const tone: Record<MarkdownKind, string> = {
		heading: "",
		strong: "",
		em: "italic",
		strike: "line-through",
		code: "rounded-xs bg-container-elevated-bg",
		link: "text-primary underline underline-offset-2",
		quote: idle ? `text-text-muted ${QUOTE_RULE}` : "text-text-muted",
		rule: idle ? RULE_CLASS : "text-text-muted",
		item: "text-text-muted",
		task: "text-text-muted",
		footnote: idle ? "align-super text-primary" : "text-primary",
		note: "text-text-muted",
		math: "",
	};
	return [typeface(span, idle), tone[span.kind]].filter(Boolean).join(" ");
}

function carried(previous: Model, mapping: Mappable, ranges: readonly Range[], room: number) {
	const kept: Placed[] = [];
	for (const placed of previous.placed) {
		if (kept.length >= room) break;
		const from = mapping.map(placed.from, 1);
		const to = mapping.map(placed.to, -1);
		if (from >= to || !ranges.some((range) => range.from < to && from < range.to)) continue;
		const box = placed.box === null ? null : mapping.map(placed.box, 1);
		kept.push({
			...placed,
			from,
			to,
			marks: placed.marks
				.map((mark) => ({ ...mark, from: mapping.map(mark.from, 1), to: mapping.map(mark.to, -1) }))
				.filter((mark) => mark.from < mark.to),
			lineFrom: mapping.map(placed.lineFrom, -1),
			lineTo: mapping.map(placed.lineTo, 1),
			box,
			stale: true,
		});
	}
	return kept;
}

function placeModel(state: EditorState, previous: Model | null, mapping: Mappable | null): Model {
	const { doc, schema } = state;
	const parser = gfmParser(schema);
	if (!previous || previous.doc !== doc) parser.sweep();
	const { spans, pending } = markdownSpans(readComposerDoc(doc), parser, MARKDOWN_SYNC_UNITS);
	const start = (at: number) => toDocPos(doc, at, 1);
	const end = (at: number) => toDocPos(doc, at, -1);
	const placed: Placed[] = spans.map((span) => ({
		span,
		from: start(span.from),
		to: end(span.to),
		marks: span.marks.map((mark) => ({ ...mark, from: start(mark.from), to: end(mark.to) })),
		lineFrom: start(span.line.from),
		lineTo: end(span.line.to),
		box: span.box === undefined ? null : start(span.box),
		stale: false,
	}));
	const runs = pending.map((run) => ({ ...run, from: start(run.from), to: end(run.to) }));
	if (previous && mapping && runs.length)
		placed.push(...carried(previous, mapping, runs, SPAN_LIMIT - placed.length));
	return { doc, placed, pending: runs };
}

function hiddenReach(decorations: DecorationSet, pos: number, dir: 1 | -1): number {
	let reach = pos;
	for (;;) {
		const ends = decorations
			.find(reach, reach)
			.filter((decoration) => decoration.spec.hidden === true)
			.map((decoration) => (dir > 0 ? decoration.to : decoration.from));
		const next = dir > 0 ? Math.max(reach, ...ends) : Math.min(reach, ...ends);
		if (next === reach) return reach;
		reach = next;
	}
}

function reveals({ span, from, to, lineFrom, lineTo }: Placed, start: number, end: number) {
	if (LINE_KINDS.has(span.kind)) return lineFrom <= end && start <= lineTo;
	const prefix = PREFIX_KINDS.has(span.kind);
	if (start === end) return (prefix ? lineFrom <= start : from < start) && start < to;
	return start < to && (prefix ? lineFrom : from) < end;
}

function revealedSpans(state: EditorState, model: Model): readonly number[] {
	const range = revealRange(state);
	if (!range) return NONE;
	const shown: number[] = [];
	model.placed.forEach((placed, index) => {
		if (reveals(placed, range.from, range.to)) shown.push(index);
	});
	return shown.length ? shown : NONE;
}

function sameIndexes(a: readonly number[], b: readonly number[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

function taskLabel(
	doc: PMNode,
	from: number,
	to: number,
	hidden: readonly Range[],
	first: number,
): string {
	const end = Math.min(to, from + TASK_LABEL_SCAN);
	const shown = (start: number, stop: number) =>
		doc.textBetween(start, stop, "", (leaf) =>
			isComposerChip(leaf) && leaf.attrs.kind === "file" ? chipText(leaf) : "",
		);
	let text = "";
	let at = from;
	for (let index = first; index < hidden.length && at < end; index++) {
		const range = hidden[index];
		if (!range || range.to <= at) continue;
		if (range.from >= end) break;
		if (range.from > at) text += shown(at, range.from);
		at = range.to;
	}
	if (at < end) text += shown(at, end);
	const label = text.replace(/\s+/g, " ").trim();
	if (label.length <= TASK_LABEL_UNITS) return label;
	const cut = /[\uD800-\uDBFF]/.test(label[TASK_LABEL_UNITS - 1] ?? "")
		? TASK_LABEL_UNITS - 1
		: TASK_LABEL_UNITS;
	return `${label.slice(0, cut).trimEnd()}…`;
}

function markerBox(view: EditorView, level: number, marker: string): HTMLElement {
	const box = view.dom.ownerDocument.createElement("span");
	box.contentEditable = "false";
	box.dataset.composerMarker = marker;
	box.className = `${MARKER_CLASS} ${MARKER_WIDTH[Math.min(level, MARKER_WIDTH.length - 1)]}`;
	return box;
}

function listMarkerWidget(level: number, marker: string) {
	return (view: EditorView) => {
		const box = markerBox(view, level, marker);
		box.setAttribute("aria-hidden", "true");
		return box;
	};
}

function taskWidget(checked: boolean, label: string, level: number, boxOffset: number) {
	return (view: EditorView, getPos: () => number | undefined) => {
		const holder = markerBox(view, level, "");
		const box = view.dom.ownerDocument.createElement("span");
		box.dataset.composerTask = "";
		box.setAttribute("role", "checkbox");
		box.setAttribute("aria-checked", String(checked));
		box.setAttribute("aria-label", label || translate("chat.composer.markdown.taskUntitled"));
		box.className = `${TASK_CLASS} ${checked ? TASK_TONE.on : TASK_TONE.off}`;
		box.addEventListener("mousedown", (event) => event.preventDefault());
		box.addEventListener("click", (event) => {
			event.preventDefault();
			const pos = getPos();
			if (pos === undefined || !view.editable || view.dom.getAttribute("aria-readonly") === "true")
				return;
			const tr = toggleComposerTask(view.state, pos - boxOffset);
			if (!tr) return;
			view.dispatch(closeHistory(tr));
			view.dispatch(closeHistory(view.state.tr));
		});
		holder.append(box);
		return holder;
	};
}

function anchorWidget(view: EditorView): HTMLElement {
	const anchor = view.dom.ownerDocument.createElement("img");
	anchor.alt = "";
	anchor.draggable = false;
	anchor.dataset.composerAnchor = "";
	anchor.setAttribute("aria-hidden", "true");
	anchor.className = ANCHOR_CLASS;
	return anchor;
}

function mathWidget(deps: ComposerMathDeps, formula: string, display: boolean, block: boolean) {
	return (view: EditorView, getPos: () => number | undefined) => {
		const box = view.dom.ownerDocument.createElement("span");
		box.contentEditable = "false";
		box.dataset.composerMath = block ? "block" : "inline";
		box.className = block ? MATH_BLOCK_CLASS : MATH_INLINE_CLASS;
		deps.renderer()?.render(formula, display, box);
		box.addEventListener("mousedown", (event) => event.preventDefault());
		box.addEventListener("click", (event) => {
			event.preventDefault();
			const pos = getPos();
			if (pos === undefined) return;
			const { doc } = view.state;
			const inside = toTextOffset(doc, pos) - 2 - (formula.length - formula.trimEnd().length);
			view.dispatch(
				view.state.tr.setSelection(TextSelection.create(doc, toDocPos(doc, inside, -1))),
			);
			view.focus();
		});
		return box;
	};
}

function ownsLines(span: MarkdownSpan): boolean {
	return span.line.from === span.from && span.line.to === span.to;
}

function longTextblocks(doc: PMNode): Range[] {
	const ranges: Range[] = [];
	doc.descendants((node, pos) => {
		if (!node.isTextblock) return true;
		if (isLongTextblock(node)) ranges.push({ from: pos + 1, to: pos + 1 + node.content.size });
		return false;
	});
	return ranges;
}

function atLineStart(doc: PMNode, pos: number): boolean {
	return doc.resolve(pos).parentOffset === 0 || doc.textBetween(pos - 1, pos) === "\n";
}

function buildDecorations(
	state: EditorState,
	model: Model,
	revealed: readonly number[],
	live: boolean,
	math: { deps: ComposerMathDeps; valid: (formula: string, display: boolean) => boolean },
): DecorationSet {
	const shown = new Set(revealed);
	const { doc } = state;
	const decorations: Decoration[] = [];
	const tasks: {
		box: number;
		checked: boolean;
		from: number;
		to: number;
		level: number;
	}[] = [];
	const starts = new Set<number>();
	const closings = new Set<number>();
	const widgets = new Set<number>();
	const renderer = live ? math.deps.renderer() : null;
	const literal = longTextblocks(doc);
	let formulasShown = 0;
	model.placed.forEach((placed, index) => {
		const { span, from, to, marks } = placed;
		if (from >= to || literal.some((range) => range.from < to && from < range.to)) return;
		const idle = live && !shown.has(index);
		decorations.push(
			Decoration.inline(from, to, { class: styleOf(span, idle), "data-markdown": span.kind }),
		);
		if (!live) return;
		const level = span.level ?? 0;
		const $line = PREFIX_KINDS.has(span.kind) ? doc.resolve(placed.lineFrom) : null;
		if ($line?.depth === 1 && $line.parentOffset === 0 && $line.parent.type.name === COMPOSER_LINE)
			decorations.push(
				Decoration.node($line.before(), $line.after(), {
					class: HANGING[Math.min(level, HANGING.length - 1)] ?? "",
				}),
			);
		for (const mark of marks) {
			const hidden = idle && mark.hide;
			if (mark.from < mark.to)
				decorations.push(
					Decoration.inline(
						mark.from,
						mark.to,
						{ "data-markdown-mark": span.kind, class: hidden ? "hidden" : "text-text-muted" },
						{ mark: span.kind, hidden },
					),
				);
		}
		if (!idle) return;
		if (span.kind === "task" && placed.box !== null) {
			tasks.push({
				box: placed.box,
				checked: span.checked === true,
				from: to,
				to: placed.lineTo,
				level,
			});
			widgets.add(to);
		}
		if (span.kind === "item") {
			const marker = doc.textBetween(from, to).trim();
			const shownMarker = /^[-*+]$/.test(marker) ? BULLET : marker;
			decorations.push(
				Decoration.widget(to, listMarkerWidget(level, shownMarker), {
					key: `marker:${level}:${shownMarker}`,
					side: -1,
				}),
			);
			widgets.add(to);
		}
		const formula = span.formula ?? "";
		const display = span.display === true;
		const block = display && ownsLines(span);
		if (
			span.kind === "math" &&
			renderer &&
			formulasShown < MATH_LIMIT &&
			formula.length <= FORMULA_LIMIT &&
			math.valid(formula, display)
		) {
			formulasShown++;
			decorations.push(
				Decoration.inline(
					from,
					to,
					{ "data-markdown-mark": "math", class: "hidden" },
					{ mark: "math", hidden: true },
				),
			);
			decorations.push(
				Decoration.widget(to, mathWidget(math.deps, formula, display, block), {
					key: `math:${block ? "B" : display ? "D" : "I"}:${formula}`,
					side: -1,
					ignoreSelection: true,
					stopEvent: () => true,
				}),
			);
			widgets.add(to);
			if (atLineStart(doc, from)) starts.add(from);
			return;
		}
		const last = marks.at(-1);
		if (last?.hide && last.to === to) closings.add(to);
		const first = marks[0];
		const inline = !LINE_KINDS.has(span.kind) && !PREFIX_KINDS.has(span.kind);
		if (inline && first?.hide && first.from === from && atLineStart(doc, from)) starts.add(from);
	});
	const runs = decorations
		.filter((decoration) => decoration.spec.hidden === true)
		.sort((a, b) => a.from - b.from);
	let end = -1;
	runs.forEach((run, index) => {
		if (run.from > end || widgets.has(end)) end = run.from;
		end = Math.max(end, run.to);
		const next = runs[index + 1];
		const closes = !next || next.from > end || widgets.has(end);
		if (closes && closings.has(end) && !widgets.has(end))
			decorations.push(Decoration.widget(end, anchorWidget, { key: "anchor:end", side: -1 }));
	});
	for (const start of starts)
		decorations.push(Decoration.widget(start, anchorWidget, { key: "anchor:start", side: 1 }));
	const hidden = tasks.length
		? decorations
				.filter((decoration) => decoration.spec.hidden === true)
				.sort((a, b) => a.from - b.from)
		: [];
	let first = 0;
	for (const task of tasks.sort((a, b) => a.from - b.from)) {
		while ((hidden[first]?.to ?? Number.POSITIVE_INFINITY) <= task.from) first++;
		const label = taskLabel(doc, task.from, task.to, hidden, first);
		const offset = task.from - task.box;
		decorations.push(
			Decoration.widget(task.from, taskWidget(task.checked, label, task.level, offset), {
				key: `task:${task.checked}:${task.level}:${offset}:${label}`,
				side: -1,
				ignoreSelection: true,
				stopEvent: () => true,
			}),
		);
	}
	return DecorationSet.create(doc, decorations);
}

function joined(since: Mapping | null, mapping: Mapping): Mapping {
	return since ? new Mapping([...since.maps, ...mapping.maps]) : mapping;
}

function composing(tr: Transaction, state: EditorState): boolean {
	return (
		(typeof tr.getMeta("composition") === "number" && !tr.getMeta(COMPOSER_STRUCTURE)) ||
		awaitingStructure(state)
	);
}

export function suppressMarkdown(tr: Transaction, suppressed: boolean): Transaction {
	return tr.setMeta(markdownKey, { suppressed }).setMeta("addToHistory", false);
}

export function markdownSuppressed(state: EditorState): boolean {
	return markdownKey.getState(state)?.suppressed ?? false;
}

function constructs(
	state: EditorState,
	keep: (start: number, end: number) => boolean,
): readonly MarkdownConstruct[] {
	const found: MarkdownConstruct[] = [];
	for (const { span, from, to, marks, stale } of markdownKey.getState(state)?.model.placed ?? [])
		if (!stale && keep(from, to)) found.push({ kind: span.kind, from, to, marks });
	return found;
}

export function markdownAround(
	state: EditorState,
	from: number,
	to: number,
): readonly MarkdownConstruct[] {
	return constructs(state, (start, end) => start <= from && to <= end);
}

export function markdownOverlapping(
	state: EditorState,
	from: number,
	to: number,
): readonly MarkdownConstruct[] {
	return constructs(state, (start, end) =>
		from < to ? start < to && from < end : start < from && from < end,
	);
}

export function markdownCodeAt(state: EditorState, pos: number): Range | null {
	const code = constructs(state, (start, end) => start < pos && pos <= end).findLast(
		(construct) => construct.kind === "code",
	);
	return code ? { from: code.from, to: code.to } : null;
}

function stepTarget(state: EditorState, dir: -1 | 1): number | null {
	const value = markdownKey.getState(state);
	const { selection } = state;
	if (!value?.live || value.suppressed || !(selection instanceof TextSelection)) return null;
	const { head } = selection;
	if (hiddenReach(value.decorations, head, dir) === head) return null;
	const shown = new Set(value.revealed);
	let target: number | null = null;
	value.model.placed.forEach(({ span, from, to, marks, lineFrom, stale }, index) => {
		if (stale || shown.has(index) || LINE_KINDS.has(span.kind)) return;
		const prefix = PREFIX_KINDS.has(span.kind);
		const edge = dir < 0 ? marks.at(-1) : marks[0];
		let candidate: number | null = null;
		if (dir < 0 && to === head) candidate = prefix ? lineFrom : edge?.to === to ? edge.from : null;
		if (dir > 0 && from === head && !prefix && edge?.from === from) candidate = edge.to;
		if (
			candidate !== null &&
			(target === null || (dir < 0 ? candidate > target : candidate < target))
		)
			target = candidate;
	});
	return target;
}

function wordBeside(state: EditorState, pos: number, dir: -1 | 1): Range | null {
	const $pos = state.doc.resolve(pos);
	const { parent } = $pos;
	const text = parent.textBetween(0, parent.content.size, undefined, CHIP_PLACEHOLDER);
	const at = $pos.parentOffset;
	for (const { segment, index, isWordLike } of WORDS.segment(text)) {
		const end = index + segment.length;
		if (isWordLike && (dir < 0 ? end === at : index === at))
			return { from: $pos.start() + index, to: $pos.start() + end };
		if (index > at) break;
	}
	return null;
}

function selectWordBesideSyntax(view: EditorView, pos: number): boolean {
	const value = markdownKey.getState(view.state);
	if (!value?.live || value.suppressed || !view.state.doc.resolve(pos).parent.isTextblock)
		return false;
	const before = hiddenReach(value.decorations, pos, -1);
	const after = hiddenReach(value.decorations, pos, 1);
	const word =
		before < pos
			? wordBeside(view.state, before, -1)
			: after > pos
				? wordBeside(view.state, after, 1)
				: null;
	if (!word) return false;
	view.dispatch(
		view.state.tr.setSelection(TextSelection.create(view.state.doc, word.from, word.to)),
	);
	return true;
}

const STEP_KEYS: Record<string, -1 | 1> = {
	ArrowLeft: -1,
	Backspace: -1,
	ArrowRight: 1,
	Delete: 1,
};

function stepIntoSyntax(view: EditorView, event: KeyboardEvent): boolean {
	const dir = STEP_KEYS[event.key];
	if (!dir || view.composing || event.isComposing) return false;
	const arrow = event.key.startsWith("Arrow");
	const { selection } = view.state;
	if (arrow && (event.altKey || event.ctrlKey || event.metaKey)) return false;
	if (!selection.empty && !(arrow && event.shiftKey)) return false;
	const target = stepTarget(view.state, dir);
	if (target === null) return false;
	const anchor = arrow && event.shiftKey ? selection.anchor : target;
	const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, target));
	view.dispatch(tr.scrollIntoView());
	return true;
}

function hasLiveMath(state: EditorState): boolean {
	return (
		isLiveMarkdown(state) &&
		(markdownKey.getState(state)?.model.placed.some(({ span }) => span.kind === "math") ?? false)
	);
}

export function composerMarkdownPlugin(
	deps: ComposerMathDeps = composerMath,
): Plugin<MarkdownState> {
	let validity = new Map<string, boolean>();
	const valid = (formula: string, block: boolean) => {
		const key = `${block ? "D" : "I"}${formula}`;
		const known = validity.get(key);
		if (known !== undefined) return known;
		const result = deps.renderer()?.valid(formula, block) ?? false;
		validity.set(key, result);
		return result;
	};
	const sweepValidity = (model: Model) => {
		const kept = new Map<string, boolean>();
		for (const { span } of model.placed) {
			if (span.kind !== "math") continue;
			for (const key of [`D${span.formula}`, `I${span.formula}`]) {
				const known = validity.get(key);
				if (known !== undefined) kept.set(key, known);
			}
		}
		validity = kept;
	};
	const math = { deps, valid };
	return new Plugin<MarkdownState>({
		key: markdownKey,
		state: {
			init(_config, state) {
				const model = placeModel(state, null, null);
				const live = isLiveMarkdown(state);
				const revealed = live ? revealedSpans(state, model) : NONE;
				return {
					model,
					since: null,
					suppressed: false,
					live,
					revealed,
					decorations: buildDecorations(state, model, revealed, live, math),
				};
			},
			apply(tr, value, _before, state) {
				const meta: unknown = tr.getMeta(markdownKey);
				const suppressed =
					typeof meta === "object" && meta !== null && "suppressed" in meta
						? meta.suppressed === true
						: value.suppressed;
				if (composing(tr, state))
					return {
						...value,
						suppressed,
						since: tr.docChanged ? joined(value.since, tr.mapping) : value.since,
						decorations: tr.docChanged
							? value.decorations.map(tr.mapping, tr.doc)
							: value.decorations,
					};
				const rebuild = value.since !== null || value.model.doc !== state.doc || meta === "parsed";
				const model = rebuild
					? placeModel(state, value.model, joined(value.since, tr.mapping))
					: value.model;
				if (model !== value.model) sweepValidity(model);
				const live = isLiveMarkdown(state);
				const revealed = live ? revealedSpans(state, model) : NONE;
				const changed =
					model !== value.model ||
					live !== value.live ||
					meta === "math" ||
					!sameIndexes(revealed, value.revealed);
				if (!changed) return suppressed === value.suppressed ? value : { ...value, suppressed };
				return {
					model,
					since: null,
					suppressed,
					live,
					revealed,
					decorations: buildDecorations(state, model, revealed, live, math),
				};
			},
		},
		props: {
			decorations(state) {
				const value = markdownKey.getState(state);
				return value && !value.suppressed ? value.decorations : DecorationSet.empty;
			},
			handleKeyDown: stepIntoSyntax,
			handleDoubleClick: selectWordBesideSyntax,
			handleDOMEvents: {
				compositionend(view) {
					schedulers.get(view)?.();
					return false;
				},
			},
		},
		view(view) {
			const win = view.dom.ownerDocument.defaultView;
			let timer: number | null = null;
			let requested = false;
			let refresh = false;
			const pendingOf = () => markdownKey.getState(view.state)?.model.pending ?? [];
			const run = () => {
				timer = null;
				if (view.isDestroyed || view.composing) return;
				const tr = view.state.tr.setMeta("addToHistory", false);
				const pending = pendingOf();
				if (pending.length) {
					const parser = gfmParser(view.state.schema);
					let units = 0;
					for (const { source } of pending) {
						if (units && units + source.length > SLICE_UNITS) break;
						parser.parse(source);
						units += source.length;
					}
					dispatchWithNativeSelection(view, tr.setMeta(markdownKey, "parsed"));
				} else if (refresh) {
					if (view.hasFocus()) tr.scrollIntoView();
					dispatchWithNativeSelection(view, tr.setMeta(markdownKey, "math"));
				}
				refresh = false;
			};
			const schedule = () => {
				if (win && timer === null && (refresh || pendingOf().length))
					timer = win.setTimeout(run, 0);
			};
			const load = () => {
				if (requested || deps.renderer() || !hasLiveMath(view.state)) return;
				requested = true;
				deps.load();
			};
			const unsubscribe = deps.subscribe(() => {
				refresh = true;
				if (view.isDestroyed) return;
				if (view.composing) schedule();
				else run();
			});
			schedulers.set(view, schedule);
			schedule();
			load();
			return {
				update() {
					schedule();
					load();
				},
				destroy() {
					unsubscribe();
					schedulers.delete(view);
					if (timer !== null) win?.clearTimeout(timer);
					timer = null;
				},
			};
		},
	});
}
