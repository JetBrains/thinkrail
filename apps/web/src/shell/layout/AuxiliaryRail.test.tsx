import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AuxiliaryRail, type AuxiliaryRailItem } from "./AuxiliaryRail";
import type { AuxiliaryRailToolEntry } from "./auxiliaryPresentation";

const tool: AuxiliaryRailToolEntry = {
	key: "projects",
	region: "left",
	kind: "tool",
	groupId: null,
	tool: "projects",
	tab: null,
	selected: true,
	expanded: true,
};

const item = (key: string, placement?: "top"): AuxiliaryRailItem => ({
	key,
	...(placement ? { placement } : {}),
	render: () => <button type="button" data-rail-action="" data-testid={key} />,
});

describe("AuxiliaryRail", () => {
	test("top items follow the tools after a separator; the others sit in the footer", () => {
		const html = renderToStaticMarkup(
			<AuxiliaryRail
				region="left"
				entries={[tool]}
				renderEntry={() => <button type="button" data-rail-entry="" data-testid="tool" />}
				items={[item("insights", "top"), item("shortcuts")]}
			/>,
		);
		const order = [...html.matchAll(/data-testid="([^"]+)"/g)].map((match) => match[1]);

		expect(order).toEqual([
			"left-layout-rail",
			"tool",
			"rail-separator",
			"insights",
			"rail-footer",
			"shortcuts",
		]);
		expect(html.indexOf('data-testid="shortcuts"')).toBeGreaterThan(html.indexOf("mt-auto"));
		expect(html.indexOf('data-testid="insights"')).toBeLessThan(html.indexOf("mt-auto"));
	});
});
