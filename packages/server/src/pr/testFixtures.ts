import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { saveProjects } from "../persistence";

const ISOLATED_GIT_ENV = {
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "commit.gpgSign",
	GIT_CONFIG_VALUE_0: "false",
	GIT_ALLOW_PROTOCOL: "file",
} as const;

const saved = new Map<string, string | undefined>();

/** Sets the isolated git config and `extra`; `restoreEnv()` puts every touched variable back. */
export function isolateGitEnv(extra: Record<string, string> = {}): void {
	const next = { ...ISOLATED_GIT_ENV, ...extra };
	for (const key of Object.keys(next)) saved.set(key, process.env[key]);
	Object.assign(process.env, next);
}

export function restoreEnv(): void {
	for (const [key, value] of saved) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	saved.clear();
}

export function sh(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { env: process.env });
	if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

export function commit(repo: string, file: string, message: string): void {
	writeFileSync(join(repo, file), `${message}\n`);
	sh(repo, "add", "-A");
	sh(repo, "commit", "-q", "-m", message);
}

export function seedWorkspaces(
	dataDir: string,
	repo: string,
	rows: Record<string, unknown>[],
): void {
	saveProjects([{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 }]);
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify(
			rows.map((row) => ({ projectId: "p1", worktreePath: repo, createdAt: 1, ...row })),
		),
	);
}
