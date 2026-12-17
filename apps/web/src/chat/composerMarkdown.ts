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
import { chipText, isComposerChip, readComposerDoc, toDocPos } from "./composerSource";
import { awaitingStructure, isLiveMarkdown, landsClick, revealRange } from "./composerStructure";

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
const TYPESET = new Set<MarkdownKind>(["heading", "strong", "code", "footnote", "math"]);
const NOTE_DEFINITION = /^ {0,3}\[\^([^[\]\n]{1,200})\]:/;
const LINK_DEFINITION =
	/^ {0,3}\[([^[\]\n]{1,200})\]:[ \t]*(?:<[^<>\n]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*$/;
const LABEL = /\[(\^?)([^[\]\n]{1,200})\]/g;
const UNCACHED: GfmParser = { parse: parseGfm, peek: () => undefined, sweep() {} };
const derived = new WeakMap<GfmRoot, Derived>();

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
	const visit = (node: MdNode) => {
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
				out.push({
					kind: task ? "task" : "item",
					from,
					to: zone,
					marks: marked(from, zone, task),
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
		for (const child of kids) visit(child);
	};
	for (const child of root.children) visit(child);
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
	edge: number | null;
	decorations: DecorationSet;
}

const NONE: readonly number[] = [];
const markdownKey = new PluginKey<MarkdownState>("composerMarkdown");
const schedulers = new WeakMap<EditorView, () => void>();

const RULE_CLASS =
	"relative inline-block w-full text-transparent after:pointer-events-none after:absolute after:inset-x-0 after:top-1/2 after:border-border-default after:border-t";
const QUOTE_RULE = "border-border-default border-l-2 pl-8 box-decoration-clone";
const TASK_CLASS =
	"relative mr-4 inline-block size-12 cursor-pointer rounded-xs border align-middle after:absolute after:top-px after:left-[3px] after:h-6 after:w-4 after:rotate-45 after:border-current after:border-r-2 after:border-b-2";
const TASK_TONE = {
	on: "border-primary bg-primary text-text-on-primary",
	off: "border-text-muted bg-transparent text-transparent",
};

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

function atLineEnd(state: EditorState, pos: number): boolean {
	const $pos = state.doc.resolve(pos);
	return (
		$pos.parent.isTextblock && (pos === $pos.end() || state.doc.textBetween(pos, pos + 1) === "\n")
	);
}

function heldLineEnd(state: EditorState): number | null {
	const { selection } = state;
	const { from, to } = revealRange(state);
	const { head } = selection;
	if (!(selection instanceof TextSelection) || (from <= head && head <= to)) return null;
	return atLineEnd(state, head) ? head : null;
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

function revealedSpans(state: EditorState, model: Model): readonly number[] {
	const { from, to } = revealRange(state);
	const shown: number[] = [];
	model.placed.forEach((placed, index) => {
		if (placed.lineFrom <= to && from <= placed.lineTo) shown.push(index);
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

function taskWidget(checked: boolean, label: string) {
	return (view: EditorView, getPos: () => number | undefined) => {
		const box = view.dom.ownerDocument.createElement("span");
		box.contentEditable = "false";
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
			const tr = toggleComposerTask(view.state, pos);
			if (!tr) return;
			view.dispatch(closeHistory(tr));
			view.dispatch(closeHistory(view.state.tr));
		});
		return box;
	};
}

function mathWidget(deps: ComposerMathDeps, formula: string, block: boolean) {
	return (view: EditorView, getPos: () => number | undefined) => {
		const box = view.dom.ownerDocument.createElement("span");
		box.contentEditable = "false";
		box.dataset.composerMath = "";
		box.className = block
			? "inline-block w-full cursor-text text-center"
			: "inline-block cursor-text align-middle";
		deps.renderer()?.render(formula, block, box);
		box.addEventListener("mousedown", (event) => event.preventDefault());
		box.addEventListener("click", (event) => {
			event.preventDefault();
			const pos = getPos();
			if (pos === undefined) return;
			view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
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

function buildDecorations(
	state: EditorState,
	model: Model,
	revealed: readonly number[],
	live: boolean,
	math: { deps: ComposerMathDeps; valid: (formula: string, block: boolean) => boolean },
	tail: Range | null,
): DecorationSet {
	const shown = new Set(revealed);
	const inTail = (from: number, to: number) => !!tail && tail.from <= from && to <= tail.to;
	const decorations: Decoration[] = [];
	const tasks: { box: number; checked: boolean; from: number; to: number }[] = [];
	const renderer = live ? math.deps.renderer() : null;
	const literal = longTextblocks(state.doc);
	let formulasShown = 0;
	model.placed.forEach((placed, index) => {
		const { span, from, to } = placed;
		if (from >= to || literal.some((range) => range.from < to && from < range.to)) return;
		const idle = live && !shown.has(index);
		decorations.push(
			Decoration.inline(from, to, { class: styleOf(span, idle), "data-markdown": span.kind }),
		);
		if (!live) return;
		for (const mark of placed.marks) {
			const hidden = idle && mark.hide && !inTail(mark.from, mark.to);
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
		if (span.kind === "task" && placed.box !== null)
			tasks.push({ box: placed.box, checked: span.checked === true, from: to, to: placed.lineTo });
		const formula = span.formula ?? "";
		const block = span.display === true && ownsLines(span);
		if (
			span.kind === "math" &&
			renderer &&
			formulasShown < MATH_LIMIT &&
			formula.length <= FORMULA_LIMIT &&
			math.valid(formula, block) &&
			!inTail(from, to)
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
				Decoration.widget(from, mathWidget(math.deps, formula, block), {
					key: `math:${block ? "D" : "I"}:${formula}`,
					side: -1,
					ignoreSelection: true,
					stopEvent: () => true,
				}),
			);
		}
	});
	const hidden = tasks.length
		? decorations
				.filter((decoration) => decoration.spec.hidden === true)
				.sort((a, b) => a.from - b.from)
		: [];
	let first = 0;
	for (const task of tasks.sort((a, b) => a.from - b.from)) {
		while ((hidden[first]?.to ?? Number.POSITIVE_INFINITY) <= task.from) first++;
		const label = taskLabel(state.doc, task.from, task.to, hidden, first);
		decorations.push(
			Decoration.widget(task.box, taskWidget(task.checked, label), {
				key: `task:${task.checked}:${label}`,
				side: -1,
				ignoreSelection: true,
				stopEvent: () => true,
			}),
		);
	}
	return DecorationSet.create(state.doc, decorations);
}

function decorate(
	state: EditorState,
	model: Model,
	revealed: readonly number[],
	live: boolean,
	math: { deps: ComposerMathDeps; valid: (formula: string, block: boolean) => boolean },
	edge: number | null,
): DecorationSet {
	const decorations = buildDecorations(state, model, revealed, live, math, null);
	if (edge === null) return decorations;
	const from = hiddenReach(decorations, edge, -1);
	return from < edge
		? buildDecorations(state, model, revealed, live, math, { from, to: edge })
		: decorations;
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

function hiddenLineEnd(state: EditorState, decorations: DecorationSet, pos: number): number | null {
	const $pos = state.doc.resolve(pos);
	if (!$pos.parent.isTextblock) return null;
	const reach = hiddenReach(decorations, pos, 1);
	return reach > pos && reach <= $pos.end() && atLineEnd(state, reach) ? reach : null;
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
				const edge = live ? heldLineEnd(state) : null;
				return {
					model,
					since: null,
					suppressed: false,
					live,
					revealed,
					edge,
					decorations: decorate(state, model, revealed, live, math, edge),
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
				const edge = live ? heldLineEnd(state) : null;
				const changed =
					model !== value.model ||
					live !== value.live ||
					meta === "math" ||
					edge !== value.edge ||
					!sameIndexes(revealed, value.revealed);
				if (!changed) return suppressed === value.suppressed ? value : { ...value, suppressed };
				return {
					model,
					since: null,
					suppressed,
					live,
					revealed,
					edge,
					decorations: decorate(state, model, revealed, live, math, edge),
				};
			},
		},
		appendTransaction(transactions, before, state) {
			if (before.doc !== state.doc || !transactions.some(landsClick)) return null;
			const value = markdownKey.getState(before);
			const { selection } = state;
			if (!value?.live || value.suppressed || !selection.empty) return null;
			if (!(selection instanceof TextSelection)) return null;
			const end = hiddenLineEnd(state, value.decorations, selection.head);
			if (end === null) return null;
			return state.tr
				.setSelection(TextSelection.create(state.doc, end))
				.setMeta("addToHistory", false);
		},
		props: {
			decorations(state) {
				const value = markdownKey.getState(state);
				return value && !value.suppressed ? value.decorations : DecorationSet.empty;
			},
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
				} else if (refresh) dispatchWithNativeSelection(view, tr.setMeta(markdownKey, "math"));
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
