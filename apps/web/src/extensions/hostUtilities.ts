const UTILITIES = "utilities";
/** The layer `thinkrail-extension build --host-utilities` writes to (packages/extension-sdk/src/builder/styles.ts). */
const EXTENSION_UTILITIES = "utilities.extensions";

export function selectors(list: string): string[] {
	const found: string[] = [];
	let depth = 0;
	let start = 0;
	for (let at = 0; at < list.length; at++) {
		const char = list[at];
		if (char === "\\") at++;
		else if (char === "(" || char === "[") depth++;
		else if (char === ")" || char === "]") depth--;
		else if (char === "," && depth === 0) {
			found.push(list.slice(start, at));
			start = at + 1;
		}
	}
	return [...found, list.slice(start)];
}

/** The class a selector styles: its first one, which Tailwind puts before any variant. */
export function utilityClass(selector: string): string | undefined {
	return /^\s*\.((?:\\.|[^\s.:#>+~()[\]\\])+)/.exec(selector)?.[1];
}

export interface PlacedUtility {
	readonly name: string;
	/** Index of the app's rule it goes before. */
	readonly before: number;
}

/**
 * Where the utilities the app lacks belong among its own. Every sheet is a part of Tailwind's one
 * order, so a missing class goes after everything that precedes it in any sheet, and never moves an
 * app rule. Classes no sheet relates stay alphabetical: the result does not depend on load order.
 */
export function placeUtilities(
	app: readonly (string | undefined)[],
	extensions: readonly (readonly string[])[],
): PlacedUtility[] {
	const known = new Map<string, number>();
	app.forEach((name, index) => {
		if (name !== undefined) known.set(name, index);
	});
	const missing = new Map<string, { before: number; waiting: number; next: Set<string> }>();
	for (const sheet of extensions) {
		let before = 0;
		let previous: string | undefined;
		for (const name of new Set(sheet)) {
			const index = known.get(name);
			if (index !== undefined) {
				before = Math.max(before, index + 1);
				continue;
			}
			const node = missing.get(name) ?? { before: 0, waiting: 0, next: new Set<string>() };
			missing.set(name, node);
			node.before = Math.max(node.before, before);
			const followed = previous === undefined ? undefined : missing.get(previous);
			if (followed && !followed.next.has(name)) {
				followed.next.add(name);
				node.waiting++;
			}
			previous = name;
		}
	}
	const placed: PlacedUtility[] = [];
	while (missing.size > 0) {
		const names = [...missing.keys()].sort();
		// Sheets of different Tailwind versions could disagree; then any order is as good.
		const name = names.find((candidate) => missing.get(candidate)?.waiting === 0) ?? names[0];
		const node = name === undefined ? undefined : missing.get(name);
		if (name === undefined || !node) break;
		missing.delete(name);
		placed.push({ name, before: node.before });
		for (const following of node.next) {
			const after = missing.get(following);
			if (!after) continue;
			after.waiting--;
			after.before = Math.max(after.before, node.before);
		}
	}
	return placed.sort((left, right) => left.before - right.before);
}

interface Utility {
	readonly name: string | undefined;
	readonly text: string;
}

/**
 * A rule as one rule per class. The optimizer joins neighbours that share a condition or a body, and a
 * missing class can belong between two of them.
 */
function utilitiesOf(rule: CSSRule): Utility[] {
	const text = rule.cssText;
	if (rule instanceof CSSStyleRule) {
		const body = text.slice(text.indexOf("{", rule.selectorText.length));
		return selectors(rule.selectorText).map((selector) => ({
			name: utilityClass(selector),
			text: `${selector.trim()} ${body}`,
		}));
	}
	if (!(rule instanceof CSSGroupingRule)) return [{ name: undefined, text }];
	const condition = text.slice(0, text.indexOf("{"));
	return [...rule.cssRules]
		.flatMap(utilitiesOf)
		.map((utility) => ({ name: utility.name, text: `${condition}{ ${utility.text} }` }));
}

function layerOf(sheet: CSSStyleSheet | null, name: string): CSSLayerBlockRule | undefined {
	return [...(sheet?.cssRules ?? [])].find(
		(rule): rule is CSSLayerBlockRule => rule instanceof CSSLayerBlockRule && rule.name === name,
	);
}

const linked = new Set<HTMLLinkElement>();
const separated = new WeakSet<CSSLayerBlockRule>();
let inserted: { layer: CSSLayerBlockRule; rules: Set<CSSRule> } | undefined;

function separateUtilities(layer: CSSLayerBlockRule): void {
	if (separated.has(layer)) return;
	for (let index = layer.cssRules.length - 1; index >= 0; index--) {
		const rule = layer.cssRules[index];
		const utilities = rule ? utilitiesOf(rule) : [];
		if (utilities.length < 2) continue;
		// Inserted before the joined rule goes, so a failure leaves it in force.
		for (const { text } of utilities.toReversed()) layer.insertRule(text, index + 1);
		layer.deleteRule(index);
	}
	separated.add(layer);
}

function appUtilities(): CSSLayerBlockRule | undefined {
	for (const sheet of document.styleSheets) {
		if (sheet.ownerNode instanceof HTMLLinkElement && linked.has(sheet.ownerNode)) continue;
		// Only the app's own origin is readable; anything else is not its stylesheet.
		if (sheet.href !== null && new URL(sheet.href).origin !== location.origin) continue;
		const layer = layerOf(sheet, UTILITIES);
		if (layer) return layer;
	}
	return undefined;
}

function mergeUtilities(): void {
	if (inserted) {
		const { layer, rules } = inserted;
		for (let index = layer.cssRules.length - 1; index >= 0; index--) {
			const rule = layer.cssRules[index];
			if (rule && rules.has(rule)) layer.deleteRule(index);
		}
		inserted = undefined;
	}
	const sheets = [...linked].flatMap((link) => {
		const own = layerOf(link.sheet, EXTENSION_UTILITIES);
		return own ? [[...own.cssRules].flatMap(utilitiesOf)] : [];
	});
	const layer = sheets.length > 0 ? appUtilities() : undefined;
	if (!layer) return;
	separateUtilities(layer);
	const rules = new Set<CSSRule>();
	inserted = { layer, rules };
	const placed = placeUtilities(
		[...layer.cssRules].map((rule) => utilitiesOf(rule)[0]?.name),
		sheets.map((sheet) => sheet.flatMap(({ name }) => name ?? [])),
	);
	for (const { name, before } of placed.reverse()) {
		const source = sheets.find((sheet) => sheet.some((utility) => utility.name === name)) ?? [];
		for (const { text } of source.filter((utility) => utility.name === name).reverse()) {
			layer.insertRule(text, before);
			const added = layer.cssRules[before];
			if (added) rules.add(added);
		}
	}
}

/** Gives a linked extension stylesheet's native utilities their place in the app's cascade. */
export function adoptHostUtilities(link: HTMLLinkElement): void {
	linked.add(link);
	mergeUtilities();
}

export function dropHostUtilities(link: HTMLLinkElement): void {
	if (linked.delete(link)) mergeUtilities();
}
