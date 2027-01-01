import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { TodoStore } from "pi-todos/core";
import { gitCommitPaths, setSyncGitTimeoutForTests } from "../git";
import { maybeAttachChangeArtifacts, settleChangeArtifacts } from "./artifacts";
import { readBaselines } from "./baselines";
import { approveTodoReview, listTodos, startTodoReview } from "./todos";

let dataDir: string;
let repo: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;
const savedPath = process.env.PATH;
const SESSION = "sess-adopt";

function sh(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
}

function headSha(cwd: string): string {
	const r = Bun.spawnSync(["git", "-C", cwd, "rev-parse", "HEAD"]);
	return r.stdout.toString().trim();
}

function commitFile(name: string, body: string, subject: string): string {
	writeFileSync(join(repo, name), body);
	sh(repo, "add", "-A");
	sh(repo, "commit", "-m", subject);
	return headSha(repo);
}

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-todos-adopt-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	repo = join(dataDir, "repo");
	mkdirSync(repo);
	sh(repo, "init", "-b", "main");
	sh(repo, "config", "user.email", "t@thinkrail.test");
	sh(repo, "config", "user.name", "test");
	sh(repo, "config", "commit.gpgsign", "false");
	writeFileSync(join(repo, "README.md"), "# repo\n");
	sh(repo, "add", "-A");
	sh(repo, "commit", "-m", "init");
	sh(repo, "checkout", "-b", "feature");
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 }]),
	);
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{
				id: "w1",
				projectId: "p1",
				name: "w1",
				branch: "feature",
				worktreePath: repo,
				baseBranch: "main",
				createdAt: 1,
			},
		]),
	);
});

afterEach(() => {
	process.env.PATH = savedPath;
	setSyncGitTimeoutForTests(undefined);
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
});

test("a branch commit no item owns surfaces as an adopted, unreviewed commit — even with an empty plan", async () => {
	const sha = commitFile("loose.ts", "export const a = 1;\n", "feat: loose work");

	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });

	expect(plan.todos).toEqual([]);
	expect(plan.groups).toEqual([]);
	expect(plan.adoptedCommits?.length).toBe(1);
	const adopted = plan.adoptedCommits?.[0];
	expect(adopted?.id).toBe(`commit:${sha}`);
	expect(adopted?.origin).toBe("adopted");
	expect(adopted?.status).toBe("done");
	expect(adopted?.title).toBe("feat: loose work");
	expect(adopted?.artifacts?.[0]).toMatchObject({ kind: "commit", sha });
	expect(adopted?.artifacts?.[0]?.files?.map((f) => f.path)).toEqual(["loose.ts"]);
	expect(adopted?.review?.state).toBe("unreviewed");
});

test("a commit a subagent makes during an item's window attaches to the step, not adoptedCommits", async () => {
	const store = new TodoStore(repo, SESSION);
	const todo = store.add({ title: "implement feature" });
	store.update(todo.id, { status: "in_progress" });
	await maybeAttachChangeArtifacts("w1", SESSION); // opens the work window (baseline head)

	// a subagent commits its own work directly into the shared worktree
	const sha = commitFile("impl.ts", "export const x = 1;\n", "feat: implement x");

	store.update(todo.id, { status: "done" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	await settleChangeArtifacts("w1");

	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	const item = plan.todos.find((t) => t.id === todo.id);
	expect(item?.artifacts?.some((a) => a.kind === "commit" && a.sha === sha)).toBe(true);
	expect((plan.adoptedCommits ?? []).some((a) => a.artifacts?.[0]?.sha === sha)).toBe(false);
});

test("a commit owned by a todo item is NOT adopted (no double-counting)", async () => {
	const store = new TodoStore(repo, SESSION);
	writeFileSync(join(repo, "owned.ts"), "export const b = 2;\n");
	const owned = gitCommitPaths("w1", "feat: owned step", ["owned.ts"]);
	if (!owned) throw new Error("commit failed");
	store.add({
		title: "owned step",
		artifacts: [{ kind: "commit", sha: owned.sha, label: "owned step" }],
	});
	const looseSha = commitFile("loose.ts", "export const a = 1;\n", "feat: loose work");

	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });

	const adoptedShas = (plan.adoptedCommits ?? []).map((t) => t.artifacts?.[0]?.sha);
	expect(adoptedShas).toEqual([looseSha]);
});

test("an adopted commit is reviewable by its commit:<sha> id and settles like an item", async () => {
	const sha = commitFile("loose.ts", "export const a = 1;\n", "feat: loose work");
	const id = `commit:${sha}`;

	const started = startTodoReview({ workspaceId: "w1", sessionId: SESSION, id });
	expect(started.pkg).toContain(sha.slice(0, 12));
	expect(started.reviewedSha).toBe(sha);
	expect(started.itemTitle).toBe("feat: loose work");

	const reviewing = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	expect(reviewing.adoptedCommits?.[0]?.review?.reviewing).toBe(true);

	approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id });

	const settled = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	expect(settled.adoptedCommits?.[0]?.review?.state).toBe("reviewed");
});

test("review resolution rejects a commit:<sha> outside base..HEAD or owned by an item", () => {
	const baseSha = headSha(repo);
	expect(() =>
		startTodoReview({ workspaceId: "w1", sessionId: SESSION, id: `commit:${baseSha}` }),
	).toThrow(/No TODO with id/);

	const store = new TodoStore(repo, SESSION);
	writeFileSync(join(repo, "owned.ts"), "export const b = 2;\n");
	const owned = gitCommitPaths("w1", "feat: owned step", ["owned.ts"]);
	if (!owned) throw new Error("commit failed");
	store.add({
		title: "owned step",
		artifacts: [{ kind: "commit", sha: owned.sha, label: "owned step" }],
	});
	expect(() =>
		startTodoReview({ workspaceId: "w1", sessionId: SESSION, id: `commit:${owned.sha}` }),
	).toThrow(/No TODO with id/);
});

test("review resolution rejects an abbreviated commit:<short-sha> id", () => {
	const sha = commitFile("loose.ts", "export const a = 1;\n", "feat: loose work");
	expect(() =>
		startTodoReview({ workspaceId: "w1", sessionId: SESSION, id: `commit:${sha.slice(0, 10)}` }),
	).toThrow(/No TODO with id/);
	expect(() =>
		startTodoReview({ workspaceId: "w1", sessionId: SESSION, id: `commit:${sha}` }),
	).not.toThrow();
});

test("review resolution rejects a commit past the newest-200 listCommits cap", () => {
	const oldest = commitFile("first.ts", "export const f = 0;\n", "feat: first");
	const since = Math.floor(Date.now() / 1000);
	const stream = Array.from({ length: 200 }, (_, index) => {
		const subject = `e${index + 1}\n`;
		return [
			"commit refs/heads/feature",
			`committer test <t@thinkrail.test> ${since + index + 1} +0000`,
			`data ${subject.length}`,
			subject,
			...(index === 0 ? [`from ${oldest}`] : []),
			"",
		].join("\n");
	}).join("");
	const bulk = Bun.spawnSync(["git", "-C", repo, "fast-import", "--quiet"], {
		stdin: Buffer.from(stream),
	});
	if (!bulk.success) throw new Error(`bulk commits failed: ${bulk.stderr.toString()}`);
	const newest = headSha(repo);
	expect(() =>
		startTodoReview({ workspaceId: "w1", sessionId: SESSION, id: `commit:${oldest}` }),
	).toThrow(/No TODO with id/);
	expect(() =>
		startTodoReview({ workspaceId: "w1", sessionId: SESSION, id: `commit:${newest}` }),
	).not.toThrow();
});

test.skipIf(process.platform === "win32")(
	"a HEAD read that times out leaves the work window open, so the next attach records the real head",
	async () => {
		const store = new TodoStore(repo, SESSION);
		const active = store.add({ title: "active" });
		store.update(active.id, { status: "in_progress" });
		const bin = join(dataDir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\ncase " $* " in *" --quiet HEAD "*) sleep 3;; esac\nexec ${JSON.stringify(Bun.which("git"))} "$@"\n`,
		);
		chmodSync(join(bin, "git"), 0o755);
		process.env.PATH = `${bin}${delimiter}${savedPath}`;
		setSyncGitTimeoutForTests(300);
		await maybeAttachChangeArtifacts("w1", SESSION);
		await settleChangeArtifacts("w1");
		process.env.PATH = savedPath;
		setSyncGitTimeoutForTests(undefined);
		expect(readBaselines(repo, SESSION)[active.id]).toBeUndefined();

		await maybeAttachChangeArtifacts("w1", SESSION);
		await settleChangeArtifacts("w1");
		expect(readBaselines(repo, SESSION)[active.id]?.head).toBe(headSha(repo));
	},
	20_000,
);
