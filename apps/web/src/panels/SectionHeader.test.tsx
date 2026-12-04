import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SectionHeader } from "./SectionHeader";

const INTERACTIVE =
	/<(?:button|input|textarea|select|a)\b[^>]*>|<[a-z]+\b[^>]*\brole="(?:button|radio|checkbox|tab|switch|menuitem)"[^>]*>/g;

function controlsWithoutTabStop(html: string): string[] {
	return [...html.matchAll(INTERACTIVE)]
		.map((m) => m[0])
		.filter((tag) => !/\btabindex="-?\d+"/.test(tag));
}

const noop = () => undefined;

test("the disclosure header is an explicit tab stop (WebKit skips buttons without one)", () => {
	for (const collapsed of [false, true]) {
		const html = renderToStaticMarkup(
			<SectionHeader
				title="Chats"
				collapsed={collapsed}
				count={4}
				needsAttention={false}
				isRunning={false}
				onToggle={noop}
				testId="chats-section"
			/>,
		);
		expect(html).toContain('data-testid="chats-section-toggle"');
		expect(html).toContain('tabindex="0"');
		expect(controlsWithoutTabStop(html)).toEqual([]);
	}
});

test("a collapsed header rolls up its rows' attention and running state; an expanded one leaves it to the rows", () => {
	const render = (collapsed: boolean) =>
		renderToStaticMarkup(
			<SectionHeader
				title="Chats"
				collapsed={collapsed}
				count={4}
				needsAttention
				isRunning
				onToggle={noop}
				testId="chats-section"
			/>,
		);
	const collapsed = render(true);
	expect(collapsed).toContain('data-attention="true"');
	expect(collapsed).toContain('data-running="true"');
	expect(collapsed).toContain('data-testid="attention-dot"');
	expect(collapsed).toContain('data-testid="running-icon"');
	const expanded = render(false);
	expect(expanded).not.toContain("data-attention");
	expect(expanded).not.toContain("attention-dot");
	expect(expanded).not.toContain("running-icon");
});
