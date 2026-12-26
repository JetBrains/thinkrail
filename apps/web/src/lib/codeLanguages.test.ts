import { expect, test } from "bun:test";
import { CODE_LANGUAGES, codeLanguageId } from "./codeLanguages";

test("the Monaco language registration list has no duplicate ids", () => {
	const ids = CODE_LANGUAGES.map((language) => language.id);
	expect(new Set(ids).size).toBe(ids.length);
});

test("Scala is recognized for chat fences", () => {
	expect(codeLanguageId("Scala")).toBe("scala");
});
