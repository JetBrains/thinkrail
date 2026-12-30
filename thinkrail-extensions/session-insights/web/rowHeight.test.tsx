import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_ROW_HEIGHT, rowHeightOf, usePanelRowHeight } from "./rowHeight";

function Probe() {
	return <span>{usePanelRowHeight()}</span>;
}

describe("the panel row height", () => {
	test("reads every density stop's token as whole pixels", () => {
		expect([" 20px", "21px", "22px", "24px", "26px"].map(rowHeightOf)).toEqual([
			20, 21, 22, 24, 26,
		]);
		expect(rowHeightOf("21.6px")).toBe(22);
	});

	test("falls back to the default stop when the token is missing or unusable", () => {
		expect(rowHeightOf("")).toBe(DEFAULT_ROW_HEIGHT);
		expect(rowHeightOf("auto")).toBe(DEFAULT_ROW_HEIGHT);
		expect(rowHeightOf("0px")).toBe(DEFAULT_ROW_HEIGHT);
		expect(DEFAULT_ROW_HEIGHT).toBe(22);
	});

	test("renders the default without a document", () => {
		expect(renderToStaticMarkup(<Probe />)).toBe("<span>22</span>");
	});
});
