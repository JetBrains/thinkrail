import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

type LineAnchor = { index: string; offset: number };

function anchorLines(root: HTMLElement): HTMLElement[] {
	const host = root.querySelector("diffs-container");
	const column = host?.shadowRoot?.querySelector("[data-code]");
	return column ? [...column.querySelectorAll<HTMLElement>("[data-line-index]")] : [];
}

export function firstVisibleLine(root: HTMLElement): LineAnchor | null {
	const lines = anchorLines(root);
	const top = root.getBoundingClientRect().top;
	let low = 0;
	let high = lines.length - 1;
	let found: HTMLElement | undefined;
	while (low <= high) {
		const middle = (low + high) >> 1;
		const line = lines[middle];
		if (!line) break;
		if (line.getBoundingClientRect().bottom > top) {
			found = line;
			high = middle - 1;
		} else low = middle + 1;
	}
	const index = found?.dataset.lineIndex;
	return found && index !== undefined
		? { index, offset: found.getBoundingClientRect().top - top }
		: null;
}

function restore(root: HTMLElement, anchor: LineAnchor): void {
	const line = anchorLines(root).find((candidate) => candidate.dataset.lineIndex === anchor.index);
	if (!line) return;
	root.scrollTop +=
		line.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.offset;
}

export function useWrapScrollAnchor(
	rootRef: RefObject<HTMLElement | null>,
	wrapLines: boolean,
	enabled: boolean,
): void {
	const anchor = useRef<LineAnchor | null>(null);
	const applied = useRef(wrapLines);
	useEffect(() => {
		const root = rootRef.current;
		if (!root || !enabled) return;
		let frame = 0;
		const capture = () => {
			frame = 0;
			anchor.current = firstVisibleLine(root);
		};
		const onScroll = () => {
			if (frame === 0) frame = requestAnimationFrame(capture);
		};
		root.addEventListener("scroll", onScroll, { passive: true });
		capture();
		return () => {
			root.removeEventListener("scroll", onScroll);
			cancelAnimationFrame(frame);
		};
	}, [rootRef, enabled]);
	useLayoutEffect(() => {
		if (applied.current === wrapLines) return;
		applied.current = wrapLines;
		const root = rootRef.current;
		const saved = anchor.current;
		if (!root || !enabled || !saved) return;
		let frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => {
				restore(root, saved);
				anchor.current = firstVisibleLine(root);
			});
		});
		return () => cancelAnimationFrame(frame);
	}, [rootRef, wrapLines, enabled]);
}
