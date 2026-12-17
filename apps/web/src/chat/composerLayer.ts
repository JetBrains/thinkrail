import { canFocus, TABBABLE_SELECTOR } from "@thinkrail/ui/focus";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, type Selection, TextSelection } from "@tiptap/pm/state";
import { sameDraft } from "./composerDraft";
import { readComposerDoc, toDocPos, toTextOffset } from "./composerSource";

export interface ComposerSnapshot {
	readonly doc: PMNode;
	readonly selection: Selection;
	readonly scroll: number;
}

type LayerKey = Pick<
	KeyboardEvent,
	| "key"
	| "altKey"
	| "ctrlKey"
	| "metaKey"
	| "shiftKey"
	| "isComposing"
	| "keyCode"
	| "defaultPrevented"
>;

export function closesComposerLayer(event: LayerKey, dictating: boolean): boolean {
	return (
		event.key === "Escape" &&
		!event.altKey &&
		!event.ctrlKey &&
		!event.metaKey &&
		!event.shiftKey &&
		!event.defaultPrevented &&
		!isImeComposing(event) &&
		!dictating
	);
}

export function layerTabTarget<T>(
	stops: readonly T[],
	place: (stop: T) => -1 | 0 | 1,
	backward: boolean,
): T | null {
	const next = backward
		? stops.findLast((stop) => place(stop) === -1)
		: stops.find((stop) => place(stop) === 1);
	return next ?? (backward ? stops.at(-1) : stops[0]) ?? null;
}

const isTabStop = (element: HTMLElement) =>
	element.tabIndex >= 0 && canFocus(element) && getComputedStyle(element).visibility === "visible";

export function nextLayerStop(
	layer: HTMLElement,
	from: Element,
	backward: boolean,
): HTMLElement | null {
	const stops = Array.from(layer.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(
		isTabStop,
	);
	return layerTabTarget(
		stops,
		(stop) =>
			stop === from
				? 0
				: from.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING
					? 1
					: -1,
		backward,
	);
}

const LIVE_OVER_LAYER = "[data-toast-viewport], [data-window-controls]";

function appRoot(layer: Element): Element {
	let root = layer;
	while (root.parentElement && root.parentElement !== layer.ownerDocument.body)
		root = root.parentElement;
	return root;
}

export function inertOutside(layer: Element): () => void {
	const marked: Element[] = [];
	const root = appRoot(layer);
	for (let node = layer; node !== root && node.parentElement; node = node.parentElement)
		for (const sibling of node.parentElement.children) {
			if (sibling === node || sibling.hasAttribute("inert")) continue;
			if (sibling.matches(LIVE_OVER_LAYER) || sibling.querySelector(LIVE_OVER_LAYER)) continue;
			sibling.setAttribute("inert", "");
			marked.push(sibling);
		}
	return () => {
		for (const element of marked) element.removeAttribute("inert");
	};
}

export function strayLayerKey(layer: Element, target: Element): boolean {
	if (layer.contains(target)) return false;
	return target === layer.ownerDocument.body || appRoot(layer).contains(target);
}

export function restoredSelection(state: EditorState, saved: ComposerSnapshot): Selection | null {
	if (state.doc === saved.doc) return saved.selection;
	if (!sameDraft(readComposerDoc(state.doc), readComposerDoc(saved.doc))) return null;
	const offset = (pos: number) => toDocPos(state.doc, toTextOffset(saved.doc, pos));
	return TextSelection.create(
		state.doc,
		offset(saved.selection.anchor),
		offset(saved.selection.head),
	);
}
