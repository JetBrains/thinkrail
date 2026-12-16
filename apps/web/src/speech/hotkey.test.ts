import { expect, test } from "bun:test";
import { chordTarget, isDictationChord, stopsDictation } from "./hotkey";

const chord = (over: Partial<KeyboardEvent>) => ({
	code: "Space",
	shiftKey: true,
	altKey: false,
	ctrlKey: false,
	metaKey: false,
	...over,
});

test("the chord is Cmd+Shift+Space on Apple platforms", () => {
	expect(isDictationChord(chord({ metaKey: true }), "MacIntel")).toBe(true);
	expect(isDictationChord(chord({ ctrlKey: true }), "MacIntel")).toBe(false);
	expect(isDictationChord(chord({ metaKey: true, ctrlKey: true }), "MacIntel")).toBe(false);
});

test("the chord is Ctrl+Shift+Space elsewhere", () => {
	expect(isDictationChord(chord({ ctrlKey: true }), "Win32")).toBe(true);
	expect(isDictationChord(chord({ ctrlKey: true }), "Linux x86_64")).toBe(true);
	expect(isDictationChord(chord({ metaKey: true }), "Win32")).toBe(false);
});

test("Shift and Space are required and Alt is excluded", () => {
	expect(isDictationChord(chord({ ctrlKey: true, shiftKey: false }), "Win32")).toBe(false);
	expect(isDictationChord(chord({ ctrlKey: true, altKey: true }), "Win32")).toBe(false);
	expect(isDictationChord(chord({ ctrlKey: true, code: "KeyS" }), "Win32")).toBe(false);
});

test("a bare Esc stops a connecting or listening dictation in its field, and only there", () => {
	const field = { contains: (node: Node | null) => node === inside };
	const inside = {} as Node;
	const outside = {} as Node;
	const esc = {
		key: "Escape",
		altKey: false,
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		isComposing: false,
		keyCode: 27,
		defaultPrevented: false,
	};
	expect(stopsDictation(esc, field, inside, "listening")).toBe(true);
	expect(stopsDictation(esc, field, inside, "connecting")).toBe(true);
	expect(stopsDictation(esc, null, inside, "listening")).toBe(false);
	expect(stopsDictation(esc, field, outside, "listening")).toBe(false);
	expect(stopsDictation({ ...esc, defaultPrevented: true }, field, inside, "listening")).toBe(
		false,
	);
	expect(stopsDictation({ ...esc, shiftKey: true }, field, inside, "listening")).toBe(false);
	expect(
		stopsDictation({ ...esc, isComposing: true, keyCode: 229 }, field, inside, "listening"),
	).toBe(false);
	expect(stopsDictation({ ...esc, key: "Enter" }, field, inside, "listening")).toBe(false);
});

test("an Esc while a dictation is already stopping is left to the shell, so it leaves the field", () => {
	const inside = {} as Node;
	const field = { contains: (node: Node | null) => node === inside };
	const esc = {
		key: "Escape",
		altKey: false,
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		isComposing: false,
		keyCode: 27,
		defaultPrevented: false,
	};
	expect(stopsDictation(esc, field, inside, "stopping")).toBe(false);
	expect(stopsDictation(esc, field, inside, "idle")).toBe(false);
});

class FakeField {
	tagName = "DIV";
	isConnected = true;
	readOnly = false;
	disabled = false;
	readonly isContentEditable: boolean;
	readonly rendered: boolean;
	constructor(editable: boolean, rendered = true) {
		this.isContentEditable = editable;
		this.rendered = rendered;
	}
	getClientRects() {
		return this.rendered ? [{}] : [];
	}
	closest(selector: string) {
		if (selector === "[data-dictation-fallback]") return this;
		if (selector.startsWith("[contenteditable]")) return this.isContentEditable ? this : null;
		return null;
	}
	contains(node: unknown) {
		return node === this;
	}
}

function withPage(active: FakeField | null, composers: FakeField[], run: () => void): void {
	const saved = ["document", "HTMLElement"].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	);
	const page = {
		activeElement: active,
		querySelector: (selector: string) =>
			selector === "[data-dictation-fallback]" ? (composers[0] ?? null) : null,
		querySelectorAll: (selector: string) =>
			selector === "[data-dictation-fallback]" ? composers : [],
	};
	Object.defineProperty(globalThis, "document", { configurable: true, value: page });
	Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: FakeField });
	try {
		run();
	} finally {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

const asElement = (field: FakeField | null) => field as unknown as HTMLElement | null;

test("the chord falls back to the last composer while it is editable", () => {
	const composer = new FakeField(true);
	withPage(null, [composer], () => {
		expect(chordTarget(asElement(composer), null)).toBe(asElement(composer));
		expect(chordTarget(null, null)).toBe(asElement(composer));
	});
});

test("the chord never falls back to a read-only composer, focused or remembered", () => {
	const busy = new FakeField(false);
	const other = new FakeField(true);
	withPage(busy, [busy, other], () => {
		expect(chordTarget(asElement(busy), null)).toBeNull();
		expect(chordTarget(null, null)).toBeNull();
	});
	withPage(null, [busy, other], () => {
		expect(chordTarget(asElement(busy), null)).toBeNull();
		expect(chordTarget(null, null)).toBe(asElement(other));
	});
});

test("a second chord still reaches the composer being dictated into", () => {
	const dictating = new FakeField(false);
	withPage(dictating, [dictating], () => {
		expect(chordTarget(asElement(dictating), asElement(dictating))).toBe(asElement(dictating));
	});
});

test("the chord never falls back to a composer that is not rendered, such as one behind its agent-text preview", () => {
	const hidden = new FakeField(true, false);
	const other = new FakeField(true);
	withPage(null, [hidden, other], () => {
		expect(chordTarget(asElement(hidden), null)).toBeNull();
		expect(chordTarget(null, null)).toBe(asElement(other));
	});
	withPage(null, [hidden], () => {
		expect(chordTarget(null, null)).toBeNull();
	});
});
