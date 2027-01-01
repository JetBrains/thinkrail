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

test("inherited code updates dense rows and explicit defaults stay pinned", () => {
	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, contentFontSize: 24, chatFontSize: 14 });
	expect(tokens.get("--tr-font-size-content")).toBe("24px");
	expect(tokens.get("--tr-font-size-chat")).toBe("14px");
	expect(tokens.has("--tr-font-size-code")).toBe(false);
	expect(tokens.get("--tr-code-row-height")).toBe("17px");
	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, contentFontSize: 24, codeFontSize: 14 });
	expect(tokens.get("--tr-font-size-code")).toBe("14px");
	expect(tokens.has("--tr-code-row-height")).toBe(false);
	applyFontPreference(DEFAULT_FONT_PREFERENCE);
	expect(tokens.has("--tr-font-size-content")).toBe(false);
});

test("chat and writing tokens change and reset independently", () => {
	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, chatFontSize: 21, writingFontSize: 48 });
	const revision = root.dataset.fonts;
	expect(tokens.get("--tr-font-size-chat")).toBe("21px");
	expect(tokens.get("--tr-font-size-writing")).toBe("48px");
	applyFontPreference({ ...DEFAULT_FONT_PREFERENCE, writingFontSize: 48 });
	expect(root.dataset.fonts).not.toBe(revision);
	expect(tokens.has("--tr-font-size-chat")).toBe(false);
	expect(tokens.get("--tr-font-size-writing")).toBe("48px");
	applyFontPreference(DEFAULT_FONT_PREFERENCE);
	expect(tokens.has("--tr-font-size-writing")).toBe(false);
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
