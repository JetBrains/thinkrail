import { describe, expect, test } from "bun:test";
import type { ContextBreakdown, ContextCategoryId } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionStatsBar } from "../chat/SessionStatsBar";
import { ContextBreakdownView } from "./ContextRailPane";
import { formatShare, WAFFLE_CELLS, waffleCells } from "./contextPaneModel";

function categories(
	tokens: Partial<Record<ContextCategoryId, number>>,
): ContextBreakdown["categories"] {
	const ids: ContextCategoryId[] = [
		"system",
		"tools",
		"skills",
		"projectContext",
		"user",
		"assistant",
		"toolResults",
		"summary",
	];
	return ids.map((id) => ({ id, tokens: tokens[id] ?? 0, count: 0, items: [] }));
}

function breakdown(overrides: Partial<ContextBreakdown> = {}): ContextBreakdown {
	return {
		sessionId: "s1",
		model: { provider: "anthropic", id: "claude-x", name: "Claude X" },
		contextWindow: 200_000,
		usedTokens: 62_000,
		exact: true,
		autoCompact: { reserveTokens: 16_000, thresholdTokens: 184_000 },
		freeTokens: 122_000,
		bufferTokens: 16_000,
		categories: categories({
			system: 4_000,
			tools: 13_000,
			skills: 2_000,
			projectContext: 3_000,
			user: 6_000,
			assistant: 10_000,
			toolResults: 24_000,
		}),
		...overrides,
	};
}

describe("waffleCells", () => {
	test("allots one cell per percent of the window, buffer last", () => {
		const cells = waffleCells(breakdown());
		expect(cells).toHaveLength(WAFFLE_CELLS);
		expect(cells.filter((cell) => cell === "toolResults")).toHaveLength(12);
		expect(cells.filter((cell) => cell === "free")).toHaveLength(61);
		expect(cells.filter((cell) => cell === "buffer")).toHaveLength(8);
		expect(cells.at(-1)).toBe("buffer");
	});

	test("fills the grid with categories when the window is unknown", () => {
		const cells = waffleCells(
			breakdown({ contextWindow: null, freeTokens: null, bufferTokens: null, autoCompact: null }),
		);
		expect(cells).toHaveLength(WAFFLE_CELLS);
		expect(cells).not.toContain("free");
		expect(cells).not.toContain("buffer");
	});

	test("never overflows the grid when the context exceeds the window", () => {
		const cells = waffleCells(
			breakdown({
				contextWindow: 10_000,
				freeTokens: 0,
				bufferTokens: 0,
				categories: categories({ toolResults: 30_000 }),
				usedTokens: 30_000,
			}),
		);
		expect(cells).toHaveLength(WAFFLE_CELLS);
		expect(new Set(cells)).toEqual(new Set(["toolResults"]));
	});
});

describe("formatShare", () => {
	test("keeps a decimal under ten percent and marks tiny shares", () => {
		expect(formatShare(62_000, 200_000)).toBe("31%");
		expect(formatShare(4_200, 200_000)).toBe("2.1%");
		expect(formatShare(10, 200_000)).toBe("<0.1%");
		expect(formatShare(0, 200_000)).toBe("0.0%");
		expect(formatShare(1, 0)).toBe("0%");
	});
});

describe("ContextBreakdownView", () => {
	test("shows the exact total against the window with every category, free space and the buffer", () => {
		const markup = renderToStaticMarkup(<ContextBreakdownView breakdown={breakdown()} />);
		expect(markup).toContain('data-exact="true"');
		expect(markup).toContain("62k / 200k tokens");
		expect(markup).toContain(">31%<");
		expect(markup).toContain("Claude X");
		expect(markup).toContain("Auto-compacts at 184k");
		expect(markup).not.toContain('data-testid="context-estimate"');
		for (const cell of [
			"system",
			"tools",
			"skills",
			"projectContext",
			"user",
			"assistant",
			"toolResults",
			"free",
			"buffer",
		]) {
			expect(markup).toContain(`data-testid="context-row" data-cell="${cell}"`);
		}
		expect(markup).not.toContain('data-cell="summary"');
		expect(markup.match(/<span data-cell=/g)).toHaveLength(WAFFLE_CELLS);
	});

	test("marks an estimate and drops window figures when the window is unknown", () => {
		const markup = renderToStaticMarkup(
			<ContextBreakdownView
				breakdown={breakdown({
					exact: false,
					contextWindow: null,
					freeTokens: null,
					bufferTokens: null,
					autoCompact: null,
				})}
			/>,
		);
		expect(markup).toContain('data-exact="false"');
		expect(markup).toContain('data-testid="context-estimate"');
		expect(markup).toContain("≈ ");
		expect(markup).toContain("62k tokens");
		expect(markup).not.toContain('data-testid="context-share"');
		expect(markup).not.toContain('data-testid="context-threshold"');
		expect(markup).not.toContain('data-cell="free"');
		expect(markup).not.toContain('data-cell="buffer"');
	});

	test("makes a category with items expandable and shows the summary row only when present", () => {
		const withItems = breakdown({
			categories: categories({ tools: 13_000, summary: 3_000 }).map((category) =>
				category.id === "tools"
					? { ...category, count: 2, items: [{ label: "bash", tokens: 9_000 }] }
					: category.id === "summary"
						? { ...category, count: 1 }
						: category,
			),
		});
		const markup = renderToStaticMarkup(<ContextBreakdownView breakdown={withItems} />);
		expect(markup).toMatch(/data-cell="tools"[^>]*><button type="button" aria-expanded="false"/);
		expect(markup).toMatch(/data-cell="system"[^>]*><div/);
		expect(markup).toContain('data-cell="summary"');
	});
});

describe("the chat header's context figure", () => {
	const stats = {
		sessionId: "s1",
		totalMessages: 2,
		tokens: { input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0, total: 1_200 },
		cost: 0.01,
		contextUsage: { tokens: 62_000, contextWindow: 200_000, percent: 31 },
	};

	test("opens the Context tool when the chat offers it", () => {
		const markup = renderToStaticMarkup(<SessionStatsBar stats={stats} onOpenContext={() => {}} />);
		expect(markup).toMatch(/<button type="button" data-testid="session-stats-context"/);
		expect(markup).toContain("31.0%/200k");
	});

	test("stays plain text without it", () => {
		const markup = renderToStaticMarkup(<SessionStatsBar stats={stats} />);
		expect(markup).not.toContain("session-stats-context");
		expect(markup).toContain("31.0%/200k");
	});
});
