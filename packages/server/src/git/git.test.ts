import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmdirSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { GitFileChange, Workspace } from "@thinkrail/contracts";
import { changedFileArgs, diffBaseRef, resolveDiffRange } from "./diffScope";
import {
	countPushDivergence,
	gitCommitPaths,
	gitDiffFile,
	gitHeadSha,
	gitStatus,
	gitUncommittedPaths,
	listBranches,
	listCommits,
	listCommitsSince,
	prefetchBranch,
	readBlobBytesAtAsync,
	readBlobStreamAtAsync,
	tryCurrentBranch,
} from "./git";
import { setSyncGitTimeoutForTests } from "./gitExec";
import { isSafeRef } from "./refs";
import { warmExecutable } from "./testFixtures";

const posix = test.skipIf(process.platform === "win32");

let dataDir: string;
let repo: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;
const savedPath = process.env.PATH;

function git(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
}

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-git-test-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	repo = join(dataDir, "repo");
	mkdirSync(repo);
	git(repo, "init", "-b", "main");
	git(repo, "config", "user.email", "t@thinkrail.test");
	git(repo, "config", "user.name", "test");
	git(repo, "config", "commit.gpgsign", "false");
	writeFileSync(join(repo, "README.md"), "# repo\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "init");
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 }]),
	);
});

afterEach(() => {
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
	if (savedPath === undefined) delete process.env.PATH;
	else process.env.PATH = savedPath;
});

function installGitWrapper(subcommand: string, runBeforeFailure = false): void {
	const executable = Bun.which("git");
	if (!executable) throw new Error("git not found");
	const bin = join(dataDir, "bin");
	mkdirSync(bin);
	const failure = runBeforeFailure
		? `${JSON.stringify(executable)} "$@" || exit $?\necho "forced ${subcommand} failure" >&2\nexit 70`
		: `echo "forced ${subcommand} failure" >&2\nexit 70`;
	writeFileSync(
		join(bin, "git"),
		`#!/bin/sh\ncase " $* " in *" ${subcommand} "*) ${failure};; esac\nexec ${JSON.stringify(executable)} "$@"\n`,
	);
	chmodSync(join(bin, "git"), 0o755);
	process.env.PATH = bin;
}

function failGitSubcommand(subcommand: string): void {
	installGitWrapper(subcommand);
}

function stallGitSubcommand(subcommand: string): void {
	const executable = Bun.which("git");
	if (!executable) throw new Error("git not found");
	const bin = join(dataDir, "bin");
	mkdirSync(bin);
	const wrapper = join(bin, "git");
	writeFileSync(
		wrapper,
		`#!/bin/sh\ncase " $* " in *" ${subcommand} "*) sleep 30;; esac\nexec ${JSON.stringify(executable)} "$@"\n`,
	);
	chmodSync(wrapper, 0o755);
	process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
}

function seedWorkspace(extra: Partial<Workspace> = {}): void {
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{
				id: "w1",
				projectId: "p1",
				name: "w1",
				branch: "main",
				worktreePath: repo,
				baseBranch: "main",
				createdAt: 1,
				...extra,
			},
		]),
	);
}

function commitOnFeature(file: string, content: string, message: string): string {
	writeFileSync(join(repo, file), content);
	git(repo, "add", "-A");
	git(repo, "commit", "-m", message);
	return new TextDecoder()
		.decode(Bun.spawnSync(["git", "-C", repo, "rev-parse", "HEAD"], { stdout: "pipe" }).stdout)
		.trim();
}

test("gitDiffFile returns both sides: base content vs worktree content (trailing newline intact)", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "README.md"), "# repo\n\nedited\n");
	const { original, modified, originalOid } = await gitDiffFile("w1", "README.md");
	expect(original).toBe("# repo\n");
	expect(modified).toBe("# repo\n\nedited\n");
	expect(originalOid).toBe(gitHeadSha("w1"));
});

test("gitDiffFile: a file and a directory can replace one another", async () => {
	seedWorkspace();
	const scope = { kind: "uncommitted" } as const;
	const nested = join(repo, "README.md", "note.txt");
	rmSync(join(repo, "README.md"));
	mkdirSync(join(repo, "README.md"));
	writeFileSync(nested, "notes\n");
	expect(await gitDiffFile("w1", "README.md", scope)).toMatchObject({
		original: "# repo\n",
		modified: "",
	});
	const deletedAt = commitOnFeature(
		"README.md/note.txt",
		"notes\n",
		"move README into a directory",
	);
	expect(await gitDiffFile("w1", "README.md", { kind: "commit", sha: deletedAt })).toMatchObject({
		original: "# repo\n",
		modified: "",
	});
	rmSync(nested);
	rmdirSync(join(repo, "README.md"));
	const sha = commitOnFeature("README.md", "restored\n", "replace directory with a file");
	expect(await gitDiffFile("w1", "README.md", { kind: "commit", sha })).toMatchObject({
		original: "",
		modified: "restored\n",
	});
});

test("gitDiffFile: a submodule checkout in place of a file still fails rather than reading as absent", async () => {
	seedWorkspace();
	rmSync(join(repo, "README.md"));
	mkdirSync(join(repo, "README.md"));
	writeFileSync(join(repo, "README.md", ".git"), "gitdir: ../.git/modules/readme\n");
	await expect(gitDiffFile("w1", "README.md", { kind: "uncommitted" })).rejects.toThrow();
});

test("gitDiffFile: untracked → empty original; deleted → empty modified", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "new.txt"), "fresh\n");
	const added = await gitDiffFile("w1", "new.txt");
	expect(added.original).toBe("");
	expect(added.modified).toBe("fresh\n");

	rmSync(join(repo, "README.md"));
	const deleted = await gitDiffFile("w1", "README.md");
	expect(deleted.original).toBe("# repo\n");
	expect(deleted.modified).toBe("");
});

test("untracked .DS_Store files are excluded at every depth without hiding other dotfiles", async () => {
	seedWorkspace();
	git(repo, "config", "core.excludesFile", join(dataDir, "no-global-excludes"));
	mkdirSync(join(repo, "nested"));
	for (const path of [
		".DS_Store",
		"nested/.DS_Store",
		".env",
		".DS_Store.backup",
		"nested/file.txt",
	]) {
		writeFileSync(join(repo, path), "new\n");
	}
	const expected = [".DS_Store.backup", ".env", "nested/file.txt"];
	expect(gitUncommittedPaths("w1")).toEqual(expected);
	for (const scope of [{ kind: "branch" }, { kind: "uncommitted" }] as const) {
		expect((await gitStatus("w1", scope)).changes.map((change) => change.path)).toEqual(expected);
	}
});

test("tracked .DS_Store edits and staged additions remain visible", async () => {
	seedWorkspace();
	writeFileSync(join(repo, ".DS_Store"), "before\n");
	git(repo, "add", "-f", ".DS_Store");
	git(repo, "commit", "-m", "track metadata");
	writeFileSync(join(repo, ".DS_Store"), "after\n");
	mkdirSync(join(repo, "nested"));
	writeFileSync(join(repo, "nested/.DS_Store"), "staged\n");
	git(repo, "add", "-f", "nested/.DS_Store");
	expect(gitUncommittedPaths("w1")).toEqual([".DS_Store", "nested/.DS_Store"]);
	const { changes } = await gitStatus("w1", { kind: "uncommitted" });
	expect(changes).toEqual([
		{ path: ".DS_Store", status: "modified", added: 1, removed: 1 },
		{ path: "nested/.DS_Store", status: "added", added: 1, removed: 0 },
	]);
});

test("git paths preserve legal leading and trailing filename whitespace", async () => {
	seedWorkspace();
	writeFileSync(join(repo, " tracked "), "before\n");
	git(repo, "add", " tracked ");
	git(repo, "commit", "-m", "spaced path");
	writeFileSync(join(repo, " tracked "), "after\n");
	writeFileSync(join(repo, " untracked "), "new\n");

	expect(gitUncommittedPaths("w1")).toEqual([" tracked ", " untracked "]);
	const changes = (await gitStatus("w1", { kind: "uncommitted" })).changes;
	expect(changes.map((row) => row.path)).toEqual([" tracked ", " untracked "]);
	expect(changes.find((row) => row.path === " tracked ")).toMatchObject({ added: 1, removed: 1 });
});

posix("gitUncommittedPaths gives its whole-tree reads the slow budget, not the 10s default", () => {
	seedWorkspace();
	writeFileSync(join(repo, "README.md"), "changed\n");
	writeFileSync(join(repo, "new.txt"), "new\n");
	const executable = JSON.stringify(Bun.which("git"));
	const bin = join(dataDir, "bin");
	mkdirSync(bin);
	writeFileSync(
		join(bin, "git"),
		`#!/bin/sh\ncase " $* " in *" ls-files "*|*" diff "*) sleep 1;; esac\nexec ${executable} "$@"\n`,
	);
	chmodSync(join(bin, "git"), 0o755);
	process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
	warmExecutable(join(bin, "git"));
	setSyncGitTimeoutForTests(300);
	try {
		expect(gitUncommittedPaths("w1")).toEqual(["README.md", "new.txt"]);
	} finally {
		setSyncGitTimeoutForTests(undefined);
	}
});

test("git numstat preserves tabs and newlines in a literal path", async () => {
	seedWorkspace();
	const path = "line\n\tname";
	writeFileSync(join(repo, path), "before\n");
	git(repo, "add", path);
	git(repo, "commit", "-m", "unusual path");
	writeFileSync(join(repo, path), "before\nafter\n");

	expect(gitUncommittedPaths("w1")).toEqual([path]);
	expect((await gitStatus("w1", { kind: "uncommitted" })).changes).toEqual([
		{ path, status: "modified", added: 1, removed: 0 },
	]);
});

test("a staged deletion with a replacement shows only the net worktree change", async () => {
	seedWorkspace();
	const file = join(repo, "README.md");
	git(repo, "rm", "--cached", "README.md");
	const index = readFileSync(join(repo, ".git/index"));
	for (const kind of ["uncommitted", "branch"] as const) {
		const changes = async () => (await gitStatus("w1", { kind })).changes;
		writeFileSync(file, "# repo\n");
		expect(await changes()).toEqual([]);
		writeFileSync(file, "# repo\nnew\n");
		expect(await changes()).toEqual([
			{ path: "README.md", status: "modified", added: 1, removed: 0 },
		]);
		writeFileSync(file, "");
		expect(await changes()).toEqual([
			{ path: "README.md", status: "modified", added: 0, removed: 1 },
		]);
		writeFileSync(file, "\0binary");
		expect(await changes()).toEqual([{ path: "README.md", status: "modified" }]);
	}
	expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
});

test("replacement diffs preserve the real split index and unrelated staging", async () => {
	seedWorkspace();
	git(repo, "config", "core.splitIndex", "true");
	git(repo, "config", "splitIndex.sharedIndexExpire", "now");
	writeFileSync(join(repo, "other.txt"), "staged\n");
	git(repo, "add", "other.txt");
	git(repo, "rm", "--cached", "README.md");
	const staged = () => {
		const result = Bun.spawnSync(["git", "diff", "--cached", "--name-status"], { cwd: repo });
		expect(result.success).toBe(true);
		return result.stdout.toString();
	};
	const before = staged();
	expect(before).toContain("D\tREADME.md");
	expect(before).toContain("A\tother.txt");
	await gitStatus("w1");
	expect(staged()).toBe(before);
});

test("identical replacements stay clean when normal diffs disable index refresh", async () => {
	seedWorkspace();
	git(repo, "config", "diff.autoRefreshIndex", "false");
	git(repo, "rm", "--cached", "README.md");
	expect((await gitStatus("w1")).changes).toEqual([]);
});

posix.each(["diff", "read-tree"])("replacement diffs pin HEAD before %s", async (command) => {
	seedWorkspace();
	git(repo, "branch", "earlier");
	commitOnFeature("README.md", "changed\n", "new base");
	git(repo, "rm", "--cached", "README.md");
	writeFileSync(join(repo, "README.md"), "# repo\n");
	const executable = JSON.stringify(Bun.which("git"));
	const bin = join(dataDir, "bin");
	mkdirSync(bin);
	const wrapper = join(bin, "git");
	writeFileSync(
		wrapper,
		`#!/bin/sh
case " $* " in
  *" ${command} "*) ${executable} -C ${JSON.stringify(repo)} symbolic-ref HEAD refs/heads/earlier || exit 1;;
esac
exec ${executable} "$@"
`,
	);
	chmodSync(wrapper, 0o755);
	process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
	const { changes } = await gitStatus("w1", { kind: "uncommitted" });
	expect(tryCurrentBranch(repo)).toBe("earlier");
	expect(changes).toEqual([{ path: "README.md", status: "modified", added: 1, removed: 1 }]);
});

test.each([
	"GIT_LITERAL_PATHSPECS",
	"GIT_ICASE_PATHSPECS",
	"GIT_GLOB_PATHSPECS",
	"GIT_NOGLOB_PATHSPECS",
])("replacement diffs tolerate inherited %s", async (key) => {
	seedWorkspace();
	git(repo, "rm", "--cached", "README.md");
	writeFileSync(join(repo, "README.md"), "edited\n");
	const previous = process.env[key];
	try {
		process.env[key] = "1";
		expect((await gitStatus("w1")).changes).toEqual([
			{ path: "README.md", status: "modified", added: 1, removed: 1 },
		]);
	} finally {
		if (previous === undefined) delete process.env[key];
		else process.env[key] = previous;
	}
});

posix("replacement diffs batch long paths and keep counts from every batch", async () => {
	seedWorkspace();
	const paths = Array.from({ length: 150 }, (_, i) => `${"a".repeat(180)}-${i}`);
	for (const path of paths) writeFileSync(join(repo, path), "before\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "long paths");
	git(repo, "rm", "--cached", "--", ...paths);
	for (const path of paths) writeFileSync(join(repo, path), "after\nextra\n");
	const executable = Bun.which("git");
	const bin = join(dataDir, "bin");
	mkdirSync(bin);
	const wrapper = join(bin, "git");
	writeFileSync(
		wrapper,
		`#!/bin/sh\nargs="$*"\n[ "\${#args}" -lt 25000 ] || exit 1\nexec ${JSON.stringify(executable)} "$@"\n`,
	);
	chmodSync(wrapper, 0o755);
	process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
	const { changes } = await gitStatus("w1");
	expect(changes).toEqual(
		paths
			.sort((a, b) => a.localeCompare(b))
			.map((path) => ({
				path,
				status: "modified",
				added: 2,
				removed: 1,
			})),
	);
});

test("gitStatus attaches per-file +/- counts, incl. untracked line counts", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "README.md"), "# repo\nline two\nline three\n");
	writeFileSync(join(repo, "new.txt"), "a\nb\n");

	const { changes } = await gitStatus("w1");
	const readme = changes.find((c) => c.path === "README.md");
	expect(readme).toMatchObject({ status: "modified", added: 2, removed: 0 });
	const untracked = changes.find((c) => c.path === "new.txt");
	expect(untracked).toMatchObject({ status: "untracked", added: 2, removed: 0 });
});

posix("gitStatus reads tracked statuses and line counts with one diff process", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "README.md"), "# repo\nchanged\n");
	const executable = Bun.which("git");
	if (!executable) throw new Error("git not found");
	const bin = join(dataDir, "bin");
	const calls = join(dataDir, "diff-calls");
	const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	mkdirSync(bin);
	writeFileSync(
		join(bin, "git"),
		`#!/bin/sh\ncase " $* " in *" diff "*) printf 'diff\\n' >> ${quoted(calls)};; esac\nexec ${quoted(executable)} "$@"\n`,
	);
	chmodSync(join(bin, "git"), 0o755);
	process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;

	expect((await gitStatus("w1", { kind: "uncommitted" })).changes).toEqual([
		{ path: "README.md", status: "modified", added: 1, removed: 0 },
	]);
	expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
});

test.each(["rename", "copy"] as const)(
	"gitStatus preserves %s paths, binary changes and counts across diff scopes",
	async (operation) => {
		seedWorkspace();
		const oldPath = process.platform === "win32" ? "old name" : "old\tname\n";
		const newPath = process.platform === "win32" ? "new name" : ":new\tname\n";
		const original = Array.from({ length: 40 }, (_, i) => `source line ${i}\n`).join("");
		writeFileSync(join(repo, oldPath), original);
		writeFileSync(join(repo, "binary.dat"), Buffer.from([0, 1, 2]));
		writeFileSync(join(repo, "deleted.txt"), "gone\n");
		git(repo, "add", "-A");
		git(repo, "commit", "-m", "source files");
		const base = gitHeadSha("w1");
		if (!base) throw new Error("missing base commit");
		seedWorkspace({ baseBranch: base });
		if (operation === "rename") {
			git(repo, "mv", oldPath, newPath);
			writeFileSync(join(repo, newPath), `${original}extra\n`);
		} else {
			git(repo, "config", "diff.renames", "copies");
			writeFileSync(join(repo, newPath), original);
			writeFileSync(join(repo, oldPath), `${original}extra\n`);
		}
		writeFileSync(join(repo, "binary.dat"), Buffer.from([0, 3, 4]));
		rmSync(join(repo, "deleted.txt"));
		writeFileSync(join(repo, "added.txt"), "new\n");
		git(repo, "add", "-A");
		const expected: GitFileChange[] = [
			{
				path: newPath,
				status: operation === "rename" ? "renamed" : "added",
				added: operation === "rename" ? 1 : 0,
				removed: 0,
			},
			{ path: "added.txt", status: "added", added: 1, removed: 0 },
			{ path: "binary.dat", status: "modified" },
			{ path: "deleted.txt", status: "deleted", added: 0, removed: 1 },
		];
		if (operation === "copy")
			expected.push({ path: oldPath, status: "modified", added: 1, removed: 0 });
		expected.sort((a, b) => a.path.localeCompare(b.path));
		for (const scope of [
			{ kind: "branch" },
			{ kind: "uncommitted" },
			{ kind: "pinned", baseRef: base },
		] as const) {
			expect((await gitStatus("w1", scope)).changes).toEqual(expected);
		}
		git(repo, "commit", "-m", "changed files");
		const head = gitHeadSha("w1");
		if (!head) throw new Error("missing head commit");
		for (const scope of [
			{ kind: "commit", sha: head },
			{ kind: "turn", id: "test-turn", baseTree: base, headTree: head, startedAt: 1 },
		] as const) {
			expect((await gitStatus("w1", scope)).changes).toEqual(expected);
		}
	},
);

test("gitStatus stops counting untracked lines once the read budget is spent", async () => {
	seedWorkspace();
	const maxFileBytes = 2 * 1024 * 1024;
	writeFileSync(join(repo, "a.txt"), "a\nb\n");
	for (let i = 0; i < 15; i += 1) {
		const sparse = join(repo, `m${String(i).padStart(2, "0")}.bin`);
		writeFileSync(sparse, "");
		truncateSync(sparse, maxFileBytes);
	}
	writeFileSync(join(repo, "z.txt"), `${"x".repeat(1_023)}\n`.repeat(maxFileBytes / 1_024));

	const { changes } = await gitStatus("w1");
	expect(changes.find((c) => c.path === "a.txt")?.added).toBe(2);
	const last = changes.find((c) => c.path === "z.txt");
	expect(last).toMatchObject({ status: "untracked" });
	expect(last?.added).toBeUndefined();
});

test("gitStatus omits an untracked file that grows past its read cap", async () => {
	seedWorkspace();
	const growing = join(repo, "a.txt");
	writeFileSync(growing, "a");
	writeFileSync(join(repo, "b.txt"), "one\ntwo\n");
	const originalLstat = fsPromises.lstat;
	const probe = spyOn(fsPromises, "lstat").mockImplementationOnce(
		new Proxy(originalLstat, {
			async apply(target, receiver, args) {
				const info = await Reflect.apply(target, receiver, args);
				writeFileSync(growing, "x".repeat(2 * 1024 * 1024 + 1));
				return info;
			},
		}),
	);
	try {
		const { changes } = await gitStatus("w1");
		expect(changes.find((row) => row.path === "a.txt")?.added).toBeUndefined();
		expect(changes.find((row) => row.path === "b.txt")).toMatchObject({ added: 2 });
	} finally {
		probe.mockRestore();
	}
});

test("gitStatus charges grown files by the bytes actually read", async () => {
	seedWorkspace();
	const growing = join(repo, "a.txt");
	const maxFileBytes = 2 * 1024 * 1024;
	writeFileSync(growing, "a");
	for (let index = 0; index < 15; index++) {
		const name = join(repo, `m${String(index).padStart(2, "0")}.bin`);
		writeFileSync(name, "");
		truncateSync(name, maxFileBytes);
	}
	writeFileSync(join(repo, "z.txt"), "tail\n");
	const originalLstat = fsPromises.lstat;
	const probe = spyOn(fsPromises, "lstat").mockImplementationOnce(
		new Proxy(originalLstat, {
			async apply(target, receiver, args) {
				const info = await Reflect.apply(target, receiver, args);
				writeFileSync(growing, "x".repeat(maxFileBytes));
				return info;
			},
		}),
	);
	try {
		const { changes } = await gitStatus("w1");
		expect(changes.find((row) => row.path === "a.txt")?.added).toBe(1);
		expect(changes.find((row) => row.path === "z.txt")?.added).toBeUndefined();
	} finally {
		probe.mockRestore();
	}
});

test("gitStatus uses ResourceMeta text classification for untracked counts", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "blob.bin"), Buffer.from([0x00, 0x01, 0x02, 0x0a, 0x0a]));
	writeFileSync(join(repo, "invalid.txt"), Buffer.from([0x66, 0x80, 0x0a]));
	writeFileSync(join(repo, "big.txt"), `${"x".repeat(2 * 1024 * 1024 + 1)}\n`);
	writeFileSync(join(repo, "small.txt"), "one\ntwo\n");

	const { changes } = await gitStatus("w1");
	const bin = changes.find((c) => c.path === "blob.bin");
	expect(bin).toMatchObject({ status: "untracked" });
	expect(bin?.added).toBeUndefined();
	expect(changes.find((c) => c.path === "invalid.txt")?.added).toBeUndefined();
	expect(changes.find((c) => c.path === "big.txt")?.added).toBeUndefined();
	expect(changes.find((c) => c.path === "small.txt")).toMatchObject({ added: 2 });

	const invalid = await gitDiffFile("w1", "invalid.txt", { kind: "uncommitted" });
	expect(invalid.meta.modified.text).toBe(false);
	expect(invalid.modified).toBe("");
});

posix.each([
	"next.txt",
	"large.bin",
	"missing.txt",
	".",
	"link.txt",
	"../outside.txt",
	"two\nlines",
])("gitStatus counts the untracked symlink bytes for %s", async (target) => {
	seedWorkspace();
	writeFileSync(join(repo, "next.txt"), "one\ntwo\nthree\n");
	writeFileSync(join(dataDir, "outside.txt"), "outside\ncontents\n");
	writeFileSync(join(repo, "large.bin"), "");
	truncateSync(join(repo, "large.bin"), 3 * 1024 * 1024);
	symlinkSync(target, join(repo, "link.txt"));

	const { changes } = await gitStatus("w1", { kind: "uncommitted" });
	expect(changes.find((change) => change.path === "link.txt")).toMatchObject({
		status: "untracked",
		added: target === "two\nlines" ? 2 : 1,
		removed: 0,
	});
	const diff = await gitDiffFile("w1", "link.txt", { kind: "uncommitted" });
	expect(diff.modified).toBe(target);
	expect(diff.meta.modified.byteLength).toBe(Buffer.byteLength(target));
});

test("gitDiffFile stamps both sides with their byte identity and never decodes a binary side", async () => {
	seedWorkspace();
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
	writeFileSync(join(repo, "shot.png"), png);
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "add image");
	writeFileSync(join(repo, "shot.png"), new Uint8Array([...png, 0x02]));

	const image = await gitDiffFile("w1", "shot.png", { kind: "uncommitted" });
	expect(image.original).toBe("");
	expect(image.modified).toBe("");
	expect(image.meta.original).toMatchObject({ text: false, mime: "image/png", byteLength: 10 });
	expect(image.meta.modified).toMatchObject({ text: false, byteLength: 11 });
	expect(image.meta.original.hash).not.toBe(image.meta.modified.hash);

	writeFileSync(join(repo, "notes.md"), "# notes\n");
	const added = await gitDiffFile("w1", "notes.md", { kind: "uncommitted" });
	expect(added.modified).toBe("# notes\n");
	expect(added.meta.original).toEqual({ hash: null, byteLength: null, text: true });
	expect(added.meta.modified).toMatchObject({ text: true, mime: "text/markdown", byteLength: 8 });
});

test("gitDiffFile refuses a path escaping the worktree", async () => {
	seedWorkspace();
	await expect(gitDiffFile("w1", "../outside.txt")).rejects.toThrow("Path escapes the worktree");
});

posix.each(["next.txt", "missing.txt", ".", "link.txt", "../outside.txt", "résumé.txt"])(
	"gitDiffFile reads the symlink target bytes for %s",
	async (target) => {
		seedWorkspace();
		writeFileSync(join(repo, "next.txt"), "target contents must not become the diff\n");
		writeFileSync(join(repo, "résumé.txt"), "Unicode target contents\n");
		writeFileSync(join(dataDir, "outside.txt"), "outside contents must not be read\n");
		const link = join(repo, "link.txt");
		symlinkSync("README.md", link);
		git(repo, "add", "link.txt");
		git(repo, "commit", "-m", "add link");
		rmSync(link);
		symlinkSync(target, link);

		const result = await gitDiffFile("w1", "link.txt", { kind: "uncommitted" });
		expect(result.original).toBe("README.md");
		expect(result.modified).toBe(target);
		expect(result.meta.modified).toMatchObject({
			byteLength: Buffer.byteLength(target),
			hash: new Bun.CryptoHasher("sha256").update(target).digest("hex"),
			text: true,
		});
	},
);

posix("gitDiffFile keeps committed symlink bytes independent of the current leaf", async () => {
	seedWorkspace();
	const link = join(repo, "link.txt");
	symlinkSync("README.md", link);
	git(repo, "add", "link.txt");
	git(repo, "commit", "-m", "add link");
	const sha = gitHeadSha("w1") ?? "";
	rmSync(link);
	symlinkSync(dataDir, link);

	const result = await gitDiffFile("w1", "link.txt", { kind: "commit", sha });
	expect(result.original).toBe("");
	expect(result.modified).toBe("README.md");
});

posix("gitDiffFile still represents a deleted symlink as absent", async () => {
	seedWorkspace();
	const link = join(repo, "link.txt");
	symlinkSync("README.md", link);
	git(repo, "add", "link.txt");
	git(repo, "commit", "-m", "add link");
	rmSync(link);

	const result = await gitDiffFile("w1", "link.txt", { kind: "uncommitted" });
	expect(result.original).toBe("README.md");
	expect(result.modified).toBe("");
	expect(result.meta.modified).toEqual({ hash: null, byteLength: null, text: true });
});

posix("gitDiffFile refuses escaping parent links and git metadata", async () => {
	seedWorkspace();
	writeFileSync(join(dataDir, "outside.txt"), "outside\n");
	symlinkSync(dataDir, join(repo, "escape"));
	symlinkSync(join(repo, ".git"), join(repo, "metadata"));
	const sha = gitHeadSha("w1") ?? "";

	for (const scope of [{ kind: "uncommitted" }, { kind: "commit", sha }] as const) {
		await expect(gitDiffFile("w1", "escape/outside.txt", scope)).rejects.toThrow(
			"Path escapes the worktree",
		);
		await expect(gitDiffFile("w1", "metadata/config", scope)).rejects.toThrow(
			"The .git directory is not readable",
		);
		await expect(gitDiffFile("w1", ".git/config", scope)).rejects.toThrow(
			"The .git directory is not readable",
		);
	}
});

test("listBranches with no remote returns local branches and falls back to the repo HEAD", async () => {
	git(repo, "branch", "feature/x");
	const { local, remote, defaultBranch } = await listBranches("p1");
	expect(local.sort()).toEqual(["feature/x", "main"]);
	expect(remote).toEqual([]);
	expect(defaultBranch).toBe("main");
});

test("tryCurrentBranch distinguishes a detached checkout from an invalid workspace root", async () => {
	expect(tryCurrentBranch(repo)).toBe("main");
	git(repo, "switch", "--detach");
	expect(tryCurrentBranch(repo)).toBe("HEAD");
	const nested = join(repo, "nested");
	mkdirSync(nested);
	expect(tryCurrentBranch(nested)).toBeNull();
	expect(tryCurrentBranch(join(dataDir, "missing"))).toBeNull();
});

test("listBranches surfaces origin branches and the origin default", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "remote", "set-head", "origin", "main");

	const { remote, defaultBranch } = await listBranches("p1");
	expect(remote).toContain("origin/main");
	expect(remote).not.toContain("origin/HEAD");
	expect(remote).not.toContain("origin");
	expect(defaultBranch).toBe("origin/main");
});

test("the origin/main default survives a local branch with the same shorthand", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "update-ref", "--no-deref", "-d", "refs/remotes/origin/HEAD");
	git(repo, "update-ref", "refs/heads/origin/main", "HEAD");

	const branches = await listBranches("p1");
	expect(branches.remote).toContain("origin/main");
	expect(branches.defaultBranch).toBe("origin/main");
});

function addSecondRemote(): void {
	const originRepo = join(dataDir, "origin.git");
	const upstreamRepo = join(dataDir, "upstream.git");
	git(repo, "init", "--bare", originRepo);
	git(repo, "init", "--bare", upstreamRepo);
	git(repo, "remote", "add", "origin", originRepo);
	git(repo, "remote", "add", "upstream", upstreamRepo);
	git(repo, "push", "origin", "main");
	git(repo, "push", "upstream", "main:trunk");
	git(repo, "fetch", "upstream");
	git(repo, "remote", "set-head", "upstream", "trunk");
}

test("listBranches lists every remote's branches, each remote's HEAD symref dropped", async () => {
	addSecondRemote();

	const { remote, remoteGroups } = await listBranches("p1");
	expect(remote).toContain("origin/main");
	expect(remote).toContain("upstream/trunk");
	expect(remote).not.toContain("upstream/HEAD");
	expect(remote).not.toContain("origin/HEAD");
	expect(remoteGroups).toEqual([
		{ remote: "origin", branches: [{ ref: "origin/main", branch: "main" }] },
		{ remote: "upstream", branches: [{ ref: "upstream/trunk", branch: "trunk" }] },
	]);
});

test("another remote's HEAD is the default when origin has none, over the origin/main guess", async () => {
	addSecondRemote();

	expect((await listBranches("p1")).defaultBranch).toBe("upstream/trunk");

	git(repo, "remote", "set-head", "origin", "main");
	expect((await listBranches("p1")).defaultBranch).toBe("origin/main");
});

test("only a remote HEAD symref can become the non-origin default", async () => {
	addSecondRemote();
	git(repo, "update-ref", "refs/remotes/aaa/topic", "HEAD");
	git(repo, "symbolic-ref", "refs/remotes/aaa/alias", "refs/remotes/aaa/topic");

	expect((await listBranches("p1")).defaultBranch).toBe("upstream/trunk");
});

test("a remote HEAD still answers once its target is gone, so create can report the failed fetch", async () => {
	addSecondRemote();
	git(repo, "remote", "set-head", "origin", "main");
	git(repo, "update-ref", "-d", "refs/remotes/origin/main");

	expect((await listBranches("p1")).defaultBranch).toBe("origin/main");
});

test("prefetch fetches from the remote the ref names, and refuses a remote-shaped local branch", async () => {
	addSecondRemote();

	git(repo, "update-ref", "-d", "refs/remotes/upstream/trunk");
	expect(await prefetchBranch("p1", "upstream/trunk")).toEqual({ ok: true, moved: true });

	git(repo, "branch", "upstairs/trunk");
	expect(await prefetchBranch("p1", "upstairs/trunk")).toEqual({ ok: false, moved: false });
});

test("an aborted prefetch fetches nothing", async () => {
	addSecondRemote();
	git(repo, "update-ref", "-d", "refs/remotes/upstream/trunk");
	const stopped = new AbortController();
	stopped.abort();

	expect(await prefetchBranch("p1", "upstream/trunk", stopped.signal)).toEqual({
		ok: false,
		moved: false,
	});
	expect(await prefetchBranch("p1", "upstream/trunk")).toEqual({ ok: true, moved: true });
});

test("prefetch honors a legal remote name containing a slash", async () => {
	const nestedRepo = join(dataDir, "team-upstream.git");
	git(repo, "init", "--bare", nestedRepo);
	git(repo, "remote", "add", "team/upstream", nestedRepo);
	git(repo, "push", "team/upstream", "main:trunk");
	git(repo, "update-ref", "-d", "refs/remotes/team/upstream/trunk");

	expect(await prefetchBranch("p1", "team/upstream/trunk")).toEqual({
		ok: true,
		moved: true,
	});
	expect((await listBranches("p1")).remoteGroups).toEqual([
		{
			remote: "team/upstream",
			branches: [{ ref: "team/upstream/trunk", branch: "trunk" }],
		},
	]);
});

test("listBranches throws on an unknown project", async () => {
	await expect(listBranches("nope")).rejects.toThrow(/Unknown project/);
});

test("listBranches never returns a partial catalog when either ref read fails", async () => {
	failGitSubcommand("for-each-ref");

	await expect(listBranches("p1")).rejects.toThrow(/Could not list local branches/);
});

test("listBranches fails rather than inventing remote ownership", async () => {
	failGitSubcommand("remote");

	await expect(listBranches("p1")).rejects.toThrow(/Could not list remotes/);
});

test("prefetchBranch fetches a remote ref and no-ops on a local ref or unknown project", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");

	const clone = join(dataDir, "clone");
	git(repo, "clone", remoteRepo, clone);
	git(clone, "checkout", "-B", "main", "origin/main");
	git(clone, "config", "user.email", "t@thinkrail.test");
	git(clone, "config", "user.name", "test");
	git(clone, "config", "commit.gpgsign", "false");
	writeFileSync(join(clone, "remote-only.txt"), "remote\n");
	git(clone, "add", "-A");
	git(clone, "commit", "-m", "remote-only");
	git(clone, "push", "origin", "main");

	const gitOut = (cwd: string, ...args: string[]): string =>
		new TextDecoder()
			.decode(Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe" }).stdout)
			.trim();
	const remoteTip = gitOut(remoteRepo, "rev-parse", "main");
	expect(gitOut(repo, "rev-parse", "origin/main")).not.toBe(remoteTip);

	expect(await prefetchBranch("p1", "origin/main")).toEqual({ ok: true, moved: true });
	expect(gitOut(repo, "rev-parse", "origin/main")).toBe(remoteTip);

	expect(await prefetchBranch("p1", "origin/main")).toEqual({ ok: true, moved: false });

	git(repo, "update-ref", "-d", "refs/remotes/origin/main");
	expect(await prefetchBranch("p1", "origin/main")).toEqual({ ok: true, moved: true });

	git(repo, "update-ref", "refs/heads/origin/main", "HEAD");
	writeFileSync(join(clone, "remote-only-2.txt"), "more\n");
	git(clone, "add", "-A");
	git(clone, "commit", "-m", "remote-only-2");
	git(clone, "push", "origin", "main");
	expect(await prefetchBranch("p1", "origin/main")).toEqual({ ok: true, moved: true });
	git(repo, "update-ref", "-d", "refs/heads/origin/main");

	writeFileSync(join(clone, "remote-only-3.txt"), "even more\n");
	git(clone, "add", "-A");
	git(clone, "commit", "-m", "remote-only-3");
	git(clone, "push", "origin", "main");
	installGitWrapper("fetch", true);
	expect(await prefetchBranch("p1", "origin/main")).toEqual({ ok: false, moved: true });

	expect(await prefetchBranch("p1", "main")).toEqual({ ok: false, moved: false });
	expect(await prefetchBranch("nope", "origin/main")).toEqual({ ok: false, moved: false });
});

test("prefetchBranch refuses a ref git would read as a refspec", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");

	for (const ref of [
		"origin/+main:refs/heads/victim",
		"origin/main:refs/heads/attacker-created",
		"origin/main~1",
		"origin/../../etc/passwd",
	]) {
		expect(await prefetchBranch("p1", ref)).toEqual({ ok: false, moved: false });
	}
	expect(existsSync(join(repo, ".git", "refs", "heads", "victim"))).toBe(false);
	expect(existsSync(join(repo, ".git", "refs", "heads", "attacker-created"))).toBe(false);
});

test("gitStatus reads the Default workspace's branch live, not the persisted snapshot", async () => {
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{
				id: "w-default",
				projectId: "p1",
				kind: "default",
				name: "Default",
				branch: "main",
				worktreePath: repo,
				baseBranch: "main",
				renamed: true,
			},
		]),
	);
	git(repo, "switch", "-c", "feature/live");
	expect(await (await gitStatus("w-default")).branch).toBe("feature/live");
});

test("gitStatus reads an external workspace's branch live, not the persisted snapshot", async () => {
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{
				id: "w-external",
				projectId: "p1",
				kind: "external",
				name: "existing checkout",
				branch: "main",
				worktreePath: repo,
				baseBranch: "main",
				renamed: true,
			},
		]),
	);
	git(repo, "switch", "-c", "feature/external-live");
	expect(await (await gitStatus("w-external")).branch).toBe("feature/external-live");
});

test("diffBaseRef resolves the re-pointed diff target over the creation base", async () => {
	expect(diffBaseRef({ baseBranch: "main" })).toBe("main");
	expect(diffBaseRef({ baseBranch: "main", diffBase: "origin/release" })).toBe("origin/release");
});

test("resolveDiffRange: one definition per scope (branch / uncommitted / commit)", async () => {
	const ws = { baseBranch: "main", worktreePath: repo };

	expect(await resolveDiffRange(ws)).toEqual(await resolveDiffRange(ws, { kind: "branch" }));
	const branch = await resolveDiffRange(ws, { kind: "branch" });
	const forkPoint = branch.originalRef ?? "";
	expect(forkPoint).toMatch(/^[0-9a-f]{40,}$/);
	expect(changedFileArgs(branch, "--name-status")).toEqual([
		"diff",
		"--name-status",
		"--end-of-options",
		forkPoint,
		"--",
	]);
	expect(branch).toMatchObject({ untracked: true, listRevs: [forkPoint], modifiedRef: null });
	expect(
		await resolveDiffRange({ ...ws, diffBase: "origin/release" }, { kind: "branch" }),
	).toMatchObject({
		listRevs: ["origin/release"],
		originalRef: "origin/release",
	});

	const uncommitted = await resolveDiffRange(ws, { kind: "uncommitted" });
	expect(changedFileArgs(uncommitted, "--numstat")).toEqual([
		"diff",
		"--numstat",
		"--end-of-options",
		"HEAD",
		"--",
	]);
	expect(uncommitted).toMatchObject({ untracked: true, originalRef: "HEAD", modifiedRef: null });
	expect(uncommitted.resolvedOriginalOid).toBe(
		new TextDecoder()
			.decode(Bun.spawnSync(["git", "-C", repo, "rev-parse", "HEAD"], { stdout: "pipe" }).stdout)
			.trim(),
	);
	expect(branch.resolvedOriginalOid).toBe(forkPoint);

	const sha = commitOnFeature("second.txt", "second\n", "second");
	const commit = await resolveDiffRange(ws, { kind: "commit", sha });
	const parent = commit.originalRef ?? "";
	expect(parent).toMatch(/^[0-9a-f]{40,}$/);
	expect(parent).not.toBe(sha);
	expect(commit).toMatchObject({
		untracked: false,
		modifiedRef: sha,
		listRevs: [parent, sha],
		resolvedOriginalOid: parent,
	});
	expect(await resolveDiffRange(ws, { kind: "commit", sha: sha.slice(0, 8) })).toEqual(commit);

	const pinned = await resolveDiffRange(ws, { kind: "pinned", baseRef: sha });
	expect(pinned).toMatchObject({
		untracked: true,
		originalRef: sha,
		modifiedRef: null,
		listRevs: [sha],
		resolvedOriginalOid: sha,
	});
	expect(await resolveDiffRange(ws, { kind: "pinned", baseRef: sha.slice(0, 8) })).toEqual(pinned);
	await expect(resolveDiffRange(ws, { kind: "pinned", baseRef: "--output=x" })).rejects.toThrow(
		/Not a commit id/,
	);
	await expect(resolveDiffRange(ws, { kind: "pinned", baseRef: "deadbeefcafe" })).rejects.toThrow(
		/Unknown commit/,
	);
});

test("resolveDiffRange degrades a root commit to an add-style diff (no parent to subtract)", async () => {
	const ws = { baseBranch: "main", worktreePath: repo };
	const root = new TextDecoder()
		.decode(
			Bun.spawnSync(["git", "-C", repo, "rev-list", "--max-parents=0", "HEAD"], {
				stdout: "pipe",
			}).stdout,
		)
		.trim();
	const range = await resolveDiffRange(ws, { kind: "commit", sha: root });
	expect(range).toMatchObject({
		untracked: false,
		originalRef: null,
		modifiedRef: root,
		resolvedOriginalOid: null,
	});
	expect(changedFileArgs(range, "--name-status")).toEqual([
		"show",
		"--format=",
		"--name-status",
		"--end-of-options",
		root,
		"--",
	]);
	const listed = Bun.spawnSync(["git", "-C", repo, ...changedFileArgs(range, "--name-status")], {
		stdout: "pipe",
	});
	expect(new TextDecoder().decode(listed.stdout)).toContain("README.md");
	seedWorkspace();
	expect((await gitDiffFile("w1", "README.md", { kind: "commit", sha: root })).originalOid).toBe(
		null,
	);
});

test("an unborn HEAD lists staged and untracked files as added instead of failing", async () => {
	const fresh = join(dataDir, "fresh");
	mkdirSync(fresh);
	git(fresh, "init", "-b", "feature");
	writeFileSync(join(fresh, "staged.txt"), "a\nb\n");
	writeFileSync(join(fresh, "loose.txt"), "c\n");
	git(fresh, "add", "staged.txt");
	seedWorkspace({ worktreePath: fresh, branch: "feature", baseBranch: "feature" });

	for (const scope of [{ kind: "branch" }, { kind: "uncommitted" }] as const) {
		const { changes } = await gitStatus("w1", scope);
		expect(changes).toEqual([
			{ path: "loose.txt", status: "untracked", added: 1, removed: 0 },
			{ path: "staged.txt", status: "added", added: 2, removed: 0 },
		]);
		const diff = await gitDiffFile("w1", "staged.txt", scope);
		expect(diff).toMatchObject({ original: "", modified: "a\nb\n", originalOid: null });
	}
});

test.each(["sha1", "sha256"])(
	"TODO baselines retain live staged and untracked paths before the first %s commit",
	(format) => {
		const fresh = join(dataDir, "fresh");
		mkdirSync(fresh);
		git(fresh, "init", "-b", "feature", `--object-format=${format}`);
		seedWorkspace({ worktreePath: fresh, branch: "feature", baseBranch: "feature" });
		expect(gitUncommittedPaths("w1")).toEqual([]);
		writeFileSync(join(fresh, "staged.txt"), "staged\n");
		writeFileSync(join(fresh, "deleted.txt"), "gone before the work window\n");
		git(fresh, "add", "staged.txt", "deleted.txt");
		rmSync(join(fresh, "deleted.txt"));
		writeFileSync(join(fresh, "intent.txt"), "intent to add\n");
		git(fresh, "add", "-N", "intent.txt");
		writeFileSync(join(fresh, "loose file.txt"), "untracked\n");
		writeFileSync(join(fresh, ".git", "info", "exclude"), "ignored.txt\n");
		writeFileSync(join(fresh, "ignored.txt"), "not part of the work window\n");

		expect(gitUncommittedPaths("w1")).toEqual(["intent.txt", "loose file.txt", "staged.txt"]);
		expect(gitHeadSha("w1")).toBeNull();
	},
);

test("resolveDiffRange rejects a non-oid sha before it reaches git, and an unknown commit", async () => {
	const ws = { baseBranch: "main", worktreePath: repo };
	await expect(resolveDiffRange(ws, { kind: "commit", sha: "--output=/tmp/pwn" })).rejects.toThrow(
		/Not a commit id/,
	);
	await expect(resolveDiffRange(ws, { kind: "commit", sha: "HEAD" })).rejects.toThrow(
		/Not a commit id/,
	);
	await expect(resolveDiffRange(ws, { kind: "commit", sha: "deadbeef" })).rejects.toThrow(
		/Unknown commit/,
	);
});

test("gitStatus scopes: branch spans the base range, uncommitted only the dirty worktree", async () => {
	git(repo, "switch", "-c", "feature");
	commitOnFeature("committed.txt", "committed\n", "add committed.txt");
	seedWorkspace({ branch: "feature" });
	writeFileSync(join(repo, "dirty.txt"), "dirty\n");

	const branchPaths = (await gitStatus("w1")).changes.map((c) => c.path);
	expect(branchPaths).toEqual(["committed.txt", "dirty.txt"]);

	const uncommitted = (await gitStatus("w1", { kind: "uncommitted" })).changes.map((c) => c.path);
	expect(uncommitted).toEqual(["dirty.txt"]);
});

test("branch scope measures from the merge-base: upstream commits on the base are never phantom changes", async () => {
	git(repo, "switch", "-c", "feature");
	commitOnFeature("feature.txt", "feature\n", "feature work");
	git(repo, "switch", "main");
	writeFileSync(join(repo, "upstream.txt"), "upstream\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "upstream work");
	git(repo, "switch", "feature");
	seedWorkspace({ branch: "feature" });

	expect(await (await gitStatus("w1")).changes.map((c) => c.path)).toEqual(["feature.txt"]);
	expect(await (await listCommits("w1")).commits.map((c) => c.subject)).toEqual(["feature work"]);
	expect(await gitDiffFile("w1", "feature.txt")).toMatchObject({
		original: "",
		modified: "feature\n",
	});
});

test("gitStatus/gitDiffFile for a commit scope read only that commit, from history", async () => {
	git(repo, "switch", "-c", "feature");
	commitOnFeature("script.ts", "export const one = 1;\n", "add script");
	const sha = commitOnFeature("script.ts", "export const two = 2;\n", "edit script");
	seedWorkspace({ branch: "feature" });
	writeFileSync(join(repo, "script.ts"), "export const three = 3;\n");
	writeFileSync(join(repo, "untracked.txt"), "nope\n");

	const scope = { kind: "commit", sha } as const;
	const changes = (await gitStatus("w1", scope)).changes;
	expect(changes.map((c) => c.path)).toEqual(["script.ts"]);
	expect(changes[0]).toMatchObject({ status: "modified", added: 1, removed: 1 });

	const diff = await gitDiffFile("w1", "script.ts", scope);
	expect(diff).toMatchObject({
		original: "export const one = 1;\n",
		modified: "export const two = 2;\n",
	});
	expect(diff.originalOid).toBe(
		new TextDecoder()
			.decode(Bun.spawnSync(["git", "-C", repo, "rev-parse", `${sha}^`], { stdout: "pipe" }).stdout)
			.trim(),
	);
});

test("gitStatus/listCommits measure against the re-pointed diffBase, not the creation base", async () => {
	git(repo, "switch", "-c", "release");
	commitOnFeature("released.txt", "released\n", "release-only");
	git(repo, "switch", "-c", "feature");
	const sha = commitOnFeature("feature.txt", "feature\n", "feature-only");
	seedWorkspace({ branch: "feature", baseBranch: "main", diffBase: "release" });

	expect(await (await gitStatus("w1")).changes.map((c) => c.path)).toEqual(["feature.txt"]);
	const { commits } = await listCommits("w1");
	expect(commits.map((c) => c.sha)).toEqual([sha]);
	expect(commits[0]).toMatchObject({ subject: "feature-only", author: "test" });
	expect(commits[0]?.shortSha).toBe(sha.slice(0, commits[0]?.shortSha.length));
	expect(commits[0]?.committedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

	seedWorkspace({ branch: "feature", baseBranch: "main" });
	expect(await (await gitStatus("w1")).changes.map((c) => c.path)).toEqual([
		"feature.txt",
		"released.txt",
	]);
	expect(await (await listCommits("w1")).commits.map((c) => c.subject)).toEqual([
		"feature-only",
		"release-only",
	]);
});

test("listCommits keeps semantic empty-range fallback but propagates execution failure", async () => {
	seedWorkspace({ diffBase: "missing-base" });
	expect(await listCommits("w1")).toEqual({ commits: [] });
	process.env.PATH = join(dataDir, "missing-bin");
	await expect(listCommits("w1")).rejects.toThrow(/Could not list commits/);
});

test("listCommitsSince lists sinceSha..HEAD oldest-first and excludes the base commit", async () => {
	seedWorkspace();
	const base = gitHeadSha("w1");
	if (!base) throw new Error("no head");
	commitOnFeature("a.ts", "export const a = 1;\n", "feat: first");
	commitOnFeature("b.ts", "export const b = 2;\n", "feat: second");
	const since = await listCommitsSince("w1", base);
	expect(since.map((c) => c.subject)).toEqual(["feat: first", "feat: second"]);
	expect(since.every((c) => /^[0-9a-f]{40}$/.test(c.sha))).toBe(true);
	expect(since.map((c) => c.sha)).not.toContain(base);
});

test("listCommitsSince returns [] for a null, non-hex, or unknown-range sinceSha", async () => {
	seedWorkspace();
	commitOnFeature("a.ts", "export const a = 1;\n", "feat: work");
	expect(await listCommitsSince("w1", null)).toEqual([]);
	expect(await listCommitsSince("w1", "not-a-sha")).toEqual([]);
	expect(await listCommitsSince("w1", "deadbeef")).toEqual([]);
});

test("listCommits: a subject carrying the field separator can't shift author or timestamp", async () => {
	git(repo, "switch", "-c", "feature");
	writeFileSync(join(repo, "spoof.txt"), "spoof\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "subject\u001fnot-the-author\u001f1999-01-01T00:00:00+00:00");
	seedWorkspace({ branch: "feature" });

	const commit = (await listCommits("w1")).commits[0];
	expect(commit?.author).toBe("test");
	expect(commit?.committedAt).not.toContain("1999");
	expect(Number.isFinite(Date.parse(commit?.committedAt ?? ""))).toBe(true);
	expect(commit?.subject).toBe("subjectnot-the-author1999-01-01T00:00:00+00:00");
});

test("an option-shaped ref reaches git as a rev, never as an option", async () => {
	const probe = join(dataDir, "pwn-probe.txt");
	git(repo, "update-ref", `refs/heads/--output=${probe}`, "HEAD");
	expect(isSafeRef(`--output=${probe}`)).toBe(false);
	expect(await (await listBranches("p1")).local).toContain(`--output=${probe}`);

	seedWorkspace({ diffBase: `--output=${probe}` });
	expect(await (await gitStatus("w1")).changes).toEqual([]);
	expect(await (await listCommits("w1")).commits).toEqual([]);
	expect(existsSync(probe)).toBe(false);
});

test("isSafeRef accepts real refs and refuses anything git could re-read as more than a name", async () => {
	for (const ok of [
		"main",
		"origin/main",
		"release-1.2",
		"feature/a_b",
		"HEAD",
		`feature/${"a".repeat(200)}/${"b".repeat(200)}`,
	])
		expect(isSafeRef(ok)).toBe(true);
	for (const bad of [
		"",
		"-main",
		"--output=/tmp/x",
		"main..HEAD",
		"main^",
		"main~1",
		"main:path",
		"with space",
		"tab\there",
		"ctrl\u001fchar",
		"main@{yesterday}",
		"@{u}",
		"@",
		"main.lock",
		"refs/heads/.hidden",
		"a//b",
		"/main",
		"main/",
		"main.",
	])
		expect(isSafeRef(bad)).toBe(false);
});

test("listCommits: a crafted AUTHOR name can't shift the timestamp or truncate itself", async () => {
	git(repo, "switch", "-c", "feature");
	writeFileSync(join(repo, "spoof.txt"), "spoof\n");
	git(repo, "add", "-A");
	git(
		repo,
		"-c",
		"user.name=ev\u001fil\u001f1999-01-01T00:00:00+00:00",
		"-c",
		"user.email=e@thinkrail.test",
		"commit",
		"-m",
		"real subject",
	);
	seedWorkspace({ branch: "feature" });

	const commit = (await listCommits("w1")).commits[0];
	expect(commit?.author).toBe("evil1999-01-01T00:00:00+00:00");
	expect(commit?.subject).toBe("real subject");
	expect(commit?.committedAt).not.toContain("1999");
	expect(Number.isFinite(Date.parse(commit?.committedAt ?? ""))).toBe(true);
});

test("plainText strips invisible deception (bidi overrides, zero-width) from repo text", async () => {
	git(repo, "switch", "-c", "feature");
	writeFileSync(join(repo, "bidi.txt"), "bidi\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "fix\u202egnisrever\u202c pa\u200bth — caf\u00e9 \u2713");
	seedWorkspace({ branch: "feature" });

	expect(await (await listCommits("w1")).commits[0]?.subject).toBe("fixgnisrever path — café ✓");
});

test("a base ref that also names a path still lists changes (the trailing `--`)", async () => {
	writeFileSync(join(repo, "docs"), "a file called docs\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "add a file named docs");
	git(repo, "branch", "docs");
	git(repo, "switch", "-c", "feature");
	commitOnFeature("feature.txt", "feature\n", "feature work");
	seedWorkspace({ branch: "feature", baseBranch: "docs" });

	expect(await (await gitStatus("w1")).changes.map((c) => c.path)).toEqual(["feature.txt"]);
	expect(await (await listCommits("w1")).commits.map((c) => c.subject)).toEqual(["feature work"]);
});

test("a failed diff throws — a broken read is never reported as a clean worktree", async () => {
	seedWorkspace({ diffBase: "no-such-branch" });
	writeFileSync(join(repo, "dirty.txt"), "dirty\n");
	await expect(gitStatus("w1")).rejects.toThrow(/Could not read the changed files/);
});

test("a failed untracked-file read is never reported as a clean worktree", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "untracked.txt"), "work\n");
	failGitSubcommand("ls-files");

	await expect(gitStatus("w1")).rejects.toThrow(/forced ls-files failure/);
});

test("a failed blob read is never reported as an empty side", async () => {
	git(repo, "switch", "-c", "feature");
	writeFileSync(join(repo, "README.md"), "changed\n");
	seedWorkspace({ branch: "feature" });
	failGitSubcommand("cat-file");

	await expect(gitDiffFile("w1", "README.md")).rejects.toThrow(/forced cat-file failure/);
});

posix("a bounded blob-read timeout throws instead of becoming an absent side", async () => {
	seedWorkspace();
	const head = gitHeadSha("w1");
	if (!head) throw new Error("no head");
	stallGitSubcommand("cat-file");

	await expect(readBlobBytesAtAsync(repo, head, "README.md", { timeoutMs: 200 })).rejects.toThrow(
		/timed out after.*git did not exit/,
	);
});

test("a streamed blob read yields its sniff head and full body, null when absent, and throws on failure", async () => {
	seedWorkspace();
	const head = gitHeadSha("w1");
	if (!head) throw new Error("no head");
	const big = new Uint8Array(200 * 1024);
	for (let index = 0; index < big.byteLength; index++) big[index] = index & 0xff;
	writeFileSync(join(repo, "big.bin"), big);
	git(repo, "add", "big.bin");
	git(repo, "commit", "-m", "big");
	const commit = gitHeadSha("w1");
	if (!commit) throw new Error("no commit");

	const streamed = await readBlobStreamAtAsync(repo, commit, "big.bin");
	if (!streamed) throw new Error("expected a blob");
	expect(streamed.head.byteLength).toBe(8 * 1024);
	expect(streamed.head).toEqual(big.subarray(0, 8 * 1024));
	expect(new Uint8Array(await new Response(streamed.body).arrayBuffer())).toEqual(big);

	expect(await readBlobStreamAtAsync(repo, head, "big.bin")).toBeNull();
	expect(await readBlobStreamAtAsync(repo, head, "missing.txt")).toBeNull();

	failGitSubcommand("cat-file");
	await expect(readBlobStreamAtAsync(repo, head, "README.md")).rejects.toThrow(
		/forced cat-file failure/,
	);
});

posix(
	"a client abort before the first blob byte stops the streamed read instead of waiting out its deadline",
	async () => {
		seedWorkspace();
		const head = gitHeadSha("w1");
		if (!head) throw new Error("no head");
		stallGitSubcommand("cat-file");
		const controller = new AbortController();
		const startedAt = performance.now();
		const pending = readBlobStreamAtAsync(repo, head, "README.md", {
			timeoutMs: 60_000,
			signal: controller.signal,
		});
		setTimeout(() => controller.abort(), 150);
		await expect(pending).rejects.toThrow(/aborted/);
		expect(performance.now() - startedAt).toBeLessThan(5_000);
	},
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"an unreadable worktree file is never reported as an absent side",
	async () => {
		seedWorkspace();
		const file = join(repo, "README.md");
		chmodSync(file, 0o000);
		try {
			await expect(gitDiffFile("w1", "README.md")).rejects.toMatchObject({ code: "EACCES" });
		} finally {
			chmodSync(file, 0o644);
		}
	},
);

test("scope resolution never turns a git launch failure into a semantic outcome", async () => {
	const workspace = { baseBranch: "main", worktreePath: repo };
	process.env.PATH = join(dataDir, "missing-bin");

	await expect(resolveDiffRange(workspace, { kind: "commit", sha: "abcd" })).rejects.toThrow(
		/Could not resolve the diff range/,
	);
	await expect(resolveDiffRange(workspace)).rejects.toThrow(/Could not resolve the diff range/);
});

function stagedPaths(): string[] {
	return new TextDecoder()
		.decode(
			Bun.spawnSync(["git", "-C", repo, "diff", "--cached", "--name-only"], { stdout: "pipe" })
				.stdout,
		)
		.split("\n")
		.filter(Boolean);
}

test("gitCommitPaths commits EXACTLY the named paths and returns the sha; commit scope unfolds it", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "impl.ts"), "export {};\n");
	writeFileSync(join(repo, "other.ts"), "export const other = 1;\n");
	mkdirSync(join(repo, ".thinkrail", "context"), { recursive: true });
	writeFileSync(join(repo, ".thinkrail", "context", "todos.json"), "{}");

	const before = gitHeadSha("w1");
	const committed = gitCommitPaths("w1", "feat: step", ["impl.ts"]);
	expect(committed).not.toBeNull();
	expect(committed?.sha).not.toBe(before);
	expect(gitHeadSha("w1")).toBe(committed?.sha ?? "");
	const unfolded = await gitStatus("w1", { kind: "commit", sha: committed?.sha ?? "" });
	expect(unfolded.changes.map((c) => c.path)).toEqual(["impl.ts"]);
	const status = await gitStatus("w1", { kind: "uncommitted" });
	expect(status.changes.map((c) => c.path).sort()).toEqual([
		".thinkrail/context/todos.json",
		"other.ts",
	]);
	expect(stagedPaths()).toEqual([]);
});

test("gitCommitPaths stages a deletion, and returns null for an empty set or paths with nothing to commit", async () => {
	seedWorkspace();
	expect(gitCommitPaths("w1", "feat: nothing named", [])).toBeNull();
	expect(gitCommitPaths("w1", "feat: clean path", ["README.md"])).toBeNull();

	rmSync(join(repo, "README.md"));
	const committed = gitCommitPaths("w1", "chore: drop the readme", ["README.md"]);
	expect(committed).not.toBeNull();
	expect(
		await (await gitStatus("w1", { kind: "commit", sha: committed?.sha ?? "" })).changes[0],
	).toMatchObject({
		path: "README.md",
		status: "deleted",
	});
});

test("gitCommitPaths leaves the user's own staged work staged (never in the item's commit)", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "impl.ts"), "export {};\n");
	writeFileSync(join(repo, "mine.ts"), "export const mine = 1;\n");
	git(repo, "add", "--", "mine.ts");

	const committed = gitCommitPaths("w1", "feat: step", ["impl.ts"]);
	expect(
		(await gitStatus("w1", { kind: "commit", sha: committed?.sha ?? "" })).changes.map(
			(c) => c.path,
		),
	).toEqual(["impl.ts"]);
	expect(stagedPaths()).toEqual(["mine.ts"]);
});

test("gitCommitPaths treats paths literally — a pathspec-magic filename never expands beyond itself", async () => {
	seedWorkspace();
	const magic = ":(top)*";
	writeFileSync(join(repo, magic), "the item's own work\n");
	writeFileSync(join(repo, "other.ts"), "export const other = 1;\n");
	mkdirSync(join(repo, ".thinkrail", "context"), { recursive: true });
	writeFileSync(join(repo, ".thinkrail", "context", "todos.json"), "{}");

	const committed = gitCommitPaths("w1", "feat: magic name", [magic]);
	expect(committed).not.toBeNull();
	expect(
		(await gitStatus("w1", { kind: "commit", sha: committed?.sha ?? "" })).changes.map(
			(c) => c.path,
		),
	).toEqual([magic]);
	expect(
		(await gitStatus("w1", { kind: "uncommitted" })).changes.map((c) => c.path).sort(),
	).toEqual([".thinkrail/context/todos.json", "other.ts"]);
	expect(stagedPaths()).toEqual([]);
});

test("a failed commit restores the index — the user's staging area is never left mutated", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "impl.ts"), "export {};\n");
	writeFileSync(join(repo, "mine.ts"), "export const mine = 1;\n");
	git(repo, "add", "--", "mine.ts");
	git(repo, "config", "gpg.format", "openpgp");
	git(repo, "config", "commit.gpgsign", "true");
	git(repo, "config", "gpg.program", join(dataDir, "no-such-gpg"));

	const head = gitHeadSha("w1");
	expect(gitCommitPaths("w1", "feat: unsignable", ["impl.ts"])).toBeNull();
	expect(gitHeadSha("w1")).toBe(head ?? "");
	expect(stagedPaths()).toEqual(["mine.ts"]);
});

posix("a commit that landed before git reported failure is kept, not rolled back", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "impl.ts"), "export {};\n");
	const before = gitHeadSha("w1");
	installGitWrapper("commit", true);

	const committed = gitCommitPaths("w1", "feat: hook hung", ["impl.ts"]);
	process.env.PATH = savedPath;
	const head = gitHeadSha("w1");
	expect(head).not.toBe(before);
	expect(committed).toEqual({ sha: head ?? "" });
	expect(stagedPaths()).toEqual([]);
});

posix(
	"a failed commit never claims or rolls back another writer's commit that landed meanwhile",
	async () => {
		seedWorkspace();
		writeFileSync(join(repo, "impl.ts"), "export {};\n");
		const executable = JSON.stringify(Bun.which("git"));
		const bin = join(dataDir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "git"),
			[
				"#!/bin/sh",
				'case " $* " in *" --no-verify "*)',
				`  tree=$(${executable} -C "${repo}" rev-parse "HEAD^{tree}")`,
				`  c=$(${executable} -C "${repo}" commit-tree "$tree" -p HEAD -m "agent commit")`,
				`  ${executable} -C "${repo}" update-ref HEAD "$c"`,
				'  echo "fatal: Unable to create index.lock: File exists" >&2; exit 128;;',
				"esac",
				`exec ${executable} "$@"`,
				"",
			].join("\n"),
		);
		chmodSync(join(bin, "git"), 0o755);
		process.env.PATH = bin;

		const committed = gitCommitPaths("w1", "feat: step", ["impl.ts"]);
		process.env.PATH = savedPath;
		expect(committed).toBeNull();
		expect(stagedPaths()).toEqual(["impl.ts"]);
	},
);

function gitText(...args: string[]): string {
	return new TextDecoder()
		.decode(Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe" }).stdout)
		.trim();
}

posix(
	"a commit that landed under a rewritten subject keeps the index instead of staging its inverse",
	() => {
		seedWorkspace();
		writeFileSync(join(repo, "impl.ts"), "export {};\n");
		const hooks = join(dataDir, "hooks");
		mkdirSync(hooks);
		writeFileSync(join(hooks, "prepare-commit-msg"), '#!/bin/sh\necho "hook: rewritten" > "$1"\n');
		chmodSync(join(hooks, "prepare-commit-msg"), 0o755);
		git(repo, "config", "core.hooksPath", hooks);
		const before = gitHeadSha("w1");
		installGitWrapper("commit", true);

		expect(gitCommitPaths("w1", "feat: step", ["impl.ts"])).toBeNull();

		process.env.PATH = savedPath;
		expect(gitText("rev-parse", "HEAD^")).toBe(before ?? "");
		expect(gitText("log", "-1", "--format=%s")).toBe("hook: rewritten");
		expect(gitText("diff", "--cached", "--name-status")).toBe("");
		expect(gitText("ls-files", "--", "impl.ts")).toBe("impl.ts");
	},
);

test("a failed commit preserves index-only state — an intent-to-add entry survives byte-for-byte", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "impl.ts"), "export {};\n");
	writeFileSync(join(repo, "intent.txt"), "later\n");
	git(repo, "add", "-N", "--", "intent.txt");
	git(repo, "config", "gpg.format", "openpgp");
	git(repo, "config", "commit.gpgsign", "true");
	git(repo, "config", "gpg.program", join(dataDir, "no-such-gpg"));

	const head = gitHeadSha("w1");
	expect(gitCommitPaths("w1", "feat: unsignable", ["impl.ts"])).toBeNull();
	expect(gitHeadSha("w1")).toBe(head ?? "");
	const tracked = new TextDecoder()
		.decode(
			Bun.spawnSync(["git", "-C", repo, "ls-files", "--", "intent.txt"], { stdout: "pipe" }).stdout,
		)
		.trim();
	expect(tracked).toBe("intent.txt");
	expect(stagedPaths()).toEqual([]);
});

test("gitCommitPaths refuses to commit over a conflicted index (unmerged entries)", async () => {
	seedWorkspace();
	writeFileSync(join(repo, "conflict.txt"), "base\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "add conflict.txt");
	git(repo, "switch", "-c", "side");
	writeFileSync(join(repo, "conflict.txt"), "side\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "side edit");
	git(repo, "switch", "main");
	writeFileSync(join(repo, "conflict.txt"), "main\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "main edit");
	Bun.spawnSync(["git", "-C", repo, "merge", "side"], { stdout: "ignore", stderr: "ignore" });

	writeFileSync(join(repo, "impl.ts"), "export {};\n");
	const head = gitHeadSha("w1");
	expect(gitCommitPaths("w1", "feat: mid-merge", ["impl.ts"])).toBeNull();
	expect(gitHeadSha("w1")).toBe(head ?? "");
});

test("countPushDivergence distinguishes an absent remote ref from a failed measure", async () => {
	git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
	failGitSubcommand("rev-list");

	await expect(countPushDivergence(repo, "main")).rejects.toThrow(/forced rev-list failure/);
});

test("countPushDivergence reports ahead/behind; null without the remote ref", async () => {
	expect(await countPushDivergence(repo, "main")).toBeNull();
	git(dataDir, "init", "--bare", "origin.git");
	git(repo, "remote", "add", "origin", join(dataDir, "origin.git"));
	git(repo, "push", "-u", "origin", "main");
	expect(await countPushDivergence(repo, "main")).toEqual({ ahead: 0, behind: 0 });
	writeFileSync(join(repo, "next.txt"), "next\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "next");
	expect(await countPushDivergence(repo, "main")).toEqual({ ahead: 1, behind: 0 });
});

test("countPushDivergence ignores a local branch named origin/<branch>", async () => {
	git(dataDir, "init", "--bare", "origin.git");
	git(repo, "remote", "add", "origin", join(dataDir, "origin.git"));
	git(repo, "push", "-u", "origin", "main");
	writeFileSync(join(repo, "next.txt"), "next\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "next");
	git(repo, "branch", "origin/main", "HEAD");
	expect(await countPushDivergence(repo, "main")).toEqual({ ahead: 1, behind: 0 });
});

test("countPushDivergence reports behind when the branch was rewritten (force-push needed)", async () => {
	git(dataDir, "init", "--bare", "origin.git");
	git(repo, "remote", "add", "origin", join(dataDir, "origin.git"));
	writeFileSync(join(repo, "a.txt"), "a\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "a");
	git(repo, "push", "-u", "origin", "main");
	// Rewrite the last commit locally: HEAD now lacks the pushed commit and adds a new one → diverged.
	git(repo, "commit", "--amend", "-m", "a (amended)");
	const divergence = await countPushDivergence(repo, "main");
	expect(divergence?.ahead).toBe(1);
	expect(divergence?.behind).toBe(1);
});
