import { spawnSync } from "node:child_process";

/** macOS scans a newly written executable on its first run (100-800 ms), which a test's short deadline would charge to git. */
export function warmExecutable(path: string): void {
	spawnSync(path, ["--version"]);
}
