import { isImeComposing } from "@thinkrail/ui/keyboard";
import {
	hasLayer,
	hasPlatformModifier,
	isTextEntryTarget,
	MODAL_LAYER_SELECTOR,
	platformFamily,
} from "@/lib";
import { dictationFieldOf, inExcludedRoot } from "./field";
import type { DictationPhase } from "./session";

export const HOLD_MS = 300;
const FALLBACK = "[data-dictation-fallback]";
const FALLBACK_LAYER = "[data-dictation-fallback-layer]";

function isEligible(field: HTMLElement): boolean {
	return dictationFieldOf(field) === field && field.getClientRects().length > 0;
}

export function isDictationChord(
	event: Pick<KeyboardEvent, "code" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">,
	platform?: string,
): boolean {
	return (
		event.code === "Space" &&
		event.shiftKey &&
		!event.altKey &&
		hasPlatformModifier(event, platform)
	);
}

export function dictationShortcutLabel(platform?: string): string {
	return platformFamily(platform) === "apple" ? "⌘⇧Space" : "Ctrl+Shift+Space";
}

function layerFallback(active: Element | null): HTMLElement | null {
	const layer = active?.closest(FALLBACK_LAYER);
	const open = document.querySelectorAll(MODAL_LAYER_SELECTOR);
	if (!layer || open.length !== 1 || open[0] !== layer) return null;
	const field = layer.querySelector<HTMLElement>(FALLBACK);
	return field && isEligible(field) ? field : null;
}

/**
 * The field the chord dictates into: the focused text field, else, when nothing else owns the
 * keyboard (no modal, no other editor focused), the focused or most recently focused chat composer
 * while it is editable and rendered. Inside the one open modal layer that is a composer's own, it is
 * that composer.
 */
export function chordTarget(
	lastFallback: HTMLElement | null,
	dictating: HTMLElement | null,
): HTMLElement | null {
	if (dictating?.contains(document.activeElement)) return dictating;
	const focused = dictationFieldOf(document.activeElement);
	if (focused) return focused;
	const active = document.activeElement;
	if (isTextEntryTarget(active) || inExcludedRoot(active)) return null;
	if (hasLayer(document, MODAL_LAYER_SELECTOR)) return layerFallback(active);
	const fallback =
		active?.closest<HTMLElement>(FALLBACK) ??
		(lastFallback?.isConnected ? lastFallback : null) ??
		Array.from(document.querySelectorAll<HTMLElement>(FALLBACK)).find(isEligible);
	return fallback && isEligible(fallback) ? fallback : null;
}

export interface ChordHandlers {
	/** Starts or stops on `target`; returns whether this press started a dictation. */
	press: (target: HTMLElement) => boolean;
	release: () => void;
	lastFallback: () => HTMLElement | null;
	/** The field a dictation is running in: read-only meanwhile, so no longer "eligible". */
	dictating: () => HTMLElement | null;
}

export function stopsDictation(
	event: Pick<
		KeyboardEvent,
		| "key"
		| "altKey"
		| "ctrlKey"
		| "metaKey"
		| "shiftKey"
		| "isComposing"
		| "keyCode"
		| "defaultPrevented"
	>,
	dictating: { contains(node: Node | null): boolean } | null,
	target: Node | null,
	phase: DictationPhase,
): boolean {
	return (
		event.key === "Escape" &&
		!event.altKey &&
		!event.ctrlKey &&
		!event.metaKey &&
		!event.shiftKey &&
		!event.defaultPrevented &&
		!isImeComposing(event) &&
		(phase === "connecting" || phase === "listening") &&
		dictating?.contains(target) === true
	);
}

export function installDictationEscape(
	dictating: () => HTMLElement | null,
	phase: () => DictationPhase,
	stop: () => void,
): () => void {
	const onKeyDown = (event: KeyboardEvent) => {
		const target = event.composedPath()[0];
		const node = target instanceof Node ? target : null;
		if (!stopsDictation(event, dictating(), node, phase())) return;
		event.preventDefault();
		stop();
	};
	document.addEventListener("keydown", onKeyDown);
	return () => document.removeEventListener("keydown", onKeyDown);
}

/** ⌘⇧Space / Ctrl+Shift+Space: a tap toggles, holding past `HOLD_MS` is push-to-talk. */
export function installDictationChord(handlers: ChordHandlers): () => void {
	let held: number | null = null;
	const onKeyDown = (event: KeyboardEvent) => {
		if (!isDictationChord(event) || isImeComposing(event)) return;
		const target = chordTarget(handlers.lastFallback(), handlers.dictating());
		if (!target) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.repeat) return;
		target.focus();
		held = handlers.press(target) ? performance.now() : null;
	};
	const onKeyUp = (event: KeyboardEvent) => {
		if (held === null) return;
		if (
			![
				"Space",
				"ShiftLeft",
				"ShiftRight",
				"MetaLeft",
				"MetaRight",
				"ControlLeft",
				"ControlRight",
			].includes(event.code)
		)
			return;
		const at = held;
		held = null;
		if (performance.now() - at >= HOLD_MS) handlers.release();
	};
	window.addEventListener("keydown", onKeyDown, true);
	window.addEventListener("keyup", onKeyUp, true);
	return () => {
		window.removeEventListener("keydown", onKeyDown, true);
		window.removeEventListener("keyup", onKeyUp, true);
	};
}
