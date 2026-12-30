import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createEditTool } from "@earendil-works/pi-coding-agent";
import { confirmedEditPath } from "@thinkrail/contracts";
import { resolvePiPath, resolvePiReadPath } from "../piPaths";
import { piDeclarationIdentity } from "./packages";

const piDist = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
const tools = (await import(join(piDist, "core", "tools", "path-utils.js"))) as {
	resolveToCwd(input: string, cwd: string): string;
	resolveReadPath(input: string, cwd: string): string;
};

const paths = (await import(join(piDist, "utils", "paths.js"))) as {
	resolvePath(input: string, cwd: string, options: { trim: boolean; homeDir: string }): string;
};

test("writes and trimmed local declarations preserve pi's literal path spellings", () => {
	const cwd = join(tmpdir(), "my\u00a0base");
	for (const path of [
		"@/tmp/file",
		"@my\u3000file",
		"\u2009file\u205f",
		"~/notes",
		"/mnt/c/tools",
		pathToFileURL(join(cwd, "#file")).href,
	]) {
		expect(resolvePiPath(path, cwd)).toBe(tools.resolveToCwd(path, cwd));
		const source = ` ${path} `;
		const local = paths.resolvePath(source, cwd, {
			trim: true,
			homeDir: process.env.HOME || homedir(),
		});
		expect(piDeclarationIdentity(source, "user", undefined, cwd)).toBe(`local:${local}`);
	}
});

test("pi's completed edit identifies the spelling it actually changed", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "pi-edit-"));
	try {
		writeFileSync(join(cwd, "don’t.md"), "before");
		const result = await createEditTool(cwd).execute("edit", {
			path: "don't.md",
			edits: [{ oldText: "before", newText: "after" }],
		});
		expect(confirmedEditPath(result.details)).toBe("don’t.md");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("read/edit choose pi's first entry, not an accessible or plain-space substitute", () => {
	const cwd = mkdtempSync(join(tmpdir(), "pi\u3000paths-"));
	try {
		for (const name of [
			"@shot\u202fPM.png",
			"d’écran\u00a01",
			"d'e\u0301cran 1",
			"#%20 file",
			"a\u3000b",
			"a b",
			"link 1",
		]) {
			writeFileSync(join(cwd, name), "body");
		}
		symlinkSync("missing", join(cwd, "link\u00a01"));
		for (const path of [
			"@shot PM.png",
			"d'écran\u00a01",
			pathToFileURL(join(cwd, "#%20\u3000file")).href,
			"a\u3000b",
			"link\u00a01",
			"absent\u2009file",
		]) {
			expect(resolvePiReadPath(path, cwd)).toBe(tools.resolveReadPath(path, cwd));
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
