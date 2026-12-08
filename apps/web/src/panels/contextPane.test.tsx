import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	CONTEXT_BREAKDOWN_PROTOCOL_VERSION,
	type ContextBreakdown,
	type ContextCategoryId,
} from "@thinkrail/contracts";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionStatsBar } from "../chat/SessionStatsBar";
import { ContextBreakdownView, ItemList } from "./ContextRailPane";
import { formatShare, WAFFLE_CELLS, waffleCells } from "./contextPaneModel";
import { contextBreakdownState } from "./useContextBreakdown";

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

describe("contextBreakdownState", () => {
	const retry = () => {};
	const reading = { sessionId: "s1", breakdown: breakdown(), failed: false };

	test("keeps the last answer while the protocol version is unknown between sockets", () => {
		expect(contextBreakdownState(null, "s1", reading, retry)).toEqual({
			kind: "ready",
			breakdown: reading.breakdown,
		});
		expect(contextBreakdownState(null, "s1", null, retry)).toEqual({ kind: "loading" });
	});

	test("calls a host unsupported only once it is known to be older", () => {
		expect(
			contextBreakdownState(CONTEXT_BREAKDOWN_PROTOCOL_VERSION - 1, "s1", reading, retry),
		).toEqual({ kind: "unsupported" });
		expect(
			contextBreakdownState(CONTEXT_BREAKDOWN_PROTOCOL_VERSION, "s1", reading, retry).kind,
		).toBe("ready");
	});

	test("ignores another chat's answer and offers retry after a failure", () => {
		expect(contextBreakdownState(CONTEXT_BREAKDOWN_PROTOCOL_VERSION, "s2", reading, retry)).toEqual(
			{
				kind: "loading",
			},
		);
		expect(
			contextBreakdownState(
				CONTEXT_BREAKDOWN_PROTOCOL_VERSION,
				"s1",
				{ sessionId: "s1", breakdown: null, failed: true },
				retry,
			),
		).toEqual({ kind: "failed", retry });
	});
});

describe("ItemList", () => {
	type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined; window?: unknown };
	const globals = globalThis as ReactGlobals;
	const saved = { act: globals.IS_REACT_ACT_ENVIRONMENT, window: globals.window };
	const dom = parseHTML("<!doctype html><html><body></body></html>");

	beforeAll(() => {
		globals.IS_REACT_ACT_ENVIRONMENT = true;
		globals.window = dom.window;
	});
	afterAll(() => {
		globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
		globals.window = saved.window;
	});

	test("shows exactly the host's items when tool results repeat a label across refreshes", async () => {
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		const rows = () => [...container.querySelectorAll("li")].map((row) => row.textContent ?? "");
		const render = (items: { label: string; tokens: number }[]) =>
			act(async () => root.render(<ItemList items={items} more={null} testId="items" />));

		await render([
			{ label: "bash bun run test", tokens: 9_000 },
			{ label: "read src/big.ts", tokens: 5_000 },
			{ label: "bash bun run test", tokens: 4_000 },
		]);
		expect(rows()).toEqual([
			"bash bun run test9.0k",
			"read src/big.ts5.0k",
			"bash bun run test4.0k",
		]);

		await render([
			{ label: "read src/other.ts", tokens: 12_000 },
			{ label: "bash bun run test", tokens: 9_000 },
			{ label: "read src/big.ts", tokens: 5_000 },
		]);
		expect(rows()).toEqual([
			"read src/other.ts12k",
			"bash bun run test9.0k",
			"read src/big.ts5.0k",
		]);

		await render([{ label: "bash bun run test", tokens: 9_000 }]);
		expect(rows()).toEqual(["bash bun run test9.0k"]);
		await act(async () => root.unmount());
	});
});
