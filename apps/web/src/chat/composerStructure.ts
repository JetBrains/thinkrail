import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { COMPOSER_STRUCTURE } from "./composerHistory";
import {
	COMPOSER_CELL,
	COMPOSER_SYNTAX,
	composerStructureTransaction,
	isTableTextblock,
} from "./composerSource";

interface StructureState {
	dirty: boolean;
	composition: number;
}

interface Presentation {
	live: boolean;
	revealed: number | null;
}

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
	const $pos = state.doc.resolve(pos);
	return (
		presentation.revealed !== null &&
		$pos.depth >= 3 &&
		isTableTextblock($pos.parent) &&
		$pos.before(1) === presentation.revealed
	);
}

export function resetComposerState(state: EditorState, doc: PMNode): EditorState {
	const fresh = EditorState.create({
		doc,
		plugins: state.plugins,
		selection: TextSelection.atEnd(doc),
	});
	return fresh.apply(setLiveMarkdown(fresh.tr, isLiveMarkdown(state)));
}

function revealedTable(tr: Transaction, state: EditorState, previous: number | null) {
	const { $head } = state.selection;
	if ($head.depth < 3 || !isTableTextblock($head.parent)) return null;
	const table = $head.before(1);
	if (previous === table) return table;
	return tr.docChanged && $head.parent.type.name === COMPOSER_SYNTAX ? table : null;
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

export function composerPresentationPlugin(): Plugin {
	return new Plugin<Presentation>({
		key: presentationKey,
		state: {
			init: () => ({ live: true, revealed: null }),
			apply(tr, value, _before, state) {
				const meta: unknown = tr.getMeta(presentationKey);
				const live = typeof meta === "boolean" ? meta : value.live;
				const previous = value.revealed === null ? null : tr.mapping.map(value.revealed, -1);
				const revealed = live ? revealedTable(tr, state, previous) : null;
				return live === value.live && revealed === value.revealed ? value : { live, revealed };
			},
		},
		props: {
			attributes: (state) => ({ "data-live-markdown": String(isLiveMarkdown(state)) }),
			decorations(state) {
				const revealed = presentationKey.getState(state)?.revealed ?? null;
				const table = revealed === null ? null : state.doc.nodeAt(revealed);
				if (revealed === null || !table) return null;
				return DecorationSet.create(state.doc, [
					Decoration.node(revealed, revealed + table.nodeSize, { "data-composer-source": "true" }),
				]);
			},
		},
		appendTransaction(_transactions, before, state) {
			const { selection } = state;
			const presentation = presentationKey.getState(state);
			if (!presentation?.live || presentation.revealed !== null) return null;
			if (!(selection instanceof TextSelection)) return null;
			const dir = selection.head < before.selection.head ? -1 : 1;
			const snap = ($pos: ResolvedPos) =>
				$pos.parent.type.name === COMPOSER_SYNTAX && $pos.depth >= 3
					? nearestCell($pos, dir)
					: null;
			const anchor = snap(selection.$anchor);
			const head = snap(selection.$head);
			if (anchor === null && head === null) return null;
			return state.tr.setSelection(
				TextSelection.create(state.doc, anchor ?? selection.anchor, head ?? selection.head),
			);
		},
	});
}

function scheduleStructure(view: EditorView): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const run = () => {
		timer = null;
		const pending = structureKey.getState(view.state);
		if (view.isDestroyed || view.composing || !pending?.dirty) return;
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
			init: () => ({ dirty: false, composition: 0 }),
			apply(tr, value, before, after) {
				if (tr.getMeta(COMPOSER_STRUCTURE)) return value.dirty ? { ...value, dirty: false } : value;
				const composition: unknown = tr.getMeta("composition");
				if (typeof composition === "number" && before.doc !== after.doc)
					return { dirty: true, composition };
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
