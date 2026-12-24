import { afterAll, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecretFile, readSecretFile, writeSecretFile } from "./secretFile";

const root = mkdtempSync(join(tmpdir(), "thinkrail-secret-file-"));
let dir: string;
let count = 0;
beforeEach(() => {
	count += 1;
	dir = join(root, String(count));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const modeOf = (path: string): number => statSync(path).mode & 0o777;

test("a secret is replaced whole, readable by its owner only", () => {
	const path = join(dir, "deep", "key.json");
	expect(readSecretFile(path)).toBeNull();
	writeSecretFile(path, "first");
	if (process.platform !== "win32") {
		expect(modeOf(join(dir, "deep"))).toBe(0o700);
		chmodSync(path, 0o644);
	}
	writeSecretFile(path, "second");
	expect(readSecretFile(path)).toBe("second");
	expect(readdirSync(join(dir, "deep"))).toEqual(["key.json"]);
	if (process.platform !== "win32") expect(modeOf(path)).toBe(0o600);
});

test("a write that fails leaves nothing behind", () => {
	mkdirSync(join(dir, "taken"), { recursive: true });
	expect(() => writeSecretFile(join(dir, "taken"), "text")).toThrow();
	expect(readdirSync(dir)).toEqual(["taken"]);
});

test("creating a secret never replaces one", () => {
	const path = join(dir, "key.json");
	expect(createSecretFile(path, "first")).toBe(true);
	expect(createSecretFile(path, "second")).toBe(false);
	expect(readFileSync(path, "utf8")).toBe("first");
	expect(readdirSync(dir)).toEqual(["key.json"]);
});
