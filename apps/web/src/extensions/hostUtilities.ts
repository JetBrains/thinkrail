const UTILITIES = "utilities";
/** The layer `thinkrail-extension build --host-utilities` writes to (packages/extension-sdk/src/builder/styles.ts). */
const EXTENSION_UTILITIES = "utilities.extensions";

function selectors(list: string): string[] {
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

function utilityClass(selector: string): string | undefined {
	return /^\s*\.((?:\\.|[^\s.:#>+~()[\]\\])+)/.exec(selector)?.[1];
}

/** The class each selector in a list styles: its first one, which Tailwind puts before any variant. */
export function utilityClasses(selectorText: string): string[] {
	return selectors(selectorText).flatMap((selector) => utilityClass(selector) ?? []);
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
	app: readonly (readonly string[])[],
	extensions: readonly (readonly (readonly string[])[])[],
): PlacedUtility[] {
	const known = new Map<string, number>();
	app.forEach((classes, index) => {
		for (const name of classes) known.set(name, index);
	});
	const missing = new Map<string, { before: number; waiting: number; next: Set<string> }>();
	for (const sheet of extensions) {
		let before = 0;
		let previous: string | undefined;
		for (const name of new Set(sheet.flat())) {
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

function ruleClasses(rule: CSSRule): string[] {
	if (rule instanceof CSSStyleRule) return utilityClasses(rule.selectorText);
	return rule instanceof CSSGroupingRule ? [...rule.cssRules].flatMap(ruleClasses) : [];
}

/** Drops the other classes the optimizer merged into a rule: a second copy of theirs could win elsewhere. */
function keepUtility(rule: CSSRule, name: string): void {
	if (rule instanceof CSSStyleRule) {
		const kept = selectors(rule.selectorText).filter((selector) => utilityClass(selector) === name);
		rule.selectorText = kept.join(",");
	} else if (rule instanceof CSSGroupingRule) {
		for (let index = rule.cssRules.length - 1; index >= 0; index--) {
			const nested = rule.cssRules[index];
			if (!nested) continue;
			if (ruleClasses(nested).includes(name)) keepUtility(nested, name);
			else rule.deleteRule(index);
		}
	}
}

function layerOf(sheet: CSSStyleSheet | null, name: string): CSSLayerBlockRule | undefined {
	return [...(sheet?.cssRules ?? [])].find(
		(rule): rule is CSSLayerBlockRule => rule instanceof CSSLayerBlockRule && rule.name === name,
	);
}

const linked = new Set<HTMLLinkElement>();
let inserted: { layer: CSSLayerBlockRule; rules: Set<CSSRule> } | undefined;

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
		return own ? [[...own.cssRules].map((rule) => ({ rule, classes: ruleClasses(rule) }))] : [];
	});
	const layer = sheets.length > 0 ? appUtilities() : undefined;
	if (!layer) return;
	const placed = placeUtilities(
		[...layer.cssRules].map(ruleClasses),
		sheets.map((sheet) => sheet.map(({ classes }) => classes)),
	);
	const rules = new Set<CSSRule>();
	inserted = { layer, rules };
	for (const { name, before } of placed.reverse()) {
		const source = sheets.find((sheet) => sheet.some(({ classes }) => classes.includes(name)));
		for (const { rule, classes } of (source ?? []).toReversed()) {
			if (!classes.includes(name)) continue;
			layer.insertRule(rule.cssText, before);
			const added = layer.cssRules[before];
			if (!added) continue;
			rules.add(added);
			keepUtility(added, name);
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
