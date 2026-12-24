import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrivateJson, replacePrivateJson } from "./files";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "thinkrail-push-files-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

test("a created file is never overwritten and leaves no temporary behind", () => {
	const file = join(root, "push", "vapid.json");

	expect(createPrivateJson(file, { first: true })).toBe(true);
	expect(createPrivateJson(file, { second: true })).toBe(false);

	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ first: true });
	expect(readdirSync(join(root, "push"))).toEqual(["vapid.json"]);
	expect(statSync(file).mode & 0o777).toBe(0o600);
});

test("a replacement is owner-only even over a looser file", () => {
	const file = join(root, "subscriptions.json");
	replacePrivateJson(file, { version: 1 });
	chmodSync(file, 0o644);

	replacePrivateJson(file, { version: 2 });

	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version: 2 });
	expect(statSync(file).mode & 0o777).toBe(0o600);
	expect(readdirSync(root)).toEqual(["subscriptions.json"]);
});
