import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { fieldChrome, Input, inputClass, textareaClass } from "./input";

test("inputClass pairs the shared field chrome with one height per size", () => {
	expect(inputClass()).toBe(`${fieldChrome} h-32 px-8`);
	expect(inputClass("m")).toBe(`${fieldChrome} h-24 px-6`);
	expect(inputClass("hero")).toBe(`${fieldChrome} h-48 px-12`);
});

test("a caller's layout class joins the field and a conflicting padding replaces the size's", () => {
	const merged = inputClass("l", "w-full pl-24 tr-code-text");
	expect(merged).toContain("h-32");
	expect(merged).toContain("w-full");
	expect(merged).toContain("pl-24");
	expect(merged).toContain("tr-code-text");
	expect(inputClass("m", "px-8")).not.toContain("px-6");
});

test("textareaClass keeps the chrome and pads without a fixed height", () => {
	expect(textareaClass()).toBe(`${fieldChrome} px-8 py-6`);
	expect(textareaClass("min-h-80")).toBe(`${fieldChrome} px-8 py-6 min-h-80`);
});

test("Input marks its slot and size and renders the size's height", () => {
	const markup = renderToStaticMarkup(<Input size="m" aria-label="Filter" />);
	expect(markup).toContain('data-slot="input"');
	expect(markup).toContain('data-size="m"');
	expect(markup).toContain("h-24 px-6");
	expect(renderToStaticMarkup(<Input aria-label="Name" />)).toContain('data-size="l"');
});
