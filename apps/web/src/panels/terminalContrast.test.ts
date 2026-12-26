import { describe, expect, it } from "bun:test";
import { stripAnsiDim, terminalContrastFloor } from "./terminalContrast";

const AA = 4.5;
const AAA = 7;
const ESC = String.fromCharCode(27);

describe("High Contrast terminal contrast floor", () => {
	it("configures the WCAG-AAA (7:1) floor for high-contrast themes and AA (4.5:1) otherwise", () => {
		expect(terminalContrastFloor(true)).toBe(AAA);
		expect(terminalContrastFloor(false)).toBe(AA);
	});
});

describe("stripAnsiDim", () => {
	it("drops a standalone dim (SGR 2) sequence without emitting a reset", () => {
		expect(stripAnsiDim(`${ESC}[2mX`)).toBe("X");
	});
	it("keeps the bare reset and the dim-off (22) sequences", () => {
		expect(stripAnsiDim(`${ESC}[m`)).toBe(`${ESC}[m`);
		expect(stripAnsiDim(`${ESC}[22m`)).toBe(`${ESC}[22m`);
	});
	it("removes dim from a combined SGR while keeping the other attributes", () => {
		expect(stripAnsiDim(`${ESC}[1;2;31mX`)).toBe(`${ESC}[1;31mX`);
		expect(stripAnsiDim(`${ESC}[2;34mX`)).toBe(`${ESC}[34mX`);
	});
	it("preserves the `2` inside 38;2 / 48;2 truecolor (that `2` selects RGB, not dim)", () => {
		expect(stripAnsiDim(`${ESC}[38;2;1;2;3mX`)).toBe(`${ESC}[38;2;1;2;3mX`);
		expect(stripAnsiDim(`${ESC}[48;2;0;0;0;2mX`)).toBe(`${ESC}[48;2;0;0;0mX`);
	});
	it("leaves an incomplete trailing sequence intact (never corrupts a split write)", () => {
		expect(stripAnsiDim(`hello${ESC}[2`)).toBe(`hello${ESC}[2`);
	});
	it("leaves non-dim output untouched", () => {
		expect(stripAnsiDim(`plain text ${ESC}[31mred${ESC}[0m`)).toBe(
			`plain text ${ESC}[31mred${ESC}[0m`,
		);
	});
});
