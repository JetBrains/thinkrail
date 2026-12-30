import { describe, expect, test } from "bun:test";
import type { TraceEvent } from "@thinkrail/pi-session-insights/core";
import { fakeCanvas, PALETTE, recordingContext, withBrowser } from "./canvas.test";
import { llm, sampleEvents, T0, tool, turn } from "./events.test";
import {
	densityAnchor,
	hitTest,
	layoutFrame,
	listPosition,
	mergePixels,
	revealRow,
	rowInView,
	scrollTarget,
} from "./frame";
import { GanttEngine, type GanttText, headerBands } from "./gantt";
import { TraceModel } from "./model";
import { TimeScale } from "./scale";

const ROW_HEIGHT = 22;
/** The default density's row height and the loosest stop's: every geometry test runs at both. */
const ROW_HEIGHTS = [ROW_HEIGHT, 26] as const;

function frameFor(
	events: readonly TraceEvent[],
	open: ReadonlyMap<string, boolean>,
	scrollTop = 0,
	rowHeight = ROW_HEIGHT,
) {
	const model = new TraceModel(events);
	const start = events[0]?.t0 ?? 0;
	const end = Math.max(...events.map((event) => event.t1));
	const scale = new TimeScale(start, end, [], null);
	const rows = model.visible(open, null).rows;
	return {
		model,
		rows,
		frame: layoutFrame({
			model,
			rows,
			open: (index) => model.isOpen(index, open),
			scale,
			view: { u0: scale.min, u1: scale.max },
			width: 1000,
			rowHeight,
			scrollTop,
			height: rowHeight * 4,
		}),
	};
}

describe("mergePixels", () => {
	test("rasterizes spans to whole pixels, merges equal neighbours and lets failures win", () => {
		const runs = mergePixels(
			[
				{ x0: 0.2, x1: 3.6, series: "series-1", error: false },
				{ x0: 2.1, x1: 2.4, series: "series-4", error: true },
				{ x0: 5, x1: 5.2, series: "series-1", error: false },
				{ x0: 9.5, x1: 40, series: "series-3", error: false },
			],
			10,
		);
		expect(runs).toEqual([
			{ x: 0, width: 2, series: "series-1", error: false },
			{ x: 2, width: 1, series: "series-4", error: true },
			{ x: 3, width: 1, series: "series-1", error: false },
			{ x: 5, width: 1, series: "series-1", error: false },
			{ x: 9, width: 1, series: "series-3", error: false },
		]);
		expect(mergePixels([{ x0: -50, x1: -10, series: "series-1", error: false }], 10)).toEqual([]);
	});
});

describe("layoutFrame", () => {
	test("lays out only the rows in view, with each event's shape, series and flags", () => {
		const { frame, model } = frameFor(sampleEvents(), new Map());
		expect(frame.bars.map((bar) => model.at(bar.event)?.id)).toEqual([
			"m0",
			"u1",
			"a1",
			"t1",
			"t2",
		]);
		const [mark, turnBar, call, failed] = frame.bars;
		expect(mark?.shape).toBe("point");
		expect(turnBar?.shape).toBe("extent");
		expect(call).toMatchObject({ shape: "span", series: "series-3", label: "claude-test" });
		expect(failed).toMatchObject({ shape: "span", error: true, series: "series-4", label: "bash" });
		expect((call?.x1 ?? 0) - (call?.x0 ?? 0)).toBeGreaterThan(0);
		for (const rowHeight of ROW_HEIGHTS) {
			const scrolled = frameFor(sampleEvents(), new Map(), rowHeight * 5, rowHeight).frame;
			expect(scrolled.firstRow).toBe(5);
		}
	});

	test("a collapsed turn draws its descendants as merged ticks, a failed call only at its end", () => {
		const { frame } = frameFor(
			sampleEvents(),
			new Map([
				["u2", false],
				["u1", false],
			]),
		);
		const rows = frame.ticks.map((tick) => tick.row);
		expect(new Set(rows)).toEqual(new Set([1, 2]));
		expect(frame.ticks.some((tick) => tick.row === 1 && tick.error && tick.width > 2)).toBe(true);
		const failedCall = frame.ticks.filter((tick) => tick.row === 2 && tick.error);
		expect(failedCall).toHaveLength(1);
		expect(failedCall[0]?.width).toBe(1);
	});

	test("hit testing finds the row under the pointer and whether it is on the bar", () => {
		for (const rowHeight of ROW_HEIGHTS) {
			const { frame, model } = frameFor(sampleEvents(), new Map(), 0, rowHeight);
			const call = frame.bars.find((bar) => model.at(bar.event)?.id === "a1");
			if (!call) throw new Error("no bar for a1");
			const y = call.row * rowHeight + rowHeight / 2;
			expect(hitTest(frame, rowHeight, 0, (call.x0 + call.x1) / 2, y)).toEqual({
				row: call.row,
				event: call.event,
				onBar: true,
			});
			expect(hitTest(frame, rowHeight, 0, call.x1 + 200, y)?.onBar).toBe(false);
			expect(hitTest(frame, rowHeight, 0, 10, rowHeight * 40)).toBeNull();
		}
	});

	test("a row's first and last pixel hit it at any row height, scrolled or not", () => {
		for (const rowHeight of ROW_HEIGHTS) {
			const scrollTop = rowHeight * 2;
			const { frame } = frameFor(sampleEvents(), new Map(), scrollTop, rowHeight);
			for (const bar of frame.bars) {
				const top = bar.row * rowHeight - scrollTop;
				expect(hitTest(frame, rowHeight, scrollTop, bar.x0, top)?.row).toBe(bar.row);
				expect(hitTest(frame, rowHeight, scrollTop, bar.x0, top + rowHeight - 1)?.row).toBe(
					bar.row,
				);
			}
		}
		const dense = frameFor(sampleEvents(), new Map(), 0, 22).frame;
		const loose = frameFor(sampleEvents(), new Map(), 0, 26).frame;
		expect(hitTest(dense, 22, 0, 10, 46)?.row).toBe(2);
		expect(hitTest(loose, 26, 0, 10, 46)?.row).toBe(1);
	});

	test("10,000 spans in collapsed turns lay out within the 8 ms frame budget", () => {
		const events: TraceEvent[] = [];
		for (let turnIndex = 0; turnIndex < 40; turnIndex += 1) {
			const base = T0 + turnIndex * 250_000;
			const turnId = `u${turnIndex}`;
			events.push(turn(turnId, turnIndex + 1, base, base + 250_000));
			for (let call = 0; call < 125; call += 1) {
				const at = base + call * 2_000;
				const callId = `${turnId}-a${call}`;
				events.push(llm(callId, turnId, at, at + 800));
				events.push(
					tool(`${callId}-t`, callId, at + 800, at + 1_900, call % 50 === 0 ? { error: true } : {}),
				);
			}
		}
		const model = new TraceModel(events);
		const closed = new Map(
			events.filter((event) => event.kind === "turn").map((event) => [event.id, false]),
		);
		const scale = new TimeScale(T0, T0 + 40 * 250_000, [], null);
		const rows = model.visible(closed, null).rows;
		const input = {
			model,
			rows,
			open: (index: number) => model.isOpen(index, closed),
			scale,
			view: { u0: scale.min, u1: scale.max },
			width: 1600,
			rowHeight: ROW_HEIGHT,
			scrollTop: 0,
			height: ROW_HEIGHT * 40,
		};
		layoutFrame(input);
		let frame = layoutFrame(input);
		let elapsed = Number.POSITIVE_INFINITY;
		for (let run = 0; run < 3; run += 1) {
			const started = performance.now();
			frame = layoutFrame(input);
			elapsed = Math.min(elapsed, performance.now() - started);
		}
		expect(events.length).toBe(10_040);
		expect(frame.bars).toHaveLength(40);
		expect(elapsed).toBeLessThan(process.env.SESSION_INSIGHTS_PERF === "1" ? 8 : 500);
	});
});

describe.each(ROW_HEIGHTS)("scrolling a row into view at %ipx rows", (rowHeight) => {
	const height = rowHeight * 10;

	test("a row shows only when all of it is inside the viewport", () => {
		expect(rowInView(0, rowHeight, 0, height)).toBe(true);
		expect(rowInView(9, rowHeight, 0, height)).toBe(true);
		expect(rowInView(10, rowHeight, 0, height)).toBe(false);
		expect(rowInView(4, rowHeight, rowHeight * 5, height)).toBe(false);
	});

	test("a jump centres a row out of view; a row in view stays put", () => {
		expect(scrollTarget(500, rowHeight, 0, height, "center")).toBe(
			500 * rowHeight - (height - rowHeight) / 2,
		);
		expect(scrollTarget(2, rowHeight, 0, height, "center")).toBeNull();
		expect(scrollTarget(1, rowHeight, rowHeight * 300, height, "center")).toBe(0);
	});

	test("moving past an edge scrolls just enough; restoring the top row puts it at the top", () => {
		expect(scrollTarget(10, rowHeight, 0, height, "nearest")).toBe(rowHeight);
		expect(scrollTarget(3, rowHeight, rowHeight * 5, height, "nearest")).toBe(rowHeight * 3);
		expect(scrollTarget(40, rowHeight, 0, height, "start")).toBe(rowHeight * 40);
		expect(scrollTarget(40, rowHeight, rowHeight * 40, height, "start")).toBeNull();
	});

	test("after a height change the selection comes back in view and the top row back on top", () => {
		const other = rowHeight === ROW_HEIGHT ? 26 : ROW_HEIGHT;
		const scrollTop = scrollTarget(300, other, 0, height, "center") ?? 0;
		expect(rowInView(300, other, scrollTop, height)).toBe(true);
		const next = scrollTarget(300, rowHeight, scrollTop, height, "nearest");
		expect(rowInView(300, rowHeight, next ?? scrollTop, height)).toBe(true);
		const top = Math.floor(scrollTop / other);
		const restored = scrollTarget(top, rowHeight, scrollTop, height, "start") ?? scrollTop;
		expect(Math.floor(restored / rowHeight)).toBe(top);
	});
});

describe("re-revealing after a Density change", () => {
	const before = ROW_HEIGHT;
	const after = 26;
	const height = before * 10;

	function remounted(rows: number, viewport: number) {
		const box = Object.assign(new EventTarget(), {
			clientHeight: viewport,
			scrollHeight: viewport,
			scrollTop: 0,
		});
		return {
			box,
			scroller: box as unknown as HTMLElement,
			layOut: () => {
				box.scrollHeight = Math.max(viewport, rows * after);
			},
			scrollTo: (top: number) => {
				box.scrollTop = Math.max(0, Math.min(top, box.scrollHeight - box.clientHeight));
			},
			readerScroll: (top: number) => {
				box.scrollTop = top;
				box.dispatchEvent(new Event("scroll"));
			},
		};
	}

	test("a selection all in view is kept in view; otherwise the top row goes back on top", () => {
		const scrollTop = before * 10;
		expect(densityAnchor(19, before, scrollTop, height)).toEqual({ row: 19, align: "nearest" });
		expect(densityAnchor(10, before, scrollTop, height)).toEqual({ row: 10, align: "nearest" });
		expect(densityAnchor(20, before, scrollTop, height)).toEqual({ row: 10, align: "start" });
		expect(densityAnchor(9, before, scrollTop, height)).toEqual({ row: 10, align: "start" });
		expect(densityAnchor(-1, before, scrollTop + 5, height)).toEqual({ row: 10, align: "start" });
		expect(densityAnchor(-1, before, scrollTop + before * 0.75, height)).toEqual({
			row: 11,
			align: "start",
		});
	});

	test("the viewport is the one recorded while attached: a detached scroller's height hides the selection", () => {
		expect(densityAnchor(19, before, before * 10, 0)).toEqual({ row: 10, align: "start" });
	});

	test("the selection near the old viewport's bottom shows in the remounted list", () => {
		const anchor = densityAnchor(39, before, before * 30, height);
		expect(anchor).toEqual({ row: 39, align: "nearest" });
		const list = remounted(200, after * 9);
		list.layOut();
		let settled = false;
		withBrowser(recordingContext().context, (flush) => {
			revealRow({
				scroller: list.scroller,
				rows: 200,
				rowHeight: after,
				...anchor,
				left: listPosition(null),
				scrollTo: list.scrollTo,
				onSettled: () => {
					settled = true;
				},
			});
			flush();
		});
		expect(settled).toBe(true);
		expect(rowInView(39, after, list.box.scrollTop, list.box.clientHeight)).toBe(true);
	});

	test("the remounted list waits for its rows to lay out, then puts the old top row back on top", () => {
		const anchor = densityAnchor(3, before, before * 40, height);
		expect(anchor).toEqual({ row: 40, align: "start" });
		const list = remounted(200, after * 9);
		let settled = false;
		withBrowser(recordingContext().context, (flush) => {
			revealRow({
				scroller: list.scroller,
				rows: 200,
				rowHeight: after,
				...anchor,
				left: listPosition(null),
				scrollTo: list.scrollTo,
				onSettled: () => {
					settled = true;
				},
			});
			flush();
			expect(list.box.scrollTop).toBe(0);
			list.layOut();
			flush();
			expect(list.box.scrollTop).toBe(40 * after);
			expect(settled).toBe(false);
			flush();
		});
		expect(settled).toBe(true);
	});

	test("a scroll the reader makes first is kept, whether or not the reveal has scrolled yet", () => {
		for (const revealedFirst of [false, true]) {
			const list = remounted(200, after * 9);
			let settled = 0;
			withBrowser(recordingContext().context, (flush) => {
				revealRow({
					scroller: list.scroller,
					rows: 200,
					rowHeight: after,
					row: 40,
					align: "start",
					left: listPosition(null),
					scrollTo: list.scrollTo,
					onSettled: () => {
						settled += 1;
					},
				});
				list.layOut();
				if (revealedFirst) flush();
				expect(list.box.scrollTop).toBe(revealedFirst ? 40 * after : 0);
				expect(settled).toBe(0);
				list.readerScroll(600);
				expect(settled).toBe(1);
				flush();
				flush();
			});
			expect(settled).toBe(1);
			expect(list.box.scrollTop).toBe(600);
		}
	});

	test("a reveal started after the reader scrolled gives way; one owed from there scrolls", () => {
		const list = remounted(200, after * 9);
		list.layOut();
		const reveal = (left: ReturnType<typeof listPosition>) =>
			withBrowser(recordingContext().context, (flush) => {
				revealRow({
					scroller: list.scroller,
					rows: 200,
					rowHeight: after,
					row: 40,
					align: "start",
					left,
					scrollTo: list.scrollTo,
					onSettled: () => {},
				});
				flush();
			});
		const before = listPosition(list.scroller);
		list.readerScroll(600);
		reveal(before);
		expect(list.box.scrollTop).toBe(600);
		reveal(listPosition(list.scroller));
		expect(list.box.scrollTop).toBe(40 * after);
	});

	test("a list that shrinks under the reveal is not taken for the reader's scroll", () => {
		const list = remounted(200, after * 9);
		list.layOut();
		list.box.scrollTop = 4_000;
		const left = listPosition(list.scroller);
		list.box.scrollHeight = 100 * after;
		list.readerScroll(list.box.scrollHeight - list.box.clientHeight);
		withBrowser(recordingContext().context, (flush) => {
			revealRow({
				scroller: list.scroller,
				rows: 100,
				rowHeight: after,
				row: 40,
				align: "start",
				left,
				scrollTo: list.scrollTo,
				onSettled: () => {},
			});
			flush();
		});
		expect(list.box.scrollTop).toBe(40 * after);
	});

	test("a selection already in view settles without a scroll", () => {
		const list = remounted(200, after * 9);
		list.layOut();
		let settled = false;
		withBrowser(recordingContext().context, () => {
			revealRow({
				scroller: list.scroller,
				rows: 200,
				rowHeight: after,
				row: 2,
				align: "center",
				left: listPosition(null),
				scrollTo: list.scrollTo,
				onSettled: () => {
					settled = true;
				},
			});
		});
		expect(settled).toBe(true);
		expect(list.box.scrollTop).toBe(0);
	});
});

describe.each(ROW_HEIGHTS)("the Gantt draws and hits the tree's %ipx rows", (rowHeight) => {
	const text: GanttText = {
		font: "12px sans-serif",
		time: () => "10:00",
		date: () => "Nov 1",
		breakLabel: () => "",
		hover: () => "call",
		band: () => "",
		hidden: () => "",
	};

	test("the selection's outline sits on its row and a click on that row selects it", () => {
		const events = sampleEvents();
		const model = new TraceModel(events);
		const open = new Map<string, boolean>();
		const rows = model.visible(open, null).rows;
		const scale = new TimeScale(T0, T0 + 610_000, [], null);
		const selected = model.indexOf("a2");
		const row = rows.indexOf(selected);
		const scrollTop = rowHeight * 2;
		const { context, record } = recordingContext();
		withBrowser(context, (flush) => {
			const engine = new GanttEngine(fakeCanvas(context), fakeCanvas(context), fakeCanvas(context));
			engine.setPalette(PALETTE, text);
			engine.setSize(1000, rowHeight * 8, 1);
			engine.setScroll(scrollTop);
			engine.setState({
				model,
				rows,
				runs: new Map(),
				open: (index) => model.isOpen(index, open),
				scale,
				view: { u0: scale.min, u1: scale.max },
				selected,
				hits: new Set(),
				bands: headerBands(false, false),
				analysis: null,
				pick: null,
				keep: null,
				flows: [],
				rowHeight,
			});
			flush();
			const top = row * rowHeight - scrollTop;
			const outline = record.rects.find((rect) => rect.height === rowHeight - 5);
			expect(outline?.y).toBe(top + 2.5);
			const x = (outline?.x ?? 0) + (outline?.width ?? 0) / 2;
			expect(engine.hitAt(x, top + rowHeight / 2)).toMatchObject({ row, event: selected });
			expect(engine.hitAt(x, top + rowHeight)?.row).toBe(row + 1);
			expect(engine.hitAt(x, top - 1)?.row).toBe(row - 1);
		});
	});
});
