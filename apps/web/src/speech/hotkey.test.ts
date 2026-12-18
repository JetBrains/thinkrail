import { expect, test } from "bun:test";
import { MODAL_LAYER_SELECTOR } from "@/lib";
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

const FALLBACK = "[data-dictation-fallback]";
const COMPOSER_LAYER = ['[aria-modal="true"]', "[data-dictation-fallback-layer]"];
const DIALOG = ['[role="dialog"][data-state="open"]'];

class FakeField {
	isConnected = true;
	readOnly = false;
	disabled = false;
	readonly tagName: string;
	readonly isContentEditable: boolean;
	readonly rendered: boolean;
	readonly marks: readonly string[];
	readonly parent: FakeField | null;
	readonly children: FakeField[] = [];
	constructor(
		editable: boolean,
		rendered = true,
		{
			tagName = "DIV",
			marks = [FALLBACK],
			parent = null,
		}: { tagName?: string; marks?: readonly string[]; parent?: FakeField | null } = {},
	) {
		this.isContentEditable = editable;
		this.rendered = rendered;
		this.tagName = tagName;
		this.marks = marks;
		this.parent = parent;
		parent?.children.push(this);
	}
	getClientRects() {
		return this.rendered ? [{}] : [];
	}
	matches(selector: string): boolean {
		if (selector.startsWith("[contenteditable]")) return this.isContentEditable;
		return selector.split(",").some((part) => this.marks.includes(part.trim()));
	}
	closest(selector: string): FakeField | null {
		for (let node: FakeField | null = this; node; node = node.parent)
			if (node.matches(selector)) return node;
		return null;
	}
	contains(node: unknown): boolean {
		for (let at = node instanceof FakeField ? node : null; at; at = at.parent)
			if (at === this) return true;
		return false;
	}
	querySelector(selector: string): FakeField | null {
		for (const child of this.children) {
			const found = child.matches(selector) ? child : child.querySelector(selector);
			if (found) return found;
		}
		return null;
	}
}

const control = (parent: FakeField | null, tagName = "BUTTON") =>
	new FakeField(false, true, { tagName, marks: [], parent });

function withPage(
	active: FakeField | null,
	composers: FakeField[],
	run: () => void,
	modals: FakeField[] = [],
): void {
	const saved = ["document", "HTMLElement"].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	);
	const found = (selector: string) =>
		selector === FALLBACK ? composers : selector === MODAL_LAYER_SELECTOR ? modals : [];
	const page = {
		activeElement: active,
		querySelector: (selector: string) => found(selector)[0] ?? null,
		querySelectorAll: found,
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

test("in the expanded composer's own layer, the one open modal, the chord falls back to that composer from any of its controls", () => {
	const layer = new FakeField(false, true, { marks: COMPOSER_LAYER });
	const composer = new FakeField(true, true, { parent: layer });
	const elsewhere = new FakeField(true);
	const button = control(layer);
	withPage(
		button,
		[elsewhere, composer],
		() => {
			expect(chordTarget(asElement(elsewhere), null)).toBe(asElement(composer));
			expect(chordTarget(null, null)).toBe(asElement(composer));
		},
		[layer],
	);
});

test("with a modal layer open the chord never falls back from the body, from outside the layer, from another dialog or past one nested over it", () => {
	const layer = new FakeField(false, true, { marks: COMPOSER_LAYER });
	const composer = new FakeField(true, true, { parent: layer });
	const dialog = new FakeField(false, true, { marks: DIALOG });
	new FakeField(true, true, { parent: dialog });
	const cases: [FakeField, FakeField[]][] = [
		[control(null, "BODY"), [layer]],
		[control(null), [layer]],
		[control(dialog), [dialog]],
		[control(layer), [layer, dialog]],
		[control(dialog), [layer, dialog]],
	];
	for (const [active, modals] of cases)
		withPage(
			active,
			[composer],
			() => {
				expect(chordTarget(asElement(composer), null)).toBeNull();
				expect(chordTarget(null, null)).toBeNull();
			},
			modals,
		);
});

test("the layer's own composer is no fallback while hidden behind its agent-text preview or read-only", () => {
	for (const [editable, rendered] of [
		[true, false],
		[false, true],
	] as const) {
		const layer = new FakeField(false, true, { marks: COMPOSER_LAYER });
		const composer = new FakeField(editable, rendered, { parent: layer });
		const preview = control(layer, "DIV");
		withPage(preview, [composer], () => expect(chordTarget(null, null)).toBeNull(), [layer]);
	}
});
