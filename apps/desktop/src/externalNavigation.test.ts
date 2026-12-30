import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
	externalNavigationUrl,
	installExternalNavigation,
	installExternalOpenRouting,
	windowNavigationRules,
} from "./externalNavigation";

const origin = "http://127.0.0.1:24242";

test("keeps same-origin navigation inside the webview", () => {
	expect(externalNavigationUrl(`${origin}/#/v1`, origin)).toBeNull();
	expect(externalNavigationUrl({ url: `${origin}/files/a/b` }, origin)).toBeNull();
	expect(externalNavigationUrl(`${origin}/viewer`, origin)).toBeNull();
});

test("sends a same-origin browser view of a workspace file to the OS", () => {
	expect(externalNavigationUrl(`${origin}/view/w1/mockups/a.html`, origin)).toBe(
		`${origin}/view/w1/mockups/a.html`,
	);
	expect(
		externalNavigationUrl(
			JSON.stringify({ url: `${origin}/view/w1/a.html`, allowed: false }),
			origin,
		),
	).toBe(`${origin}/view/w1/a.html`);
});

test("opens reviewed external protocols only", () => {
	expect(externalNavigationUrl("https://example.com/docs", origin)).toBe(
		"https://example.com/docs",
	);
	expect(externalNavigationUrl({ url: "mailto:hello@thinkrail.ai" }, origin)).toBe(
		"mailto:hello@thinkrail.ai",
	);
	expect(externalNavigationUrl("file:///tmp/private", origin)).toBeNull();
	expect(externalNavigationUrl("javascript:alert(1)", origin)).toBeNull();
});

test("opens the serialized will-navigate payload emitted by the native SDK", () => {
	expect(
		externalNavigationUrl(
			JSON.stringify({ url: "https://example.com/docs", allowed: false }),
			origin,
		),
	).toBe("https://example.com/docs");
	expect(
		externalNavigationUrl(JSON.stringify({ url: `${origin}/#/v1`, allowed: true }), origin),
	).toBeNull();
	expect(externalNavigationUrl(JSON.stringify({ url: "mailto:hello@thinkrail.ai" }), origin)).toBe(
		"mailto:hello@thinkrail.ai",
	);
});

test.each(["file:///tmp/private", "javascript:alert(1)", "data:text/html,hello", "views://web"])(
	"rejects unsafe protocols in every SDK payload form: %s",
	(url) => {
		for (const detail of [url, { url }, JSON.stringify({ url, allowed: false })]) {
			expect(externalNavigationUrl(detail, origin)).toBeNull();
		}
	},
);

test.each([
	null,
	{},
	{ url: 123 },
	"{broken",
	'{"url":null}',
	'{"url":{}}',
	'["https://example.com"]',
])("rejects malformed event detail: %j", (detail) => {
	expect(externalNavigationUrl(detail, origin)).toBeNull();
});

test("bounds native JSON decoding and URL length", () => {
	const url = `https://example.com/${"x".repeat(64 * 1024)}`;
	for (const detail of [url, { url }, JSON.stringify({ url })]) {
		expect(externalNavigationUrl(detail, origin)).toBeNull();
	}
});

test("subscribes only to this webview's SDK channels and removes its listeners on disposal", () => {
	const events = new EventEmitter();
	const opened: string[] = [];
	const remove = installExternalNavigation(events, 7, origin, (url) => opened.push(url));
	const navigation = {
		data: { detail: JSON.stringify({ url: "https://example.com/nav", allowed: false }) },
	};
	const popup = { data: { detail: { url: "https://example.com/popup", isCmdClick: true } } };

	events.emit("will-navigate", navigation);
	events.emit("new-window-open", popup);
	events.emit("will-navigate-8", navigation);
	events.emit("new-window-open-8", popup);
	expect(opened).toEqual([]);

	events.emit("will-navigate-7", navigation);
	events.emit("new-window-open-7", popup);
	expect(opened).toEqual(["https://example.com/nav", "https://example.com/popup"]);

	let siblingCalls = 0;
	events.on("new-window-open-7", () => siblingCalls++);
	remove();
	events.emit("will-navigate-7", navigation);
	events.emit("new-window-open-7", popup);
	expect(opened).toHaveLength(2);
	expect(siblingCalls).toBe(1);
	expect(events.listenerCount("will-navigate-7")).toBe(0);
});

test("confines the window to its origin while keeping srcdoc previews and same-origin blobs", () => {
	expect(windowNavigationRules(origin)).toEqual([
		"^*",
		`${origin}/*`,
		"about:srcdoc",
		`blob:${origin}/*`,
		`^${origin}/view/*`,
	]);
});

test("routes window.open of external URLs and delegates every other call to the native open", () => {
	const assigned: string[] = [];
	const nativeOpens: unknown[][] = [];
	const view = {
		location: { origin, assign: (url: string) => assigned.push(url) },
		open: (...args: unknown[]) => {
			nativeOpens.push(args);
			return null;
		},
	} as unknown as Parameters<typeof installExternalOpenRouting>[0];
	installExternalOpenRouting(view);

	expect(view.open("https://example.com/compare", "_blank", "noopener,noreferrer")).toBeNull();
	expect(view.open(new URL("https://example.com/device"))).toBeNull();
	view.open(`${origin}/files/a`, "_blank");
	view.open(`${origin}/view/w1/a.html`, "_blank", "noopener,noreferrer");
	view.open();

	expect(assigned).toEqual([
		"https://example.com/compare",
		"https://example.com/device",
		`${origin}/view/w1/a.html`,
	]);
	expect(nativeOpens).toEqual([
		[`${origin}/files/a`, "_blank", undefined],
		[undefined, undefined, undefined],
	]);
});
