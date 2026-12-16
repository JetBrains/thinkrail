import { GapCursor } from "@tiptap/pm/gapcursor";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import {
	EditorState,
	Plugin,
	PluginKey,
	type Selection,
	TextSelection,
	Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { ComposerDraft } from "./composerDraft";
import { COMPOSER_STRUCTURE } from "./composerHistory";
import {
	COMPOSER_CELL,
	COMPOSER_SYNTAX,
	COMPOSER_TABLE,
	composerStructureTransaction,
	isTableTextblock,
	readComposerDoc,
	replaceComposerDraft,
	toDocPos,
	toTextOffset,
} from "./composerSource";

interface StructureState {
	dirty: boolean;
	composition: number;
	gapDraft: ComposerDraft | null;
}

interface Presentation {
	live: boolean;
	revealed: readonly number[];
}

const NONE: readonly number[] = [];
const REVEAL = "composerRevealTable";

const presentationKey = new PluginKey<Presentation>("composerPresentation");
const structureKey = new PluginKey<StructureState>("composerStructure");
const schedulers = new WeakMap<EditorView, () => void>();

export function isLiveMarkdown(state: EditorState): boolean {
	return presentationKey.getState(state)?.live ?? true;
}

export function setLiveMarkdown(tr: Transaction, live: boolean): Transaction {
	return tr.setMeta(presentationKey, live).setMeta("addToHistory", false);
}

export function showsTableSource(state: EditorState, pos: number): boolean {
	const presentation = presentationKey.getState(state);
	if (!presentation?.live) return true;
	const table = tableOf(state.doc.resolve(pos));
	return table !== null && presentation.revealed.includes(table);
}

export function revealTableSource(tr: Transaction, tablePos: number): Transaction {
	return tr.setMeta(REVEAL, tablePos);
}

export function finalTableGap(doc: PMNode): number | null {
	return doc.lastChild?.type.name === COMPOSER_TABLE ? doc.content.size : null;
}

export function draftEnd(doc: PMNode, live: boolean): Selection {
	const end = TextSelection.atEnd(doc);
	const gap = live && syntaxTable(end.$head) !== null ? finalTableGap(doc) : null;
	return gap === null ? end : new GapCursor(doc.resolve(gap));
}

export function resetComposerState(state: EditorState, doc: PMNode, live: boolean): EditorState {
	const fresh = EditorState.create({ doc, plugins: state.plugins, selection: draftEnd(doc, live) });
	return fresh.apply(setLiveMarkdown(fresh.tr, live));
}

function tableOf($pos: ResolvedPos): number | null {
	return $pos.depth >= 3 && isTableTextblock($pos.parent) ? $pos.before(1) : null;
}

function syntaxTable($pos: ResolvedPos): number | null {
	return $pos.depth >= 3 && $pos.parent.type.name === COMPOSER_SYNTAX ? $pos.before(1) : null;
}

function landsAtOnce(tr: Transaction): boolean {
	const root: unknown = tr.getMeta("appendedTransaction");
	const origin = root instanceof Transaction ? root : tr;
	return (
		!!origin.getMeta("paste") ||
		origin.getMeta("uiEvent") === "drop" ||
		isHistoryTransaction(origin)
	);
}

function atFinalTableEnd(state: EditorState): boolean {
	const { selection, doc } = state;
	const end = TextSelection.atEnd(doc);
	return selection.empty && selection.head === end.head && syntaxTable(end.$head) !== null;
}

function revealedTables(
	tr: Transaction,
	state: EditorState,
	previous: readonly number[],
	switched: boolean,
): readonly number[] {
	const { $head, $anchor } = state.selection;
	const ends = [tableOf($head), tableOf($anchor)];
	const next = switched
		? atFinalTableEnd(state)
			? []
			: [syntaxTable($head), syntaxTable($anchor)]
		: previous.filter((table) => ends.includes(table));
	const meta: unknown = tr.getMeta(REVEAL);
	const shown = typeof meta === "number" ? tr.mapping.map(meta) : null;
	if (shown !== null && state.doc.nodeAt(shown)?.type.name === COMPOSER_TABLE) next.push(shown);
	const typed = !switched && tr.docChanged && !(landsAtOnce(tr) && atFinalTableEnd(state));
	if (typed) next.push(syntaxTable($head));
	const tables = [...new Set(next)]
		.filter((table): table is number => table !== null)
		.sort((a, b) => a - b);
	return tables.length === previous.length && tables.every((table, i) => table === previous[i])
		? previous
		: tables.length
			? tables
			: NONE;
}

function cellEdge(row: PMNode, rowStart: number, from: number, step: 1 | -1): number | null {
	for (let i = from; i >= 0 && i < row.childCount; i += step) {
		const child = row.child(i);
		if (child.type.name !== COMPOSER_CELL) continue;
		let offset = rowStart;
		for (let j = 0; j < i; j++) offset += row.child(j).nodeSize;
		return offset + 1 + (step > 0 ? 0 : child.content.size);
	}
	return null;
}

function nearestCell($pos: ResolvedPos, dir: 1 | -1): number | null {
	const rowDepth = $pos.depth - 1;
	const row = $pos.node(rowDepth);
	const index = $pos.index(rowDepth);
	const rowStart = $pos.start(rowDepth);
	const side =
		$pos.parentOffset === 0 ? -1 : $pos.parentOffset === $pos.parent.content.size ? 1 : dir;
	const ahead = () => cellEdge(row, rowStart, index + 1, 1);
	const behind = () => cellEdge(row, rowStart, index - 1, -1);
	const inRow = side > 0 ? (ahead() ?? behind()) : (behind() ?? ahead());
	if (inRow !== null) return inRow;
	const table = $pos.node(rowDepth - 1);
	const rowIndex = $pos.index(rowDepth - 1);
	const rowStarts: number[] = [];
	table.forEach((_row, offset) => {
		rowStarts.push($pos.start(rowDepth - 1) + offset + 1);
	});
	const forward = () => {
		for (let i = rowIndex + 1; i < table.childCount; i++) {
			const found = cellEdge(table.child(i), rowStarts[i] ?? 0, 0, 1);
			if (found !== null) return found;
		}
		return null;
	};
	const backward = () => {
		for (let i = rowIndex - 1; i >= 0; i--) {
			const previous = table.child(i);
			const found = cellEdge(previous, rowStarts[i] ?? 0, previous.childCount - 1, -1);
			if (found !== null) return found;
		}
		return null;
	};
	return dir > 0 ? (forward() ?? backward()) : (backward() ?? forward());
}

const GAP_CLASS =
	"pointer-events-none hidden h-[1lh] w-0 border-text-default border-l animate-caret-blink motion-reduce:animate-none in-[.ProseMirror-focused]:block";
const TABLE_ROLES = new WeakMap<PMNode, Decoration[]>();

function gapWidget(view: EditorView): HTMLElement {
	const gap = view.dom.ownerDocument.createElement("div");
	gap.className = GAP_CLASS;
	gap.dataset.composerGap = "";
	gap.setAttribute("aria-hidden", "true");
	return gap;
}

function tableRoles(doc: PMNode): Decoration[] {
	const cached = TABLE_ROLES.get(doc);
	if (cached) return cached;
	const decorations: Decoration[] = [];
	doc.forEach((table, tablePos) => {
		if (table.type.name !== COMPOSER_TABLE) return;
		decorations.push(Decoration.node(tablePos, tablePos + table.nodeSize, { role: "table" }));
		table.forEach((row, rowOffset) => {
			if (row.attrs.kind === "delimiter") return;
			const rowPos = tablePos + 1 + rowOffset;
			decorations.push(Decoration.node(rowPos, rowPos + row.nodeSize, { role: "row" }));
			row.forEach((part, partOffset) => {
				if (part.type.name !== COMPOSER_CELL) return;
				const partPos = rowPos + 1 + partOffset;
				const role = part.attrs.header ? "columnheader" : "cell";
				decorations.push(Decoration.node(partPos, partPos + part.nodeSize, { role }));
			});
		});
	});
	TABLE_ROLES.set(doc, decorations);
	return decorations;
}

function tableDecorations(doc: PMNode, { live, revealed }: Presentation): Decoration[] {
	if (!live) return [];
	const sources = revealed.flatMap((from) => {
		const table = doc.nodeAt(from);
		return table?.type.name === COMPOSER_TABLE ? [{ from, to: from + table.nodeSize }] : [];
	});
	const shown = (decoration: Decoration) =>
		sources.every(({ from, to }) => decoration.from < from || decoration.to > to);
	// DecorationSet.create nulls the entries it nests, so it never gets the cached array itself.
	return [
		...tableRoles(doc).filter(shown),
		...sources.map(({ from, to }) => Decoration.node(from, to, { "data-composer-source": "true" })),
	];
}

export function composerPresentationPlugin(): Plugin {
	return new Plugin<Presentation>({
		key: presentationKey,
		state: {
			init: () => ({ live: true, revealed: NONE }),
			apply(tr, value, _before, state) {
				const meta: unknown = tr.getMeta(presentationKey);
				const live = typeof meta === "boolean" ? meta : value.live;
				const previous = tr.docChanged
					? value.revealed.map((table) => tr.mapping.map(table, -1))
					: value.revealed;
				const switched = live && !value.live;
				const revealed = live ? revealedTables(tr, state, previous, switched) : NONE;
				return live === value.live && revealed === value.revealed ? value : { live, revealed };
			},
		},
		props: {
			handleDOMEvents: {
				focus(view) {
					if (view.state.selection instanceof GapCursor) view.focus();
					return false;
				},
			},
			attributes: (state) => ({ "data-live-markdown": String(isLiveMarkdown(state)) }),
			decorations(state) {
				const presentation = presentationKey.getState(state);
				const tables = presentation ? tableDecorations(state.doc, presentation) : [];
				const { selection } = state;
				if (!(selection instanceof GapCursor)) return DecorationSet.create(state.doc, tables);
				return DecorationSet.create(state.doc, [
					...tables,
					Decoration.widget(selection.head, gapWidget, { key: "composer-gap", side: -1 }),
				]);
			},
		},
		appendTransaction(transactions, before, state) {
			const { selection } = state;
			const presentation = presentationKey.getState(state);
			if (!presentation?.live && selection instanceof GapCursor)
				return state.tr.setSelection(TextSelection.atEnd(state.doc));
			if (!presentation?.live || !(selection instanceof TextSelection)) return null;
			const switched = !isLiveMarkdown(before);
			const landed = transactions.some((tr) => tr.docChanged && landsAtOnce(tr));
			if ((switched || landed) && atFinalTableEnd(state) && !presentation.revealed.length) {
				const gap = finalTableGap(state.doc);
				if (gap !== null) return state.tr.setSelection(new GapCursor(state.doc.resolve(gap)));
			}
			const dir = selection.head < before.selection.head ? -1 : 1;
			const snap = ($pos: ResolvedPos) => {
				const table = syntaxTable($pos);
				return table === null || presentation.revealed.includes(table)
					? null
					: nearestCell($pos, dir);
			};
			const anchor = snap(selection.$anchor);
			const head = snap(selection.$head);
			if (anchor === null && head === null) return null;
			return state.tr.setSelection(
				TextSelection.create(state.doc, anchor ?? selection.anchor, head ?? selection.head),
			);
		},
	});
}

export function startGapComposition(tr: Transaction, before: ComposerDraft): Transaction {
	return tr.setMeta(structureKey, before).setMeta("addToHistory", false);
}

function settleGapComposition(view: EditorView, before: ComposerDraft, composition: number): void {
	const { doc, selection } = view.state;
	const after = readComposerDoc(doc);
	const restore = view.state.tr.setMeta(structureKey, null);
	if (!after.text.startsWith(`${before.text}\n\n`)) {
		view.dispatch(restore);
		return;
	}
	const caret = toTextOffset(doc, selection.head);
	replaceComposerDraft(restore, before).setMeta("addToHistory", false);
	view.dispatch(restore.setSelection(new GapCursor(restore.doc.resolve(restore.doc.content.size))));
	if (after.text.length === before.text.length + 2) return;
	const tr = replaceComposerDraft(view.state.tr, after);
	tr.setSelection(TextSelection.create(tr.doc, toDocPos(tr.doc, caret)));
	view.dispatch(tr.setMeta("composition", composition));
}

function scheduleStructure(view: EditorView): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const run = () => {
		timer = null;
		if (view.isDestroyed || view.composing) return;
		const started = structureKey.getState(view.state);
		if (started?.gapDraft) settleGapComposition(view, started.gapDraft, started.composition);
		const pending = structureKey.getState(view.state);
		if (!pending?.dirty) return;
		const tr = composerStructureTransaction(view.state) ?? view.state.tr;
		tr.setMeta(COMPOSER_STRUCTURE, true);
		if (tr.docChanged) tr.setMeta("composition", pending.composition);
		view.dispatch(tr);
	};
	return () => {
		if (timer === null) timer = setTimeout(run, 0);
	};
}

export function composerStructurePlugin(): Plugin {
	return new Plugin<StructureState>({
		key: structureKey,
		state: {
			init: () => ({ dirty: false, composition: 0, gapDraft: null }),
			apply(tr, value, before, after) {
				const gapDraft: ComposerDraft | null | undefined = tr.getMeta(structureKey);
				if (gapDraft !== undefined) return { ...value, gapDraft };
				if (tr.getMeta(COMPOSER_STRUCTURE)) return value.dirty ? { ...value, dirty: false } : value;
				const composition: unknown = tr.getMeta("composition");
				if (typeof composition === "number" && before.doc !== after.doc)
					return { ...value, dirty: true, composition };
				return value;
			},
		},
		appendTransaction(transactions, before, state) {
			if (state.doc === before.doc || transactions.some(isHistoryTransaction)) return null;
			if (transactions.some((tr) => tr.getMeta("composition") && !tr.getMeta(COMPOSER_STRUCTURE)))
				return null;
			const tr = composerStructureTransaction(state) ?? state.tr;
			if (!tr.docChanged && !structureKey.getState(state)?.dirty) return null;
			return tr.setMeta(COMPOSER_STRUCTURE, true);
		},
		props: {
			handleDOMEvents: {
				compositionend(view) {
					schedulers.get(view)?.();
					return false;
				},
			},
		},
		view(view) {
			const schedule = scheduleStructure(view);
			schedulers.set(view, schedule);
			return {
				update(current) {
					if (structureKey.getState(current.state)?.dirty && !current.composing) schedule();
				},
				destroy() {
					schedulers.delete(view);
				},
			};
		},
	});
}
