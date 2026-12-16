import { expect, test } from "bun:test";
import { dictatingElement, startDictation } from "./control";

class FakeField {
	tagName = "DIV";
	isConnected = true;
	readOnly = false;
	disabled = false;
	isContentEditable = true;
	focusable: boolean;
	constructor(focusable: boolean) {
		this.focusable = focusable;
	}
	closest(selector: string) {
		return selector.startsWith("[contenteditable]") ? this : null;
	}
	contains(node: unknown) {
		return node === this;
	}
	focus() {
		if (this.focusable) page.activeElement = this;
	}
}

const page: { activeElement: unknown } = { activeElement: null };

test("a field that does not take focus, such as a hidden one, never starts a dictation", () => {
	const saved = ["document", "HTMLElement"].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	);
	Object.defineProperty(globalThis, "document", { configurable: true, value: page });
	Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: FakeField });
	try {
		const hidden = new FakeField(false);
		expect(startDictation(hidden as unknown as HTMLElement)).toBe(false);
		expect(dictatingElement()).toBeNull();
		expect(page.activeElement).toBeNull();
	} finally {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
