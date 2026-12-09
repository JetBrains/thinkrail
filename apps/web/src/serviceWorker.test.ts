import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
	test("registers the install-only worker in a secure context", async () => {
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
