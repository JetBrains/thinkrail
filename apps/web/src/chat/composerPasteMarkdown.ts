import type {
	BlockContent,
	Code,
	DefinitionContent,
	List,
	ListItem,
	Nodes,
	PhrasingContent,
	Root,
	RootContent,
	Table,
	TableCell,
	TableRow,
	Text,
} from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import { type Handle, type Options, toMarkdown } from "mdast-util-to-markdown";
import { type DefaultTreeAdapterTypes, parse } from "parse5";
import { parseGfm } from "./composerGfm";

type HtmlNode = DefaultTreeAdapterTypes.ChildNode;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type Align = "left" | "center" | "right" | null;

interface Marks {
	strong: boolean;
	em: boolean;
	del: boolean;
	code: boolean;
	link: string | null;
	pre: "pre" | "line" | null;
	bare: boolean;
}

type Run = { kind: "text"; value: string; marks: Marks } | { kind: "break" };

interface Budget {
	cells: number;
}

interface Sink {
	blocks: BlockContent[];
	runs: Run[];
	lineBreak: PhrasingContent;
	budget: Budget;
}

export interface PasteLimits {
	cells: number;
	output: number;
}

export interface PasteRequest {
	text: string;
	whole: boolean;
	html: string | null;
	folded: boolean;
}

export interface ConvertedPaste {
	markdown: string;
	open: boolean;
	close: boolean;
	table: boolean;
}

export type PasteMarkdown = ConvertedPaste | "literal";

export const TABLE_CELL_LIMIT = 50_000;
export const OUTPUT_LIMIT = 512_000;
const LIMITS: PasteLimits = { cells: TABLE_CELL_LIMIT, output: OUTPUT_LIMIT };

class OverBudget extends Error {}
class UnsupportedSpan extends Error {}

const PLAIN: Marks = {
	strong: false,
	em: false,
	del: false,
	code: false,
	link: null,
	pre: null,
	bare: false,
};

const SKIP = new Set([
	"area",
	"audio",
	"base",
	"button",
	"canvas",
	"col",
	"colgroup",
	"datalist",
	"embed",
	"frame",
	"frameset",
	"head",
	"iframe",
	"input",
	"link",
	"map",
	"math",
	"meta",
	"noscript",
	"object",
	"optgroup",
	"option",
	"param",
	"script",
	"select",
	"source",
	"style",
	"svg",
	"template",
	"textarea",
	"title",
	"track",
	"video",
]);

const BLOCKS = new Set([
	"address",
	"article",
	"aside",
	"body",
	"caption",
	"center",
	"dd",
	"details",
	"dialog",
	"div",
	"dl",
	"dt",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"form",
	"header",
	"hgroup",
	"html",
	"legend",
	"li",
	"main",
	"nav",
	"p",
	"section",
	"summary",
	"tbody",
	"td",
	"tfoot",
	"th",
	"thead",
	"tr",
]);

const HEADINGS: Readonly<Record<string, 1 | 2 | 3 | 4 | 5 | 6>> = {
	h1: 1,
	h2: 2,
	h3: 3,
	h4: 4,
	h5: 5,
	h6: 6,
};

const STRUCTURE = new Set([
	"heading",
	"list",
	"blockquote",
	"code",
	"table",
	"thematicBreak",
	"strong",
	"emphasis",
	"delete",
	"inlineCode",
	"link",
]);

const MARK_KEYS = ["link", "strong", "em", "del", "code"] as const;
const INTRAWORD = /(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}])/u;
const MARKDOWN_PROBE = 16_000;
const DELIMITER_LIMIT = 1_000;
const SAFE_URL = /^(?:https?:|mailto:)/i;

const text: Handle = (node: Text, _parent, state, info) => {
	const parts = node.value.split(INTRAWORD);
	return parts
		.map((part, index) =>
			state.safe(part, {
				before: index ? "_" : info.before,
				after: index < parts.length - 1 ? "_" : info.after,
			}),
		)
		.join("_");
};

const OPTIONS: Options = {
	bullet: "-",
	emphasis: "*",
	strong: "*",
	fence: "`",
	rule: "-",
	listItemIndent: "one",
	extensions: [gfmToMarkdown({ tablePipeAlign: false })],
	handlers: { text },
};

const br = (): PhrasingContent => ({ type: "html", value: "<br>" });
const textNode = (value: string): Text => ({ type: "text", value });

function serialize(children: RootContent[]): string {
	const root: Root = { type: "root", children };
	return toMarkdown(root, OPTIONS).replace(/\n+$/, "");
}

function isElement(node: HtmlNode): node is HtmlElement {
	return "tagName" in node;
}

function attribute(element: HtmlElement, name: string): string | null {
	return element.attrs.find((attr) => attr.name === name)?.value ?? null;
}

function styleOf(element: HtmlElement): Map<string, string> {
	const style = new Map<string, string>();
	for (const declaration of (attribute(element, "style") ?? "").split(";")) {
		const colon = declaration.indexOf(":");
		if (colon < 0) continue;
		const name = declaration.slice(0, colon).trim().toLowerCase();
		const value = declaration.slice(colon + 1).replace(/!important/i, "");
		style.set(
			name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
			value.trim().toLowerCase(),
		);
	}
	return style;
}

function hidden(element: HtmlElement): boolean {
	if (attribute(element, "hidden") !== null) return true;
	const style = styleOf(element);
	return (
		style.get("display") === "none" || /^(?:hidden|collapse)$/.test(style.get("visibility") ?? "")
	);
}

function skipped(node: HtmlNode): boolean {
	return isElement(node) && (SKIP.has(node.tagName) || hidden(node));
}

function spend(budget: Budget, cells: number): void {
	budget.cells -= cells;
	if (budget.cells < 0) throw new OverBudget();
}

function safeUrl(href: string | null): string | null {
	const url = href?.trim() ?? "";
	return SAFE_URL.test(url) ? url : null;
}

function marksOf(element: HtmlElement, base: Marks): Marks {
	const tag = element.tagName;
	const style = styleOf(element);
	const marks = { ...base };
	if (tag === "b" || tag === "strong") marks.strong = true;
	if (["i", "em", "cite", "var", "dfn"].includes(tag)) marks.em = true;
	if (tag === "s" || tag === "del" || tag === "strike") marks.del = true;
	if (["code", "tt", "kbd", "samp"].includes(tag)) marks.code = true;
	const href = tag === "a" ? attribute(element, "href") : null;
	if (href !== null) marks.link = safeUrl(href);
	const weight = style.get("fontWeight");
	if (weight && /^(?:bold|bolder|[6-9]00)$/.test(weight)) marks.strong = true;
	else if (weight && /^(?:normal|lighter|[1-5]00)$/.test(weight)) marks.strong = false;
	const slant = style.get("fontStyle");
	if (slant && /^(?:italic|oblique)/.test(slant)) marks.em = true;
	else if (slant === "normal") marks.em = false;
	const decoration = style.get("textDecorationLine") ?? style.get("textDecoration");
	if (decoration?.includes("line-through")) marks.del = true;
	const space = style.get("whiteSpace");
	if (space && /^(?:pre|pre-wrap|break-spaces)$/.test(space)) marks.pre = "pre";
	else if (space === "pre-line") marks.pre = "line";
	else if (space === "normal" || space === "nowrap") marks.pre = null;
	if (marks.bare) marks.strong = false;
	return marks;
}

function flush(sink: Sink): void {
	const phrasing = phrasingOf(sink.runs, sink.lineBreak);
	sink.runs = [];
	if (phrasing.length) sink.blocks.push({ type: "paragraph", children: phrasing });
}

function blocksOf(
	nodes: HtmlNode[],
	marks: Marks,
	lineBreak: PhrasingContent,
	budget: Budget,
): BlockContent[] {
	const sink: Sink = { blocks: [], runs: [], lineBreak, budget };
	walk(nodes, marks, sink);
	flush(sink);
	return sink.blocks;
}

function walk(nodes: HtmlNode[], marks: Marks, sink: Sink): void {
	for (const node of nodes) {
		if (node.nodeName === "#text" && "value" in node) {
			sink.runs.push({ kind: "text", value: node.value, marks });
			continue;
		}
		if (!isElement(node) || skipped(node)) continue;
		const tag = node.tagName;
		if (tag === "br") {
			sink.runs.push({ kind: "break" });
			continue;
		}
		if (tag === "img") {
			const alt = attribute(node, "alt")?.trim();
			if (alt) sink.runs.push({ kind: "text", value: alt, marks });
			continue;
		}
		const own = marksOf(node, marks);
		const block = blockOf(node, own, sink.budget);
		if (block !== undefined) {
			flush(sink);
			if (block) sink.blocks.push(block);
		} else if (BLOCKS.has(tag)) {
			flush(sink);
			walk(node.childNodes, own, sink);
			flush(sink);
		} else walk(node.childNodes, own, sink);
	}
}

function blockOf(
	element: HtmlElement,
	marks: Marks,
	budget: Budget,
): BlockContent | null | undefined {
	const tag = element.tagName;
	const depth = HEADINGS[tag];
	if (depth) {
		const children = flatten(
			blocksOf(element.childNodes, { ...marks, strong: false, bare: true }, textNode(" "), budget),
			textNode(" "),
		);
		return children.length ? { type: "heading", depth, children } : null;
	}
	if (tag === "ul" || tag === "ol") return listOf(element, marks, budget);
	if (tag === "blockquote") {
		const children = blocksOf(element.childNodes, marks, textNode("\n"), budget);
		return children.length ? { type: "blockquote", children } : null;
	}
	if (tag === "pre") {
		const value = preText(element.childNodes).replace(/\n$/, "");
		return value.trim() ? ({ type: "code", lang: null, meta: null, value } satisfies Code) : null;
	}
	if (tag === "table") return tableOf(element, marks, budget);
	if (tag === "hr") return { type: "thematicBreak" };
	return undefined;
}

function preText(nodes: HtmlNode[]): string {
	return nodes
		.map((node) => {
			if (node.nodeName === "#text" && "value" in node) return node.value;
			if (!isElement(node) || skipped(node)) return "";
			return node.tagName === "br" ? "\n" : preText(node.childNodes);
		})
		.join("");
}

function listOf(element: HtmlElement, marks: Marks, budget: Budget): List | null {
	const ordered = element.tagName === "ol";
	const items: ListItem[] = [];
	const stray: HtmlNode[] = [];
	const addStray = () => {
		const children = blocksOf(stray.splice(0), marks, textNode("\n"), budget);
		if (children.length) items.push({ type: "listItem", spread: false, children });
	};
	for (const child of element.childNodes) {
		if (skipped(child)) continue;
		if (
			!isElement(child) ||
			(child.tagName !== "li" && child.tagName !== "ul" && child.tagName !== "ol")
		) {
			stray.push(child);
			continue;
		}
		addStray();
		if (child.tagName === "li") {
			items.push(itemOf(child, marks, budget));
			continue;
		}
		const nested = listOf(child, marks, budget);
		const last = items.at(-1);
		if (nested && last) last.children.push(nested);
		else if (nested) items.push({ type: "listItem", spread: false, children: [nested] });
	}
	addStray();
	if (!items.length) return null;
	const start = ordered ? Number.parseInt(attribute(element, "start") ?? "1", 10) : Number.NaN;
	return {
		type: "list",
		ordered,
		start: Number.isFinite(start) ? start : ordered ? 1 : null,
		spread: false,
		children: items,
	};
}

function checkboxOf(nodes: HtmlNode[]): boolean | null {
	for (const node of nodes) {
		if (!isElement(node) || hidden(node)) continue;
		if (node.tagName === "ul" || node.tagName === "ol") return null;
		if (node.tagName === "input" && attribute(node, "type")?.toLowerCase() === "checkbox")
			return attribute(node, "checked") !== null;
		const nested = checkboxOf(node.childNodes);
		if (nested !== null) return nested;
	}
	return null;
}

function itemOf(element: HtmlElement, marks: Marks, budget: Budget): ListItem {
	return {
		type: "listItem",
		spread: false,
		checked: checkboxOf(element.childNodes),
		children: blocksOf(element.childNodes, marks, textNode("\n"), budget),
	};
}

function rowsOf(element: HtmlElement): HtmlElement[] {
	return element.childNodes.filter(isElement).flatMap((child) => {
		if (hidden(child)) return [];
		if (child.tagName === "tr") return [child];
		return ["thead", "tbody", "tfoot"].includes(child.tagName) ? rowsOf(child) : [];
	});
}

function alignOf(cell: HtmlElement): Align {
	const align = (attribute(cell, "align") ?? styleOf(cell).get("textAlign") ?? "").toLowerCase();
	return align === "left" || align === "center" || align === "right" ? align : null;
}

function cellsOf(row: HtmlElement): HtmlElement[] {
	return row.childNodes.filter(
		(cell): cell is HtmlElement =>
			isElement(cell) && (cell.tagName === "td" || cell.tagName === "th") && !hidden(cell),
	);
}

const COLUMN_SPAN_LIMIT = 64;

function spanOf(cell: HtmlElement): number {
	const span = Math.max(1, Number.parseInt(attribute(cell, "colspan") ?? "1", 10) || 1);
	if (span > COLUMN_SPAN_LIMIT) throw new UnsupportedSpan();
	return span;
}

function spansRows(cell: HtmlElement): boolean {
	const rows = Number.parseInt(attribute(cell, "rowspan") ?? "1", 10);
	return !Number.isNaN(rows) && rows >= 0 && rows !== 1;
}

function tableOf(element: HtmlElement, marks: Marks, budget: Budget): Table | null {
	const cells = rowsOf(element).map(cellsOf);
	if (cells.some((row) => row.some(spansRows))) throw new UnsupportedSpan();
	let width = 0;
	for (const row of cells)
		width = Math.max(
			width,
			row.reduce((sum, cell) => sum + spanOf(cell), 0),
		);
	if (!width) return null;
	spend(budget, cells.length * width);
	const rows = cells.map((row, index) =>
		row.flatMap((cell) => {
			const own = marksOf(cell, index ? marks : { ...marks, bare: true });
			const children = flatten(blocksOf(cell.childNodes, own, br(), budget), br());
			const first: TableCell = { type: "tableCell", children };
			const rest = Array.from(
				{ length: spanOf(cell) - 1 },
				(): TableCell => ({ type: "tableCell", children: [] }),
			);
			return [
				{ cell: first, align: alignOf(cell) },
				...rest.map((filler) => ({ cell: filler, align: null })),
			];
		}),
	);
	const children = rows.map(
		(row): TableRow => ({
			type: "tableRow",
			children: Array.from(
				{ length: width },
				(_, index): TableCell => row[index]?.cell ?? { type: "tableCell", children: [] },
			),
		}),
	);
	const header = rows[0] ?? [];
	return {
		type: "table",
		align: Array.from({ length: width }, (_, index) => header[index]?.align ?? null),
		children,
	};
}

function joined(
	parts: readonly PhrasingContent[][],
	separator: PhrasingContent,
): PhrasingContent[] {
	return parts
		.filter((part) => part.length)
		.flatMap((part, index) => (index ? [structuredClone(separator), ...part] : part));
}

function flatten(
	blocks: readonly (BlockContent | DefinitionContent | ListItem)[],
	separator: PhrasingContent,
): PhrasingContent[] {
	const parts = blocks.map((block): PhrasingContent[] => {
		switch (block.type) {
			case "paragraph":
			case "heading":
				return block.children;
			case "code":
				return [{ type: "inlineCode", value: block.value.replace(/\n/g, " ") }];
			case "list":
			case "listItem":
			case "blockquote":
				return flatten(block.children, separator);
			case "table":
				return joined(
					block.children.flatMap((row) => row.children.map((cell) => cell.children)),
					textNode(" "),
				);
			default:
				return [];
		}
	});
	return joined(parts, separator);
}

function splitLines(run: Run): Run[] {
	if (run.kind === "break" || !run.marks.pre) return [run];
	return run.value.split("\n").flatMap((line, index): Run[] => {
		const value = run.marks.pre === "line" ? line.replace(/[ \t]+/g, " ") : line;
		const part: Run = { kind: "text", value, marks: run.marks };
		return index ? [{ kind: "break" }, part] : [part];
	});
}

function collapse(runs: readonly Run[]): Run[] {
	const out: Run[] = [];
	let space = true;
	for (const run of runs.flatMap(splitLines)) {
		if (run.kind === "break") {
			if (!out.length) continue;
			const last = out.at(-1);
			if (last?.kind === "text" && !last.marks.pre) last.value = last.value.replace(/ $/, "");
			out.push(run);
			space = true;
			continue;
		}
		let value = run.marks.pre ? run.value : run.value.replace(/[ \t\n\r\f]+/g, " ");
		if (!run.marks.pre && space) value = value.replace(/^ /, "");
		if (!value) continue;
		out.push({ ...run, value });
		space = !run.marks.pre && value.endsWith(" ");
	}
	while (out.length) {
		const last = out.at(-1);
		if (last?.kind === "break") out.pop();
		else if (last && !last.marks.pre && last.value.endsWith(" ")) {
			last.value = last.value.slice(0, -1);
			if (!last.value) out.pop();
			else break;
		} else break;
	}
	return out.flatMap((run): Run[] => {
		if (run.kind === "break" || run.marks.pre) return [run];
		const { strong, em, del, code } = run.marks;
		if (!(strong || em || del || code)) return [run];
		const match = /^(\s*)(.*?)(\s*)$/s.exec(run.value);
		const [, lead = "", core = "", trail = ""] = match ?? [];
		const plain = { ...run.marks, strong: false, em: false, del: false, code: false };
		return [
			...(lead ? [{ kind: "text" as const, value: lead, marks: plain }] : []),
			...(core ? [{ ...run, value: core }] : []),
			...(trail ? [{ kind: "text" as const, value: trail, marks: plain }] : []),
		];
	});
}

function markOf(run: Run, key: (typeof MARK_KEYS)[number]): string | boolean {
	return run.kind === "break" ? false : (run.marks[key] ?? false);
}

function grouped(
	runs: readonly Run[],
	depth: number,
	lineBreak: PhrasingContent,
): PhrasingContent[] {
	const key = MARK_KEYS[depth];
	if (!key) {
		const out: PhrasingContent[] = [];
		for (const run of runs) {
			const last = out.at(-1);
			if (run.kind === "break") out.push(structuredClone(lineBreak));
			else if (last?.type === "text") last.value += run.value;
			else out.push(textNode(run.value));
		}
		return out;
	}
	const out: PhrasingContent[] = [];
	for (let start = 0; start < runs.length; ) {
		const first = runs[start];
		const value = first ? markOf(first, key) : false;
		let end = start + 1;
		for (let next = runs[end]; next && markOf(next, key) === value; next = runs[end]) end++;
		const children = grouped(runs.slice(start, end), depth + 1, lineBreak);
		start = end;
		if (!value || !children.length) {
			out.push(...children);
			continue;
		}
		if (key === "code") {
			const code = children.map((child) => (child.type === "text" ? child.value : " ")).join("");
			out.push({ type: "inlineCode", value: code });
		} else if (key === "link" && typeof value === "string")
			out.push({ type: "link", url: value, children });
		else if (key === "strong") out.push({ type: "strong", children });
		else if (key === "em") out.push({ type: "emphasis", children });
		else out.push({ type: "delete", children });
	}
	return out;
}

function phrasingOf(runs: readonly Run[], lineBreak: PhrasingContent): PhrasingContent[] {
	return grouped(collapse(runs), 0, lineBreak);
}

function hasStructure(node: Nodes, source?: string): boolean {
	if (STRUCTURE.has(node.type)) {
		const start = node.position?.start.offset;
		if (source === undefined || start === undefined) return true;
		const head = source.slice(start, start + 4);
		if (node.type === "code") {
			if (/^ {0,3}(?:```|~~~)/.test(head)) return true;
		} else if (node.type !== "link" || /^[[<]/.test(head)) return true;
	}
	return "children" in node && node.children.some((child) => hasStructure(child, source));
}

function converted(blocks: readonly RootContent[], limits: PasteLimits): ConvertedPaste | null {
	const markdown = serialize([...blocks]);
	if (markdown.length > limits.output) return null;
	const block = (node: RootContent | undefined) => node !== undefined && node.type !== "paragraph";
	const last = blocks.at(-1);
	return { markdown, open: block(blocks[0]), close: block(last), table: last?.type === "table" };
}

export function htmlMarkdown(html: string, limits: PasteLimits = LIMITS): ConvertedPaste | null {
	try {
		const documentNode = parse(html);
		const root = documentNode.childNodes.find(
			(node): node is HtmlElement => isElement(node) && node.tagName === "html",
		);
		const body = root?.childNodes.find(
			(node): node is HtmlElement => isElement(node) && node.tagName === "body",
		);
		if (!body) return null;
		const blocks = blocksOf(body.childNodes, PLAIN, textNode("\n"), { cells: limits.cells });
		const tree: Root = { type: "root", children: blocks };
		return hasStructure(tree) ? converted(blocks, limits) : null;
	} catch {
		return null;
	}
}

function tsvRows(text: string): string[][] {
	const source = text.replace(/\n$/, "");
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	let fresh = true;
	for (let index = 0; index < source.length; index++) {
		const char = source[index];
		if (quoted) {
			if (char !== '"') field += char;
			else if (source[index + 1] === '"') {
				field += '"';
				index++;
			} else quoted = false;
			continue;
		}
		if (char === '"' && fresh) {
			quoted = true;
			fresh = false;
			continue;
		}
		fresh = char === "\t" || char === "\n";
		if (char === "\t") {
			row.push(field);
			field = "";
		} else if (char === "\n") {
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else field += char;
	}
	row.push(field);
	rows.push(row);
	return rows;
}

export function tsvMarkdown(text: string, limits: PasteLimits = LIMITS): string | null {
	if (!text.includes("\t")) return null;
	const rows = tsvRows(text);
	const width = rows[0]?.length ?? 0;
	if (rows.length < 2 || width < 2) return null;
	if (rows.some((row) => row.length !== width) || rows.every((row) => row[0] === "")) return null;
	if (rows.length * width > limits.cells) return null;
	const cell = (value: string): TableCell => ({
		type: "tableCell",
		children: value
			.split("\n")
			.flatMap((line, index) => (index ? [br(), textNode(line)] : [textNode(line)]))
			.filter((child) => child.type !== "text" || child.value),
	});
	const table: Table = {
		type: "table",
		align: rows[0]?.map(() => null) ?? [],
		children: rows.map((row): TableRow => ({ type: "tableRow", children: row.map(cell) })),
	};
	return converted([table], limits)?.markdown ?? null;
}

function markdownStructure(text: string): boolean {
	const cut = text.length > MARKDOWN_PROBE ? text.lastIndexOf("\n", MARKDOWN_PROBE) : text.length;
	const head = text.slice(0, cut > 0 ? cut : MARKDOWN_PROBE);
	if ((head.match(/[*_~]/g)?.length ?? 0) > DELIMITER_LIMIT) return false;
	return hasStructure(parseGfm(head), head);
}

export function pasteMarkdown({ text, whole, html, folded }: PasteRequest): PasteMarkdown | null {
	const fromHtml = html === null ? null : htmlMarkdown(html);
	if (fromHtml && (!whole || fromHtml.markdown !== text)) return fromHtml;
	const table = whole ? tsvMarkdown(text) : null;
	if (table !== null && table !== text)
		return { markdown: table, open: true, close: true, table: true };
	return folded && markdownStructure(text) ? "literal" : null;
}
