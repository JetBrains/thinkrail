import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { chatRoute, isAppRoute } from "@thinkrail/contracts";
import { registerServiceWorker, SERVICE_WORKER_URL } from "./serviceWorker";
import dark from "./themes/bundled/dark.theme.json";

const WEB_ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(WEB_ROOT, path), "utf8");

function fakeScope(isSecureContext: boolean, register?: (url: string) => Promise<never>) {
	const calls: string[] = [];
	return {
		calls,
		scope: {
			isSecureContext,
			navigator: register
				? {
						serviceWorker: {
							register: (url: string | URL) => {
								calls.push(String(url));
								return register(String(url));
							},
						},
					}
				: {},
		},
	};
}

describe("registerServiceWorker", () => {
	test("registers the worker in a secure context", async () => {
		const { calls, scope } = fakeScope(true, () => Promise.reject(new Error("unsupported")));
		registerServiceWorker(scope);
		await Promise.resolve();
		expect(calls).toEqual([SERVICE_WORKER_URL]);
	});

	test("does nothing where workers cannot run", () => {
		const insecure = fakeScope(false, () => Promise.reject(new Error("never")));
		registerServiceWorker(insecure.scope);
		expect(insecure.calls).toEqual([]);
		expect(() => registerServiceWorker(fakeScope(true).scope)).not.toThrow();
	});
});

describe("the web app manifest", () => {
	const manifest = JSON.parse(read("public/manifest.webmanifest"));

	test("names ThinkRail and takes its colors from the Dark theme", () => {
		expect(manifest.name).toBe("ThinkRail");
		expect(manifest.display).toBe("standalone");
		expect(manifest.theme_color).toBe(dark.colors.header);
		expect(manifest.background_color).toBe(dark.colors.background);
	});

	test("lists only icons the build ships, including the install sizes", () => {
		const icons: { src: string; sizes: string }[] = manifest.icons;
		expect(icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
		for (const icon of icons) expect(existsSync(join(WEB_ROOT, "public", icon.src))).toBe(true);
	});

	test("is linked from the page, and the worker never intercepts a fetch", () => {
		expect(read("index.html")).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
		const worker = read(`public${SERVICE_WORKER_URL}`);
		expect(worker).toContain('"install"');
		expect(worker).toContain('"activate"');
		expect(worker).not.toContain("fetch");
		expect(worker).not.toContain("caches");
	});
});

type Listener = (event: Record<string, unknown>) => void;

interface FakeWindow {
	url: string;
	focused: boolean;
	focus: () => Promise<FakeWindow>;
	navigate: (url: string) => Promise<FakeWindow>;
}

function loadWorker(windows: FakeWindow[] = []) {
	const listeners = new Map<string, Listener>();
	const shown: { title: string; options: Record<string, unknown> }[] = [];
	const opened: string[] = [];
	const self = {
		location: { origin: "https://host.example" },
		addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
		skipWaiting: () => {},
		clients: {
			claim: () => Promise.resolve(),
			matchAll: () => Promise.resolve(windows),
			openWindow: (url: string) => {
				opened.push(url);
				return Promise.resolve(null);
			},
		},
		registration: {
			showNotification: (title: string, options: Record<string, unknown>) => {
				shown.push({ title, options });
				return Promise.resolve();
			},
		},
	};
	runInNewContext(read(`public${SERVICE_WORKER_URL}`), { self, URL });
	const dispatch = async (type: string, event: Record<string, unknown>) => {
		const waits: Promise<unknown>[] = [];
		listeners.get(type)?.({
			...event,
			waitUntil: (promise: Promise<unknown>) => waits.push(promise),
		});
		await Promise.all(waits);
	};
	const push = (data: unknown) =>
		dispatch("push", {
			data: {
				json: () => (typeof data === "string" ? JSON.parse(data) : data),
			},
		});
	const click = (route: unknown) =>
		dispatch("notificationclick", { notification: { data: { route }, close: () => {} } });
	return { listeners, shown, opened, push, click };
}

function fakeWindow(url: string, focused = false) {
	const navigated: string[] = [];
	const window: FakeWindow = {
		url,
		focused,
		focus: () => {
			window.focused = true;
			return Promise.resolve(window);
		},
		navigate: (next: string) => {
			navigated.push(next);
			return Promise.resolve(window);
		},
	};
	return { window, navigated };
}

describe("the service worker", () => {
	const chat = "/#/v1/projects/p/workspaces/w/chats/s";

	test("handles install, activate, push and notification clicks, never a fetch", () => {
		expect([...loadWorker().listeners.keys()].sort()).toEqual([
			"activate",
			"install",
			"notificationclick",
			"push",
		]);
	});

	test("shows a push's title and body and keeps its route for the tap", async () => {
		const worker = loadWorker();
		await worker.push({ title: "Fix login", body: "Waiting for your input", route: chat });
		expect(worker.shown).toEqual([
			{
				title: "Fix login",
				options: {
					body: "Waiting for your input",
					icon: "/icon-192.png",
					tag: chat,
					data: { route: chat },
				},
			},
		]);
	});

	test("opens only the app's own routes, whatever a push carries", async () => {
		const worker = loadWorker();
		await worker.push("not json");
		await worker.push({ route: "https://evil.example/" });
		await worker.push({ title: 42, route: "//evil.example/#/v1" });
		expect(worker.shown.map(({ title, options }) => [title, options.data])).toEqual([
			["ThinkRail", { route: "/" }],
			["ThinkRail", { route: "/" }],
			["ThinkRail", { route: "/" }],
		]);
	});

	test("accepts exactly the routes contracts' isAppRoute does", async () => {
		const routes = [
			"/",
			"/#/v1",
			chatRoute("p 1", "w/1", "s"),
			"/join#k=x",
			"/?owner=x#/v1",
			"/#/v1/projects/p#q",
			`/#/v1/${"a".repeat(2048)}`,
		];
		const worker = loadWorker();
		for (const route of routes) await worker.push({ route });
		expect(worker.shown.map(({ options }) => options.data)).toEqual(
			routes.map((route) => ({ route: isAppRoute(route) ? route : "/" })),
		);
	});

	test("a tap focuses an open window and moves it to the route", async () => {
		const other = fakeWindow("https://host.example/#/v1");
		const focused = fakeWindow("https://host.example/#/v1/projects/p", true);
		const worker = loadWorker([other.window, focused.window]);
		await worker.click(chat);
		expect(focused.navigated).toEqual([`https://host.example${chat}`]);
		expect(other.navigated).toEqual([]);
		expect(worker.opened).toEqual([]);
	});

	test("a tap opens a window when none is open, and a root route only focuses", async () => {
		const closed = loadWorker();
		await closed.click(chat);
		expect(closed.opened).toEqual([`https://host.example${chat}`]);

		const open = fakeWindow("https://host.example/#/v1/projects/p");
		const worker = loadWorker([open.window]);
		await worker.click("/");
		await worker.click("javascript:alert(1)");
		expect(open.window.focused).toBe(true);
		expect(open.navigated).toEqual([]);
	});
});
