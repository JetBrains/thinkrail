import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WORKSPACE_TODOS_DIR } from "@thinkrail/shared/paths";
import { readBaselines, writeBaselines } from "./baselines";
import {
	AUTO_CYCLES_TERMINAL,
	putReviewRecord,
	readAutoCycles,
	readReviewMeta,
	readReviewRecords,
} from "./reviews";

let root: string;
const SESSION = "sess-sidecar";

function sidecar(suffix: string): string {
	return join(root, WORKSPACE_TODOS_DIR, `${SESSION}${suffix}`);
}

function seed(suffix: string, content: unknown): void {
	const file = sidecar(suffix);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content), "utf8");
}

const record = { state: "reviewed" as const, reviewedShas: ["a"], at: "t" };

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "trpi-sidecar-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("baselines: an invalid entry is skipped whole, a valid one keeps unknown fields", () => {
	seed(".baselines.json", {
		items: {
			ok: { paths: ["a"], head: null, extra: 1 },
			shared: { paths: [], head: "h", shared: true },
			noHead: { paths: [] },
			badShared: { paths: [], head: "h", shared: null },
			badPath: { paths: ["a", 2], head: "h" },
			text: "x",
			nothing: null,
		},
	});
	expect<unknown>(readBaselines(root, SESSION)).toEqual({
		ok: { paths: ["a"], head: null, extra: 1 },
		shared: { paths: [], head: "h", shared: true },
	});
});

test("baselines: bad files read as empty", () => {
	for (const content of [
		"not json{",
		"null",
		"[]",
		'"x"',
		'{"items":3}',
		'{"items":[{"paths":[],"head":null}]}',
		'{"items":null}',
		"{}",
	]) {
		seed(".baselines.json", content);
		expect(readBaselines(root, SESSION)).toEqual({});
	}
	expect(readBaselines(root, "missing")).toEqual({});
});

test("baselines: unknown fields on the file are gone after a write, on an entry they stay", () => {
	seed(".baselines.json", {
		version: 1,
		extra: true,
		items: { a: { paths: [], head: "h", x: 1 } },
	});
	writeBaselines(root, SESSION, readBaselines(root, SESSION));
	expect(JSON.parse(readFileSync(sidecar(".baselines.json"), "utf8"))).toEqual({
		version: 1,
		items: { a: { paths: [], head: "h", x: 1 } },
	});
});

test("reviews: a record failing any field is skipped, a valid one keeps unknown fields", () => {
	seed(".reviews.json", {
		version: 2,
		items: {
			ok: { ...record, feedback: "f", reviewedBy: "agent", requestId: "r", extra: [1] },
			state: { ...record, state: "other" },
			shas: { ...record, reviewedShas: [1] },
			noAt: { state: "reviewed", reviewedShas: [] },
			feedbackNull: { ...record, feedback: null },
			by: { ...record, reviewedBy: "user" },
			request: { ...record, requestId: 4 },
			text: "x",
		},
	});
	expect<unknown>(readReviewRecords(root, SESSION)).toEqual({
		ok: { ...record, feedback: "f", reviewedBy: "agent", requestId: "r", extra: [1] },
	});
});

test("reviews: a pending entry keeps its time and drops a malformed shas list", () => {
	seed(".reviews.json", {
		version: 2,
		pending: {
			a: { at: "t1", shas: ["s"], extra: 1 },
			b: { at: "t2", shas: ["s", 3] },
			c: { at: "t3", shas: "s" },
			d: { at: "t4", shas: [] },
			noAt: { shas: ["s"] },
			badAt: { at: 5 },
			nothing: null,
			text: "x",
		},
	});
	expect(readReviewMeta(root, SESSION).pending).toEqual({
		a: { at: "t1", shas: ["s"] },
		b: { at: "t2" },
		c: { at: "t3" },
		d: { at: "t4", shas: [] },
	});
});

test("reviews: auto cycles keep numbers only, legacy files map 2 or more to terminal", () => {
	seed(".reviews.json", { version: 2, autoCycles: { a: 1, b: "2", c: null, d: 2 } });
	expect([readAutoCycles(root, SESSION, "a"), readAutoCycles(root, SESSION, "b")]).toEqual([
		1,
		undefined,
	]);
	expect(readAutoCycles(root, SESSION, "d")).toBe(2);
	seed(".reviews.json", { autoCycles: { a: 1, d: 2 } });
	expect(readAutoCycles(root, SESSION, "d")).toBe(AUTO_CYCLES_TERMINAL);
	seed(".reviews.json", { version: 1, autoCycles: { b: "x" } });
	expect(readAutoCycles(root, SESSION, "b")).toBeUndefined();
});

test("reviews: a field of the wrong type is ignored without losing the others", () => {
	seed(".reviews.json", {
		version: 2,
		items: "no",
		pending: null,
		autoCycles: { a: 1 },
		autoCycleRequests: { a: "req", b: 3 },
	});
	expect(readReviewRecords(root, SESSION)).toEqual({});
	expect(readReviewMeta(root, SESSION).pending).toEqual({});
	expect(readAutoCycles(root, SESSION, "a")).toBe(1);
	putReviewRecord(root, SESSION, "x", record);
	expect(JSON.parse(readFileSync(sidecar(".reviews.json"), "utf8"))).toMatchObject({
		autoCycles: { a: 1 },
		autoCycleRequests: { a: "req" },
	});
});

test("reviews: a list where a map belongs reads as absent", () => {
	seed(".reviews.json", { version: 2, items: [record], pending: [{ at: "t" }], autoCycles: [1] });
	expect(readReviewRecords(root, SESSION)).toEqual({});
	expect(readReviewMeta(root, SESSION).pending).toEqual({});
	expect(readAutoCycles(root, SESSION, "0")).toBeUndefined();
});

test("reviews: bad files read as empty and unknown file fields are gone after a write", () => {
	for (const content of ["not json{", "null", "[]", "5"]) {
		seed(".reviews.json", content);
		expect(readReviewRecords(root, SESSION)).toEqual({});
	}
	seed(".reviews.json", { version: 2, extra: true, items: { a: { ...record, x: 1 } } });
	putReviewRecord(root, SESSION, "b", record);
	const written = JSON.parse(readFileSync(sidecar(".reviews.json"), "utf8"));
	expect(Object.keys(written).sort()).toEqual(["items", "version"]);
	expect(written.items.a.x).toBe(1);
});
