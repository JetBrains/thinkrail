import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function git(cwd: string, ...args: string[]): void {
	execFileSync("git", ["-C", cwd, ...args]);
}

export function gitQuiet(cwd: string, ...args: string[]): void {
	execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

export function gitText(cwd: string, ...args: string[]): string {
	return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

export function gitAs(cwd: string, ...args: string[]): string {
	return execFileSync(
		"git",
		["-C", cwd, "-c", "user.email=e2e@thinkrail.test", "-c", "user.name=e2e", ...args],
		{ encoding: "utf8" },
	).trim();
}

/** A repository on `main` with its own identity and one commit that holds README.md. */
export function initRepo(dir: string, readme: string): void {
	mkdirSync(dir, { recursive: true });
	git(dir, "init", "-b", "main");
	git(dir, "config", "user.email", "e2e@thinkrail.test");
	git(dir, "config", "user.name", "ThinkRail E2E");
	git(dir, "config", "commit.gpgsign", "false");
	writeFileSync(join(dir, "README.md"), readme);
	git(dir, "add", "-A");
	git(dir, "commit", "-m", "seed");
}

export function commitFile(
	worktree: string,
	path: string,
	content: string,
	subject: string,
): string {
	writeFileSync(join(worktree, path), content);
	gitAs(worktree, "add", "--", path);
	gitAs(worktree, "commit", "--no-verify", "-m", subject);
	return gitAs(worktree, "rev-parse", "HEAD");
}
