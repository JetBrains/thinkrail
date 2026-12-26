import { expect, test } from "bun:test";
import { languageFromPath, numArg, strArg } from "@thinkrail/extension-api/web";

test("strArg returns the string value, or '' when missing / wrong-typed", () => {
	expect(strArg({ command: "ls" }, "command")).toBe("ls");
	expect(strArg({}, "command")).toBe("");
	expect(strArg({ command: 42 }, "command")).toBe("");
	expect(strArg({ command: null }, "command")).toBe("");
});

test("numArg returns the number value, or null when missing / wrong-typed", () => {
	expect(numArg({ offset: 10 }, "offset")).toBe(10);
	expect(numArg({ offset: 0 }, "offset")).toBe(0);
	expect(numArg({}, "offset")).toBeNull();
	expect(numArg({ offset: "10" }, "offset")).toBeNull();
});

test("languageFromPath maps known extensions and falls back to ''", () => {
	expect(languageFromPath("src/App.tsx")).toBe("tsx");
	expect(languageFromPath("index.ts")).toBe("typescript");
	expect(languageFromPath("script.py")).toBe("python");
	expect(languageFromPath("run.sh")).toBe("bash");
	expect(languageFromPath("data.YAML")).toBe("yaml");
	expect(languageFromPath("notes.unknown")).toBe("");
	expect(languageFromPath("Makefile")).toBe("");
});
