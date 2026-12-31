import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { designSourceFiles, designSourceLabel } from "../../scripts/designSources";
import { normalizeEol } from "../../scripts/generatedFiles";

const read = (path: string) => normalizeEol(readFileSync(path, "utf8"));
const code = (path: string) =>
	read(path)
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/^[ \t]*\/\/.*$/gm, "");

const BUILT_IN = new Set(["none", "spin", "ping", "pulse", "bounce"]);
const THEME = read(fileURLToPath(new URL("../index.css", import.meta.url)));
const DEFINED = new Set(
	[...THEME.matchAll(/--animate-([a-z0-9-]+)\s*:/g)].map((match) => match[1]),
);
const UTILITY = /(?<=^|[\s"'`:])animate-([a-z0-9-]+)(?![\w-])/gm;

describe("animation utilities", () => {
	it("every animate-* utility names a built-in or an index.css --animate-* token", () => {
		const unknown: string[] = [];
		for (const path of designSourceFiles()) {
			const src = code(path);
			for (const match of src.matchAll(UTILITY)) {
				const name = match[1] ?? "";
				if (BUILT_IN.has(name) || DEFINED.has(name)) continue;
				const line = src.slice(0, match.index).split("\n").length;
				unknown.push(`${designSourceLabel(path)}:${line} animate-${name}`);
			}
		}
		expect(unknown).toEqual([]);
	});

	it("live work breathes through the shared working keyframe", () => {
		expect(DEFINED.has("working")).toBe(true);
		expect(THEME).toMatch(/@keyframes working\s*\{/);
	});
});
