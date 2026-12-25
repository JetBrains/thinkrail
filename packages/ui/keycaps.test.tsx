import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Keycaps } from "./keycaps";

test("renders one cap per key in order, a repeated key included", () => {
	const markup = renderToStaticMarkup(<Keycaps keys={["⇧", "⇧", "K"]} />);
	expect([...markup.matchAll(/<kbd[^>]*>([^<]*)<\/kbd>/g)].map((match) => match[1])).toEqual([
		"⇧",
		"⇧",
		"K",
	]);
});

test("hides the caps on touch screens", () => {
	const markup = renderToStaticMarkup(<Keycaps keys={["S"]} />);
	expect(markup).toContain("pointer-coarse:hidden");
});

test("a caller whose caps are the content keeps them on touch screens", () => {
	const markup = renderToStaticMarkup(<Keycaps keys={["S"]} className="pointer-coarse:flex" />);
	expect(markup).not.toContain("pointer-coarse:hidden");
});
