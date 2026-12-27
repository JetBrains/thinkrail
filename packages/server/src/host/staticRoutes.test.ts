import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStaticRoutes } from "./staticRoutes";

const IMMUTABLE = "public, max-age=31536000, immutable";
const SCRIPT = "export const value = 1;\n".repeat(200);
const FONT = new Uint8Array([0x77, 0x4f, 0x46, 0x32]);
let directory: string;
let server: ReturnType<typeof Bun.serve>;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "thinkrail-static-routes-"));
	mkdirSync(join(directory, "assets"));
	writeFileSync(join(directory, "index.html"), "<h1>app</h1>");
	writeFileSync(join(directory, "favicon.svg"), "<svg/>");
	writeFileSync(join(directory, "assets", "index-lidccpnp.js"), SCRIPT);
	writeFileSync(join(directory, "assets", "app.js"), SCRIPT);
	writeFileSync(join(directory, "assets", "chunk-ChatView.js"), SCRIPT);
	writeFileSync(join(directory, "assets", "font-abcd1234.woff2"), FONT);
	writeFileSync(
		join(directory, "hashed-assets.json"),
		JSON.stringify(["assets/index-lidccpnp.js", "assets/font-abcd1234.woff2"]),
	);
	server = serve();
});

function serve(): ReturnType<typeof Bun.serve> {
	const serveStatic = createStaticRoutes(directory);
	return Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: (req) => serveStatic(req, new URL(req.url).pathname),
	});
}

afterEach(async () => {
	await server.stop(true);
	rmSync(directory, { recursive: true, force: true });
});

function get(pathname: string, encoding: string, method = "GET"): Promise<Response> {
	return fetch(new URL(pathname, server.url), {
		method,
		headers: { "Accept-Encoding": encoding },
		decompress: false,
	});
}

test("a text asset is cached for good and gzipped for a client that accepts it", async () => {
	for (const attempt of ["first", "from memory"]) {
		const response = await get("/assets/index-lidccpnp.js", "gzip, deflate");
		expect(response.headers.get("Content-Encoding"), attempt).toBe("gzip");
		expect(response.headers.get("Cache-Control")).toBe(IMMUTABLE);
		expect(response.headers.get("Vary")).toBe("Accept-Encoding");
		expect(response.headers.get("Content-Type")).toStartWith("text/javascript");
		const body = await response.bytes();
		expect(body.length).toBeLessThan(SCRIPT.length / 10);
		expect(new TextDecoder().decode(Bun.gunzipSync(body))).toBe(SCRIPT);
		writeFileSync(join(directory, "assets", "index-lidccpnp.js"), "changed on disk");
	}
	const head = await get("/assets/index-lidccpnp.js", "gzip", "HEAD");
	expect(head.headers.get("Content-Encoding")).toBe("gzip");
	expect(await head.text()).toBe("");
});

test("a client that does not accept gzip gets the plain asset", async () => {
	for (const encoding of ["identity", "br", "gzip;q=0"]) {
		const response = await get("/assets/index-lidccpnp.js", encoding);
		expect(response.headers.get("Content-Encoding")).toBeNull();
		expect(response.headers.get("Vary")).toBe("Accept-Encoding");
		expect(await response.text()).toBe(SCRIPT);
	}
});

test("an already compressed asset is cached but not compressed again", async () => {
	const response = await get("/assets/font-abcd1234.woff2", "gzip");
	expect(response.headers.get("Content-Encoding")).toBeNull();
	expect(response.headers.get("Cache-Control")).toBe(IMMUTABLE);
	expect(await response.bytes()).toEqual(FONT);
});

test("the page, other files and the fallback are never kept without asking the host", async () => {
	for (const [pathname, body] of [
		["/", "<h1>app</h1>"],
		["/favicon.svg", "<svg/>"],
		["/assets/app.js", SCRIPT],
		["/assets/chunk-ChatView.js", SCRIPT],
		["/some/route", "<h1>app</h1>"],
		["/assets/index-gone0000.js", "<h1>app</h1>"],
	] as const) {
		const response = await get(pathname, "gzip");
		expect(response.headers.get("Cache-Control"), pathname).toBe("no-cache");
		expect(response.headers.get("Content-Encoding"), pathname).toBeNull();
		expect(await response.text()).toBe(body);
	}
});

test("a build without a list of hashed names keeps nothing for good", async () => {
	await server.stop(true);
	rmSync(join(directory, "hashed-assets.json"));
	server = serve();
	const response = await get("/assets/index-lidccpnp.js", "gzip");
	expect(response.headers.get("Cache-Control")).toBe("no-cache");
	expect(response.headers.get("Content-Encoding")).toBeNull();
	expect(await response.text()).toBe(SCRIPT);
});
