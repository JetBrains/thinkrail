import { type RefObject, useEffect, useRef, useSyncExternalStore } from "react";

/** `--panel-row-height` at the default density, used until the document is read. */
export const DEFAULT_ROW_HEIGHT = 22;

/** A `--panel-row-height` value in whole CSS pixels; the default when it does not parse. */
export function rowHeightOf(value: string): number {
	const height = Math.round(Number.parseFloat(value));
	return Number.isFinite(height) && height > 0 ? height : DEFAULT_ROW_HEIGHT;
}

let current: number | null = null;

function snapshot(): number {
	current ??= rowHeightOf(
		getComputedStyle(document.documentElement).getPropertyValue("--panel-row-height"),
	);
	return current;
}

function subscribe(onChange: () => void): () => void {
	current = null;
	const observer = new MutationObserver(() => {
		current = null;
		onChange();
	});
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-density"],
	});
	return () => observer.disconnect();
}

/**
 * The live `--panel-row-height` in whole pixels, re-read when the Density setting changes
 * `data-density` on `<html>`: the row height a virtualized list's `h-panel-row` rows, its
 * `fixedItemHeight`, its canvas and its scroll maths share.
 */
export function usePanelRowHeight(): number {
	return useSyncExternalStore(subscribe, snapshot, () => DEFAULT_ROW_HEIGHT);
}

export interface Viewport {
	scrollTop: number;
	height: number;
}

/**
 * `scroller`'s scroll position and height as last seen while it was attached: what a list keyed by its
 * row height re-reveals from once a Density change has already unmounted that scroller.
 */
export function useViewport(scroller: HTMLElement | null): RefObject<Viewport> {
	const viewport = useRef<Viewport>({ scrollTop: 0, height: 0 });
	useEffect(() => {
		if (!scroller) return;
		const record = () => {
			if (scroller.clientHeight > 0)
				viewport.current = { scrollTop: scroller.scrollTop, height: scroller.clientHeight };
		};
		record();
		const observer = new ResizeObserver(record);
		observer.observe(scroller);
		scroller.addEventListener("scroll", record, { passive: true });
		return () => {
			observer.disconnect();
			scroller.removeEventListener("scroll", record);
		};
	}, [scroller]);
	return viewport;
}
