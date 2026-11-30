import { expect, test } from "bun:test";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatHeader } from "./ChatHeader";

const stats = {
	sessionId: "s1",
	totalMessages: 2,
	tokens: { input: 14_000, output: 1_500, cacheRead: 0, cacheWrite: 0, total: 15_500 },
	cost: 0.42,
};

test("the header's links sit after the usage figures, before Resources, only when the chat offers any", () => {
	const header = (links?: Parameters<typeof ChatHeader>[0]["links"]) =>
		renderToStaticMarkup(
			<ChatHeader
				stats={stats}
				statusEntries={[]}
				{...(links ? { links } : {})}
				resources={<span data-testid="resources" />}
			/>,
		);
	expect(header()).not.toContain("chat-header-link");
	const html = header([{ id: "insights.session", label: "Session analysis", onOpen: () => {} }]);
	expect(html).toContain('data-action="insights.session"');
	expect(html).toContain(">Session analysis<");
	const order = ["session-stats", "chat-header-link", 'data-testid="resources"'].map((marker) =>
		html.indexOf(marker),
	);
	expect(order.every((at) => at >= 0)).toBe(true);
	expect([...order].sort((a, b) => a - b)).toEqual(order);
});

test("a link with a badge shows its count before the arrow and says it in its name and tooltip", () => {
	const badge = { count: 3, tone: "warning", label: "3 findings to look at" } as const;
	const html = renderToStaticMarkup(
		<TooltipProvider>
			<ChatHeader
				stats={stats}
				statusEntries={[]}
				links={[
					{ id: "insights.hub", label: "Insights", onOpen: () => {}, badge },
					{ id: "other.panel", label: "Other", onOpen: () => {} },
				]}
			/>
		</TooltipProvider>,
	);
	const opening = (id: string) =>
		html.match(new RegExp(`<button[^>]*data-action="${id}"[^>]*>`))?.[0];
	expect(opening("insights.hub")).toContain('aria-label="Insights · 3 findings to look at"');
	expect(opening("insights.hub")).toContain('data-state="closed"');
	expect(html).toMatch(
		/>Insights<span aria-hidden="true" data-testid="chat-header-link-badge" data-tone="warning" data-count="3"[^>]*>3<\/span><svg/,
	);
	expect(opening("other.panel")).not.toMatch(/aria-label|data-state/);
	expect(html.match(/chat-header-link-badge/g)).toHaveLength(1);
});
