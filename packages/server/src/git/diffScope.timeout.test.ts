import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as subprocess from "../subprocess";
import { resolveDiffRange } from "./diffScope";
import { installFakeGit, realGit, restorePath } from "./gitFixtures";
import { warmExecutable } from "./testFixtures";

const posix = test.skipIf(process.platform === "win32");
const realRunBounded = subprocess.runBounded;
let asyncDeadlineMs: number | null = null;

mock.module("../subprocess", () => ({
	...subprocess,
	runBounded: (argv: string[], opts: subprocess.BoundedRunOptions) =>
		realRunBounded(argv, asyncDeadlineMs === null ? opts : { ...opts, timeoutMs: asyncDeadlineMs }),
}));

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "trpi-diffscope-timeout-"));
});

afterEach(() => {
	asyncDeadlineMs = null;
	restorePath();
	rmSync(dir, { recursive: true, force: true });
});

posix("the async HEAD probe throws GIT_TIMEOUT instead of reporting no commit", async () => {
	installFakeGit(join(dir, "bin"), "sleep 30");
	asyncDeadlineMs = 300;

	const ws = { baseBranch: "main", worktreePath: dir };
	await expect(resolveDiffRange(ws, { kind: "uncommitted" })).rejects.toMatchObject({
		code: "GIT_TIMEOUT",
	});
});

posix("a stalled HEAD probe is never read as an unborn HEAD", async () => {
	const executable = Bun.which("git");
	if (!executable) throw new Error("git not found");
	const repo = join(dir, "repo");
	mkdirSync(repo);
	const run = (...args: string[]) => Bun.spawnSync([executable, "-C", repo, ...args]).success;
	expect(run("init", "-b", "main")).toBe(true);
	expect(
		run(
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"--allow-empty",
			"-m",
			"init",
		),
	).toBe(true);
	warmExecutable(
		installFakeGit(
			join(dir, "bin"),
			`case " $* " in *" HEAD^{commit} "*) sleep 30;; esac\nexec ${realGit} "$@"`,
		),
	);
	asyncDeadlineMs = 300;

	const ws = { baseBranch: "main", diffBase: "missing", worktreePath: repo };
	for (const scope of [{ kind: "branch" }, { kind: "uncommitted" }] as const)
		await expect(resolveDiffRange(ws, scope)).rejects.toMatchObject({ code: "GIT_TIMEOUT" });
});

posix(
	"a stalled merge-base throws GIT_TIMEOUT, so the client can tell a slow disk from a bad range",
	async () => {
		warmExecutable(
			installFakeGit(join(dir, "bin"), 'case " $* " in *" merge-base "*) sleep 30;; esac\nexit 0'),
		);
		asyncDeadlineMs = 300;

		const ws = { baseBranch: "main", worktreePath: dir };
		await expect(resolveDiffRange(ws)).rejects.toMatchObject({
			code: "GIT_TIMEOUT",
			message: expect.stringContaining("Could not resolve the diff range"),
		});
	},
);
