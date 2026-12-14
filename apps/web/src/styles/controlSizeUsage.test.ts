import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { designSourceFiles, designSourceLabel } from "../../scripts/designSources";
import { normalizeEol } from "../../scripts/generatedFiles";

const code = (path: string) =>
	normalizeEol(readFileSync(path, "utf8"))
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/^[ \t]*\/\/.*$/gm, "");
const FILES = designSourceFiles().filter((f) => f.endsWith(".tsx"));

function openingTags(src: string, tag: string): { text: string; line: number }[] {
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

function classExpression(tag: string): string | null {
	const at = tag.indexOf("className=");
	if (at < 0) return null;
	let i = at + "className=".length;
	if (tag[i] === '"') return tag.slice(i + 1, tag.indexOf('"', i + 1));
	if (tag[i] !== "{") return null;
	let depth = 0;
	const begin = i;
	for (; i < tag.length; i++) {
		if (tag[i] === "{") depth++;
		else if (tag[i] === "}" && --depth === 0) break;
	}
	return tag.slice(begin + 1, i);
}

function stringsOf(expr: string): string[] {
	return [...expr.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)].map(
		(m) => m[1] ?? m[2] ?? m[3] ?? "",
	);
}

function classTokens(tag: string, src: string): string[] {
	const expr = classExpression(tag);
	if (expr === null) return [];
	const quoted = !tag.includes("className={");
	const resolved = quoted
		? [expr]
		: [
				...stringsOf(expr),
				...[...expr.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)].flatMap((m) => {
					const def = src.match(new RegExp(`const ${m[1]}\\s*(?::[^=]+)?=\\s*([\\s\\S]*?);\\n`));
					return def?.[1] ? stringsOf(def[1]) : [];
				}),
			];
	return resolved.join(" ").split(/\s+/).filter(Boolean).map(utility);
}

function utility(token: string): string {
	let depth = 0;
	let start = 0;
	for (let i = 0; i < token.length; i++) {
		if (token[i] === "[" || token[i] === "(") depth++;
		else if (token[i] === "]" || token[i] === ")") depth--;
		else if (token[i] === ":" && depth === 0) start = i + 1;
	}
	return token.slice(start);
}

const WIDTH = /^-?(w|min-w|max-w)-/;
const FIXED_HEIGHT = /^(h|min-h|size)-(\d|\[)/;
const FIELD_CHROME = /^(border-control-border-default|bg-control-bg)$/;

function scan(tags: readonly string[], bad: (tokens: string[], tag: string) => boolean): string[] {
	const out: string[] = [];
	for (const f of FILES) {
		const src = code(f);
		for (const tag of tags)
			for (const t of openingTags(src, tag))
				if (bad(classTokens(t.text, src), t.text)) out.push(`${designSourceLabel(f)}:${t.line}`);
	}
	return out;
}

describe("the class-token reader", () => {
	it("resolves a local constant of any casing and ignores other props", () => {
		const src = 'const dialogClass = "max-w-640 gap-8";\n';
		expect(classTokens("<DialogContent className={dialogClass} />", src)).toContain("max-w-640");
		expect(
			classTokens('<DialogContent className={cn("gap-8")} data-testid={"w-320"} />', ""),
		).toEqual(["gap-8"]);
		expect(
			classTokens(
				"<DialogContent className={dialogClass} />",
				'const dialogClass: string = "max-w-640";\n',
			),
		).toContain("max-w-640");
		expect(classTokens('<DialogContent className="md:max-w-[length:640px]" />', "")).toEqual([
			"max-w-[length:640px]",
		]);
	});
});

describe("control and window sizes come from their scales", () => {
	it("sizes a dialog through DialogContent's size, never a width class at the call site", () => {
		expect(scan(["DialogContent"], (tokens) => tokens.some((token) => WIDTH.test(token)))).toEqual(
			[],
		);
	});

	it("gives a text field its chrome and height only through @thinkrail/ui/input", () => {
		const bad = scan(["input", "textarea", "Input"], (tokens, tag) => {
			if (/inputClass\(|textareaClass\(|data-editing/.test(tag)) return false;
			if (/type="(checkbox|radio|range|file|color|hidden)"/.test(tag)) return false;
			return tokens.some((token) => FIELD_CHROME.test(token));
		});
		const sized = scan(["Input"], (tokens) => tokens.some((token) => FIXED_HEIGHT.test(token)));
		expect([...bad, ...sized]).toEqual([]);
	});

	it("never overrides a popover's available-space cap with a bare max size", () => {
		expect(
			scan(
				["PopoverContent", "DropdownMenuContent", "DropdownMenuSubContent", "ContextMenuContent"],
				(tokens) =>
					tokens.some(
						(token) =>
							/^max-(w|h)-/.test(token) &&
							!token.includes("content-available") &&
							!token.includes("trigger-width"),
					),
			),
		).toEqual([]);
	});
});
