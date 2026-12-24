import { expect, test } from "bun:test";
import { RateWindow } from "./rateLimit";

test("counts hits per key within a window and starts over after it", () => {
	let now = 0;
	const window = new RateWindow(2, 60_000, () => now);
	expect(window.hit("a")).toBe(true);
	expect(window.exhausted("a")).toBe(false);
	expect(window.hit("a")).toBe(true);
	expect(window.exhausted("a")).toBe(true);
	expect(window.hit("a")).toBe(false);
	expect(window.hit("b")).toBe(true);
	now = 60_000;
	expect(window.exhausted("a")).toBe(false);
	expect(window.hit("a")).toBe(true);
});
