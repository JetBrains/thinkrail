import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

type LineAnchor = { owner: HTMLElement; column: string; index: string; offset: number };

const COLUMNS = ["unified", "deletions", "additions"] as const;

function columnLines(root: HTMLElement, column: string): HTMLElement[] {
	const lines = root
		.querySelector("diffs-container")
		?.shadowRoot?.querySelector(`[data-code][data-${column}]`)
		?.querySelectorAll<HTMLElement>("[data-line-index]");
	return lines ? [...lines] : [];
}

function scrollOwner(root: HTMLElement): HTMLElement {
	for (let node: HTMLElement | null = root; node; node = node.parentElement) {
		const overflow = getComputedStyle(node).overflowY;
		if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight) {
			return node;
		}
	}
	return root;
}

function firstVisibleIn(lines: HTMLElement[], top: number): HTMLElement | undefined {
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
	return found;
}

export function firstVisibleLine(root: HTMLElement): LineAnchor | null {
	const owner = scrollOwner(root);
	const top = owner.getBoundingClientRect().top;
	const bounds = root.getBoundingClientRect();
	if (owner !== root && (bounds.top > top || bounds.bottom <= top)) return null;
	let best: LineAnchor | null = null;
	for (const column of COLUMNS) {
		const line = firstVisibleIn(columnLines(root, column), top);
		const index = line?.dataset.lineIndex;
		if (!line || index === undefined) continue;
		const offset = line.getBoundingClientRect().top - top;
		if (!best || offset < best.offset) best = { owner, column, index, offset };
	}
	return best;
}

const RESTORE_FRAMES = 30;
const SETTLED_FRAMES = 2;
const USER_SCROLL_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

function drift(root: HTMLElement, anchor: LineAnchor): number | null {
	const line = columnLines(root, anchor.column).find(
		(candidate) => candidate.dataset.lineIndex === anchor.index,
	);
	return line
		? line.getBoundingClientRect().top - anchor.owner.getBoundingClientRect().top - anchor.offset
		: null;
}

function restore(root: HTMLElement, anchor: LineAnchor, done: () => void): () => void {
	let frame = 0;
	let frames = 0;
	let height = -1;
	let sized = 0;
	let still = 0;
	const stop = () => {
		cancelAnimationFrame(frame);
		for (const type of USER_SCROLL_EVENTS) anchor.owner.removeEventListener(type, stop, true);
	};
	const step = () => {
		const next = root.getBoundingClientRect().height;
		if (next !== height) {
			height = next;
			sized = 0;
		} else sized += 1;
		const delta = sized < SETTLED_FRAMES ? null : drift(root, anchor);
		if (delta !== null && Math.abs(delta) >= 1) {
			still = 0;
			anchor.owner.scrollTop += delta;
		} else if (delta !== null) still += 1;
		if (still < SETTLED_FRAMES && ++frames < RESTORE_FRAMES) frame = requestAnimationFrame(step);
		else {
			stop();
			done();
		}
	};
	for (const type of USER_SCROLL_EVENTS) {
		anchor.owner.addEventListener(type, stop, { capture: true, passive: true });
	}
	frame = requestAnimationFrame(step);
	return stop;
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
		const onScroll = (event: Event) => {
			const target = event.target;
			if (target instanceof Node && target !== document && !target.contains(root)) return;
			if (frame === 0) frame = requestAnimationFrame(capture);
		};
		document.addEventListener("scroll", onScroll, { capture: true, passive: true });
		capture();
		return () => {
			document.removeEventListener("scroll", onScroll, { capture: true });
			cancelAnimationFrame(frame);
		};
	}, [rootRef, enabled]);
	useLayoutEffect(() => {
		if (applied.current === wrapLines) return;
		applied.current = wrapLines;
		const root = rootRef.current;
		const saved = anchor.current;
		if (!root || !enabled || !saved) return;
		return restore(root, saved, () => {
			anchor.current = firstVisibleLine(root);
		});
	}, [rootRef, wrapLines, enabled]);
}
