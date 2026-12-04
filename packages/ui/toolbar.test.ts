import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { KeyboardEvent } from "react";
import { handleToolbarKeyDown, syncToolbarTabStop, toolbarStep } from "./toolbar";

const doc = { activeElement: null as FakeElement | null };

class FakeElement {
	readonly tagName: string;
	readonly attributes: Map<string, string>;
	readonly children: FakeElement[];
	parentElement: FakeElement | null = null;
	shown = true;
	visibility = "visible";

	constructor(tag: string, attributes: Record<string, string>, children: FakeElement[]) {
		this.tagName = tag.toUpperCase();
		this.attributes = new Map(Object.entries(attributes));
		this.children = children;
		for (const child of children) child.parentElement = this;
	}

	get name(): string | null {
		return this.getAttribute("data-name");
	}
	get isConnected(): boolean {
		return true;
	}
	get ownerDocument() {
		return doc;
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}
	hasAttribute(name: string): boolean {
		return this.attributes.has(name);
	}
	setAttribute(name: string, value: string): void {
		this.attributes.set(name, value);
	}
	removeAttribute(name: string): void {
		this.attributes.delete(name);
	}
	getClientRects(): { length: number } {
		if (!this.shown) return { length: 0 };
		return this.parentElement ? this.parentElement.getClientRects() : { length: 1 };
	}
	getBoundingClientRect() {
		return { top: 0, bottom: 20, left: 0, right: 20 };
	}
	matches(selector: string): boolean {
		return splitList(selector).some((part) => matchesCompound(this, part));
	}
	closest(selector: string): FakeElement | null {
		if (this.matches(selector)) return this;
		return this.parentElement ? this.parentElement.closest(selector) : null;
	}
	descendants(): FakeElement[] {
		return this.children.flatMap((child) => [child, ...child.descendants()]);
	}
	querySelectorAll(selector: string): FakeElement[] {
		return this.descendants().filter((node) => node.matches(selector));
	}
	focus(): void {
		doc.activeElement = this;
	}
	remove(): void {
		const siblings = this.parentElement?.children;
		siblings?.splice(siblings.indexOf(this), 1);
		this.parentElement = null;
	}
}

function splitList(selector: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < selector.length; i++) {
		const ch = selector[i];
		if (ch === "(" || ch === "[") depth++;
		else if (ch === ")" || ch === "]") depth--;
		else if (ch === "," && depth === 0) {
			parts.push(selector.slice(start, i).trim());
			start = i + 1;
		}
	}
	parts.push(selector.slice(start).trim());
	return parts;
}

const FORM_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA"]);

function matchesCompound(node: FakeElement, compound: string): boolean {
	if (/[\s>]/.test(compound.replace(/\[[^\]]*\]/g, ""))) return false;
	let rest = compound;
	const tag = /^[a-z]+/i.exec(rest)?.[0];
	if (tag) {
		if (node.tagName !== tag.toUpperCase()) return false;
		rest = rest.slice(tag.length);
	}
	while (rest.length > 0) {
		const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest);
		const not = /^:not\(((?:[^()]|\([^()]*\))*)\)/.exec(rest);
		const disabled = /^:disabled/.exec(rest);
		if (attribute) {
			const value = node.getAttribute(attribute[1] ?? "");
			if (value === null) return false;
			if (attribute[2] !== undefined && value !== attribute[2]) return false;
			rest = rest.slice(attribute[0].length);
		} else if (not) {
			if (matchesCompound(node, not[1] ?? "")) return false;
			rest = rest.slice(not[0].length);
		} else if (disabled) {
			if (!(FORM_TAGS.has(node.tagName) && node.hasAttribute("disabled"))) return false;
			rest = rest.slice(disabled[0].length);
		} else {
			throw new Error(`fake DOM: unsupported selector ${compound}`);
		}
	}
	return true;
}

const h = (tag: string, attributes: Record<string, string> = {}, ...children: FakeElement[]) =>
	new FakeElement(tag, attributes, children);
const button = (name: string, attributes: Record<string, string> = {}) =>
	h("button", { "data-name": name, tabindex: "0", ...attributes });
const toolbar = (...children: FakeElement[]) =>
	h("div", { role: "toolbar", "aria-orientation": "horizontal" }, ...children);
const named = (root: FakeElement, name: string): FakeElement => {
	const node = root.querySelectorAll(`[data-name="${name}"]`)[0];
	if (!node) throw new Error(`fake DOM: no ${name}`);
	return node;
};
const asHtml = (node: FakeElement) => node as unknown as HTMLElement;

interface PressInit {
	key: string;
	target: FakeElement;
	root: FakeElement;
	shiftKey?: boolean;
	altKey?: boolean;
	isComposing?: boolean;
	keyCode?: number;
	defaultPrevented?: boolean;
	options?: Parameters<typeof handleToolbarKeyDown>[1];
}

function press(init: PressInit) {
	const result = { prevented: false, stopped: false };
	const event = {
		key: init.key,
		altKey: init.altKey ?? false,
		ctrlKey: false,
		metaKey: false,
		shiftKey: init.shiftKey ?? false,
		defaultPrevented: init.defaultPrevented ?? false,
		nativeEvent: { isComposing: init.isComposing ?? false, keyCode: init.keyCode ?? 0 },
		currentTarget: init.root,
		target: init.target,
		preventDefault: () => {
			result.prevented = true;
		},
		stopPropagation: () => {
			result.stopped = true;
		},
	};
	handleToolbarKeyDown(event as unknown as KeyboardEvent<HTMLElement>, init.options);
	return result;
}

const focusedName = () => doc.activeElement?.name ?? null;
const stops = (root: FakeElement) =>
	root
		.querySelectorAll("[data-name]")
		.map((node) => `${node.name}:${node.getAttribute("tabindex") ?? "none"}`);

type Globals = { Element?: unknown; getComputedStyle?: unknown };
const globals = globalThis as Globals;
const saved = { element: globals.Element, style: globals.getComputedStyle };

beforeAll(() => {
	globals.Element = FakeElement;
	globals.getComputedStyle = (node: FakeElement) => ({
		visibility: node.visibility,
		overflowX: "visible",
		overflowY: "visible",
		outlineStyle: "none",
		outlineWidth: "0px",
		outlineOffset: "0px",
	});
});
afterAll(() => {
	globals.Element = saved.element;
	globals.getComputedStyle = saved.style;
});
beforeEach(() => {
	doc.activeElement = null;
});

describe("the toolbar's step from one control to the next", () => {
	it("wraps ←/→ through a horizontal toolbar and Home/End reach its ends", () => {
		expect(toolbarStep("ArrowRight", 0, 3, "horizontal")).toBe(1);
		expect(toolbarStep("ArrowRight", 2, 3, "horizontal")).toBe(0);
		expect(toolbarStep("ArrowLeft", 0, 3, "horizontal")).toBe(2);
		expect(toolbarStep("Home", 2, 3, "horizontal")).toBe(0);
		expect(toolbarStep("End", 0, 3, "horizontal")).toBe(2);
	});

	it("takes ↑/↓ on a vertical toolbar and leaves the other axis alone", () => {
		expect(toolbarStep("ArrowDown", 2, 3, "vertical")).toBe(0);
		expect(toolbarStep("ArrowUp", 1, 3, "vertical")).toBe(0);
		expect(toolbarStep("ArrowRight", 1, 3, "vertical")).toBeNull();
		expect(toolbarStep("ArrowDown", 1, 3, "horizontal")).toBeNull();
		expect(toolbarStep("j", 1, 3, "vertical")).toBeNull();
	});

	it("does nothing with fewer than two controls or from outside them", () => {
		expect(toolbarStep("ArrowRight", 0, 1, "horizontal")).toBeNull();
		expect(toolbarStep("End", 0, 1, "horizontal")).toBeNull();
		expect(toolbarStep("ArrowRight", -1, 3, "horizontal")).toBeNull();
	});
});

describe("the toolbar's arrow keys", () => {
	const scene = () => {
		const root = toolbar(button("all"), button("changed"), h("div", {}, button("collapse")));
		return { root, all: named(root, "all"), collapse: named(root, "collapse") };
	};

	it("moves focus without activating, wrapping, and claims only the keys it used", () => {
		const { root, all, collapse } = scene();
		expect(press({ key: "ArrowRight", target: all, root })).toEqual({
			prevented: true,
			stopped: true,
		});
		expect(focusedName()).toBe("changed");
		expect(press({ key: "ArrowRight", target: collapse, root }).prevented).toBe(true);
		expect(focusedName()).toBe("all");
		press({ key: "End", target: all, root });
		expect(focusedName()).toBe("collapse");
		press({ key: "Home", target: collapse, root });
		expect(focusedName()).toBe("all");
		expect(press({ key: "Enter", target: all, root })).toEqual({
			prevented: false,
			stopped: false,
		});
	});

	it("moves on a resolved twin, whatever its modifiers, and ignores the raw letter", () => {
		const root = h(
			"div",
			{ role: "toolbar", "aria-orientation": "vertical" },
			button("files", { "data-rail-entry": "files" }),
			button("specs", { "data-rail-entry": "specs" }),
			button("help", { "data-rail-action": "" }),
		);
		const options = { selector: "[data-rail-entry], [data-rail-action]" };
		const files = named(root, "files");
		expect(press({ key: "j", target: files, root, options }).prevented).toBe(false);
		expect(focusedName()).toBeNull();
		press({
			key: "J",
			shiftKey: true,
			target: files,
			root,
			options: { ...options, key: "ArrowDown" },
		});
		expect(focusedName()).toBe("specs");
		press({
			key: "s",
			target: named(root, "specs"),
			root,
			options: { ...options, key: "ArrowDown" },
		});
		expect(focusedName()).toBe("help");
		press({ key: "ArrowRight", target: named(root, "help"), root, options });
		expect(focusedName()).toBe("help");
	});

	it("ignores a handled key, a modified plain key and an IME composition", () => {
		const { root, all } = scene();
		const ignored = [
			press({ key: "ArrowRight", target: all, root, defaultPrevented: true }),
			press({ key: "ArrowRight", target: all, root, shiftKey: true }),
			press({ key: "ArrowRight", target: all, root, altKey: true }),
			press({ key: "ArrowRight", target: all, root, isComposing: true }),
			press({ key: "ArrowRight", target: all, root, keyCode: 229 }),
		];
		expect(ignored.every((result) => !result.prevented && !result.stopped)).toBe(true);
		expect(focusedName()).toBeNull();
	});

	it("leaves text entry, a nested toolbar and a portalled target their own keys", () => {
		const inner = toolbar(button("inner-a"), button("inner-b"));
		const root = toolbar(
			button("a"),
			h("input", { type: "search", "data-name": "search" }),
			h("div", { contenteditable: "true", "data-name": "editor" }),
			inner,
			button("b"),
		);
		const portal = button("menu-item");
		for (const target of [
			named(root, "search"),
			named(root, "editor"),
			named(root, "inner-a"),
			portal,
		]) {
			expect(press({ key: "ArrowRight", target, root }).prevented).toBe(false);
		}
		expect(focusedName()).toBeNull();
		press({ key: "ArrowRight", target: named(root, "a"), root });
		expect(focusedName()).toBe("b");
	});

	it("handles nothing when only one control is eligible, so ←/→ reach the surface around it", () => {
		const root = toolbar(button("choose"), button("wrap", { disabled: "" }));
		expect(press({ key: "ArrowRight", target: named(root, "choose"), root })).toEqual({
			prevented: false,
			stopped: false,
		});
		expect(press({ key: "End", target: named(root, "choose"), root }).prevented).toBe(false);
	});

	it("skips disabled, aria-disabled, hidden and invisible controls", () => {
		const hidden = button("folded");
		hidden.shown = false;
		const invisible = button("ghost");
		invisible.visibility = "hidden";
		const root = toolbar(
			button("first"),
			button("off", { disabled: "" }),
			button("aria-off", { "aria-disabled": "true" }),
			h("span", { "aria-hidden": "true" }, button("covered")),
			hidden,
			invisible,
			button("last"),
		);
		press({ key: "ArrowRight", target: named(root, "first"), root });
		expect(focusedName()).toBe("last");
	});
});

describe("the toolbar's one Tab stop", () => {
	it("starts on the first eligible control and parks every other control at -1", () => {
		const hidden = button("folded");
		hidden.shown = false;
		const root = toolbar(
			button("off", { disabled: "" }),
			h("span", { "aria-hidden": "true" }, button("covered")),
			hidden,
			button("first"),
			button("second"),
		);
		const stop = syncToolbarTabStop(asHtml(root), undefined);
		expect((stop as unknown as FakeElement).name).toBe("first");
		expect(stops(root)).toEqual(["off:-1", "covered:-1", "folded:-1", "first:0", "second:-1"]);
	});

	it("leaves a text field its own Tab stop and a nested toolbar its own controls", () => {
		const root = toolbar(
			h("input", { type: "search", "data-name": "search" }),
			button("prev"),
			toolbar(button("inner", { tabindex: "0" })),
			button("next"),
		);
		syncToolbarTabStop(asHtml(root), undefined);
		expect(stops(root)).toEqual(["search:none", "prev:0", "inner:0", "next:-1"]);
	});

	it("follows focus and a press that does not focus, as WKWebView's click does not", () => {
		const icon = h("span", { "data-name": "icon" });
		const root = toolbar(button("a"), button("b"), h("button", { "data-name": "c" }, icon));
		let stop = syncToolbarTabStop(asHtml(root), undefined);
		named(root, "b").focus();
		stop = syncToolbarTabStop(asHtml(root), stop);
		expect(stops(root)).toEqual(["a:-1", "b:0", "c:-1", "icon:none"]);
		doc.activeElement = null;
		stop = syncToolbarTabStop(asHtml(root), stop, asHtml(icon));
		expect(stops(root)).toEqual(["a:-1", "b:-1", "c:0", "icon:none"]);
		syncToolbarTabStop(asHtml(root), stop);
		expect(stops(root)).toEqual(["a:-1", "b:-1", "c:0", "icon:none"]);
	});

	it("keeps the remembered control while a modal hides or the page folds an ancestor", () => {
		const root = toolbar(button("a"), button("b"));
		const app = h("div", { id: "root" }, h("section", {}, root));
		let stop = syncToolbarTabStop(asHtml(root), undefined, asHtml(named(root, "b")));
		app.setAttribute("aria-hidden", "true");
		stop = syncToolbarTabStop(asHtml(root), stop);
		expect((stop as unknown as FakeElement).name).toBe("b");
		app.removeAttribute("aria-hidden");
		app.setAttribute("inert", "");
		stop = syncToolbarTabStop(asHtml(root), stop);
		app.removeAttribute("inert");
		app.shown = false;
		stop = syncToolbarTabStop(asHtml(root), stop);
		app.shown = true;
		stop = syncToolbarTabStop(asHtml(root), stop);
		expect((stop as unknown as FakeElement).name).toBe("b");
		expect(stops(root)).toEqual(["a:-1", "b:0"]);
	});

	it("falls back to the first control when the remembered one goes away", () => {
		const root = toolbar(button("a"), button("b"), button("c"));
		let stop = syncToolbarTabStop(asHtml(root), undefined, asHtml(named(root, "c")));
		named(root, "c").remove();
		stop = syncToolbarTabStop(asHtml(root), stop);
		expect((stop as unknown as FakeElement).name).toBe("a");
		named(root, "a").setAttribute("disabled", "");
		stop = syncToolbarTabStop(asHtml(root), stop);
		expect(stops(root)).toEqual(["a:-1", "b:0"]);
	});
});
