import { afterAll, beforeAll, expect, test } from "bun:test";
import { applyFontPreference, DEFAULT_FONT_PREFERENCE } from "./runtime";

const tokens = new Map<string, string>();
const root = {
	dataset: {} as Record<string, string>,
	style: {
		getPropertyValue: (name: string) => tokens.get(name) ?? "",
		setProperty: (name: string, value: string) => void tokens.set(name, value),
		removeProperty: (name: string) => void tokens.delete(name),
	},
	append: () => {},
};
const saved = ["document", "getComputedStyle"].map(
	(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);

beforeAll(() => {
	const values = {
		document: {
			documentElement: root,
			createElement: () => ({ style: { setProperty: () => {} }, remove: () => {} }),
		},
		getComputedStyle: () => ({
			fontSize: "13px",
			getPropertyValue: (name: string) =>
				name === "--tr-line-height-default" ? "1.3" : "Bundled Face",
		}),
	};
	for (const [key, value] of Object.entries(values))
		Object.defineProperty(globalThis, key, { configurable: true, value });
});

afterAll(() => {
	for (const [key, descriptor] of saved) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else Reflect.deleteProperty(globalThis, key);
	}
});

test("a terminal size of its own is written as a token, and null removes it to follow the code size", () => {
	applyFontPreference(DEFAULT_FONT_PREFERENCE);
	const followsCode = root.dataset.fonts;
	expect(DEFAULT_FONT_PREFERENCE.terminalFontSize).toBeNull();
	expect(tokens.has("--tr-font-size-terminal")).toBe(false);

	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, terminalFontSize: 18 });
	expect(tokens.get("--tr-font-size-terminal")).toBe("18px");
	expect(tokens.has("--tr-font-size-code")).toBe(false);
	expect(root.dataset.fonts).not.toBe(followsCode);

	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, terminalFontSize: null });
	expect(tokens.has("--tr-font-size-terminal")).toBe(false);
	expect(root.dataset.fonts).toBe(followsCode);
});

test("the interface scale is written as a factor, removed at the default, and moves the revision", () => {
	applyFontPreference(DEFAULT_FONT_PREFERENCE);
	const base = root.dataset.fonts;
	expect(DEFAULT_FONT_PREFERENCE.interfaceFontScale).toBe(100);
	expect(tokens.has("--tr-font-size-ui-scale")).toBe(false);

	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, interfaceFontScale: 110 });
	expect(tokens.get("--tr-font-size-ui-scale")).toBe("1.1");
	expect(root.dataset.fonts).not.toBe(base);

	applyFontPreference(DEFAULT_FONT_PREFERENCE);
	expect(tokens.has("--tr-font-size-ui-scale")).toBe(false);
	expect(root.dataset.fonts).toBe(base);
});

test("a code size change leaves a terminal that follows it without a token of its own", () => {
	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, codeFontSize: 16 });
	expect(tokens.get("--tr-font-size-code")).toBe("16px");
	expect(tokens.has("--tr-font-size-terminal")).toBe(false);

	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, codeFontSize: 16, terminalFontSize: 13 });
	expect(tokens.get("--tr-font-size-code")).toBe("16px");
	expect(tokens.get("--tr-font-size-terminal")).toBe("13px");

	applyFontPreference(DEFAULT_FONT_PREFERENCE);
	expect(tokens.has("--tr-font-size-code")).toBe(false);
	expect(tokens.has("--tr-font-size-terminal")).toBe(false);
});
