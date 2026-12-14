import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeEol } from "../../scripts/generatedFiles";

const read = (name: string) =>
	normalizeEol(readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")).replace(
		/\/\*[\s\S]*?\*\//g,
		"",
	);
const TOKENS = read("./tokens.css");
const INDEX_CSS = read("../index.css");
const STEPS = new Set(
	Object.keys((JSON.parse(read("./spacing.json")) as { steps: Record<string, string> }).steps),
);

const DENSITY_ROLES = [
	"panel-header-row-height",
	"panel-row-height",
	"panel-two-line-row-height",
	"menu-row-height",
	"activity-row-height",
	"settings-row-inset",
	"panel-section-gap",
	"settings-group-gap",
];
const OVERRIDE_STOPS = ["-2", "-1", "1", "2"];

function declarations(body: string): Map<string, string> {
	return new Map(
		[...body.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [
			name as string,
			(value as string).trim(),
		]),
	);
}

function block(selector: string): Map<string, string> {
	const escaped = selector.replace(/[[\]"()-]/g, (c) => `\\${c}`);
	const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(TOKENS);
	if (!match) throw new Error(`tokens.css has no ${selector} block`);
	return declarations(match[1] as string);
}

const ROOT = block(":root");
const STOPS = new Map(OVERRIDE_STOPS.map((stop) => [stop, block(`:root[data-density="${stop}"]`)]));

function px(value: string): number {
	const sizing = /^(\d+)px$/.exec(value);
	if (sizing) return Number(sizing[1]);
	const step = /^var\(--space-(\d+)\)$/.exec(value);
	if (step && STEPS.has(step[1] as string)) return Number(step[1]);
	throw new Error(`not a px length or canonical step: ${value}`);
}

describe("density stops in tokens.css", () => {
	it("declares one override block per non-default stop and no other density selector", () => {
		const selectors = [...TOKENS.matchAll(/\[data-density="([^"]+)"\]/g)].map((m) => m[1]);
		expect(selectors).toEqual(OVERRIDE_STOPS);
	});

	it("redeclares exactly the density roles at every stop, each declared at stop 0 too", () => {
		for (const [stop, values] of STOPS) {
			expect([...values.keys()].sort(), `stop ${stop}`).toEqual([...DENSITY_ROLES].sort());
		}
		for (const role of DENSITY_ROLES) expect(ROOT.has(role), role).toBe(true);
	});

	it("keeps a rhythm role on a canonical step and a sizing role in whole px at every stop", () => {
		for (const role of DENSITY_ROLES) {
			const rhythm = (ROOT.get(role) ?? "").startsWith("var(--space-");
			for (const values of [ROOT, ...STOPS.values()]) {
				const value = values.get(role) ?? "";
				expect(value, role).toMatch(rhythm ? /^var\(--space-\d+\)$/ : /^\d+px$/);
				expect(() => px(value)).not.toThrow();
			}
		}
	});

	it("never shrinks a role as the stop grows", () => {
		const ordered = [STOPS.get("-2"), STOPS.get("-1"), ROOT, STOPS.get("1"), STOPS.get("2")];
		for (const role of DENSITY_ROLES) {
			const lengths = ordered.map((values) => px(values?.get(role) ?? ""));
			expect(lengths, role).toEqual([...lengths].sort((a, b) => a - b));
		}
	});

	it("maps every density role onto a Tailwind spacing utility", () => {
		const mapped = new Set(
			[...INDEX_CSS.matchAll(/--spacing-[a-z0-9-]+\s*:\s*var\(--([a-z0-9-]+)\)/g)].map((m) => m[1]),
		);
		expect(DENSITY_ROLES.filter((role) => !mapped.has(role))).toEqual([]);
	});
});
