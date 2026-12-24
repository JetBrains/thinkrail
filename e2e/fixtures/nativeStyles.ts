import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";

const DIST = fileURLToPath(new URL("../../apps/web/dist/", import.meta.url));
const STYLESHEET = /<link rel="stylesheet"[^>]* href="\/([^"]+)"/;
let bundledCss: string | undefined;

export function readBundledCss(): string {
	const page = `${DIST}index.html`;
	const file = existsSync(page) ? STYLESHEET.exec(readFileSync(page, "utf8"))?.[1] : undefined;
	if (!file) throw new Error("the ordinary web build is missing: run `bun run build:web`");
	return readFileSync(`${DIST}${file}`, "utf8");
}

/**
 * The page as shown must look exactly as under the ordinary app's stylesheet, which has the
 * extensions' classes compiled in. Both are measured on one DOM in one task, so only CSS differs.
 */
export async function expectNativeStyles(page: Page, name: string): Promise<void> {
	bundledCss ??= readBundledCss();
	const differences = await page.evaluate(async (css) => {
		const app = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href*="/assets/"]');
		if (!app) return null;
		// The app's faces leave with its sheet; an equal copy keeps text metrics the same in both.
		if (!document.querySelector("style[data-native-styles-fonts]")) {
			const fonts = document.createElement("style");
			fonts.dataset.nativeStylesFonts = "";
			fonts.textContent = [...(app.sheet?.cssRules ?? [])]
				.filter((rule) => rule instanceof CSSFontFaceRule)
				.map((rule) =>
					rule.cssText.replaceAll(
						/url\("([^"]+)"\)/g,
						(_, url) => `url("${new URL(url, app.href)}")`,
					),
				)
				.join("\n");
			document.head.append(fonts);
		}
		await new Promise((resolve) => requestAnimationFrame(resolve));
		await document.fonts.ready;
		const still = document.createElement("style");
		still.textContent = "*,::before,::after{transition:none!important;animation:none!important}";
		document.head.append(still);
		const elements = [...document.body.querySelectorAll("*")].filter(
			(element) => element.closest(".monaco-editor, .xterm") === null,
		);
		const measure = () =>
			elements.flatMap((element) =>
				[undefined, "::before", "::after"].map((pseudo) => {
					const style = getComputedStyle(element, pseudo);
					if (pseudo && style.content === "none") return "";
					return Array.from(style)
						.filter((property) => !property.startsWith("--"))
						.map((property) => `${property}: ${style.getPropertyValue(property)}`);
				}),
			);
		const shown = measure();
		const reference = document.createElement("style");
		reference.textContent = css.replaceAll(/@font-face\s*\{[^}]*\}/g, "");
		app.after(reference);
		const replaced = [
			app,
			...document.querySelectorAll<HTMLLinkElement>("link[data-thinkrail-extension]"),
		];
		for (const link of replaced) if (link.sheet) link.sheet.disabled = true;
		const expected = measure();
		for (const link of replaced) if (link.sheet) link.sheet.disabled = false;
		reference.remove();
		still.remove();
		const found: string[] = [];
		shown.forEach((style, index) => {
			const wanted = expected[index] ?? "";
			if (String(style) === String(wanted)) return;
			const element = elements[Math.floor(index / 3)];
			const properties = [...style].flatMap((entry, at) =>
				entry === wanted[at] ? [] : [`${entry} (expected ${String(wanted[at]).split(": ")[1]})`],
			);
			found.push(
				`<${element?.localName} class="${element?.getAttribute("class")}">${["", "::before", "::after"][index % 3]} ${properties.slice(0, 6).join("; ")}`,
			);
		});
		return found;
	}, bundledCss);
	if (differences === null) return;
	expect.soft(differences.slice(0, 20), `${name} looks as in the ordinary app`).toEqual([]);
}
