import { expect, test } from "bun:test";
import { isStale } from "./generatedFiles";
import { FRAME_COUNT, renderStrip, runningIconFiles } from "./runningIcon";

const frames = renderStrip().match(/<svg y=.*<\/svg>/g) ?? [];

test("the committed strip matches its generator", () => {
	expect(runningIconFiles().filter(isStale)).toEqual([]);
});

test("the last cell, shown when motion is reduced, is the complete badge", () => {
	expect(frames).toHaveLength(FRAME_COUNT + 1);
	expect(frames.at(-1)?.match(/<use /g)).toHaveLength(8);
	expect(frames.at(-1)).not.toContain("stroke-dashoffset");
});

test("every moving cell shows part of the badge, and neighbours differ while it draws", () => {
	expect(frames.filter((frame) => !frame.includes("<use "))).toEqual([]);
	const drawn = frames.map((frame) => frame.replace(/ y="\d+"/, ""));
	expect(new Set(drawn).size).toBeGreaterThan(FRAME_COUNT * 0.8);
});
