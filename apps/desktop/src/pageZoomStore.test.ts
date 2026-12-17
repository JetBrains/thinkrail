import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PageZoomStore } from "./pageZoomStore";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function zoomPath(): string {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-page-zoom-"));
	roots.push(root);
	return join(root, "nested", "page-zoom.json");
}

function store(path: string, errors: unknown[] = []): PageZoomStore {
	return new PageZoomStore(path, (error) => errors.push(error));
}

function seeded(document: unknown): PageZoomStore {
	const path = zoomPath();
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, typeof document === "string" ? document : JSON.stringify(document));
	return store(path);
}

test("a missing document reads as 100% and writes nothing", () => {
	const path = zoomPath();
	expect(store(path).read()).toBe(1);
	expect(existsSync(path)).toBe(false);
});

test("persists the zoom as a versioned document a later launch reads", () => {
	const path = zoomPath();
	const zoom = store(path);
	zoom.write(0.8);
	expect(zoom.read()).toBe(0.8);
	expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, zoom: 0.8 });
	expect(existsSync(`${path}.partial`)).toBe(false);
	expect(store(path).read()).toBe(0.8);
});

test("clamps written zoom to 50–200% and ignores a non-finite one", () => {
	const path = zoomPath();
	const zoom = store(path);
	zoom.write(3);
	expect(store(path).read()).toBe(2);
	zoom.write(0.1);
	expect(store(path).read()).toBe(0.5);
	for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		zoom.write(value);
	}
	expect(zoom.read()).toBe(0.5);
	expect(store(path).read()).toBe(0.5);
});

test("an unchanged zoom is not written again", () => {
	const path = zoomPath();
	const zoom = store(path);
	zoom.write(1);
	expect(existsSync(path)).toBe(false);
	zoom.write(1.25);
	rmSync(path);
	zoom.write(1.25);
	expect(existsSync(path)).toBe(false);
});

test("garbage, wrong versions and non-numeric values read as 100%", () => {
	for (const document of [
		"not-json",
		"null",
		"[0.8]",
		{ version: 2, zoom: 0.8 },
		{ zoom: 0.8 },
		{ version: 1 },
		{ version: 1, zoom: "0.8" },
		{ version: 1, zoom: null },
		`{"version":1,"zoom":1e999}`,
		{ version: 1, zoom: 0.8, padding: "x".repeat(2048) },
	]) {
		expect(seeded(document).read()).toBe(1);
	}
});

test("an out-of-range saved zoom is clamped on read", () => {
	expect(seeded({ version: 1, zoom: 5 }).read()).toBe(2);
	expect(seeded({ version: 1, zoom: 0.01 }).read()).toBe(0.5);
	expect(seeded({ version: 1, zoom: -1 }).read()).toBe(0.5);
});

test("a failed write is reported, keeps the new value in memory and leaves no partial file", () => {
	const path = zoomPath();
	mkdirSync(path, { recursive: true });
	const errors: unknown[] = [];
	const zoom = store(path, errors);
	zoom.write(1.5);
	expect(errors).toHaveLength(1);
	expect(zoom.read()).toBe(1.5);
	expect(existsSync(`${path}.partial`)).toBe(false);
});
