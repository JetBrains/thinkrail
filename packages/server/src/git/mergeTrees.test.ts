import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applyTreeDiff,
	mergeCommits,
	snapshotCommit,
	supportsTreeMerge,
	treeDiffStats,
	treeFileChanges,
	updateRef,
} from "./mergeTrees";

let repo: string;

function run(...args: string[]): string {
	const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
	if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

beforeEach(() => {
	repo = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-merge-trees-")));
	run("init", "-b", "main");
	run("config", "user.email", "t@thinkrail.test");
	run("config", "user.name", "test");
	writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
	writeFileSync(join(repo, "b.txt"), "keep\n");
	run("add", "-A");
	run("commit", "-m", "init");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

async function variant(files: Record<string, string>, base: string): Promise<string> {
	for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
	const snapshot = await snapshotCommit(repo, "variant", base);
	run("checkout", "--", ".");
	run("clean", "-fdq");
	return snapshot.commit;
}

test("this host's git merges trees with an explicit base", async () => {
	expect(await supportsTreeMerge()).toBe(true);
});

test("a snapshot commit holds edits and untracked files on HEAD without touching the index", async () => {
	writeFileSync(join(repo, "a.txt"), "one\nTWO\nthree\n");
	writeFileSync(join(repo, "new.txt"), "new\n");
	run("add", "a.txt");
	const staged = run("diff", "--cached", "--name-only");
	const snapshot = await snapshotCommit(repo, "snap");
	expect(run("rev-parse", `${snapshot.commit}^`)).toBe(run("rev-parse", "HEAD"));
	expect(run("rev-parse", `${snapshot.commit}^{tree}`)).toBe(snapshot.tree);
	expect(run("show", `${snapshot.commit}:new.txt`)).toBe("new");
	expect(run("diff", "--cached", "--name-only")).toBe(staged);
	await updateRef(repo, "refs/thinkrail/isolated/t", snapshot.commit);
	expect(run("rev-parse", "refs/thinkrail/isolated/t")).toBe(snapshot.commit);
	await updateRef(repo, "refs/thinkrail/isolated/t", null);
	expect(() => run("rev-parse", "--verify", "refs/thinkrail/isolated/t")).toThrow();
});

test("a clean merge yields a tree; a conflicting one lists its files", async () => {
	const base = run("rev-parse", "HEAD");
	const ours = await variant({ "b.txt": "ours\n" }, base);
	const theirs = await variant({ "a.txt": "one\nTHEIRS\nthree\n" }, base);
	const clashing = await variant({ "a.txt": "one\nCLASH\nthree\n" }, base);
	const clean = await mergeCommits(repo, base, ours, theirs);
	expect(clean.conflicts).toEqual([]);
	expect(run("show", `${clean.tree}:a.txt`)).toBe("one\nTHEIRS\nthree");
	expect(run("show", `${clean.tree}:b.txt`)).toBe("ours");
	const conflict = await mergeCommits(repo, base, theirs, clashing);
	expect(conflict.conflicts).toEqual(["a.txt"]);
	expect(run("show", `${conflict.tree}:a.txt`)).toContain("<<<<<<<");
});

test("a tree diff is written into the working tree as a patch, binary files included, and counted", async () => {
	const base = await snapshotCommit(repo, "base");
	writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\nfour\n");
	writeFileSync(join(repo, "blob.bin"), new Uint8Array([0, 1, 2, 255, 0, 3]));
	const head = await snapshotCommit(repo, "head", base.commit);
	run("checkout", "--", ".");
	run("clean", "-fdq");
	expect(await treeDiffStats(repo, base.tree, head.tree)).toEqual({
		files: 2,
		added: 1,
		removed: 0,
	});
	expect(await treeFileChanges(repo, base.tree, head.tree, 10)).toEqual([
		{ path: "a.txt", status: "modified", added: 1, removed: 0 },
		{ path: "blob.bin", status: "added" },
	]);
	expect(await treeFileChanges(repo, base.tree, head.tree, 1)).toHaveLength(1);
	await applyTreeDiff(repo, base.tree, head.tree);
	expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\nfour\n");
	expect([...readFileSync(join(repo, "blob.bin"))]).toEqual([0, 1, 2, 255, 0, 3]);
	expect(run("diff", "--cached", "--name-only")).toBe("");
});
