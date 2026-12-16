import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { CHIP_PLACEHOLDER } from "./composerFence";
import { COMPOSER_STRUCTURE } from "./composerHistory";

const CHUNK = 32_000;
const SPLIT = 2 * CHUNK;
const SPEC = { inclusiveStart: true };

interface Range {
	from: number;
	to: number;
}

interface Chunks {
	set: DecorationSet;
	pending: Range | null;
}

const chunksKey = new PluginKey<Chunks>("composerChunks");

export function isLongTextblock(node: PMNode): boolean {
	return node.isTextblock && node.content.size > SPLIT;
}

export function composerChunks(state: EditorState): Range[] {
	return (chunksKey.getState(state)?.set.find() ?? [])
		.map(({ from, to }) => ({ from, to }))
		.sort((a, b) => a.from - b.from);
}

function changedRange(tr: Transaction): Range | null {
	let from = Number.POSITIVE_INFINITY;
	let to = Number.NEGATIVE_INFINITY;
	tr.mapping.maps.forEach((map, index) => {
		const rest = tr.mapping.slice(index + 1);
		map.forEach((_oldFrom, _oldTo, start, end) => {
			from = Math.min(from, rest.map(start, -1));
			to = Math.max(to, rest.map(end, 1));
		});
	});
	return from <= to ? { from, to } : null;
}

function union(a: Range | null, b: Range | null): Range | null {
	if (!a || !b) return a ?? b;
	return { from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) };
}

function tile(source: string, from: number, tail: boolean): Decoration[] {
	const chunks: Decoration[] = [];
	let at = 0;
	for (;;) {
		const lf = source.indexOf("\n", at + CHUNK - 1);
		if (lf < 0 || lf + 1 >= source.length) break;
		chunks.push(Decoration.inline(from + at, from + lf + 1, {}, SPEC));
		at = lf + 1;
	}
	if (!tail && at < source.length)
		chunks.push(Decoration.inline(from + at, from + source.length, {}, SPEC));
	return chunks;
}

function hasLineFeed(doc: PMNode, from: number, to: number): boolean {
	let found = false;
	doc.nodesBetween(from, to, (node, pos) => {
		if (found || !node.isText) return !found;
		const at = (node.text ?? "").indexOf("\n", Math.max(0, from - pos));
		found = at >= 0 && pos + at < to;
		return false;
	});
	return found;
}

function repairBlock(
	doc: PMNode,
	set: DecorationSet,
	start: number,
	end: number,
	changed: Range,
): DecorationSet {
	const chunks = set.find(start, end).sort((a, b) => a.from - b.from);
	if (end - start <= SPLIT) return chunks.length ? set.remove(chunks) : set;
	const text = (from: number, to: number) => doc.textBetween(from, to, undefined, CHIP_PLACEHOLDER);
	const lineStart = (pos: number) => pos > start && pos < end && text(pos - 1, pos) === "\n";
	const splittable = (from: number, to: number) =>
		to - from > SPLIT && hasLineFeed(doc, from + CHUNK - 1, to - 1);
	const starts = chunks.map((chunk) => chunk.from);
	const last = chunks.at(-1);
	if (last && last.to < end) starts.push(last.to);
	let from = start;
	let to = end;
	for (const pos of starts) {
		if (pos < changed.from && pos > from && lineStart(pos)) from = pos;
		if (pos > changed.to && pos < to && lineStart(pos)) to = pos;
	}
	const inside = chunks.filter((chunk) => chunk.to > from && chunk.from < to);
	let at = from;
	let valid = true;
	for (const chunk of inside) {
		if (chunk.from !== at || chunk.to > to || !lineStart(chunk.to) || splittable(at, chunk.to)) {
			valid = false;
			break;
		}
		at = chunk.to;
	}
	if (valid && (at === to || (to === end && !splittable(at, end)))) return set;
	return set.remove(inside).add(doc, tile(text(from, to), from, to === end));
}

function repair(doc: PMNode, set: DecorationSet, range: Range): DecorationSet {
	let next = set;
	const from = Math.max(0, range.from - 1);
	const to = Math.min(doc.content.size, range.to + 1);
	doc.nodesBetween(from, to, (node, pos) => {
		if (!node.isTextblock) return true;
		const start = pos + 1;
		const end = start + node.content.size;
		next = repairBlock(doc, next, start, end, {
			from: Math.max(start, range.from),
			to: Math.min(end, range.to),
		});
		return false;
	});
	return next;
}

function composing(tr: Transaction): boolean {
	return typeof tr.getMeta("composition") === "number" && !tr.getMeta(COMPOSER_STRUCTURE);
}

export function composerChunksPlugin(): Plugin<Chunks> {
	return new Plugin<Chunks>({
		key: chunksKey,
		state: {
			init: (_config, { doc }) => ({
				set: repair(doc, DecorationSet.empty, { from: 0, to: doc.content.size }),
				pending: null,
			}),
			apply(tr, value, _before, state) {
				if (!tr.docChanged && !value.pending) return value;
				const set = tr.docChanged ? value.set.map(tr.mapping, tr.doc) : value.set;
				const kept =
					value.pending && tr.docChanged
						? {
								from: tr.mapping.map(value.pending.from, -1),
								to: tr.mapping.map(value.pending.to, 1),
							}
						: value.pending;
				const pending = union(kept, tr.docChanged ? changedRange(tr) : null);
				if (composing(tr)) return { set, pending };
				return { set: pending ? repair(state.doc, set, pending) : set, pending: null };
			},
		},
		props: {
			decorations: (state) => chunksKey.getState(state)?.set,
		},
	});
}
