import { expect, test } from "bun:test";
import {
	type FieldCandidate,
	fieldWriter,
	isDictationField,
	registerDictationEditor,
} from "./field";

function field(
	tagName: string,
	extra: {
		type?: string;
		readOnly?: boolean;
		disabled?: boolean;
		isContentEditable?: boolean;
		inside?: string;
	} = {},
): FieldCandidate {
	const { inside, ...rest } = extra;
	return {
		tagName,
		...rest,
		closest: (selector: string) => (inside && selector.includes(inside) ? {} : null),
	};
}

test("text inputs, textareas and contenteditable regions are dictation fields", () => {
	for (const type of ["text", "search", "url", "email", "tel", ""]) {
		expect(isDictationField(field("INPUT", { type }))).toBe(true);
	}
	expect(isDictationField(field("INPUT"))).toBe(true);
	expect(isDictationField(field("TEXTAREA"))).toBe(true);
	expect(isDictationField(field("DIV", { isContentEditable: true }))).toBe(true);
});

test("non-text inputs, read-only or disabled fields, the editor and the terminal are not", () => {
	for (const type of ["password", "number", "date", "checkbox", "range", "file", "hidden"]) {
		expect(isDictationField(field("INPUT", { type }))).toBe(false);
	}
	expect(isDictationField(field("INPUT", { readOnly: true }))).toBe(false);
	expect(isDictationField(field("INPUT", { disabled: true }))).toBe(false);
	expect(isDictationField(field("TEXTAREA", { inside: ".monaco-editor" }))).toBe(false);
	expect(isDictationField(field("TEXTAREA", { inside: ".xterm" }))).toBe(false);
	expect(isDictationField(field("DIV"))).toBe(false);
});

test("a registered editor still takes the final that arrives after its field lost focus", () => {
	const saved = ["document", "HTMLInputElement", "HTMLTextAreaElement"].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	);
	const values = {
		document: { activeElement: null },
		HTMLInputElement: class {},
		HTMLTextAreaElement: class {},
	};
	for (const [key, value] of Object.entries(values))
		Object.defineProperty(globalThis, key, { configurable: true, value });
	try {
		const element = {} as HTMLElement;
		const writes: [string, number][] = [];
		const unregister = registerDictationEditor(element, () => ({
			before: "Please",
			after: "",
			replace: (text, caret) => void writes.push([text, caret]),
		}));
		const writer = fieldWriter(element);
		writer.replace("review changes");
		unregister();
		expect(writes).toEqual([[" review changes", 15]]);
	} finally {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
