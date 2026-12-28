import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import {
	ACCESS_PROTOCOL_VERSION,
	type AccessViewToken,
	type AccessViewTokenParams,
} from "@thinkrail/contracts";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const asked: AccessViewTokenParams[] = [];
let minted = 0;
let lifetimeMs = 15 * 60_000;

const actualTransport = await import("../transport");
mock.module("../transport", () => ({
	...actualTransport,
	getTransport: () => ({
		httpBase: () => "http://host",
		request: (_method: string, params: AccessViewTokenParams): Promise<AccessViewToken> => {
			asked.push(params);
			minted += 1;
			return Promise.resolve({ token: `t${minted}`, expiresAt: Date.now() + lifetimeMs });
		},
	}),
}));

const { useAppStore } = await import("../store");
const { openInBrowser, useViewToken } = await import("./resourcePane");

const opened: string[] = [];
const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
Object.defineProperty(globalThis, "window", {
	configurable: true,
	value: {
		open: (url: string) => opened.push(url),
		HTMLIFrameElement: class {},
		document: { activeElement: null },
	},
});
afterAll(() => {
	if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
	else Reflect.deleteProperty(globalThis, "window");
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	asked.length = 0;
	opened.length = 0;
	lifetimeMs = 15 * 60_000;
	useAppStore.setState({ protocolVersion: ACCESS_PROTOCOL_VERSION, viewTokens: {} });
});

test("a preview asks for a view token for its folder, and its siblings reuse it", async () => {
	openInBrowser("w1", "site/index.html");
	await settle();
	expect(asked).toEqual([{ workspaceId: "w1", path: "site/index.html" }]);
	const first = opened[0] ?? "";
	expect(first).toMatch(/^http:\/\/host\/view\/~t\d+\/w1\/site\/index\.html$/);

	openInBrowser("w1", "site/about.html");
	expect(asked).toHaveLength(1);
	expect(opened[1]).toBe(first.replace("index.html", "about.html"));

	openInBrowser("w1", "docs/page.html");
	openInBrowser("w2", "site/index.html");
	await settle();
	expect(asked.map(({ workspaceId, path }) => `${workspaceId}:${path}`)).toEqual([
		"w1:site/index.html",
		"w1:docs/page.html",
		"w2:site/index.html",
	]);
});

test("a token about to expire is asked for again", async () => {
	lifetimeMs = 30_000;
	openInBrowser("w1", "index.html");
	await settle();
	openInBrowser("w1", "index.html");
	await settle();
	expect(asked).toHaveLength(2);
	expect(opened[0]).not.toBe(opened[1]);
});

test("an open preview asks once for a token that a fast browser clock already shows as expired", async () => {
	lifetimeMs = 0;
	const noop = () => {};
	const listens = { addEventListener: noop, removeEventListener: noop };
	const root = createRoot({
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		textContent: "",
		...listens,
		ownerDocument: { nodeType: 9, ...listens },
	} as unknown as Element);
	const Preview = () => {
		useViewToken("w1", "skewed/index.html", true);
		return null;
	};
	const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
	const saved = globals.IS_REACT_ACT_ENVIRONMENT;
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	try {
		await act(async () => root.render(createElement(Preview)));
		for (let turn = 0; turn < 10; turn += 1) await act(settle);
		expect(asked).toHaveLength(1);
	} finally {
		await act(async () => root.unmount());
		globals.IS_REACT_ACT_ENVIRONMENT = saved;
	}
});

test("a host before v149 opens the plain view URL without asking", () => {
	useAppStore.setState({ protocolVersion: ACCESS_PROTOCOL_VERSION - 1 });
	openInBrowser("w1", "site/index.html");
	return settle().then(() => {
		expect(asked).toEqual([]);
		expect(opened).toEqual(["http://host/view/w1/site/index.html"]);
	});
});
