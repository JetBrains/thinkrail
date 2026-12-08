import type { ContextBreakdown, ContextCategoryId } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";

export type ContextCell = ContextCategoryId | "free" | "buffer";

export const WAFFLE_CELLS = 100;

interface CellLook {
	label: MessageKey;
	swatch: string;
	fill: string;
}

export const CELL_LOOK = {
	system: {
		label: "panels.context.category.system",
		swatch: "bg-series-1",
		fill: "fill-series-1",
	},
	tools: { label: "panels.context.category.tools", swatch: "bg-series-8", fill: "fill-series-8" },
	skills: { label: "panels.context.category.skills", swatch: "bg-series-5", fill: "fill-series-5" },
	projectContext: {
		label: "panels.context.category.projectContext",
		swatch: "bg-series-2",
		fill: "fill-series-2",
	},
	user: { label: "panels.context.category.user", swatch: "bg-primary", fill: "fill-primary" },
	assistant: {
		label: "panels.context.category.assistant",
		swatch: "bg-series-3",
		fill: "fill-series-3",
	},
	toolResults: {
		label: "panels.context.category.toolResults",
		swatch: "bg-series-6",
		fill: "fill-series-6",
	},
	summary: {
		label: "panels.context.category.summary",
		swatch: "bg-series-7",
		fill: "fill-series-7",
	},
	free: { label: "panels.context.free", swatch: "bg-control-bg", fill: "fill-control-bg" },
	buffer: {
		label: "panels.context.buffer",
		swatch: "bg-feedback-warning-muted",
		fill: "fill-feedback-warning-muted",
	},
} as const satisfies Record<ContextCell, CellLook>;

export interface ContextPart {
	cell: ContextCell;
	tokens: number;
}

/** The window's parts in drawing order; the whole is the window, or the context when it is larger or unknown. */
export function contextParts(breakdown: ContextBreakdown): { parts: ContextPart[]; whole: number } {
	const parts: ContextPart[] = breakdown.categories.map((category) => ({
		cell: category.id,
		tokens: category.tokens,
	}));
	if (breakdown.freeTokens !== null) parts.push({ cell: "free", tokens: breakdown.freeTokens });
	if (breakdown.bufferTokens !== null && breakdown.bufferTokens > 0)
		parts.push({ cell: "buffer", tokens: breakdown.bufferTokens });
	const window = breakdown.contextWindow;
	const whole = window !== null && window >= breakdown.usedTokens ? window : breakdown.usedTokens;
	return { parts, whole };
}

/** One cell per percent of the whole, allotted by largest remainder so the cells always number 100. */
export function waffleCells(breakdown: ContextBreakdown): ContextCell[] {
	const { parts, whole } = contextParts(breakdown);
	const exact = parts.map((part) => (part.tokens / Math.max(1, whole)) * WAFFLE_CELLS);
	const counts = exact.map(Math.floor);
	const filled = parts.reduce((sum, part) => sum + part.tokens, 0);
	let left =
		Math.min(WAFFLE_CELLS, Math.round((filled / Math.max(1, whole)) * WAFFLE_CELLS)) -
		counts.reduce((sum, count) => sum + count, 0);
	for (const { at } of exact
		.map((value, at) => ({ at, rest: value - Math.floor(value) }))
		.sort((a, b) => b.rest - a.rest || a.at - b.at)) {
		if (left <= 0) break;
		counts[at] = (counts[at] ?? 0) + 1;
		left -= 1;
	}
	const cells: ContextCell[] = [];
	counts.forEach((count, at) => {
		const cell = parts[at]?.cell;
		for (let k = 0; cell && k < count && cells.length < WAFFLE_CELLS; k++) cells.push(cell);
	});
	while (cells.length < WAFFLE_CELLS) cells.push("free");
	return cells;
}

export interface BarSegment {
	cell: ContextCell;
	x: number;
	width: number;
}

/** The bar's segments as percents of the whole, laid end to end. */
export function barSegments(breakdown: ContextBreakdown): BarSegment[] {
	const { parts, whole } = contextParts(breakdown);
	const base = Math.max(1, whole);
	const segments: BarSegment[] = [];
	let x = 0;
	for (const part of parts) {
		if (part.tokens <= 0) continue;
		const width = (part.tokens / base) * 100;
		segments.push({ cell: part.cell, x, width });
		x += width;
	}
	return segments;
}

/** Where the auto-compact threshold falls on the bar, as a percent of the whole. */
export function thresholdPosition(breakdown: ContextBreakdown): number | null {
	const threshold = breakdown.autoCompact?.thresholdTokens ?? null;
	if (threshold === null || breakdown.contextWindow === null) return null;
	return (threshold / Math.max(1, contextParts(breakdown).whole)) * 100;
}

export function waffleSquares(breakdown: ContextBreakdown): { cell: ContextCell; key: string }[] {
	const seen = new Map<ContextCell, number>();
	return waffleCells(breakdown).map((cell) => {
		const index = seen.get(cell) ?? 0;
		seen.set(cell, index + 1);
		return { cell, key: `${cell}:${index}` };
	});
}

export function formatShare(tokens: number, whole: number): string {
	if (whole <= 0) return "0%";
	const percent = (tokens / whole) * 100;
	if (percent > 0 && percent < 0.1) return "<0.1%";
	return `${percent < 10 ? percent.toFixed(1) : Math.round(percent).toString()}%`;
}
