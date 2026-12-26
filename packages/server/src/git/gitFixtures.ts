import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { initRepo } from "./testFixtures";

const realGitPath = Bun.which("git");
if (!realGitPath) throw new Error("git not found");

/** The real git, quoted for a sh script. */
export const realGit = JSON.stringify(realGitPath);

const pathAtLoad = process.env.PATH;

/** Runs git in `cwd`, throws with git's stderr on failure and returns trimmed stdout. */
export function runGit(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	return result.stdout.toString().trim();
}

/** Writes `bin/git` as a sh script and puts `bin` first on PATH until `restorePath()`. */
export function installFakeGit(bin: string, script: string): string {
	mkdirSync(bin, { recursive: true });
	const path = join(bin, "git");
	writeFileSync(path, `#!/bin/sh\n${script}\n`);
	chmodSync(path, 0o755);
	process.env.PATH = `${bin}${delimiter}${pathAtLoad ?? ""}`;
	return path;
}

export function restorePath(): void {
	if (pathAtLoad === undefined) delete process.env.PATH;
	else process.env.PATH = pathAtLoad;
}

export function initCommittedRepo(path: string): void {
	mkdirSync(path, { recursive: true });
	initRepo(path);
	writeFileSync(join(path, "README.md"), "# repo\n");
	runGit(path, "add", "-A");
	runGit(path, "commit", "-m", "init");
}
