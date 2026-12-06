import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { BUNDLED_LOCALES, EN } from "./index";

const PLURAL_FORM = /_(?:zero|one|two|few|many|other)$/;
const BASELINE = new URL("../coverage-baseline.json", import.meta.url);
const REGENERATE = "UPDATE_LOCALES_BASELINE";
const REGENERATE_COMMAND = `${REGENERATE}=1 bun test packages/locales/src`;

const englishKeys = [...new Set(Object.keys(EN).map(bare))].sort();

function bare(key: string): string {
	return key.replace(PLURAL_FORM, "");
}

async function untranslated(tag: string): Promise<string[]> {
	const catalog: Record<string, unknown> = await Bun.file(
		new URL(`../${tag}.json`, import.meta.url),
	).json();
	const translated = new Set(Object.keys(catalog).map(bare));
	return englishKeys.filter((key) => !translated.has(key));
}

const catalogs = await Promise.all(
	BUNDLED_LOCALES.filter((tag) => tag !== "en").map(
		async (tag) => [tag, await untranslated(tag)] as const,
	),
);

// Read before regeneration: a catalog already recorded at zero defines what "complete" means.
const recordedBefore = JSON.parse(readFileSync(BASELINE, "utf8")) as Record<string, string[]>;

/** A catalog the baseline records at zero is complete: its new gaps must be translated, not recorded. */
function complete(tag: string): boolean {
	const keys = recordedBefore[tag];
	return keys !== undefined && keys.length === 0;
}

/** The shape Biome prints: an array that fits on one line stays on one line. A tab is two columns. */
function serialize(record: Record<string, string[]>): string {
	const tags = Object.keys(record);
	const lines = ["{"];
	for (const [index, tag] of tags.entries()) {
		const keys = record[tag] ?? [];
		const comma = index === tags.length - 1 ? "" : ",";
		const oneLine = `\t"${tag}": [${keys.map((key) => JSON.stringify(key)).join(", ")}]${comma}`;
		const width = [...oneLine].reduce((total, char) => total + (char === "\t" ? 2 : 1), 0);
		if (width <= 100) {
			lines.push(oneLine);
			continue;
		}
		lines.push(`\t"${tag}": [`);
		for (const [keyIndex, key] of keys.entries()) {
			lines.push(`\t\t${JSON.stringify(key)}${keyIndex === keys.length - 1 ? "" : ","}`);
		}
		lines.push(`\t]${comma}`);
	}
	lines.push("}");
	return `${lines.join("\n")}\n`;
}

if (process.env[REGENERATE] === "1") {
	const next: Record<string, string[]> = {};
	for (const [tag, missing] of catalogs) {
		next[tag] = complete(tag) ? [] : missing;
		if (complete(tag) && missing.length) {
			console.log(`${REGENERATE}=1 kept ${tag} at zero: translate ${missing.join(", ")}`);
		}
	}
	writeFileSync(BASELINE, serialize(next));
	console.log(`${REGENERATE}=1 rewrote ${BASELINE.pathname}`);
}

const baseline: Record<string, string[]> = JSON.parse(readFileSync(BASELINE, "utf8"));

function listing(tag: string, keys: string[], reason: string): string {
	const shown = keys.slice(0, 10).map((key) => `  ${key}`);
	if (keys.length > shown.length) shown.push(`  … +${keys.length - shown.length} more`);
	const next = complete(tag)
		? "Translate them: this catalog is complete, so the baseline stays at zero."
		: `Run ${REGENERATE_COMMAND} to record today's gap.`;
	return `${tag}: ${keys.length} key${keys.length === 1 ? "" : "s"} ${reason}\n${shown.join("\n")}\n${next}`;
}

describe("bundled catalogs cover en.json", () => {
	test("a key missing from a bundled catalog is translated, or listed in coverage-baseline.json", () => {
		const failures: string[] = [];
		for (const [tag, missing] of catalogs) {
			const allowed = new Set(baseline[tag] ?? []);
			const grew = missing.filter((key) => !allowed.has(key));
			if (grew.length)
				failures.push(listing(tag, grew, "missing and not in coverage-baseline.json"));
		}
		expect(failures).toEqual([]);
	});

	test("the baseline only shrinks: a translated key is gone from coverage-baseline.json", () => {
		const failures: string[] = [];
		for (const [tag, missing] of catalogs) {
			const untranslatedNow = new Set(missing);
			const stale = (baseline[tag] ?? []).filter((key) => !untranslatedNow.has(key));
			if (stale.length) {
				failures.push(
					listing(tag, stale, "translated in the catalog but still in coverage-baseline.json"),
				);
			}
		}
		expect(failures).toEqual([]);
	});

	test("coverage-baseline.json names exactly the bundled catalogs, each sorted", () => {
		expect(Object.keys(baseline).sort()).toEqual(
			BUNDLED_LOCALES.filter((tag) => tag !== "en").sort(),
		);
		const unsorted = Object.entries(baseline)
			.filter(([, keys]) => keys.join("\n") !== [...keys].sort().join("\n"))
			.map(([tag]) => tag);
		expect(unsorted).toEqual([]);
	});
});
