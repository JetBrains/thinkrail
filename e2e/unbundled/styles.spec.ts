import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openAppFresh } from "../fixtures/app";
import { E2E_DATA_DIR } from "../fixtures/paths";
import { baselineExtensionSources } from "../fixtures/standaloneExtensions";

const LINKS = "link[data-thinkrail-extension]";

/** The app sheet's own utilities, in cascade order. */
function appUtilities(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const link = document.querySelector<HTMLLinkElement>(
			'link[rel="stylesheet"][href*="/assets/index-"]',
		);
		const layer = [...(link?.sheet?.cssRules ?? [])].find(
			(rule): rule is CSSLayerBlockRule =>
				rule instanceof CSSLayerBlockRule && rule.name === "utilities",
		);
		return [...(layer?.cssRules ?? [])].map((rule) => rule.cssText);
	});
}

function declare(sources: readonly string[]): void {
	writeFileSync(join(E2E_DATA_DIR, "extensions.json"), JSON.stringify({ extensions: sources }));
}

/** The utilities once every linked sheet has loaded and joined: more than `bare`, and at rest. */
async function joinedUtilities(page: Page, links: number, bare: number): Promise<string[]> {
	await expect(page.locator(LINKS)).toHaveCount(links);
	let last: string[] = [];
	await expect(async () => {
		const before = last;
		last = await appUtilities(page);
		expect(last.length).toBeGreaterThan(bare);
		expect(last).toEqual(before);
	}).toPass({ intervals: [250] });
	return last;
}

test("extensions' utilities join the app's cascade in place, whatever the order, and leave with them", async ({
	page,
}) => {
	const sources = baselineExtensionSources();
	await openAppFresh(page);
	const all = await joinedUtilities(page, sources.length, 0);

	declare([]);
	await expect(page.locator(LINKS)).toHaveCount(0);
	const bare = await appUtilities(page);
	expect(bare.length).toBeLessThan(all.length);
	const own = new Set(bare);
	expect(all.filter((rule) => own.has(rule))).toEqual(bare);

	declare(sources.slice(-1));
	const one = await joinedUtilities(page, 1, bare.length);
	expect(one.length).toBeLessThan(all.length);

	declare(sources);
	await expect(page.locator(LINKS)).toHaveCount(sources.length);
	await expect.poll(() => appUtilities(page)).toEqual(all);
});
