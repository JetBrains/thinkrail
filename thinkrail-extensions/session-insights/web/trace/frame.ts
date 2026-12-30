import type { TraceEvent } from "@thinkrail/pi-session-insights/core";
import { isFailure, type SeriesKey, seriesOf, type TraceModel } from "./model";
import type { TimeScale, View } from "./scale";

export type ScrollAlign = "start" | "center" | "nearest";

/** Whether all of `row` shows in a list of `rowHeight` rows scrolled to `scrollTop` with `height` in view. */
export function rowInView(
	row: number,
	rowHeight: number,
	scrollTop: number,
	height: number,
): boolean {
	const top = row * rowHeight;
	return top >= scrollTop - 0.5 && top + rowHeight <= scrollTop + height + 0.5;
}

/**
 * Where to scroll a list of `rowHeight` rows to show `row`: at the top (`start`), in the middle
 * (`center`) or at the nearer edge (`nearest`); `null` when it already shows (for `start`, when it is
 * the top row).
 */
export function scrollTarget(
	row: number,
	rowHeight: number,
	scrollTop: number,
	height: number,
	align: ScrollAlign,
): number | null {
	const top = row * rowHeight;
	if (align === "start") return Math.abs(scrollTop - top) < 1 ? null : top;
	if (rowInView(row, rowHeight, scrollTop, height)) return null;
	if (align === "center") return Math.max(0, top - (height - rowHeight) / 2);
	return top < scrollTop ? top : top + rowHeight - height;
}

export interface RowAnchor {
	row: number;
	align: ScrollAlign;
}

/**
 * What a list of `rowHeight` rows, scrolled to `scrollTop` with `height` in view, brings back once its
 * rows change height: the `selected` row kept in view if all of it showed, else the top row back on top.
 */
export function densityAnchor(
	selected: number,
	rowHeight: number,
	scrollTop: number,
	height: number,
): RowAnchor {
	if (selected >= 0 && rowInView(selected, rowHeight, scrollTop, height))
		return { row: selected, align: "nearest" };
	return { row: Math.max(0, Math.round(scrollTop / rowHeight)), align: "start" };
}

/** Where a list's own scrolls left `scroller`; one they have not scrolled yet, a remounted list's, is at 0. */
export interface ListPosition {
	scroller: HTMLElement | null;
	top: number;
}

/** `scroller` where it stands now: what a scroll owed from here on may move. */
export function listPosition(scroller: HTMLElement | null): ListPosition {
	return { scroller, top: scroller?.scrollTop ?? 0 };
}

/** Whether the reader scrolled `scroller` away from `left`; the browser clamping a shorter list is no move. */
function readerMoved(scroller: HTMLElement, left: ListPosition): boolean {
	const most = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
	const top = left.scroller === scroller ? left.top : 0;
	return Math.abs(scroller.scrollTop - Math.min(top, most)) >= 1;
}

/** Frames a scroll to a row is retried while the list lays out (about a second). */
const SCROLL_TRIES = 60;

export interface RowReveal extends RowAnchor {
	scroller: HTMLElement | null;
	/** The list's row count: the scroll waits until they have laid out and the scroller scrolls. */
	rows: number;
	rowHeight: number;
	/** Where the list stood when the scroll came to be owed; kept current as the reveal scrolls it. */
	left: ListPosition;
	scrollTo: (top: number) => void;
	onSettled: () => void;
}

/**
 * Scrolls a virtualized list to `row` once its rows have laid out, then retries each frame, centring,
 * until all of the row shows; settles once it shows, when it already showed, once the reader has scrolled
 * the list, or after about a second. Returns the cancel.
 */
export function revealRow(reveal: RowReveal): () => void {
	const { scroller, rows, row, rowHeight, align, left, scrollTo, onSettled } = reveal;
	let frame = 0;
	let tries = 0;
	let attempted = false;
	const cancel = () => {
		cancelAnimationFrame(frame);
		scroller?.removeEventListener("scroll", yieldToReader);
	};
	const settle = () => {
		cancel();
		onSettled();
	};
	const yieldToReader = () => {
		if (!scroller || !readerMoved(scroller, left)) return false;
		settle();
		return true;
	};
	const run = () => {
		if (yieldToReader()) return;
		const height = scroller?.clientHeight ?? 0;
		if (scroller && height > 0 && (scroller.scrollHeight > height || rows * rowHeight <= height)) {
			if (attempted && rowInView(row, rowHeight, scroller.scrollTop, height)) {
				settle();
				return;
			}
			const top = scrollTarget(
				row,
				rowHeight,
				scroller.scrollTop,
				height,
				attempted ? "center" : align,
			);
			if (top === null && !attempted && align !== "start") {
				settle();
				return;
			}
			attempted = true;
			if (top !== null) scrollTo(top);
			Object.assign(left, listPosition(scroller));
		}
		tries += 1;
		if (tries < SCROLL_TRIES) frame = requestAnimationFrame(run);
		else settle();
	};
	scroller?.addEventListener("scroll", yieldToReader, { passive: true });
	run();
	return cancel;
}

/** Narrower spans than this draw as a 1px tick; group rows merge their children per pixel. */
const MIN_BAR_PX = 1;

export type BarShape =
	/** A call with a duration. */
	| "span"
	/** A moment: a prompt, a marker, a call without a duration. */
	| "point"
	/** A call that never got a result. */
	| "missing"
	/** The extent of a turn or a subagent run. */
	| "extent";

export interface Bar {
	row: number;
	event: number;
	x0: number;
	x1: number;
	shape: BarShape;
	series: SeriesKey | null;
	error: boolean;
	/** The span's timing is approximated from timestamps, not pi's `durationMs`. */
	approximate: boolean;
	label: string;
}

/** A merged pixel run of a collapsed row's descendants: one colour per pixel, failures winning. */
export interface Tick {
	row: number;
	x: number;
	width: number;
	series: SeriesKey;
	error: boolean;
}

export interface Frame {
	firstRow: number;
	bars: Bar[];
	ticks: Tick[];
}

export interface FrameInput {
	model: TraceModel;
	rows: readonly number[];
	open: (index: number) => boolean;
	scale: TimeScale;
	view: View;
	width: number;
	rowHeight: number;
	scrollTop: number;
	height: number;
}

function xOf(scale: TimeScale, view: View, width: number, time: number): number {
	return ((scale.toUnit(time) - view.u0) / (view.u1 - view.u0)) * width;
}

function barLabel(event: TraceEvent): string {
	switch (event.kind) {
		case "tool":
			return event.head ?? event.tool;
		case "llm":
			return event.model?.split("/").pop() ?? "";
		case "subagent":
			return event.role ?? "";
		default:
			return "";
	}
}

function shapeOf(event: TraceEvent): BarShape {
	if (event.kind === "turn" || event.kind === "subagent") return "extent";
	if (event.kind === "tool" && event.missing) return "missing";
	if (event.kind === "mark" || event.t1 <= event.t0) return "point";
	return "span";
}

export interface PixelSpan {
	x0: number;
	x1: number;
	series: SeriesKey;
	error: boolean;
}

/**
 * Level of detail for dense rows: spans are rasterized to whole pixels inside `0..width`, a failing
 * span wins its pixels, and equal neighbours merge into one run.
 */
export function mergePixels(spans: readonly PixelSpan[], width: number): Omit<Tick, "row">[] {
	const columns = Math.max(0, Math.ceil(width));
	if (columns === 0) return [];
	const series: (SeriesKey | null)[] = new Array(columns).fill(null);
	const errors = new Uint8Array(columns);
	for (const span of spans) {
		if (span.x1 < 0 || span.x0 > width) continue;
		const from = Math.min(columns - 1, Math.max(0, Math.floor(span.x0)));
		const to = Math.min(columns, Math.max(from + MIN_BAR_PX, Math.ceil(span.x1)));
		for (let x = from; x < to; x++) {
			if (errors[x]) continue;
			series[x] = span.series;
			if (span.error) errors[x] = 1;
		}
	}
	const out: Omit<Tick, "row">[] = [];
	for (let x = 0; x < columns; x++) {
		const key = series[x];
		if (!key) continue;
		const error = errors[x] === 1;
		const last = out[out.length - 1];
		if (last && last.x + last.width === x && last.series === key && last.error === error)
			last.width += 1;
		else out.push({ x, width: 1, series: key, error });
	}
	return out;
}

/** The bars and merged ticks of the rows inside the viewport; nothing outside it is computed. */
export function layoutFrame(input: FrameInput): Frame {
	const { model, rows, scale, view, width, rowHeight } = input;
	const firstRow = Math.max(0, Math.floor(input.scrollTop / rowHeight));
	const lastRow = Math.min(
		rows.length,
		Math.ceil((input.scrollTop + input.height) / rowHeight) + 1,
	);
	const bars: Bar[] = [];
	const ticks: Tick[] = [];
	for (let row = firstRow; row < lastRow; row++) {
		const index = rows[row];
		const event = index === undefined ? undefined : model.at(index);
		if (index === undefined || !event) continue;
		const x0 = xOf(scale, view, width, event.t0);
		const x1 = Math.max(x0, xOf(scale, view, width, event.t1));
		bars.push({
			row,
			event: index,
			x0,
			x1,
			shape: shapeOf(event),
			series: seriesOf(event),
			error: event.error === true,
			approximate: event.timing === "approximated",
			label: barLabel(event),
		});
		if (event.kind !== "turn" || input.open(index)) continue;
		const spans: PixelSpan[] = [];
		const end = model.end[index] ?? index + 1;
		for (let child = index + 1; child < end; child++) {
			const descendant = model.at(child);
			if (!descendant || (descendant.kind !== "tool" && descendant.kind !== "llm")) continue;
			const series = seriesOf(descendant);
			if (!series) continue;
			const failed = isFailure(descendant);
			const from = failed && descendant.kind === "llm" ? descendant.t1 : descendant.t0;
			spans.push({
				x0: xOf(scale, view, width, from),
				x1: xOf(scale, view, width, descendant.t1),
				series,
				error: failed,
			});
		}
		for (const tick of mergePixels(spans, width)) ticks.push({ ...tick, row });
	}
	return { firstRow, bars, ticks };
}

export interface Hit {
	row: number;
	event: number;
	onBar: boolean;
}

/** The row under a point, and whether the point is on its bar (with a few pixels of slack). */
export function hitTest(
	frame: Frame,
	rowHeight: number,
	scrollTop: number,
	x: number,
	y: number,
	slack = 4,
): Hit | null {
	const row = Math.floor((y + scrollTop) / rowHeight);
	const bar = frame.bars.find((candidate) => candidate.row === row);
	if (!bar) return null;
	const right = bar.shape === "span" || bar.shape === "extent" ? bar.x1 : bar.x0;
	return { row, event: bar.event, onBar: x >= bar.x0 - slack && x <= right + slack };
}
