import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { openAppFresh } from "../fixtures/app";
import { readBundledCss } from "../fixtures/nativeStyles";
import { baselineExtensionSources } from "../fixtures/standaloneExtensions";

// The computed-style comparison sees only the state on screen. This one needs no state: for the classes
// of each extension and of the shared components it can restyle, the app's cascade must hold the same rules in the same order as when they are
// compiled in, which decides every hover, focus, theme and width variant at once.
test("every class an extension uses has the ordinary app's rules, in the ordinary app's order", async ({
	page,
}) => {
	const sources = baselineExtensionSources();
	await openAppFresh(page);
	await expect(page.locator("link[data-thinkrail-extension]")).toHaveCount(sources.length);
	await page.waitForLoadState("networkidle");
	const css = readBundledCss();
	const shared: string[] = JSON.parse(
		readFileSync(
			new URL("../../packages/extension-sdk/dist/host-classes.json", import.meta.url),
			"utf8",
		),
	);
	const read = () =>
		page.evaluate(
			({ css: bundled, shared }) => {
				type Entry = { name: string; text: string };
				const layer = (sheet: CSSStyleSheet | null, name: string) =>
					[...(sheet?.cssRules ?? [])].find(
						(rule): rule is CSSLayerBlockRule =>
							rule instanceof CSSLayerBlockRule && rule.name === name,
					);
				const split = (list: string) =>
					list.split(/,(?![^()]*\))(?<!\\,)/).map((part) => part.trim());
				const entries = (rules: CSSRuleList | undefined, context = ""): Entry[] =>
					[...(rules ?? [])].flatMap((rule) => {
						if (rule instanceof CSSStyleRule)
							return split(rule.selectorText).flatMap((selector) => {
								const name = /^\.((?:\\.|[^\s.:#>+~()[\]\\])+)/.exec(selector)?.[1];
								return name
									? [{ name, text: `${context}${selector} { ${rule.style.cssText} }` }]
									: [];
							});
						if (!(rule instanceof CSSGroupingRule)) return [];
						return entries(rule.cssRules, `${context}${rule.cssText.split("{")[0]?.trim()} `);
					});
				// The SDK writes a condition, a theme fallback and the fixed radius scale in another form.
				const root = getComputedStyle(document.documentElement);
				const sameSpelling = (text: string) =>
					text
						.replaceAll("(min-width: ", "(width >= ")
						.replaceAll(/var\((--[\w-]+),[^()]*\)/g, "var($1)")
						.replaceAll(/var\((--radius-\w+)\)/g, (_, name) => root.getPropertyValue(name).trim());
				const app = document.querySelector<HTMLLinkElement>(
					'link[rel="stylesheet"][href*="/assets/index-"]',
				);
				const reference = new CSSStyleSheet();
				reference.replaceSync(bundled);
				const expected = entries(layer(reference, "utilities")?.cssRules);
				const actual = entries(layer(app?.sheet ?? null, "utilities")?.cssRules);
				return [
					...document.querySelectorAll<HTMLLinkElement>("link[data-thinkrail-extension]"),
				].map((link) => {
					const own = new Set([
						...shared.map((name) => CSS.escape(name)),
						...entries(layer(link.sheet, "utilities.extensions")?.cssRules).map(({ name }) => name),
					]);
					const of = (list: Entry[]) =>
						list.filter(({ name }) => own.has(name)).map(({ text }) => sameSpelling(text));
					return { loaded: link.sheet !== null, expected: of(expected), actual: of(actual) };
				});
			},
			{ css, shared },
		);
	// Classes join when an extension registers, just after its sheet loads.
	await expect(async () => {
		for (const { loaded, expected, actual } of await read()) {
			expect(loaded).toBe(true);
			expect(actual).toEqual(expected);
		}
	}).toPass({ timeout: 10_000 });
});
