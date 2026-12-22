import { afterEach, beforeEach, expect, test } from "bun:test";
import type { UserFontFileOk } from "@thinkrail/contracts";
import { readFontsHint, writeFontsHint } from "./hint";
import { DEFAULT_FONT_PREFERENCE } from "./runtime";

const store = new Map<string, string>();
const savedStorage = Reflect.get(globalThis, "localStorage");

beforeEach(() => {
	store.clear();
	Reflect.set(globalThis, "localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	});
});

afterEach(() => {
	Reflect.set(globalThis, "localStorage", savedStorage);
});

function file(fileName: string, family: string): UserFontFileOk {
	return {
		fileName,
		ok: true,
		url: `/fonts/${fileName}?v=1`,
		face: { family, style: "normal", weight: { min: 400, max: 400 }, monospace: true },
	};
}

test("an empty or foreign hint reads as the default preference", () => {
	expect(readFontsHint()).toEqual({ preference: DEFAULT_FONT_PREFERENCE, files: [] });
	store.set("thinkrail-fonts", JSON.stringify({ version: 3, preference: { codeFontSize: 18 } }));
	expect(readFontsHint()).toEqual({ preference: DEFAULT_FONT_PREFERENCE, files: [] });
	store.set("thinkrail-fonts", "{");
	expect(readFontsHint()).toEqual({ preference: DEFAULT_FONT_PREFERENCE, files: [] });
});

test("the hint keeps only the custom files the preference names", () => {
	const preference = {
		...DEFAULT_FONT_PREFERENCE,
		codeFont: { family: { name: "Fira Code" }, fallbacks: [{ name: "Meslo" }] },
		contentFontSize: 22,
		chatFontSize: 14,
		codeFontSize: null,
		terminalFontSize: 18,
	};
	writeFontsHint(preference, [
		file("FiraCode.woff2", "Fira Code"),
		file("Meslo.ttf", "Meslo"),
		file("Inter.ttf", "Inter"),
		{ fileName: "broken.otf", ok: false, error: "invalid-font" },
	]);
	const hint = readFontsHint();
	expect(hint.preference).toEqual(preference);
	expect(hint.files.map((entry) => entry.fileName)).toEqual(["FiraCode.woff2", "Meslo.ttf"]);
});

test("legacy hints inherit old defaults while keeping custom sizes, faces and terminal pins", () => {
	const face = file("FiraCode.woff2", "Fira Code");
	const codeFont = { family: { name: "Fira Code" }, fallbacks: [] };
	const preference = {
		codeFont,
		chatFontSize: 14,
		writingFontSize: 20,
		documentFontSize: 14,
		codeFontSize: 13,
		terminalFontSize: 13,
	};
	store.set("thinkrail-fonts", JSON.stringify({ version: 1, preference, files: [face] }));
	expect(readFontsHint()).toEqual({
		preference: { ...DEFAULT_FONT_PREFERENCE, codeFont, writingFontSize: 20, terminalFontSize: 13 },
		files: [face],
	});
});

test("hints with shared sizing keep explicit old defaults and the expanded range", () => {
	const preference = {
		...DEFAULT_FONT_PREFERENCE,
		contentFontSize: 32,
		chatFontSize: 14,
		codeFontSize: 13,
		terminalFontSize: 48,
	};
	store.set("thinkrail-fonts", JSON.stringify({ version: 1, preference, files: [] }));
	expect(readFontsHint().preference).toEqual(preference);
	writeFontsHint(preference, []);
	expect(JSON.parse(store.get("thinkrail-fonts") ?? "null").version).toBe(2);
	expect(readFontsHint().preference).toEqual(preference);
});

test("a hint written before the terminal had its own size reads as following the code size", () => {
	const older = { codeFontSize: 15 };
	store.set("thinkrail-fonts", JSON.stringify({ version: 1, preference: older, files: [] }));
	expect(readFontsHint().preference).toEqual({
		...DEFAULT_FONT_PREFERENCE,
		codeFontSize: 15,
		terminalFontSize: null,
	});
});

test("a stored face missing its weight is dropped instead of reaching FontFace at boot", () => {
	const valid = file("FiraCode.woff2", "Fira Code");
	const { weight: _weight, ...face } = valid.face;
	store.set(
		"thinkrail-fonts",
		JSON.stringify({
			version: 1,
			preference: DEFAULT_FONT_PREFERENCE,
			files: [valid, { ...valid, fileName: "NoWeight.woff2", face }],
		}),
	);
	expect(readFontsHint().files.map((entry) => entry.fileName)).toEqual(["FiraCode.woff2"]);
});
