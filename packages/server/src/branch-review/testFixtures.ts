import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPOSITORY_ENVIRONMENT_KEYS = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE",
	"GIT_CONFIG_NOSYSTEM",
	"GIT_CONFIG_GLOBAL",
	"GIT_CONFIG_COUNT",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG",
] as const;

export function runGit(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stderr: "pipe", env: process.env });
	if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
}

/** Registers hooks that isolate git from the host's config and remove each repo; returns the repo builder. */
export function isolatedRepos(
	forget: (dir: string) => void = () => {},
): (remotes: Record<string, string>) => string {
	const dirs: string[] = [];
	const saved = new Map<string, string | undefined>();
	for (const key of REPOSITORY_ENVIRONMENT_KEYS) saved.set(key, process.env[key]);

	beforeEach(() => {
		for (const key of REPOSITORY_ENVIRONMENT_KEYS) delete process.env[key];
		process.env.GIT_CONFIG_NOSYSTEM = "1";
		process.env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
		process.env.GIT_CONFIG_COUNT = "0";
	});

	afterEach(() => {
		for (const dir of dirs.splice(0)) {
			forget(dir);
			rmSync(dir, { recursive: true, force: true });
		}
		for (const key of REPOSITORY_ENVIRONMENT_KEYS) {
			const value = saved.get(key);
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	return (remotes) => {
		const dir = mkdtempSync(join(tmpdir(), "thinkrail-branch-review-"));
		dirs.push(dir);
		runGit(dir, "init", "-q", "-b", "feature");
		for (const [name, url] of Object.entries(remotes)) runGit(dir, "remote", "add", name, url);
		return dir;
	};
}
