import { readFileSync } from "node:fs";
import { normalizeEol } from "../../scripts/generatedFiles";

export const code = (path: string) =>
	normalizeEol(readFileSync(path, "utf8"))
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/^[ \t]*\/\/.*$/gm, "");

export function openingTags(src: string, tag: string): { text: string; line: number }[] {
	const out: { text: string; line: number }[] = [];
	for (const m of src.matchAll(new RegExp(`<${tag}(?=[\\s>/])`, "g"))) {
		let depth = 0;
		let i = (m.index ?? 0) + tag.length + 1;
		for (; i < src.length; i++) {
			const ch = src[i];
			if (ch === "{") depth++;
			else if (ch === "}") depth--;
			else if (ch === ">" && depth === 0) break;
		}
		out.push({ text: src.slice(m.index, i + 1), line: src.slice(0, m.index).split("\n").length });
	}
	return out;
}
