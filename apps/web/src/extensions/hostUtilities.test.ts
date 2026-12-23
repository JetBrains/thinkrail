import { describe, expect, test } from "bun:test";
import { placeUtilities, selectors, utilityClass } from "./hostUtilities";

describe("selectors and utilityClass", () => {
	const classes = (list: string) => selectors(list).map(utilityClass);

	test("name the styled class of every selector, not the classes a variant looks at", () => {
		expect(classes(".p-8")).toEqual(["p-8"]);
		expect(classes(".checked\\:opacity-100:checked")).toEqual(["checked\\:opacity-100"]);
		expect(classes(".\\@container, .\\[a\\:b\\,c\\]")).toEqual(["\\@container", "\\[a\\:b\\,c\\]"]);
		expect(classes(".group-hover\\/row\\:block:is(:where(.group\\/row, .other):hover *)")).toEqual([
			"group-hover\\/row\\:block",
		]);
		expect(classes("&:hover")).toEqual([undefined]);
	});
});

function merged(app: string[], ...extensions: string[][]): string[] {
	const result = [...app];
	for (const { name, before } of placeUtilities(app, extensions).reverse())
		result.splice(before, 0, `*${name}`);
	return result;
}

describe("placeUtilities", () => {
	test("puts each missing class between its neighbours in the shared order", () => {
		expect(
			merged(["flex", "p-4", "p-8", "hover:x", "md:x"], ["p-8", "first:p-0", "md:x", "@3xl:y"]),
		).toEqual(["flex", "p-4", "p-8", "*first:p-0", "hover:x", "md:x", "*@3xl:y"]);
	});

	test("keeps the order of several missing classes in one gap, also at the start and in an empty app", () => {
		expect(merged(["m", "z"], ["b", "a", "m", "o", "n"])).toEqual([
			"*b",
			"*a",
			"m",
			"*o",
			"*n",
			"z",
		]);
		expect(merged([], ["b", "a"])).toEqual(["*b", "*a"]);
	});

	test("adds nothing the app already has", () => {
		expect(merged(["a", "b", "c"], ["a", "c"])).toEqual(["a", "b", "c"]);
	});

	test("a class two extensions bring follows what precedes it in either", () => {
		const app = ["a", "h", "z"];
		// The first alone would put m right after a; the second knows it comes after h.
		expect(merged(app, ["a", "m", "z"], ["h", "m"])).toEqual(["a", "h", "*m", "z"]);
		// n reaches the gap after h only through m.
		expect(merged(app, ["a", "m", "n", "z"], ["h", "m"])).toEqual(["a", "h", "*m", "*n", "z"]);
	});

	test("does not depend on the order extensions load in", () => {
		const app = ["a", "h", "z"];
		const first = ["a", "q", "m", "z"];
		const second = ["a", "p", "m"];
		expect(merged(app, first, second)).toEqual(merged(app, second, first));
	});

	test("still places everything when two sheets disagree", () => {
		expect(merged(["a"], ["x", "y"], ["y", "x"]).sort()).toEqual(["*x", "*y", "a"]);
	});
});
