import { spawnSync } from "node:child_process";

/** macOS scans a newly written executable on its first run (100-800 ms), which a test's short deadline would charge to git. */
export function warmExecutable(path: string): void {
	spawnSync(path, ["--version"]);
}

export function initRepo(path: string): void {
	for (const args of [
		["init", "-b", "main"],
		["config", "user.email", "t@thinkrail.test"],
		["config", "user.name", "test"],
		["config", "commit.gpgsign", "false"],
	]) {
		const result = spawnSync("git", ["-C", path, ...args], { encoding: "utf8" });
		if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	}
}
