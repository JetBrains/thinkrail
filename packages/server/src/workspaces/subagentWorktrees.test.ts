import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { loadProjects, loadSubagentWorktrees, saveSubagentWorktrees } from "../persistence";
import {
	applySubagentWorktree,
	bindSubagentWorktree,
	discardSubagentWorktree,
	isolatedRoot,
	type PrepareSubagentWorktree,
	prepareSubagentWorktree,
	settleSubagentWorktree,
	subagentWorktreeNote,
	sweepSubagentWorktrees,
} from "./subagentWorktrees";
import { listExistingWorktrees } from "./workspaces";

const posix = test.skipIf(process.platform === "win32");
const copyOnWrite = test.skipIf(process.platform !== "darwin" && process.platform !== "linux");

let dataDir: string;
let repo: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;

function run(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
	if (!result.success)
		throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout).trim();
}

function write(path: string, text: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

function copyOnWriteIn(dir: string): boolean {
	const flags =
		process.platform === "darwin"
			? ["-c"]
			: process.platform === "linux"
				? ["--reflink=always"]
				: null;
	if (!flags) return false;
	const probe = join(dir, "cow-probe");
	writeFileSync(probe, "x");
	const copied = Bun.spawnSync(["cp", ...flags, probe, `${probe}-copy`]).success;
	rmSync(probe, { force: true });
	rmSync(`${probe}-copy`, { force: true });
	return copied;
}

beforeEach(() => {
	dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-isolated-")));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	repo = join(dataDir, "repo");
	mkdirSync(repo);
	run(repo, "init", "-b", "main");
	run(repo, "config", "user.email", "t@thinkrail.test");
	run(repo, "config", "user.name", "test");
	run(repo, "config", "commit.gpgsign", "false");
	write(join(repo, ".gitignore"), "node_modules/\n.env\n");
	write(join(repo, "a.txt"), "one\ntwo\nthree\n");
	write(join(repo, "README.md"), "# repo\n");
	run(repo, "add", "-A");
	run(repo, "commit", "-m", "init");
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 }]),
	);
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{
				id: "ws1",
				projectId: "p1",
				kind: "default",
				name: "Default",
				branch: "main",
				baseBranch: "main",
				worktreePath: repo,
			},
		]),
	);
});

afterEach(() => {
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
});

function request(overrides: Partial<PrepareSubagentWorktree> = {}): PrepareSubagentWorktree {
	return {
		workspaceId: "ws1",
		targetPath: repo,
		rootSessionId: "chat-1",
		spawnerSessionId: "chat-1",
		roleName: "worker",
		limit: 6,
		setupCommand: "",
		...overrides,
	};
}

async function readyWith(edit: (worktree: string) => void, overrides = {}) {
	const prepared = await prepareSubagentWorktree(request(overrides));
	bindSubagentWorktree(prepared.id, `child-${prepared.id}`);
	edit(prepared.worktreePath);
	const settled = await settleSubagentWorktree(prepared.id);
	if (!settled) throw new Error("settle lost the record");
	return settled;
}

test("a dirty parent's worktree is the base, its index untouched; the worktree is hidden and dependencies copied", async () => {
	write(join(repo, "README.md"), "# repo, edited\n");
	write(join(repo, "notes.txt"), "untracked\n");
	write(join(repo, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
	write(join(repo, ".env"), "SECRET=1\n");
	run(repo, "add", "README.md");
	const status = run(repo, "status", "--porcelain");
	const prepared = await prepareSubagentWorktree(request());
	expect(prepared.state).toBe("working");
	expect(prepared.worktreePath).toBe(join(isolatedRoot(), "ws1", prepared.id));
	expect(readFileSync(join(prepared.worktreePath, "README.md"), "utf8")).toBe("# repo, edited\n");
	expect(readFileSync(join(prepared.worktreePath, "notes.txt"), "utf8")).toBe("untracked\n");
	expect(run(repo, "status", "--porcelain")).toBe(status);
	expect(run(repo, "rev-parse", `refs/thinkrail/isolated/${prepared.id}`)).toBe(
		prepared.baseCommit,
	);
	expect(run(repo, "rev-parse", `${prepared.baseCommit}^`)).toBe(run(repo, "rev-parse", "HEAD"));
	expect(existsSync(join(prepared.worktreePath, ".thinkrail", "context", ".gitignore"))).toBe(true);
	if (copyOnWriteIn(dataDir)) {
		expect(readFileSync(join(prepared.worktreePath, ".env"), "utf8")).toBe("SECRET=1\n");
		expect(existsSync(join(prepared.worktreePath, "node_modules", "pkg", "index.js"))).toBe(true);
		expect(prepared.dependencies).toBeUndefined();
	} else {
		expect(existsSync(join(prepared.worktreePath, ".env"))).toBe(false);
		expect(prepared.dependencies).toBe("missing");
	}
	expect(loadProjects()[0]?.isolatedCopyPaths?.sort()).toEqual([".env", "node_modules"]);
	expect(await listExistingWorktrees("p1")).toEqual([]);
	const shared = await Promise.all([
		prepareSubagentWorktree(request({ baseKey: "turn-1" })),
		prepareSubagentWorktree(request({ baseKey: "turn-1" })),
	]);
	expect(shared[0].baseCommit).toBe(shared[1].baseCommit);
});

test("settle records the head and stats; a clean apply writes the working tree only, Undo reverses it", async () => {
	const settled = await readyWith((worktree) => {
		write(join(worktree, "a.txt"), "one\nTWO\nthree\nfour\n");
		write(join(worktree, "new.txt"), "new\n");
	});
	expect(settled).toMatchObject({ state: "ready", files: 2, added: 3, removed: 1 });
	expect(subagentWorktreeNote(settled)).toBe(
		"Changes are in its own worktree (2 files, +3 −1), not in your workspace yet.",
	);
	write(join(repo, "README.md"), "# repo, meanwhile\n");
	const applied = await applySubagentWorktree(settled.id, "apply", "user");
	expect(applied).toMatchObject({ state: "applied", appliedBy: "user", worktreeRemoved: true });
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\nTWO\nthree\nfour\n");
	expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("new\n");
	expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("# repo, meanwhile\n");
	expect(run(repo, "diff", "--cached", "--name-only")).toBe("");
	expect(existsSync(settled.worktreePath)).toBe(false);
	expect(run(repo, "rev-parse", `refs/thinkrail/isolated/${settled.id}`)).toBe(
		settled.headCommit ?? "",
	);
	const undone = await applySubagentWorktree(settled.id, "undo", "user");
	expect(undone.state).toBe("ready");
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");
	expect(existsSync(join(repo, "new.txt"))).toBe(false);
	expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("# repo, meanwhile\n");
});

test("a conflict writes nothing and lists the files; markers write the merge; discard removes it all", async () => {
	const settled = await readyWith((worktree) =>
		write(join(worktree, "a.txt"), "one\nCHILD\nthree\n"),
	);
	write(join(repo, "a.txt"), "one\nPARENT\nthree\n");
	const conflicted = await applySubagentWorktree(settled.id, "apply", "user");
	expect(conflicted).toMatchObject({ state: "conflict", conflicts: ["a.txt"] });
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\nPARENT\nthree\n");
	const marked = await applySubagentWorktree(settled.id, "markers", "user");
	expect(marked.state).toBe("applied");
	const merged = readFileSync(join(repo, "a.txt"), "utf8");
	expect(merged).toContain("<<<<<<<");
	expect(merged).toContain("PARENT");
	expect(merged).toContain("CHILD");

	const other = await readyWith((worktree) => write(join(worktree, "README.md"), "# child\n"));
	const refused = await applySubagentWorktree(other.id, "undo", "user").catch((error) => error);
	expect(errorCodeOf(refused)).toBe("ISOLATED_UNAVAILABLE");
	await discardSubagentWorktree(other.id);
	expect(existsSync(other.worktreePath)).toBe(false);
	expect(() => run(repo, "rev-parse", "--verify", `refs/thinkrail/isolated/${other.id}`)).toThrow();
	expect(loadSubagentWorktrees().map((record) => record.id)).toEqual([settled.id]);
});

posix(
	"a workspace that keeps changing while the merge is written fails with ISOLATED_TARGET_CHANGED",
	async () => {
		const settled = await readyWith((worktree) =>
			write(join(worktree, "a.txt"), "one\nCHILD\nthree\n"),
		);
		const churn = Bun.spawn(
			["sh", "-c", "i=0; while true; do i=$((i+1)); echo $i >> churn.txt; done"],
			{
				cwd: repo,
			},
		);
		try {
			await Bun.sleep(50);
			const error = await applySubagentWorktree(settled.id, "apply", "user").catch((e) => e);
			expect(errorCodeOf(error)).toBe("ISOLATED_TARGET_CHANGED");
		} finally {
			churn.kill();
			await churn.exited;
		}
		expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");
	},
);

test("the limit refuses a spawn beyond the unapplied worktrees a workspace keeps", async () => {
	await prepareSubagentWorktree(request({ limit: 1 }));
	await expect(prepareSubagentWorktree(request({ limit: 1 }))).rejects.toThrow(
		"Ask the user to apply or discard them; do not retry.",
	);
});

test("after a restart a working run gets a head and stays applicable; vanished and orphaned ones are cleaned", async () => {
	const working = await prepareSubagentWorktree(request());
	write(join(working.worktreePath, "a.txt"), "one\nINTERRUPTED\nthree\n");
	const vanished = await prepareSubagentWorktree(request());
	rmSync(vanished.worktreePath, { recursive: true, force: true });
	const orphan = join(isolatedRoot(), "ws1", "orphan");
	mkdirSync(orphan, { recursive: true });
	saveSubagentWorktrees([
		...loadSubagentWorktrees(),
		{ ...working, id: "gone", workspaceId: "ws-gone", worktreePath: join(dataDir, "nowhere") },
	]);
	await sweepSubagentWorktrees();
	const records = new Map(loadSubagentWorktrees().map((record) => [record.id, record]));
	expect(records.get(working.id)).toMatchObject({ state: "interrupted", files: 1 });
	expect(records.get(vanished.id)?.state).toBe("lost");
	expect(records.has("gone")).toBe(false);
	expect(existsSync(orphan)).toBe(false);
	await applySubagentWorktree(working.id, "apply", "user");
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\nINTERRUPTED\nthree\n");
});

copyOnWrite(
	"without a copy the setup command installs the dependencies, else they are missing",
	async () => {
		if (process.getuid?.() === 0) return;
		write(join(repo, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
		write(join(repo, "node_modules", "locked.bin"), "x");
		chmodSync(join(repo, "node_modules", "locked.bin"), 0o000);
		try {
			const installed = await prepareSubagentWorktree(
				request({ setupCommand: "mkdir -p node_modules && echo ok > node_modules/.installed" }),
			);
			expect(installed.dependencies).toBeUndefined();
			expect(readFileSync(join(installed.worktreePath, "node_modules", ".installed"), "utf8")).toBe(
				"ok\n",
			);
			const missing = await prepareSubagentWorktree(request());
			expect(missing.dependencies).toBe("missing");
			expect(existsSync(join(missing.worktreePath, "node_modules"))).toBe(false);
		} finally {
			chmodSync(join(repo, "node_modules", "locked.bin"), 0o644);
		}
	},
);
