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
				onToggle={noop}
				testId="chats-section"
			/>,
		);
		expect(html).toContain('data-testid="chats-section-toggle"');
		expect(html).toContain('tabindex="0"');
		expect(controlsWithoutTabStop(html)).toEqual([]);
	}
});
