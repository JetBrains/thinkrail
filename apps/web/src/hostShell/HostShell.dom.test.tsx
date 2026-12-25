import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type {
	NativeHostShellBridge,
	ShellAddResult,
	ShellHost,
	ShellLinkInput,
	ShellState,
} from "@thinkrail/contracts";
import * as dialog from "@thinkrail/ui/dialog";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HostShell } from "./HostShell";

const actualDialog = { ...dialog };
const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;

/** Radix opens a dialog only where a document existed when it was first imported. */
beforeAll(() => {
	mock.module("@thinkrail/ui/dialog", () => ({
		...actualDialog,
		Dialog: Plain,
		DialogContent: ({ size: _size, ...props }: ComponentProps<"div"> & { size?: string }) => (
			<div {...props} />
		),
		DialogHeader: Plain,
		DialogTitle: Plain,
		DialogDescription: Plain,
		DialogFooter: Plain,
	}));
});
afterAll(() => {
	mock.module("@thinkrail/ui/dialog", () => actualDialog);
});

const restore: (() => void)[] = [];
let root: Root;
let page: Document;

function stub(name: string, value: unknown) {
	const before = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
	restore.push(() => {
		if (before) Object.defineProperty(globalThis, name, before);
		else Reflect.deleteProperty(globalThis, name);
	});
}

beforeEach(() => {
	const { window } = parseHTML("<html><body><div id='root'></div></body></html>");
	class Webview extends window.HTMLElement {
		webviewId = null;
		on() {}
		executeJavascript() {}
		toggleHidden() {}
	}
	window.customElements.define("electrobun-webview", Webview);
	for (const name of ["document", "HTMLElement", "customElements", "MutationObserver"] as const) {
		stub(name, window[name]);
	}
	stub("window", window);
	stub("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 0));
	stub("cancelAnimationFrame", clearTimeout);
	stub(
		"ResizeObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
	stub("IS_REACT_ACT_ENVIRONMENT", true);
	page = window.document;
	const container = page.querySelector("#root");
	if (!container) throw new Error("no root");
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	for (const undo of restore.splice(0).reverse()) undo();
});

const host = (hostId: string, surface: string, status: ShellHost["status"]): ShellHost => ({
	hostId,
	name: hostId,
	kind: hostId === "local" ? "local" : "link",
	status,
	address: surface,
	surfaceUrl: `http://127.0.0.1/${surface}`,
	surfaceOrigin: "http://127.0.0.1",
});

function shell(first: ShellState, overrides: Partial<NativeHostShellBridge> = {}) {
	const shown: (string | null)[] = [];
	const preloads: string[] = [];
	let push: (state: ShellState) => void = () => {};
	const bridge: NativeHostShellBridge = {
		getState: async () => first,
		subscribe: (listener) => {
			push = listener;
			return () => {};
		},
		select: async () => {},
		addByLink: async () => ({ ok: false, error: "failed" }),
		sshHosts: async () => [],
		addBySsh: async () => ({ ok: false, error: "failed" }),
		cancelAdd: async () => {},
		update: async () => {},
		remove: async () => {},
		surfacePreload: async (hostId) => {
			preloads.push(hostId);
			return `preload ${preloads.length}`;
		},
		surfaceShown: (hostId) => {
			shown.push(hostId);
		},
		...overrides,
	};
	const render = () =>
		act(async () =>
			root.render(
				<TooltipProvider>
					<HostShell bridge={bridge} />
				</TooltipProvider>,
			),
		);
	return { shown, preloads, render, push: (state: ShellState) => act(async () => push(state)) };
}

test("the desktop hears which surface is shown: none behind a dialog or a status card", async () => {
	const state = (activeHostId: string, status: ShellHost["status"] = "connected"): ShellState => ({
		activeHostId,
		hosts: [host("local", "a", "connected"), host("h1", "b", status)],
	});
	const { shown, render, push } = shell(state("local"));
	await render();
	await push(state("h1"));
	await push(state("h1", "unreachable"));
	await push(state("local"));
	expect(shown).toEqual([null, "local", "h1", null, "local"]);
	const add = page.querySelector('[data-testid="add-server"]');
	await act(async () => {
		add?.dispatchEvent(new window.Event("click", { bubbles: true }));
	});
	expect(shown.at(-1)).toBeNull();
});

test("a surface reads its preload once, and again only when its page is another one", async () => {
	const state = (surface: string): ShellState => ({
		activeHostId: "local",
		hosts: [host("local", "a", "connected"), host("h1", surface, "connected")],
	});
	const { preloads, render, push } = shell(state("b"));
	await render();
	await push(state("b"));
	expect(preloads).toEqual(["local", "h1"]);
	await push(state("c"));
	await push(state("c"));
	expect(preloads).toEqual(["local", "h1", "h1"]);
	const views = [...page.querySelectorAll("electrobun-webview")];
	expect(views.map((view) => view.getAttribute("src"))).toEqual([
		"http://127.0.0.1/a",
		"http://127.0.0.1/c",
	]);
	await push({ activeHostId: "local", hosts: [host("local", "a", "connected")] });
	await push(state("c"));
	expect(preloads).toEqual(["local", "h1", "h1", "h1"]);
});

const two: ShellState = {
	activeHostId: "local",
	hosts: [host("local", "a", "connected"), host("h1", "b", "connected")],
};

const find = (testId: string) => page.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);

function reactProps(element: Element | null) {
	const key = Object.keys(element ?? {}).find((name) => name.startsWith("__reactProps$"));
	const props = key ? Reflect.get(element ?? {}, key) : undefined;
	if (!props) throw new Error("not a mounted element");
	return props;
}

const click = (element: Element | null) =>
	act(async () => {
		element?.dispatchEvent(new window.Event("click", { bubbles: true }));
	});
const type = (testId: string, value: string) =>
	act(async () => reactProps(find(testId)).onChange({ target: { value } }));
const submit = () =>
	act(async () => reactProps(page.querySelector("form")).onSubmit({ preventDefault() {} }));
const cancel = () =>
	click(
		[...page.querySelectorAll("button")].find((button) => button.textContent === "Cancel") ?? null,
	);

test("a name typed for one link is not sent with another", async () => {
	const sent: ShellLinkInput[] = [];
	const { render } = shell(two, {
		addByLink: async (input) => {
			sent.push(input);
			return { ok: false, error: "refused" };
		},
	});
	await render();
	await click(find("add-server"));
	await type("add-server-link", "https://one.example.test/claim#k=t&fp=f");
	await type("add-server-person", "Dana");
	await type("add-server-link", " https://one.example.test/claim#k=t&fp=f ");
	await submit();
	await type("add-server-link", "https://two.example.test/join#k=t&fp=f&name=Pat");
	await submit();
	expect(sent.map(({ personName }) => personName)).toEqual(["Dana", "Pat"]);
});

test("an add that ends after its dialog was closed leaves the next dialog and its input alone", async () => {
	const answers: ((result: ShellAddResult) => void)[] = [];
	const { render } = shell(two, {
		addByLink: () => new Promise((resolve) => answers.push(resolve)),
	});
	await render();
	await click(find("add-server"));
	await type("add-server-link", "https://one.example.test/claim#k=t&fp=f");
	await type("add-server-person", "Dana");
	await submit();
	await cancel();
	expect(find("add-server-dialog")).toBeNull();
	await click(find("add-server"));
	await type("add-server-link", "https://two.example.test/claim#k=t&fp=f");
	await act(async () => answers[0]?.({ ok: true, hostId: "h2" }));
	expect(find("add-server-link")?.getAttribute("value")).toBe(
		"https://two.example.test/claim#k=t&fp=f",
	);
	await type("add-server-person", "Dana");
	await submit();
	await act(async () => answers[1]?.({ ok: true, hostId: "h3" }));
	expect(find("add-server-dialog")).toBeNull();
});

test("the command that keeps an added server running is shown also when its dialog was closed first", async () => {
	let answer: (result: ShellAddResult) => void = () => {};
	const { render, shown } = shell(two, {
		sshHosts: async () => ["box"],
		addBySsh: () =>
			new Promise((resolve) => {
				answer = resolve;
			}),
	});
	await render();
	await click(find("add-server"));
	await click(find("add-server-mode-ssh"));
	await click(find("add-server-ssh-host"));
	await submit();
	await cancel();
	await act(async () =>
		answer({ ok: true, hostId: "h2", keepRunning: "sudo loginctl enable-linger dana" }),
	);
	expect(find("keep-running-command")?.textContent).toBe("sudo loginctl enable-linger dana");
	expect(shown.at(-1)).toBeNull();
	await click(find("keep-running-done"));
	expect(find("keep-running-dialog")).toBeNull();
	expect(shown.at(-1)).toBe("local");
});
