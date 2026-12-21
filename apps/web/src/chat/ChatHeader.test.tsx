import { expect, test } from "bun:test";
import { currentTranslator } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatHeader, headerNeedsAttention } from "./ChatHeader";
import { chatHeaderItems } from "./chatHeaderItems";

const stats = {
	sessionId: "s1",
	totalMessages: 2,
	tokens: { input: 14_000, output: 1_500, cacheRead: 0, cacheWrite: 0, total: 15_500 },
	cost: 0.42,
	contextUsage: { tokens: 62_000, contextWindow: 200_000, percent: 31 },
};

const header = (props: Partial<Parameters<typeof ChatHeader>[0]> = {}) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<ChatHeader stats={stats} statusEntries={[]} {...props} />
		</TooltipProvider>,
	);

test("the header row keeps only the cost, a short context figure and the More menu", () => {
	const html = header({ onOpenContext: () => {} });
	expect(html).toMatch(/data-testid="session-stats"[^>]*>[\s\S]*\$0\.420/);
	expect(html).toMatch(
		/<button type="button" data-testid="session-stats-context"[\s\S]*31%<\/button>/,
	);
	expect(html).not.toContain("31.0%/200k");
	expect(html).not.toContain("↑14k");
	expect(html).toContain('data-testid="chat-header-more"');
	expect(html).toContain('aria-label="More"');
	expect(html).toMatch(/data-testid="session-stats"[^>]*class="[^"]*@max-md:hidden/);
});

test("without a way to open it, the context figure stays plain text", () => {
	const html = header();
	expect(html).not.toContain("session-stats-context");
	expect(html).toContain("31%");
});

test("the More trigger carries a dot only when something inside needs attention", () => {
	const t = currentTranslator();
	const calm = chatHeaderItems(t, {
		resources: {
			activeCount: 2,
			working: false,
			mcpAttention: 0,
			onOpen: () => {},
			onOpenMcpSettings: () => {},
		},
		skills: { stale: false, onOpen: () => {} },
	});
	expect(headerNeedsAttention(calm, [])).toBe(false);
	expect(header({ items: calm })).not.toContain("data-attention");
	expect(
		headerNeedsAttention(calm, [
			{ id: "insights.hub", label: "Insights", onOpen: () => {}, badge: { count: 3, label: "3" } },
		]),
	).toBe(true);
	const stale = chatHeaderItems(t, { resources: null, skills: { stale: true, onOpen: () => {} } });
	expect(header({ items: stale })).toContain('data-attention="true"');
});

test("a subagent waiting for the user marks the Resources row and the More trigger", () => {
	const t = currentTranslator();
	const items = chatHeaderItems(t, {
		resources: {
			activeCount: 1,
			working: true,
			needsYou: true,
			mcpAttention: 0,
			onOpen: () => {},
			onOpenMcpSettings: () => {},
		},
		skills: null,
	});
	expect(items[0]).toMatchObject({
		testId: "resources-trigger",
		attention: true,
		ariaLabel: "Resources, 1 active, a subagent asks you a question",
	});
	expect(items[0]?.data).toMatchObject({ "data-needs-you": "true" });
	expect(headerNeedsAttention(items, [])).toBe(true);
});

test("the Resources row says the live count, unknown while not authoritative, and breathes only while work runs", () => {
	const t = currentTranslator();
	const row = (activeCount: number | null, working: boolean, mcpAttention = 0) =>
		chatHeaderItems(t, {
			resources: {
				activeCount,
				working,
				mcpAttention,
				onOpen: () => {},
				onOpenMcpSettings: () => {},
			},
			skills: null,
		});
	const [live] = row(3, true);
	expect(live?.testId).toBe("resources-trigger");
	expect(live?.ariaLabel).toBe("Resources, 3 active");
	expect(live?.detail).toBe("3");
	expect(live?.data).toEqual({ "data-active-count": "3", "data-live": "true" });
	expect(live?.iconClassName).toContain("animate-working");
	const [unknown] = row(null, false);
	expect(unknown?.ariaLabel).toBe("Resources, active count unavailable");
	expect(unknown?.detail).toBe("—");
	expect(unknown?.iconClassName).toBeUndefined();
	const attention = row(2, false, 2);
	expect(attention.map((item) => item.testId)).toEqual([
		"resources-trigger",
		"resources-mcp-attention",
	]);
	expect(attention[1]?.label).toBe("2 MCP servers need attention — open MCP settings");
	expect(attention[1]?.attention).toBe(true);
});
