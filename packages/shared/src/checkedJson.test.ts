import { expect, test } from "bun:test";
import { arr, compile, int, obj, opt, str } from "@earendil-works/pi-schema";
import { keepValidFields, parseJson } from "./checkedJson";

const row = compile(
	obj({ id: int(), name: opt(str()), tags: opt(arr(str())), "a/b~c": opt(str()) }, { open: true }),
);

test("parseJson reads JSON and answers undefined for anything else", () => {
	expect(parseJson('{"a":1}')).toEqual({ a: 1 });
	expect(parseJson("null")).toBeNull();
	expect(parseJson("<html>")).toBeUndefined();
});

test("keepValidFields returns a valid value as it is, unknown fields included", () => {
	const value = { id: 1, name: "a", added: { deep: true } };
	expect(keepValidFields(value, row)).toBe(value);
});

test("keepValidFields drops every refused field and keeps the rest", () => {
	expect(
		keepValidFields({ id: 1, name: null, tags: ["a", 2, 3], "a/b~c": 4, added: null }, row),
	).toEqual<unknown>({ id: 1, added: null });
});

test("keepValidFields answers null for a refused required field and for a non-object", () => {
	for (const value of [{}, { id: "1" }, { id: null }, [], null, undefined, "x", 3]) {
		expect(keepValidFields(value, row)).toBeNull();
	}
});
