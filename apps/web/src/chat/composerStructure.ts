import { t as translate } from "@thinkrail/locales/react";
import { isImeComposing } from "@thinkrail/ui/keyboard";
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
import { COMPOSER_STRUCTURE, COMPOSER_SYNC } from "./composerHistory";
import {
	COMPOSER_CELL,
	COMPOSER_SYNTAX,
	COMPOSER_TABLE,
	type ComposerCodeAt,
	codeBlockOf,
	composerStructureTransaction,
	isTableTextblock,
	liveCodeBlocks,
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

interface RevealRange {
	from: number;
	to: number;
}

interface Pointer {
	pressed: boolean;
	released: (() => void) | null;
}

interface Presentation {
	live: boolean;
	revealed: readonly number[];
	collapsed: readonly number[];
	reveal: RevealRange | null;
	held: boolean;
	focused: boolean;
}

const NONE: readonly number[] = [];
const REVEAL = "composerRevealTable";
const COLLAPSE = "composerCollapseCode";
const EXPAND = "composerExpandCode";
const HOLD = "composerHoldReveal";
const FOCUS = "composerFocus";
const RELEASES = ["mouseup", "dragend", "contextmenu"] as const;
const MULTI_CLICK_MS = 500;
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "OS"]);

const presentationKey = new PluginKey<Presentation>("composerPresentation");
const structureKey = new PluginKey<StructureState>("composerStructure");
const schedulers = new WeakMap<EditorView, () => void>();
const gestures = new WeakMap<EditorView, () => void>();
const pointers = new WeakMap<EditorView, Pointer>();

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

export function setComposerFocus(tr: Transaction, focused: boolean): Transaction {
	return tr.setMeta(FOCUS, focused).setMeta("addToHistory", false);
}

export function revealRange(state: EditorState): RevealRange | null {
	return presentationKey.getState(state)?.reveal ?? null;
}

export function revealsCode(state: EditorState, { pos, node }: ComposerCodeAt): boolean {
	const range = revealRange(state);
	return !!range && range.from < pos + node.nodeSize && range.to > pos;
}

export function isCodeCollapsed(state: EditorState, pos: number): boolean {
	return presentationKey.getState(state)?.collapsed.includes(pos) ?? false;
}

export function collapseCode(tr: Transaction, pos: number, collapsed: boolean): Transaction {
	return tr.setMeta(collapsed ? COLLAPSE : EXPAND, pos);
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
	const focused = presentationKey.getState(state)?.focused ?? false;
	return fresh.apply(setComposerFocus(setLiveMarkdown(fresh.tr, live), focused));
}

function tableOf($pos: ResolvedPos): number | null {
	return $pos.depth >= 3 && isTableTextblock($pos.parent) ? $pos.before(1) : null;
}

function syntaxTable($pos: ResolvedPos): number | null {
	return $pos.depth >= 3 && $pos.parent.type.name === COMPOSER_SYNTAX ? $pos.before(1) : null;
}

function originOf(tr: Transaction): Transaction {
	const root: unknown = tr.getMeta("appendedTransaction");
	return root instanceof Transaction ? root : tr;
}

function landsAtOnce(tr: Transaction): boolean {
	const origin = originOf(tr);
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

function cellCount(row: PMNode | null): number {
	let count = 0;
	row?.forEach((part) => {
		if (part.type.name === COMPOSER_CELL) count++;
	});
	return count;
}

function completesTable(state: EditorState): boolean {
	const table = state.doc.lastChild;
	if (!atFinalTableEnd(state) || !table || !state.selection.$head.parent.textContent.endsWith("|"))
		return false;
	const last = table.lastChild;
	return last?.attrs.kind === "delimiter" || cellCount(last) >= cellCount(table.firstChild);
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
	const typed =
		!switched &&
		tr.docChanged &&
		!originOf(tr).getMeta(COMPOSER_SYNC) &&
		!(landsAtOnce(tr) && atFinalTableEnd(state));
	const completed = typed && completesTable(state) ? tableOf($head) : null;
	if (typed && completed === null) next.push(syntaxTable($head));
	const tables = [...new Set(next)]
		.filter((table): table is number => table !== null && table !== completed)
		.sort((a, b) => a - b);
	return samePositions(tables, previous) ? previous : tables.length ? tables : NONE;
}

function samePositions(a: readonly number[], b: readonly number[]): boolean {
	return a.length === b.length && a.every((pos, i) => pos === b[i]);
}

export function awaitingStructure(state: EditorState): boolean {
	return structureKey.getState(state)?.dirty ?? false;
}

function nextReveal(
	tr: Transaction,
	state: EditorState,
	previous: RevealRange | null,
	held: boolean,
	focused: boolean,
): RevealRange | null {
	const frozen =
		held ||
		(typeof tr.getMeta("composition") === "number" && !tr.getMeta(COMPOSER_STRUCTURE)) ||
		awaitingStructure(state);
	if (frozen)
		return previous && { from: tr.mapping.map(previous.from), to: tr.mapping.map(previous.to) };
	if (!focused) return null;
	const { from, to } = state.selection;
	return previous?.from === from && previous.to === to ? previous : { from, to };
}

function clicks(event: Event): number {
	return "detail" in event && typeof event.detail === "number" ? event.detail : 0;
}

function endsClick(view: EditorView, event: Event): boolean {
	if (event.type !== "mouseup") return false;
	if (clicks(event) >= 2) return true;
	const selection = view.dom.ownerDocument.getSelection?.();
	return clicks(event) === 1 && (selection ? selection.isCollapsed : view.state.selection.empty);
}

function tappedCaret(view: EditorView, press: Event): Transaction | null {
	const dom = press.defaultPrevented ? null : view.dom.ownerDocument.getSelection?.();
	const node = dom?.isCollapsed ? dom.focusNode : null;
	const { selection, doc } = view.state;
	if (!dom || !node || !view.dom.contains(node) || !(selection instanceof TextSelection))
		return null;
	const pos = view.posAtDOM(node, dom.focusOffset);
	if (pos === selection.head || !doc.resolve(pos).parent.inlineContent) return null;
	return view.state.tr.setSelection(TextSelection.create(doc, pos));
}

function holdReveal(view: EditorView, press: Event): void {
	gestures.get(view)?.();
	const found = view.dom.ownerDocument.defaultView;
	if (!found) return;
	const win: Window = found;
	let timer: number | null = null;
	const listen = (on: boolean) => {
		const method = on ? win.addEventListener.bind(win) : win.removeEventListener.bind(win);
		for (const type of RELEASES) method(type, release, true);
		method("blur", land);
	};
	const drop = () => {
		listen(false);
		win.removeEventListener("keydown", onKey, true);
		if (timer !== null) win.clearTimeout(timer);
		timer = null;
		gestures.delete(view);
	};
	function land() {
		drop();
		if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(HOLD, false));
	}
	function onKey(event: KeyboardEvent) {
		if (!MODIFIERS.has(event.key) && !isImeComposing(event)) land();
	}
	function release(event: Event) {
		if (!endsClick(view, event)) {
			land();
			return;
		}
		listen(false);
		const tapped = view.composing ? null : tappedCaret(view, press);
		if (tapped) view.dispatch(tapped);
		win.addEventListener("blur", land);
		win.addEventListener("keydown", onKey, true);
		timer = win.setTimeout(land, MULTI_CLICK_MS);
	}
	listen(true);
	gestures.set(view, drop);
	view.dispatch(view.state.tr.setMeta(HOLD, true));
}

function keepsFold(state: EditorState, pos: number): boolean {
	const node = state.doc.nodeAt(pos);
	const block = codeBlockOf(node);
	if (!node || !block) return false;
	const { head } = state.selection;
	return head <= pos + 1 + block.parts.openTo || head >= pos + node.nodeSize;
}

function collapsedCode(tr: Transaction, state: EditorState, previous: readonly number[]) {
	const collapse: unknown = tr.getMeta(COLLAPSE);
	const expand: unknown = tr.getMeta(EXPAND);
	if (!previous.length && typeof collapse !== "number") return previous;
	let next = tr.docChanged ? previous.map((pos) => tr.mapping.map(pos, 1)) : [...previous];
	if (typeof collapse === "number") next.push(collapse);
	if (typeof expand === "number") next = next.filter((pos) => pos !== expand);
	const kept = [...new Set(next)].filter((pos) => keepsFold(state, pos)).sort((a, b) => a - b);
	return samePositions(kept, previous) ? previous : kept.length ? kept : NONE;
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

const CODE_HIDDEN = { class: "hidden", "data-code-hidden": "" };

function codeDecorations(state: EditorState, collapsed: readonly number[]): Decoration[] {
	const decorations: Decoration[] = [];
	for (const block of liveCodeBlocks(state.doc)) {
		const { pos, node, text, parts } = block;
		const start = pos + 1;
		const span = (from: number, to: number, attrs: Record<string, string>) => {
			if (from < to) decorations.push(Decoration.inline(start + from, start + to, attrs));
		};
		const active = revealsCode(state, block);
		const folded = collapsed.includes(pos);
		const attrs: Record<string, string> = { "data-code": active ? "active" : "idle" };
		if (folded)
			attrs["data-code-folded"] = translate("chat.composer.chip.pasteLines", {
				count: parts.lines,
			});
		decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs));
		const fence = { class: active ? "text-text-muted" : "hidden", "data-code-fence": "" };
		if (folded && !active) span(0, text.length, CODE_HIDDEN);
		else if (folded) {
			span(0, parts.openTo, fence);
			span(parts.openTo, text.length, CODE_HIDDEN);
		} else {
			span(0, active ? parts.openTo : parts.bodyFrom, fence);
			const close = parts.closeFrom;
			if (close !== null)
				span(active ? close : Math.max(parts.bodyFrom, close - 1), text.length, fence);
		}
	}
	return decorations;
}

const GAP_CLASS =
	"pointer-events-none hidden h-[1lh] w-0 border-text-default border-l animate-caret-blink motion-reduce:animate-none in-[.ProseMirror-focused]:block";
const TABLE_ROLES = new WeakMap<PMNode, Decoration[]>();
const HEADER_CELL = { role: "columnheader", class: "tr-text-button tabular-nums" };
const BODY_CELL = { role: "cell", class: "tabular-nums" };

function gapWidget(view: EditorView): HTMLElement {
	const gap = view.dom.ownerDocument.createElement("div");
	gap.className = GAP_CLASS;
	gap.contentEditable = "true";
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
				const attrs = part.attrs.header ? HEADER_CELL : BODY_CELL;
				decorations.push(Decoration.node(partPos, partPos + part.nodeSize, attrs));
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
			init: () => ({
				live: true,
				revealed: NONE,
				collapsed: NONE,
				reveal: null,
				held: false,
				focused: false,
			}),
			apply(tr, value, _before, state) {
				const meta: unknown = tr.getMeta(presentationKey);
				const live = typeof meta === "boolean" ? meta : value.live;
				const previous = tr.docChanged
					? value.revealed.map((table) => tr.mapping.map(table, -1))
					: value.revealed;
				const switched = live && !value.live;
				const revealed = live ? revealedTables(tr, state, previous, switched) : NONE;
				const collapsed = collapsedCode(tr, state, value.collapsed);
				const hold: unknown = tr.getMeta(HOLD);
				const held = live && (typeof hold === "boolean" ? hold : value.held);
				const focus: unknown = tr.getMeta(FOCUS);
				const focused = typeof focus === "boolean" ? focus : value.focused;
				const reveal = nextReveal(tr, state, value.reveal, held, focused);
				return live === value.live &&
					revealed === value.revealed &&
					collapsed === value.collapsed &&
					reveal === value.reveal &&
					held === value.held &&
					focused === value.focused
					? value
					: { live, revealed, collapsed, reveal, held, focused };
			},
		},
		props: {
			handleDOMEvents: {
				focus(view) {
					if (view.state.selection instanceof GapCursor) view.focus();
					if (!presentationKey.getState(view.state)?.focused)
						view.dispatch(setComposerFocus(view.state.tr, true));
					return false;
				},
				blur(view, event) {
					const next = event.relatedTarget;
					if (view.composing || (next instanceof Node && view.dom.contains(next))) return false;
					const release = () => {
						if (view.isDestroyed || view.hasFocus()) return;
						if (presentationKey.getState(view.state)?.focused)
							view.dispatch(setComposerFocus(view.state.tr, false));
					};
					const pointer = pointers.get(view);
					if (pointer?.pressed) pointer.released = release;
					else release();
					return false;
				},
				mousedown(view, event) {
					if (event.button === 0 && isLiveMarkdown(view.state)) holdReveal(view, event);
					return false;
				},
			},
			attributes: (state) => ({ "data-live-markdown": String(isLiveMarkdown(state)) }),
			decorations(state) {
				const presentation = presentationKey.getState(state);
				const tables = presentation?.live
					? [
							...tableDecorations(state.doc, presentation),
							...codeDecorations(state, presentation.collapsed),
						]
					: [];
				const { selection } = state;
				if (!(selection instanceof GapCursor)) return DecorationSet.create(state.doc, tables);
				return DecorationSet.create(state.doc, [
					...tables,
					Decoration.widget(selection.head, gapWidget, {
						key: "composer-gap",
						side: -1,
						ignoreSelection: true,
					}),
				]);
			},
		},
		view(view) {
			const win = view.dom.ownerDocument.defaultView;
			const pointer: Pointer = { pressed: false, released: null };
			const press = () => {
				pointer.pressed = true;
			};
			const lift = () => {
				pointer.pressed = false;
				const release = pointer.released;
				pointer.released = null;
				if (release) win?.setTimeout(release, 0);
			};
			pointers.set(view, pointer);
			win?.addEventListener("pointerdown", press, true);
			win?.addEventListener("pointerup", lift, true);
			win?.addEventListener("pointercancel", lift, true);
			return {
				destroy() {
					gestures.get(view)?.();
					pointers.delete(view);
					win?.removeEventListener("pointerdown", press, true);
					win?.removeEventListener("pointerup", lift, true);
					win?.removeEventListener("pointercancel", lift, true);
				},
			};
		},
		appendTransaction(transactions, before, state) {
			const { selection } = state;
			const presentation = presentationKey.getState(state);
			if (!presentation?.live && selection instanceof GapCursor)
				return state.tr.setSelection(TextSelection.atEnd(state.doc));
			if (!presentation?.live || !(selection instanceof TextSelection)) return null;
			const switched = !isLiveMarkdown(before);
			const landed = transactions.some((tr) => tr.docChanged && landsAtOnce(tr));
			const completed = transactions.some((tr) => tr.docChanged) && completesTable(state);
			if (
				(switched || landed || completed) &&
				atFinalTableEnd(state) &&
				!presentation.revealed.length
			) {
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
