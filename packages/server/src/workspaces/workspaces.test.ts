import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Workspace } from "@thinkrail/contracts";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { WORKSPACE_CONTEXT_DIR } from "@thinkrail/shared/paths";
import { setSyncGitTimeoutForTests } from "../git";
import { createWorkspace } from "./creations";
import {
	assertWorkspaceAcceptsInput,
	backfillWorkspaceActivity,
	checkWorkspaceRemoval,
	clearWorkspaceSettledOverride,
	completeInitialTerminalReservation,
	ensureWorkspaceScratchDir,
	forgetWorkspace,
	listExistingWorktrees,
	listWorkspaceRecords,
	listWorkspaces,
	openExistingWorktree,
	reclaimWorktree,
	recordWorkspaceActivity,
	recordWorkspaceHead,
	removeWorkspace,
	renameWorkspace,
	seedWorkspaceHead,
	settleWorkspace,
	setWorkspaceDiffBase,
	setWorkspacePublisher,
	setWorkspaceReview,
	setWorkspaceSubagentCeiling,
	setWorkspaceSubagentMaxConcurrent,
	setWorkspaceSubagentsOverride,
	setWorktreeDirectoryResolver,
	stageWorktreeRemoval,
	syncWorkspaceBranch,
	unsettleWorkspace,
	type WorkspaceLifecycleEvent,
} from "./workspaces";

function gitOut(cwd: string, ...args: string[]): string {
	const r = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "ignore" });
	return new TextDecoder().decode(r.stdout).trim();
}

function registeredWorktrees(cwd: string): string[] {
	return gitOut(cwd, "worktree", "list", "--porcelain")
		.split("\n")
		.filter((line) => line.startsWith("worktree "))
		.map((line) => resolve(line.slice("worktree ".length)));
}

const canSymlink = (() => {
	const probe = mkdtempSync(join(tmpdir(), "trpi-symlink-probe-"));
	try {
		symlinkSync(probe, join(probe, "link"));
		return true;
	} catch {
		return false;
	} finally {
		rmSync(probe, { recursive: true, force: true });
	}
})();

const posix = test.skipIf(process.platform === "win32");

let dataDir: string;
let repo: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;

function git(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
}

async function worktrees(projectId = "p1") {
	return (await listWorkspaces(projectId)).filter((w) => w.kind !== "default");
}

beforeEach(() => {
	dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-ws-test-")));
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
	setWorkspacePublisher(null);
	setWorktreeDirectoryResolver(null);
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
});

test("a configured worktree directory takes new managed worktrees as <root>/<slug>/<branch>", async () => {
	const root = join(dataDir, "nearby");
	setWorktreeDirectoryResolver(() => root);
	const ws = await createWorkspace("p1");
	expect(ws.worktreePath).toBe(join(root, "repo", ws.branch));
	expect(existsSync(join(ws.worktreePath, "README.md"))).toBe(true);
	expect(existsSync(join(dataDir, "worktrees"))).toBe(false);
});

test("an empty or non-absolute worktree directory falls back to the data-dir default", async () => {
	const values = [undefined, "", "  ", "relative/worktrees"];
	for (const [index, value] of values.entries()) {
		setWorktreeDirectoryResolver(() => value);
		const ws = await createWorkspace("p1");
		expect(ws.worktreePath).toBe(join(dataDir, "worktrees", "repo", `workspace-${index + 1}`));
	}
	expect(existsSync(join(dataDir, "relative"))).toBe(false);
});

test("changing the worktree directory never moves or deletes existing worktrees", async () => {
	const first = join(dataDir, "first");
	const second = join(dataDir, "second");
	setWorktreeDirectoryResolver(() => first);
	const a = await createWorkspace("p1");
	writeFileSync(join(a.worktreePath, "work.txt"), "uncommitted\n");
	setWorktreeDirectoryResolver(() => second);
	const b = await createWorkspace("p1");
	setWorktreeDirectoryResolver(null);
	const c = await createWorkspace("p1");

	expect([a, b, c].map((ws) => ws.worktreePath)).toEqual([
		join(first, "repo", "workspace-1"),
		join(second, "repo", "workspace-2"),
		join(dataDir, "worktrees", "repo", "workspace-3"),
	]);
	expect((await worktrees()).map((ws) => ws.worktreePath).sort()).toEqual(
		[a, b, c].map((ws) => ws.worktreePath).sort(),
	);
	await removeWorkspace(b.id);
	expect(existsSync(b.worktreePath)).toBe(false);
	expect(readFileSync(join(a.worktreePath, "work.txt"), "utf8")).toBe("uncommitted\n");
	expect(existsSync(join(c.worktreePath, "README.md"))).toBe(true);
});

test("a worktree directory inside a managed workspace is refused before anything is created", async () => {
	const first = await createWorkspace("p1");
	for (const root of [first.worktreePath, join(first.worktreePath, "nested")]) {
		setWorktreeDirectoryResolver(() => root);
		await expect(createWorkspace("p1")).rejects.toMatchObject({
			code: "WORKSPACE_PATH_TAKEN",
			message: expect.stringContaining("already open in ThinkRail"),
		});
	}
	expect(existsSync(join(first.worktreePath, "repo"))).toBe(false);
	expect(existsSync(join(first.worktreePath, "nested"))).toBe(false);
	expect(registeredWorktrees(repo)).toEqual([realpathSync.native(repo), first.worktreePath]);
	expect((await worktrees()).map((ws) => ws.id)).toEqual([first.id]);
});

test("a worktree directory inside a user's checkout is refused", async () => {
	const external = join(dataDir, "attached");
	git(repo, "worktree", "add", external, "-b", "feature/attached", "main");
	await openExistingWorktree("p1", external);
	for (const root of [repo, join(repo, ".worktrees"), dataDir, join(external, "worktrees")]) {
		setWorktreeDirectoryResolver(() => root);
		await expect(createWorkspace("p1")).rejects.toMatchObject({ code: "WORKSPACE_PATH_TAKEN" });
	}
	expect(existsSync(join(repo, "repo"))).toBe(false);
	expect(existsSync(join(repo, ".worktrees"))).toBe(false);
	expect(existsSync(join(external, "worktrees"))).toBe(false);
	expect(await worktrees()).toHaveLength(1);
});

test.skipIf(!canSymlink)(
	"a worktree directory reached through a symlink is checked at its real location",
	async () => {
		const first = await createWorkspace("p1");
		const alias = join(dataDir, "alias");
		symlinkSync(first.worktreePath, alias);
		setWorktreeDirectoryResolver(() => join(alias, "worktrees"));
		await expect(createWorkspace("p1")).rejects.toMatchObject({ code: "WORKSPACE_PATH_TAKEN" });
		expect(existsSync(join(first.worktreePath, "worktrees"))).toBe(false);
	},
);

test("the default worktree root stays usable inside a user's checkout, such as a home-folder repo", async () => {
	git(dataDir, "init", "-b", "main");
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([
			{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 },
			{ id: "p0", name: "home", path: dataDir, slug: "home", lastOpened: 0 },
		]),
	);
	for (const configured of [undefined, join(dataDir, "worktrees")]) {
		setWorktreeDirectoryResolver(() => configured);
		const ws = await createWorkspace("p1");
		expect(ws.worktreePath.startsWith(join(dataDir, "worktrees", "repo"))).toBe(true);
	}
});

test("createWorkspace cuts a fresh branch from baseRef and records it as the base", async () => {
	git(repo, "branch", "feature/base");
	git(repo, "switch", "feature/base");
	writeFileSync(join(repo, "feature.txt"), "feature\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "feature commit");
	git(repo, "switch", "main");
	const baseSha = gitOut(repo, "rev-parse", "feature/base");

	const ws = await createWorkspace("p1", undefined, "feature/base");
	expect(ws.baseBranch).toBe("feature/base");
	expect(ws.initialTerminalPending).toBe(true);
	expect(gitOut(ws.worktreePath, "rev-parse", "HEAD")).toBe(baseSha);
	expect(gitOut(ws.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
	expect(ws.branch).not.toBe("feature/base");
});

test("a relative data dir still creates and records a managed worktree at one absolute path", async () => {
	process.env.THINKRAIL_DATA_DIR = relative(process.cwd(), dataDir);
	const ws = await createWorkspace("p1");

	expect(ws.worktreePath).toBe(join(dataDir, "worktrees", "repo", ws.branch));
	expect(gitOut(ws.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
	expect(existsSync(join(ws.worktreePath, WORKSPACE_CONTEXT_DIR, ".gitignore"))).toBe(true);
	expect(listWorkspaceRecords("p1").find((w) => w.id === ws.id)?.worktreePath).toBe(
		ws.worktreePath,
	);
});

test("the retired eligibility marker never gains initial-terminal provisioning on read", async () => {
	const ws = await createWorkspace("p1");
	const file = join(dataDir, "workspaces.json");
	const records = JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>;
	const record = records.find((candidate) => candidate.id === ws.id);
	if (!record) throw new Error("missing workspace record");
	delete record.initialTerminalPending;
	record.initialTerminalEligible = true;
	writeFileSync(file, JSON.stringify(records));

	expect(listWorkspaceRecords("p1").find((candidate) => candidate.id === ws.id)).not.toHaveProperty(
		"initialTerminalPending",
	);
	expect(
		(await listWorkspaces("p1")).find((candidate) => candidate.id === ws.id),
	).not.toHaveProperty("initialTerminalPending");
});

test("completing initial-terminal reservation clears the durable marker exactly once", async () => {
	const workspace = await createWorkspace("p1");
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	const completed = completeInitialTerminalReservation(workspace.id);
	const repeated = completeInitialTerminalReservation(workspace.id);

	expect(completed).not.toHaveProperty("initialTerminalPending");
	expect(repeated).not.toHaveProperty("initialTerminalPending");
	expect(events).toEqual([{ kind: "updated", workspace: completed }]);
	expect(
		listWorkspaceRecords("p1").find((candidate) => candidate.id === workspace.id),
	).not.toHaveProperty("initialTerminalPending");
});

test("createWorkspace branches off a locally-present remote ref without a network fetch", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "fetch", "origin");
	const originSha = gitOut(repo, "rev-parse", "origin/main");

	const ws = await createWorkspace("p1", undefined, "origin/main");
	expect(ws.baseBranch).toBe("origin/main");
	expect(gitOut(ws.worktreePath, "rev-parse", "HEAD")).toBe(originSha);
	expect(gitOut(ws.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
});

test("createWorkspace checks out the remote-tracking ref, not a local branch of the same name", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "fetch", "origin");
	const originSha = gitOut(repo, "rev-parse", "refs/remotes/origin/main");

	writeFileSync(join(repo, "decoy.md"), "decoy\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "decoy");
	git(repo, "update-ref", "refs/heads/origin/main", "HEAD");
	expect(gitOut(repo, "rev-parse", "refs/heads/origin/main")).not.toBe(originSha);

	const ws = await createWorkspace("p1", undefined, "origin/main");

	expect(ws.baseBranch).toBe("origin/main");
	expect(gitOut(ws.worktreePath, "rev-parse", "HEAD")).toBe(originSha);
});

posix(
	"a remote list that times out fails createWorkspace instead of checking out a local decoy",
	async () => {
		const remoteRepo = join(dataDir, "remote.git");
		git(repo, "init", "--bare", remoteRepo);
		git(repo, "remote", "add", "origin", remoteRepo);
		git(repo, "push", "origin", "main");
		git(repo, "fetch", "origin");
		writeFileSync(join(repo, "decoy.md"), "decoy\n");
		git(repo, "add", "-A");
		git(repo, "commit", "-m", "decoy");
		git(repo, "update-ref", "refs/heads/origin/main", "HEAD");

		setSyncGitTimeoutForTests(2_000);
		const create = withGitWrapper('case " $* " in *" remote ") sleep 30;; esac', () =>
			createWorkspace("p1", undefined, "origin/main"),
		).finally(() => setSyncGitTimeoutForTests(undefined));

		await expect(create).rejects.toThrow(/^Could not list the remotes: timed out/);
		expect(existsSync(join(dataDir, "worktrees", "repo"))).toBe(false);
		expect(await worktrees()).toHaveLength(0);
	},
);

test("createWorkspace fails with git's own words when the base fetch fails", async () => {
	git(repo, "remote", "add", "origin", join(dataDir, "missing.git"));

	const create = createWorkspace("p1", undefined, "origin/main");

	await expect(create).rejects.toThrow(/Could not fetch origin\/main/);
	await expect(create).rejects.toThrow(/does not appear to be a git repository/);
	expect(existsSync(join(dataDir, "worktrees", "repo"))).toBe(false);
	expect(await worktrees()).toHaveLength(0);
});

test("createWorkspace names the refspec when a fetch succeeds without landing the ref", async () => {
	const remoteRepo = join(dataDir, "narrow.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "push", "origin", "main:release");
	git(repo, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
	git(repo, "update-ref", "-d", "refs/remotes/origin/release");

	const message = await createWorkspace("p1", undefined, "origin/release").then(
		() => "resolved",
		(error: Error) => error.message,
	);

	expect(message).toContain("check remote.origin.fetch");
	expect(message).not.toContain("FETCH_HEAD");
	expect(await worktrees()).toHaveLength(0);
});

test("createWorkspace leaves the new branch with no upstream", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "fetch", "origin");

	const ws = await createWorkspace("p1", undefined, "origin/main");
	expect(gitOut(repo, "config", "--get", `branch.${ws.branch}.merge`)).toBe("");
	expect(gitOut(repo, "config", "--get", `branch.${ws.branch}.remote`)).toBe("");
	expect(gitOut(ws.worktreePath, "rev-parse", "HEAD")).toBe(
		gitOut(repo, "rev-parse", "origin/main"),
	);
});

test("listExistingWorktrees shows unattached branch and detached checkouts only", async () => {
	const external = join(dataDir, "existing auth checkout");
	git(repo, "worktree", "add", external, "-b", "feature/auth", "main");
	const detached = join(dataDir, "detached checkout");
	git(repo, "worktree", "add", "--detach", detached, "main");
	const managed = await createWorkspace("p1");

	const candidates = await listExistingWorktrees("p1");
	expect(candidates).toContainEqual({
		path: external,
		branch: "feature/auth",
		status: "available",
	});
	expect(candidates).toContainEqual({ path: detached, status: "detached" });
	expect(candidates.some((candidate) => candidate.path === repo)).toBe(false);
	expect(candidates.some((candidate) => candidate.path === managed.worktreePath)).toBe(false);
});

test("openExistingWorktree adopts idempotently and removal never reclaims the checkout", async () => {
	const external = join(dataDir, "existing auth checkout");
	git(repo, "worktree", "add", external, "-b", "feature/auth", "main");
	writeFileSync(join(external, "staged.txt"), "keep staged\n");
	git(external, "add", "staged.txt");
	writeFileSync(join(external, "README.md"), "# repo\nkeep unstaged\n");
	writeFileSync(join(external, "uncommitted.txt"), "keep untracked\n");
	const before = {
		status: gitOut(external, "status", "--porcelain=v1", "-z"),
		branch: gitOut(external, "symbolic-ref", "--short", "HEAD"),
		head: gitOut(external, "rev-parse", "HEAD"),
		registry: gitOut(repo, "worktree", "list", "--porcelain", "-z"),
	};
	const expectCheckoutUnchanged = () => {
		expect(gitOut(external, "status", "--porcelain=v1", "-z")).toBe(before.status);
		expect(gitOut(external, "symbolic-ref", "--short", "HEAD")).toBe(before.branch);
		expect(gitOut(external, "rev-parse", "HEAD")).toBe(before.head);
		expect(gitOut(repo, "worktree", "list", "--porcelain", "-z")).toBe(before.registry);
	};
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	const workspace = await openExistingWorktree("p1", external);
	expect(workspace).toMatchObject({
		projectId: "p1",
		kind: "external",
		name: "existing auth checkout",
		branch: "feature/auth",
		worktreePath: external,
		baseBranch: "main",
		renamed: true,
		initialTerminalPending: true,
	});
	expect(events).toEqual([{ kind: "created", workspace }]);
	expect(await listExistingWorktrees("p1")).toHaveLength(0);
	expectCheckoutUnchanged();

	expect((await openExistingWorktree("p1", external)).id).toBe(workspace.id);
	expect(events).toHaveLength(1);
	expect(() => renameWorkspace(workspace.id, "hands off")).toThrow(
		"An existing worktree cannot be renamed by ThinkRail",
	);

	await removeWorkspace(workspace.id);
	expect(listWorkspaceRecords("p1").some((candidate) => candidate.id === workspace.id)).toBe(false);
	expect(readFileSync(join(external, "uncommitted.txt"), "utf8")).toBe("keep untracked\n");
	expectCheckoutUnchanged();
	expect(gitOut(repo, "show-ref", "--verify", "refs/heads/feature/auth")).not.toBe("");
});

test("openExistingWorktree rejects detached and unrelated paths", async () => {
	const detached = join(dataDir, "detached checkout");
	git(repo, "worktree", "add", "--detach", detached, "main");
	await expect(openExistingWorktree("p1", detached)).rejects.toThrow(
		"Detached HEAD worktrees cannot be opened; create a branch first",
	);

	const unrelated = join(dataDir, "unrelated");
	mkdirSync(unrelated);
	await expect(openExistingWorktree("p1", unrelated)).rejects.toThrow(
		"The selected path is not a registered worktree of this project",
	);
});

test("existing worktrees represented by another project are rejected before its Default exists", async () => {
	const external = join(dataDir, "existing auth checkout");
	git(repo, "worktree", "add", external, "-b", "feature/auth", "main");
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([
			{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 },
			{ id: "p2", name: "external", path: external, slug: "external", lastOpened: 2 },
		]),
	);
	expect(listWorkspaceRecords("p2")).toHaveLength(0);
	expect((await listExistingWorktrees("p1")).some((candidate) => candidate.path === external)).toBe(
		false,
	);
	await expect(openExistingWorktree("p1", external)).rejects.toThrow(
		"This worktree is already open under another ThinkRail project",
	);
});

test("external workspace branch metadata converges on refresh and list", async () => {
	const external = join(dataDir, "existing auth checkout");
	git(repo, "worktree", "add", external, "-b", "feature/auth", "main");
	const workspace = await openExistingWorktree("p1", external);
	await listWorkspaces("p1");
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	git(external, "switch", "-c", "feature/live");
	syncWorkspaceBranch(workspace.id);
	expect(events).toEqual([
		{
			kind: "updated",
			workspace: { ...workspace, branch: "feature/live" },
		},
	]);

	events.length = 0;
	git(external, "switch", "-c", "feature/list-refresh");
	const listed = (await listWorkspaces("p1")).find((candidate) => candidate.id === workspace.id);
	expect(listed?.branch).toBe("feature/list-refresh");
	expect(listed?.name).toBe("existing auth checkout");
	expect(listed?.baseBranch).toBe("main");
	expect(events).toHaveLength(1);

	events.length = 0;
	rmSync(external, { recursive: true, force: true });
	syncWorkspaceBranch(workspace.id);
	expect(events).toHaveLength(0);
	expect(
		listWorkspaceRecords("p1").find((candidate) => candidate.id === workspace.id)?.branch,
	).toBe("feature/list-refresh");
});

async function withGitWrapper<T>(script: string, run: () => T | Promise<T>): Promise<T> {
	const bin = join(dataDir, "wrapped-bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\nexec "${Bun.which("git")}" "$@"\n`);
	chmodSync(join(bin, "git"), 0o755);
	const path = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${path ?? ""}`;
	try {
		return await run();
	} finally {
		if (path === undefined) delete process.env.PATH;
		else process.env.PATH = path;
	}
}

posix(
	"a git that hangs reading the branch keeps the stored Default branch instead of saving HEAD",
	async () => {
		const [stored] = await listWorkspaces("p1");
		expect(stored?.branch).toBe("main");
		const events: WorkspaceLifecycleEvent[] = [];
		setWorkspacePublisher((event) => events.push(event));

		const hang = 'case "$*" in *symbolic-ref*) sleep 30;; esac';
		setSyncGitTimeoutForTests(2_000);
		const listed = await withGitWrapper(hang, async () => {
			const result = await listWorkspaces("p1", { includeDiffStats: false });
			syncWorkspaceBranch(stored?.id ?? "");
			return result;
		}).finally(() => setSyncGitTimeoutForTests(undefined));

		expect(listed.find((w) => w.id === stored?.id)?.branch).toBe("main");
		expect(events).toHaveLength(0);
		const record = listWorkspaceRecords("p1").find((w) => w.id === stored?.id);
		expect(record?.branch).toBe("main");
		expect(record?.baseBranch).toBe(stored?.baseBranch ?? "");
	},
);

test("createWorkspace seeds a self-ignoring .thinkrail/context scratch dir kept out of git", async () => {
	const ws = await createWorkspace("p1");
	const gitignore = join(ws.worktreePath, ".thinkrail", "context", ".gitignore");
	expect(existsSync(gitignore)).toBe(true);
	expect(readFileSync(gitignore, "utf8")).toBe("*\n");

	writeFileSync(join(ws.worktreePath, ".thinkrail", "context", "TASK-x.md"), "scratch\n");
	expect(gitOut(ws.worktreePath, "check-ignore", ".thinkrail/context/TASK-x.md")).toBe(
		".thinkrail/context/TASK-x.md",
	);
	expect(gitOut(ws.worktreePath, "status", "--porcelain")).not.toContain(".thinkrail");
});

test("ensureWorkspaceScratchDir never clobbers an existing .gitignore (the Default workspace is the user's repo)", async () => {
	const contextDir = join(repo, ".thinkrail", "context");
	mkdirSync(contextDir, { recursive: true });
	const gitignore = join(contextDir, ".gitignore");
	writeFileSync(gitignore, "# mine\n!keep.md\n");

	const def = (await listWorkspaces("p1")).find((w) => w.kind === "default");
	expect(def?.worktreePath).toBe(repo);
	if (def) ensureWorkspaceScratchDir(def);

	expect(readFileSync(gitignore, "utf8")).toBe("# mine\n!keep.md\n");

	rmSync(gitignore);
	if (def) ensureWorkspaceScratchDir(def);
	expect(readFileSync(gitignore, "utf8")).toBe("*\n");
});

test("createWorkspace marks a user-named workspace renamed; an auto-named one stays eligible", async () => {
	const auto = await createWorkspace("p1");
	expect(auto.name).toBe("workspace-1");
	expect(auto.renamed).toBeUndefined();

	const named = await createWorkspace("p1", "My Feature");
	expect(named.name).toBe("My Feature");
	expect(named.branch).toBe("my-feature");
	expect(named.renamed).toBe(true);
});

test("renameWorkspace moves the branch in place: record + git follow, the worktree dir does not", async () => {
	const ws = await createWorkspace("p1");
	setWorkspaceReview(ws.id, { kind: "pull-request", number: 8, state: "merged" }, ws.branch);
	const renamed = renameWorkspace(ws.id, "add login flow", { branch: "add login flow" }).workspace;

	expect(renamed.name).toBe("add login flow");
	expect(renamed.branch).toBe("add-login-flow");
	expect(renamed.renamed).toBe(true);
	expect(renamed.review).toBeUndefined();
	expect(renamed.worktreePath).toBe(ws.worktreePath);
	expect(gitOut(ws.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe("add-login-flow");
	expect(gitOut(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads")).not.toContain(
		"workspace-1",
	);
	expect((await worktrees())[0]?.name).toBe("add login flow");
	expect((await worktrees())[0]?.branch).toBe("add-login-flow");
});

test("renameWorkspace without a branch slug changes only the display name", async () => {
	const ws = await createWorkspace("p1");
	const sibling = await createWorkspace("p1", undefined, ws.branch);
	git(repo, "branch", "release");
	setWorkspaceDiffBase(ws.id, "release");
	git(repo, "update-ref", `refs/remotes/origin/${ws.branch}`, "HEAD");
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	const renamed = renameWorkspace(ws.id, "Published Workspace").workspace;

	expect(renamed).toMatchObject({
		name: "Published Workspace",
		branch: ws.branch,
		worktreePath: ws.worktreePath,
		baseBranch: ws.baseBranch,
		diffBase: "release",
		renamed: true,
	});
	expect(gitOut(ws.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
	expect(gitOut(repo, "rev-parse", `refs/heads/${ws.branch}`)).toBe(
		gitOut(ws.worktreePath, "rev-parse", "HEAD"),
	);
	expect(events).toEqual([{ kind: "updated", workspace: renamed }]);
	const listed = await worktrees();
	expect(listed.find((workspace) => workspace.id === ws.id)).toMatchObject(renamed);
	expect(listed.find((workspace) => workspace.id === sibling.id)?.baseBranch).toBe(ws.branch);
});

test.each([
	["origin with upstream", "origin", true],
	["origin without upstream", "origin", false],
	["fork/team with upstream", "fork/team", true],
	["fork/team without upstream", "fork/team", false],
])("published workspace branches keep their Git identity (%s)", async (_case, remote, upstream) => {
	const ws = await createWorkspace("p1");
	const sibling = await createWorkspace("p1", undefined, ws.branch);
	const remoteRepo = join(dataDir, "published.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", remote, remoteRepo);
	git(ws.worktreePath, "push", ...(upstream ? ["--set-upstream"] : []), remote, ws.branch);
	git(repo, "config", "push.default", "simple");
	const tracking = gitOut(repo, "config", "--get-regexp", `^branch\\.${ws.branch}\\.`);
	const review = { kind: "pull-request", number: 8, state: "open" } as const;
	setWorkspaceReview(ws.id, review, ws.branch);
	setWorkspaceDiffBase(ws.id, ws.branch);
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	const { workspace, branchKept } = renameWorkspace(ws.id, "Published Workspace", {
		branch: "new-task-name",
		by: "s1",
	});

	expect(gitOut(ws.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe(ws.branch);
	expect(branchKept).toBe("published");
	expect(workspace).toMatchObject({
		name: "Published Workspace",
		branch: ws.branch,
		worktreePath: ws.worktreePath,
		baseBranch: ws.baseBranch,
		diffBase: ws.branch,
		renamed: true,
		review,
	});
	expect(workspace.branchNamePending).toBeUndefined();
	expect(events).toEqual([{ kind: "updated", workspace }]);
	expect(listWorkspaceRecords("p1").find((row) => row.id === sibling.id)?.baseBranch).toBe(
		ws.branch,
	);
	expect(gitOut(repo, "config", "--get-regexp", `^branch\\.${ws.branch}\\.`)).toBe(tracking);
	expect(gitOut(repo, "show-ref", "--verify", "refs/heads/new-task-name")).toBe("");
	git(ws.worktreePath, "commit", "--allow-empty", "-m", "after naming");
	if (upstream) git(ws.worktreePath, "push");
	else git(ws.worktreePath, "push", remote, ws.branch);
	expect(gitOut(remoteRepo, "rev-parse", `refs/heads/${ws.branch}`)).toBe(
		gitOut(ws.worktreePath, "rev-parse", "HEAD"),
	);
});

test("published workspace branches keep an upstream whose tracking ref was pruned", async () => {
	const ws = await createWorkspace("p1");
	const remoteRepo = join(dataDir, "published.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(ws.worktreePath, "push", "--set-upstream", "origin", ws.branch);
	git(repo, "update-ref", "-d", `refs/remotes/origin/${ws.branch}`);

	const { workspace, branchKept } = renameWorkspace(ws.id, "Keep upstream", {
		branch: "keep-upstream",
		by: "s1",
	});

	expect(gitOut(ws.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe(ws.branch);
	expect(branchKept).toBe("published");
	expect(workspace).toMatchObject({ name: "Keep upstream", branch: ws.branch, renamed: true });
	expect(workspace.branchNamePending).toBeUndefined();
	expect(gitOut(repo, "config", `branch.${ws.branch}.merge`)).toBe(`refs/heads/${ws.branch}`);
});

test("published workspace branches keep an upstream with a different branch name", async () => {
	const ws = await createWorkspace("p1");
	const remoteRepo = join(dataDir, "published.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(ws.worktreePath, "push", "--set-upstream", "origin", "HEAD:refs/heads/already-published");

	const { workspace, branchKept } = renameWorkspace(ws.id, "Keep destination", {
		branch: "keep-destination",
	});

	expect(workspace.branch).toBe(ws.branch);
	expect(branchKept).toBe("published");
	expect(gitOut(repo, "config", `branch.${ws.branch}.merge`)).toBe("refs/heads/already-published");
});

test("a remote branch with only the same basename does not prevent workspace naming", async () => {
	const ws = await createWorkspace("p1");
	const remoteRepo = join(dataDir, "published.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(ws.worktreePath, "push", "origin", `HEAD:refs/heads/feature/${ws.branch}`);

	const { workspace, branchKept } = renameWorkspace(ws.id, "Local task", { branch: "local-task" });

	expect(branchKept).toBeUndefined();
	expect(workspace.branch).toBe("local-task");
	expect(gitOut(ws.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe("local-task");
});

test.each(["teammate", "squashed workspace"])(
	"a fetched same-name branch from a %s does not prevent workspace naming",
	async (source) => {
		const remoteRepo = join(dataDir, "origin.git");
		git(repo, "init", "--bare", "-b", "main", remoteRepo);
		git(repo, "remote", "add", "origin", remoteRepo);
		git(repo, "push", "origin", "main");
		const other = join(dataDir, "other");
		git(dataDir, "clone", remoteRepo, other);
		git(other, "config", "user.name", "other");
		git(other, "config", "user.email", "other@thinkrail.test");
		git(other, "config", "commit.gpgsign", "false");
		git(other, "switch", "-c", "workspace-1");
		writeFileSync(join(other, "other.txt"), "other workspace\n");
		git(other, "add", "other.txt");
		git(other, "commit", "-m", "other workspace");
		git(other, "push", "origin", "workspace-1");
		git(repo, "fetch", "origin", "--", "workspace-1");
		if (source === "squashed workspace") {
			git(repo, "merge", "--squash", "origin/workspace-1");
			git(repo, "commit", "-m", "squash the previous workspace");
		}
		const ws = await createWorkspace("p1");
		git(ws.worktreePath, "fetch", "origin", "--", ws.branch);
		const previousRemote = gitOut(remoteRepo, "rev-parse", `refs/heads/${ws.branch}`);

		const { workspace, branchKept } = renameWorkspace(ws.id, "Fix login", {
			branch: "fix-login",
			by: "s1",
		});

		expect(ws.branch).toBe("workspace-1");
		expect(branchKept).toBeUndefined();
		expect(workspace.branch).toBe("fix-login");
		expect(workspace.branchNamePending).toBeUndefined();
		git(ws.worktreePath, "commit", "--allow-empty", "-m", "my work");
		git(ws.worktreePath, "push", "--set-upstream", "origin", workspace.branch);
		expect(gitOut(remoteRepo, "rev-parse", `refs/heads/${ws.branch}`)).toBe(previousRemote);
		expect(gitOut(remoteRepo, "rev-parse", "refs/heads/fix-login")).toBe(
			gitOut(ws.worktreePath, "rev-parse", "HEAD"),
		);
	},
);

test.each(["--depth=1", "--single-branch"])(
	"an upstream pushed from a %s clone keeps the workspace branch without a tracking ref",
	async (cloneOption) => {
		const remoteRepo = join(dataDir, "origin.git");
		git(repo, "init", "--bare", "-b", "main", remoteRepo);
		git(repo, "push", remoteRepo, "main");
		const clone = join(dataDir, "clone");
		git(dataDir, "clone", cloneOption, pathToFileURL(remoteRepo).href, clone);
		git(clone, "config", "user.name", "test");
		git(clone, "config", "user.email", "t@thinkrail.test");
		git(clone, "config", "commit.gpgsign", "false");
		git(clone, "config", "push.default", "simple");
		writeFileSync(
			join(dataDir, "projects.json"),
			JSON.stringify([{ id: "p1", name: "repo", path: clone, slug: "repo", lastOpened: 1 }]),
		);
		const ws = await createWorkspace("p1");
		git(ws.worktreePath, "push", "--set-upstream", "origin", ws.branch);
		expect(gitOut(clone, "for-each-ref", "--format=%(upstream)", `refs/heads/${ws.branch}`)).toBe(
			"",
		);
		expect(gitOut(clone, "show-ref", "--verify", `refs/remotes/origin/${ws.branch}`)).toBe("");

		const { workspace, branchKept } = renameWorkspace(ws.id, "Fix login", {
			branch: "fix-login",
			by: "s1",
		});

		expect(branchKept).toBe("published");
		expect(workspace.branch).toBe(ws.branch);
		expect(workspace.branchNamePending).toBeUndefined();
		expect(gitOut(clone, "config", `branch.${ws.branch}.remote`)).toBe("origin");
		expect(gitOut(clone, "config", `branch.${ws.branch}.merge`)).toBe(`refs/heads/${ws.branch}`);
		git(ws.worktreePath, "commit", "--allow-empty", "-m", "after naming");
		git(ws.worktreePath, "push");
		expect(gitOut(remoteRepo, "rev-parse", `refs/heads/${ws.branch}`)).toBe(
			gitOut(ws.worktreePath, "rev-parse", "HEAD"),
		);
	},
);

test.each([
	["base", false],
	["own commit", true],
])(
	"a branch pushed without an upstream at its %s keeps its name after local commits",
	async (_case, ownCommit) => {
		const ws = await createWorkspace("p1");
		const remoteRepo = join(dataDir, "published.git");
		git(repo, "init", "--bare", remoteRepo);
		git(repo, "remote", "add", "origin", remoteRepo);
		if (ownCommit) git(ws.worktreePath, "commit", "--allow-empty", "-m", "published work");
		git(ws.worktreePath, "push", "origin", ws.branch);
		git(ws.worktreePath, "commit", "--allow-empty", "-m", "local work");

		const { workspace, branchKept } = renameWorkspace(ws.id, "Keep publication", {
			branch: "keep-publication",
			by: "s1",
		});

		expect(branchKept).toBe("published");
		expect(workspace.branch).toBe(ws.branch);
		expect(workspace.branchNamePending).toBeUndefined();
		expect(gitOut(repo, "config", "--get", `branch.${ws.branch}.remote`)).toBe("");
		git(ws.worktreePath, "push", "origin", ws.branch);
	},
);

test.each(["remote", "merge"])(
	"a branch with only upstream %s configured is still unpublished",
	async (key) => {
		const ws = await createWorkspace("p1");
		git(
			repo,
			"config",
			`branch.${ws.branch}.${key}`,
			key === "remote" ? "origin" : "refs/heads/main",
		);

		const { workspace, branchKept } = renameWorkspace(ws.id, "Local task", {
			branch: "local-task",
		});

		expect(branchKept).toBeUndefined();
		expect(workspace.branch).toBe("local-task");
	},
);

test("missing promised history keeps the branch unverified without fetching it", async () => {
	const ws = await createWorkspace("p1");
	const remoteRepo = join(dataDir, "published.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(ws.worktreePath, "commit", "--allow-empty", "-m", "published work");
	git(ws.worktreePath, "push", "origin", ws.branch);
	const published = gitOut(ws.worktreePath, "rev-parse", "HEAD");
	git(ws.worktreePath, "commit", "--allow-empty", "-m", "local work");
	git(repo, "config", "core.repositoryformatversion", "1");
	git(repo, "config", "extensions.partialClone", "origin");
	git(repo, "config", "remote.origin.promisor", "true");
	rmSync(join(repo, ".git", "objects", published.slice(0, 2), published.slice(2)));

	const { workspace, branchKept } = renameWorkspace(ws.id, "Named safely", {
		branch: "named-safely",
		by: "s1",
	});

	expect(branchKept).toBe("unverified");
	expect(workspace).toMatchObject({
		name: "Named safely",
		branch: ws.branch,
		renamed: true,
		branchNamePending: "s1",
	});
	const missing = Bun.spawnSync(
		["git", "-C", ws.worktreePath, "--no-lazy-fetch", "cat-file", "-e", published],
		{ stdout: "ignore", stderr: "ignore" },
	);
	expect(missing.success).toBe(false);
	git(ws.worktreePath, "cat-file", "-e", published);
	const retried = renameWorkspace(ws.id, workspace.name, { branch: "named-safely", by: "s1" });
	expect(retried.branchKept).toBe("published");
	expect(retried.workspace.branch).toBe(ws.branch);
	expect(retried.workspace.branchNamePending).toBeUndefined();
});

test.skipIf(process.platform === "win32").each(["for-each-ref", "remote", "config"])(
	"an unreadable publication check (%s) keeps the branch and allows a later retry",
	async (command) => {
		const ws = await createWorkspace("p1");
		const { workspace, branchKept } = await withGitWrapper(
			`if [ "$3" = "${command}" ]; then exit 1; fi`,
			() => renameWorkspace(ws.id, "Named safely", { branch: "named-safely", by: "s1" }),
		);

		expect(branchKept).toBe("unverified");
		expect(workspace).toMatchObject({
			name: "Named safely",
			branch: ws.branch,
			renamed: true,
			branchNamePending: "s1",
		});
		expect(gitOut(ws.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe(ws.branch);
		const retried = renameWorkspace(ws.id, workspace.name, { branch: "named-safely", by: "s1" });
		expect(retried.branchKept).toBeUndefined();
		expect(retried.workspace.branch).toBe("named-safely");
		expect(retried.workspace.branchNamePending).toBeUndefined();
	},
);

posix("a Git without --no-lazy-fetch still names past an unrelated same-name branch", async () => {
	const remoteRepo = join(dataDir, "origin.git");
	git(repo, "init", "--bare", "-b", "main", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	const teammate = gitOut(
		repo,
		"commit-tree",
		"-m",
		"teammate work",
		`${gitOut(repo, "rev-parse", "HEAD")}^{tree}`,
	);
	git(repo, "push", "origin", `${teammate}:refs/heads/workspace-1`);
	const ws = await createWorkspace("p1");
	git(ws.worktreePath, "fetch", "origin", "--", ws.branch);

	const { workspace, branchKept } = await withGitWrapper(
		'if [ "$3" = --no-lazy-fetch ]; then echo "unknown option: --no-lazy-fetch" >&2; exit 129; fi',
		() => renameWorkspace(ws.id, "Fix login", { branch: "fix-login", by: "s1" }),
	);

	expect(ws.branch).toBe("workspace-1");
	expect(branchKept).toBeUndefined();
	expect(workspace.branch).toBe("fix-login");
});

posix("an unreadable publication ancestry keeps the branch and allows a later retry", async () => {
	const ws = await createWorkspace("p1");
	const remoteRepo = join(dataDir, "published.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(ws.worktreePath, "push", "origin", ws.branch);
	git(ws.worktreePath, "commit", "--allow-empty", "-m", "local work");
	const { workspace, branchKept } = await withGitWrapper(
		'if [ "$3" = rev-list ]; then exit 1; fi',
		() => renameWorkspace(ws.id, "Named safely", { branch: "named-safely", by: "s1" }),
	);

	expect(branchKept).toBe("unverified");
	expect(workspace).toMatchObject({
		name: "Named safely",
		branch: ws.branch,
		renamed: true,
		branchNamePending: "s1",
	});
	const retried = renameWorkspace(ws.id, workspace.name, { branch: "named-safely", by: "s1" });
	expect(retried.branchKept).toBe("published");
	expect(retried.workspace.branch).toBe(ws.branch);
	expect(retried.workspace.branchNamePending).toBeUndefined();
});

posix(
	"a publication read timeout still names the workspace without moving its branch",
	async () => {
		const ws = await createWorkspace("p1");
		setSyncGitTimeoutForTests(100);
		const { workspace, branchKept } = await withGitWrapper(
			'if [ "$3" = for-each-ref ]; then sleep 1; fi',
			() => renameWorkspace(ws.id, "Named safely", { branch: "named-safely", by: "s1" }),
		).finally(() => setSyncGitTimeoutForTests(undefined));

		expect(branchKept).toBe("unverified");
		expect(workspace).toMatchObject({ name: "Named safely", branch: ws.branch, renamed: true });
		expect(workspace.branchNamePending).toBe("s1");
		expect(gitOut(ws.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe(ws.branch);
	},
);

test("renameWorkspace keeps any-script display names and derives the branch only from the slug", async () => {
	const ws = await createWorkspace("p1");
	const renamed = renameWorkspace(ws.id, "Ревью #567: Добавить зум", {
		branch: "Review 567 add zoom",
	}).workspace;
	expect(renamed).toMatchObject({
		name: "Ревью #567: Добавить зум",
		branch: "review-567-add-zoom",
		renamed: true,
	});
	expect(gitOut(ws.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe("review-567-add-zoom");

	const other = await createWorkspace("p1");
	const kept = renameWorkspace(other.id, "Только имя", { branch: "Ёжик" }).workspace;
	expect(kept).toMatchObject({ name: "Только имя", branch: other.branch, renamed: true });
});

test("renameWorkspace suffixes on collision with an existing branch", async () => {
	git(repo, "branch", "add-login-flow");
	const ws = await createWorkspace("p1");
	const renamed = renameWorkspace(ws.id, "add login flow", { branch: "add login flow" }).workspace;
	expect(renamed.branch).toBe("add-login-flow-2");
	expect(renamed.name).toBe("add login flow");
});

test("renameWorkspace re-points siblings basing their diff on the old branch", async () => {
	const first = await createWorkspace("p1");
	const dependent = await createWorkspace("p1", "on top", first.branch);
	expect(dependent.baseBranch).toBe(first.branch);

	renameWorkspace(first.id, "core work", { branch: "core work" });
	const after = await listWorkspaces("p1");
	expect(after.find((w) => w.id === dependent.id)?.baseBranch).toBe("core-work");
	expect(after.find((w) => w.id === first.id)?.branch).toBe("core-work");
});

test("setWorkspaceSubagentsOverride persists explicit values and null restores inheritance", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));
	const ws = await createWorkspace("p1");

	expect(ws.subagentsOverride).toBeUndefined();
	expect(setWorkspaceSubagentsOverride(ws.id, "on").subagentsOverride).toBe("on");
	expect(listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.subagentsOverride).toBe("on");
	expect(events.at(-1)).toMatchObject({
		kind: "updated",
		workspace: { id: ws.id, subagentsOverride: "on" },
	});
	expect(setWorkspaceSubagentsOverride(ws.id, "off").subagentsOverride).toBe("off");
	expect(setWorkspaceSubagentsOverride(ws.id, null).subagentsOverride).toBeUndefined();
	expect(
		listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.subagentsOverride,
	).toBeUndefined();
});

test("setWorkspaceSubagentsOverride rejects unknown workspaces and values outside the wire union", async () => {
	const ws = await createWorkspace("p1");
	expect(() => setWorkspaceSubagentsOverride("missing", "on")).toThrow(
		"Unknown workspace: missing",
	);
	expect(() => setWorkspaceSubagentsOverride(ws.id, "sometimes" as "on")).toThrow(
		"Invalid subagent override",
	);
});

test("setWorkspaceSubagentCeiling persists and broadcasts field overrides; null clears and a bad patch changes nothing", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));
	const ws = await createWorkspace("p1");
	const stored = () =>
		listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.subagentCeilingOverride;

	setWorkspaceSubagentCeiling(ws.id, { access: "read-only", backgroundCommands: false });
	expect(stored()).toEqual({ access: "read-only", backgroundCommands: false });
	expect(events.at(-1)).toMatchObject({
		kind: "updated",
		workspace: { id: ws.id, subagentCeilingOverride: { access: "read-only" } },
	});
	expect(() => setWorkspaceSubagentCeiling(ws.id, { access: null, maxDepth: 0 })).toThrow(
		"Invalid subagent ceiling value for maxDepth",
	);
	expect(stored()).toEqual({ access: "read-only", backgroundCommands: false });
	setWorkspaceSubagentCeiling(ws.id, { access: null, backgroundCommands: null });
	expect(stored()).toBeUndefined();
	expect(() => setWorkspaceSubagentCeiling("missing", { access: "edit" })).toThrow(
		"Unknown workspace: missing",
	);
});

test("setWorkspaceSubagentMaxConcurrent persists a limit, null restores inheritance, bad values reject", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));
	const ws = await createWorkspace("p1");
	const stored = () =>
		listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.subagentMaxConcurrentOverride;

	expect(setWorkspaceSubagentMaxConcurrent(ws.id, 7).subagentMaxConcurrentOverride).toBe(7);
	expect(stored()).toBe(7);
	expect(events.at(-1)).toMatchObject({
		kind: "updated",
		workspace: { id: ws.id, subagentMaxConcurrentOverride: 7 },
	});
	expect(
		setWorkspaceSubagentMaxConcurrent(ws.id, null).subagentMaxConcurrentOverride,
	).toBeUndefined();
	expect(stored()).toBeUndefined();

	expect(() => setWorkspaceSubagentMaxConcurrent("missing", 2)).toThrow(
		"Unknown workspace: missing",
	);
	for (const value of [0, 17, 1.5]) {
		expect(() => setWorkspaceSubagentMaxConcurrent(ws.id, value)).toThrow(
			"Subagent limit must be a whole number from 1 to 16",
		);
	}
	expect(stored()).toBeUndefined();
});

test("setWorkspaceDiffBase re-points the diff target, leaving creation provenance alone", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));
	const ws = await createWorkspace("p1");
	git(repo, "branch", "release");

	const pointed = setWorkspaceDiffBase(ws.id, "release");
	expect(pointed.diffBase).toBe("release");
	expect(pointed.baseBranch).toBe(ws.baseBranch);
	expect(listWorkspaceRecords("p1")[0]?.diffBase).toBe("release");
	expect(events.at(-1)).toMatchObject({ kind: "updated", workspace: { diffBase: "release" } });

	expect(setWorkspaceDiffBase(ws.id, null).diffBase).toBeUndefined();
	expect(setWorkspaceDiffBase(ws.id, ws.baseBranch).diffBase).toBeUndefined();
	expect(() => setWorkspaceDiffBase(ws.id, "   ")).toThrow(/must be a ref/);
	expect(() => setWorkspaceDiffBase("nope", "release")).toThrow("Unknown workspace: nope");
});

test("a diff base re-pointed while badges resolve drops the badge, never pairing it with stale totals", async () => {
	const ws = await createWorkspace("p1", "Iso");
	writeFileSync(join(ws.worktreePath, "work.txt"), "one\ntwo\n");
	git(ws.worktreePath, "add", "-A");
	git(ws.worktreePath, "commit", "-m", "branch work");
	expect((await listWorkspaces("p1")).find((w) => w.id === ws.id)?.diffStats).toEqual({
		added: 2,
		removed: 0,
	});

	const listing = listWorkspaces("p1");
	setWorkspaceDiffBase(ws.id, gitOut(ws.worktreePath, "rev-parse", "HEAD"));
	const listed = (await listing).find((w) => w.id === ws.id);
	expect(listed?.diffBase).toBeDefined();
	expect(listed?.diffStats).toBeUndefined();
});

test("renameWorkspace re-points a sibling whose diff TARGET was the renamed branch", async () => {
	const first = await createWorkspace("p1");
	const dependent = await createWorkspace("p1");
	setWorkspaceDiffBase(dependent.id, first.branch);

	renameWorkspace(first.id, "core work", { branch: "core work" });
	expect(listWorkspaceRecords("p1").find((w) => w.id === dependent.id)?.diffBase).toBe("core-work");
});

test("renameWorkspace broadcasts every record it re-pointed, not only the target", async () => {
	const first = await createWorkspace("p1");
	const basedOn = await createWorkspace("p1", "on top", first.branch);
	const targeting = await createWorkspace("p1");
	setWorkspaceDiffBase(targeting.id, first.branch);
	const untouched = await createWorkspace("p1");

	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));
	renameWorkspace(first.id, "core work", { branch: "core work" });

	const updated = events.filter((e) => e.kind === "updated").map((e) => e.workspace);
	expect(updated.map((w) => w.id).sort()).toEqual([first.id, basedOn.id, targeting.id].sort());
	expect(updated.find((w) => w.id === basedOn.id)?.baseBranch).toBe("core-work");
	expect(updated.find((w) => w.id === targeting.id)?.diffBase).toBe("core-work");
	expect(updated.some((w) => w.id === untouched.id)).toBe(false);
});

test("an option-shaped ref is refused at both mutation doors", async () => {
	const ws = await createWorkspace("p1");
	expect(() => setWorkspaceDiffBase(ws.id, "--output=/tmp/thinkrail-pwn")).toThrow(
		/usable git ref/,
	);
	await expect(createWorkspace("p1", "pwn", "--output=/tmp/thinkrail-pwn")).rejects.toThrow(
		/usable git ref/,
	);
	expect(setWorkspaceDiffBase(ws.id, "gone-branch").diffBase).toBe("gone-branch");
});

test.skipIf(process.platform === "win32")(
	"createWorkspace validates the RESOLVED base — including the one it reads off the repo's HEAD",
	async () => {
		const probe = join(dataDir, "head-pwn-probe.txt");
		git(repo, "update-ref", `refs/heads/--output=${probe}`, "HEAD");
		git(repo, "symbolic-ref", "HEAD", `refs/heads/--output=${probe}`);

		await expect(createWorkspace("p1")).rejects.toThrow(/usable git ref/);
		expect(existsSync(probe)).toBe(false);
	},
);

test("createWorkspace rejects a closed project — a stale or rogue client can't create behind the rail's back", async () => {
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([
			{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1, closed: true },
		]),
	);
	await expect(createWorkspace("p1")).rejects.toThrow(/Unknown project/);
});

test("renameWorkspace throws on an unknown workspace", async () => {
	expect(() => renameWorkspace("nope", "anything")).toThrow("Unknown workspace: nope");
});

test("renameWorkspace also suffixes when the candidate's worktree dir is occupied (branch free)", async () => {
	const first = await createWorkspace("p1");
	renameWorkspace(first.id, "real name", { branch: "real name" });

	const second = await createWorkspace("p1");
	const renamed = renameWorkspace(second.id, "workspace 1", { branch: "workspace 1" }).workspace;
	expect(renamed.branch).toBe("workspace-1-2");
	expect(renamed.name).toBe("workspace 1");
});

test("creating after a rename skips the freed name whose worktree dir is still occupied", async () => {
	const ws = await createWorkspace("p1");
	expect(ws.branch).toBe("workspace-1");
	renameWorkspace(ws.id, "real name", { branch: "real name" });

	const next = await createWorkspace("p1");
	expect(next.branch).toBe("workspace-2");
	expect(next.worktreePath).not.toBe(ws.worktreePath);
	expect(existsSync(next.worktreePath)).toBe(true);
});

test.each([
	{ name: undefined, branch: "workspace-2" },
	{ name: "Workspace 1", branch: "workspace-1-2" },
])(
	"creation skips a missing worktree's registered path and uses $branch",
	async ({ name, branch }) => {
		const stale = {
			id: "missing-workspace",
			projectId: "p1",
			name: "Old workspace",
			branch: "old-workspace",
			worktreePath: join(dataDir, "worktrees", "repo", "workspace-1"),
			baseBranch: "main",
			renamed: true,
		} satisfies Workspace;
		writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify([stale]));

		const ws = await createWorkspace("p1", name);

		expect(ws).toMatchObject({ branch, name: name ?? branch });
		expect(existsSync(join(ws.worktreePath, "README.md"))).toBe(true);
		expect(existsSync(stale.worktreePath)).toBe(false);
		expect(listWorkspaceRecords("p1")).toContainEqual(stale);
	},
);

test("a missing path containing a registered project blocks creation but not branch-only renaming", async () => {
	const path = join(dataDir, "worktrees", "repo", "workspace-1");
	writeFileSync(
		join(dataDir, "projects.json"),
		JSON.stringify([
			{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 },
			{ id: "p2", name: "nested", path: join(path, "nested"), slug: "nested", lastOpened: 2 },
		]),
	);

	const ws = await createWorkspace("p1");
	const renamed = renameWorkspace(ws.id, "Workspace 1", { branch: "workspace-1" }).workspace;

	expect(basename(ws.worktreePath)).toBe("workspace-2");
	expect(renamed).toMatchObject({ branch: "workspace-1", worktreePath: ws.worktreePath });
	expect(existsSync(path)).toBe(false);
});

test("auto naming skips a long run of existing workspace-N branches in one pass", async () => {
	for (let n = 1; n <= 60; n += 1) {
		git(repo, "branch", `workspace-${n}`);
	}

	const ws = await createWorkspace("p1");
	expect(ws.branch).toBe("workspace-61");
});

test("auto naming still skips a branch whose name is also used by a tag", async () => {
	git(repo, "branch", "workspace-1");
	git(repo, "tag", "workspace-1");

	const ws = await createWorkspace("p1");
	expect(ws.branch).toBe("workspace-2");
});

test("naming skips a branch that differs from the candidate only by case", async () => {
	git(repo, "branch", "Workspace-1");
	git(repo, "branch", "Fix-Login");
	git(repo, "pack-refs", "--all");

	expect((await createWorkspace("p1")).branch).toBe("workspace-2");
	expect((await createWorkspace("p1", "fix login")).branch).toBe("fix-login-2");
});

test("forgetWorkspace drops the record + returns it, but leaves the worktree for a separate reclaim", async () => {
	const ws = await createWorkspace("p1");
	expect(await worktrees()).toHaveLength(1);

	const forgotten = forgetWorkspace(ws.id);
	expect(forgotten?.id).toBe(ws.id);
	expect(await worktrees()).toHaveLength(0);
	expect(registeredWorktrees(repo)).toContain(ws.worktreePath);

	await reclaimWorktree(forgotten as NonNullable<typeof forgotten>);
	expect(registeredWorktrees(repo)).not.toContain(ws.worktreePath);

	expect(forgetWorkspace(ws.id)).toBeNull();
});

test("stageWorktreeRemoval moves the checkout aside intact; restore returns it, discard removes it keeping the branch", async () => {
	const ws = await createWorkspace("p1");
	writeFileSync(join(ws.worktreePath, "draft.txt"), "draft\n");
	const staged = await stageWorktreeRemoval(ws);
	if (!staged) throw new Error("expected a staged removal");
	expect(existsSync(ws.worktreePath)).toBe(false);
	expect(await staged.discard()).toBe(false);
	expect(await staged.restore()).toBe(true);
	expect(readFileSync(join(ws.worktreePath, "draft.txt"), "utf8")).toBe("draft\n");

	const again = await stageWorktreeRemoval(ws);
	if (!again) throw new Error("expected a staged removal");
	mkdirSync(ws.worktreePath);
	writeFileSync(join(ws.worktreePath, "recreated.txt"), "x\n");
	expect(await again.restore()).toBe(false);
	rmSync(ws.worktreePath, { recursive: true });
	expect(await again.restore()).toBe(true);

	rmSync(join(ws.worktreePath, "draft.txt"));
	const clean = await stageWorktreeRemoval(ws);
	if (!clean) throw new Error("expected a staged removal");
	expect(await clean.discard()).toBe(true);
	expect(existsSync(ws.worktreePath)).toBe(false);
	expect(gitOut(repo, "show-ref", "--verify", `refs/heads/${ws.branch}`)).not.toBe("");
});

test("a staged removal fences the workspace's input until a restore or the record is dropped", async () => {
	const ws = await createWorkspace("p1");
	const fenced = () => {
		try {
			assertWorkspaceAcceptsInput(ws.id);
			return null;
		} catch (error) {
			return errorCodeOf(error) ?? "uncoded";
		}
	};
	expect(fenced()).toBeNull();
	const staging = stageWorktreeRemoval(ws);
	expect(fenced()).toBe("WORKSPACE_REMOVING");
	const staged = await staging;
	if (!staged) throw new Error("expected a staged removal");
	expect(await staged.restore()).toBe(true);
	expect(fenced()).toBeNull();

	const again = await stageWorktreeRemoval(ws);
	if (!again) throw new Error("expected a staged removal");
	expect(await again.discard()).toBe(true);
	expect(fenced()).toBe("WORKSPACE_REMOVING");
	forgetWorkspace(ws.id);
	expect(fenced()).toBeNull();
});

test("removal counts against the split push target only: unknown until it has the branch, then what it lacks", async () => {
	const ws = await createWorkspace("p1");
	writeFileSync(join(ws.worktreePath, "work.txt"), "work\n");
	git(ws.worktreePath, "add", "-A");
	git(ws.worktreePath, "commit", "-m", "work");
	const fetchRemote = join(dataDir, "fetch.git");
	const pushRemote = join(dataDir, "push.git");
	git(dataDir, "init", "--bare", fetchRemote);
	git(dataDir, "init", "--bare", pushRemote);
	git(repo, "remote", "add", "origin", fetchRemote);
	git(ws.worktreePath, "push", "origin", ws.branch);
	git(repo, "config", "remote.origin.pushurl", pushRemote);
	expect(await checkWorkspaceRemoval([ws.id])).toEqual([
		{ id: ws.id, dirty: 0, unpushed: null, movable: true },
	]);

	git(ws.worktreePath, "push", pushRemote, `HEAD~1:refs/heads/${ws.branch}`);
	expect(await checkWorkspaceRemoval([ws.id])).toEqual([
		{ id: ws.id, dirty: 0, unpushed: 1, movable: true },
	]);
});

test.skipIf(process.platform === "win32").each([false, true])(
	"worktree reclamation keeps the event loop responsive (filesystem fallback: %s)",
	async (fallback) => {
		const ws = await createWorkspace("p1");
		const executable = Bun.which("git");
		if (!executable) throw new Error("Git is required for this test");
		const marker = join(dataDir, "reclaim-started");
		const bin = join(dataDir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = remove ]; then\n  touch "${marker}"\n  sleep 0.3\n  ${fallback ? "exit 1" : ":"}\nfi\nexec "${executable}" "$@"\n`,
		);
		chmodSync(join(bin, "git"), 0o755);
		const savedPath = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
		let servedDuringReclaim = false;
		const heartbeat = setInterval(() => {
			if (existsSync(marker) && existsSync(ws.worktreePath)) servedDuringReclaim = true;
		}, 10);
		try {
			await reclaimWorktree(ws);
			expect(servedDuringReclaim).toBe(true);
			expect(existsSync(ws.worktreePath)).toBe(false);
			expect(registeredWorktrees(repo)).not.toContain(ws.worktreePath);
			expect(gitOut(repo, "show-ref", "--verify", `refs/heads/${ws.branch}`)).not.toBe("");
		} finally {
			clearInterval(heartbeat);
			if (savedPath === undefined) delete process.env.PATH;
			else process.env.PATH = savedPath;
		}
	},
);

test("membership mutations emit lifecycle events through the injected publisher", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));

	const ws = await createWorkspace("p1");
	renameWorkspace(ws.id, "my feature", { branch: "my feature" });
	expect(forgetWorkspace(ws.id)).not.toBeNull();
	expect(forgetWorkspace(ws.id)).toBeNull();

	expect(events.map((e) => e.kind)).toEqual(["created", "updated", "removed"]);
	expect(events[0]).toMatchObject({ kind: "created", workspace: { id: ws.id, projectId: "p1" } });
	expect(events[1]).toMatchObject({
		kind: "updated",
		workspace: { id: ws.id, name: "my feature", branch: "my-feature" },
	});
	expect(events[2]).toEqual({ kind: "removed", projectId: "p1", id: ws.id });
});

test("a null publisher makes lifecycle emits silent no-ops", async () => {
	setWorkspacePublisher(null);
	const ws = await createWorkspace("p1");
	await expect(removeWorkspace(ws.id)).resolves.toBeUndefined();
	expect(await worktrees()).toHaveLength(0);
});

test("removeWorkspace cleans up even when the worktree dir is already gone", async () => {
	const ws = await createWorkspace("p1");
	expect(await worktrees()).toHaveLength(1);

	rmSync(ws.worktreePath, { recursive: true, force: true });

	await expect(removeWorkspace(ws.id)).resolves.toBeUndefined();
	expect(await worktrees()).toHaveLength(0);

	const list = Bun.spawnSync(["git", "-C", repo, "worktree", "list"], { stdout: "pipe" });
	expect(new TextDecoder().decode(list.stdout)).not.toContain(ws.worktreePath);
});

test("listWorkspaces ensures exactly one Default workspace, pinned first, with folder-truth fields", async () => {
	const first = await listWorkspaces("p1");
	const def = first[0];
	expect(def?.kind).toBe("default");
	expect(def?.name).toBe("Default");
	expect(def?.worktreePath).toBe(repo);
	expect(def?.branch).toBe("main");
	expect(def?.baseBranch).toBe("main");
	expect(def?.renamed).toBe(true);
	expect(def?.initialTerminalPending).toBe(true);

	const again = await listWorkspaces("p1");
	expect(again.filter((w) => w.kind === "default")).toHaveLength(1);
	expect(again[0]?.id).toBe(def?.id);

	await createWorkspace("p1");
	const rows = await listWorkspaces("p1");
	expect(rows[0]?.kind).toBe("default");
	expect(rows).toHaveLength(2);
});

test("the Default workspace's branch and base refresh from the folder on each list", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "fetch", "origin");

	expect((await listWorkspaces("p1"))[0]?.baseBranch).toBe("origin/main");

	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));
	git(repo, "switch", "-c", "feature/x");
	const def = (await listWorkspaces("p1"))[0];
	expect(def?.branch).toBe("feature/x");
	expect(def?.baseBranch).toBe("origin/main");
	expect(events).toHaveLength(1);
	expect(events[0]).toMatchObject({
		kind: "updated",
		workspace: { branch: "feature/x", kind: "default" },
	});

	await listWorkspaces("p1");
	expect(events).toHaveLength(1);

	writeFileSync(join(repo, "new.txt"), "one\ntwo\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "feature work");
	expect((await listWorkspaces("p1"))[0]?.diffStats?.added).toBe(2);

	git(repo, "switch", "main");
	writeFileSync(join(repo, "upstream.txt"), "a\nb\nc\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "upstream work");
	git(repo, "switch", "feature/x");
	expect((await listWorkspaces("p1"))[0]?.diffStats).toEqual({ added: 2, removed: 0 });
});

test("syncWorkspaceBranch re-syncs and publishes Default drift off the list path", async () => {
	await listWorkspaces("p1");
	const def = listWorkspaceRecords("p1").find((w) => w.kind === "default");
	if (!def) throw new Error("expected the ensured Default workspace");
	const worktree = await createWorkspace("p1", "Iso");

	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));

	syncWorkspaceBranch(def.id);
	expect(events).toHaveLength(0);

	setWorkspaceReview(def.id, { kind: "pull-request", number: 5, state: "merged" }, def.branch);
	events.length = 0;
	git(repo, "switch", "-c", "feature/live");
	syncWorkspaceBranch(def.id);
	expect(events).toEqual([
		{ kind: "updated", workspace: { ...def, branch: "feature/live", baseBranch: "feature/live" } },
	]);
	expect(listWorkspaceRecords("p1").find((w) => w.id === def.id)?.branch).toBe("feature/live");
	expect(listWorkspaceRecords("p1").find((w) => w.id === def.id)?.review).toBeUndefined();

	syncWorkspaceBranch(worktree.id);
	syncWorkspaceBranch("nope");
	expect(events).toHaveLength(1);
});

test("syncWorkspaceBranch drops an external worktree's branch-bound review", async () => {
	const path = join(dataDir, "outside");
	git(repo, "worktree", "add", "-b", "outside-a", path);
	const external = await openExistingWorktree("p1", path);
	setWorkspaceReview(
		external.id,
		{ kind: "pull-request", number: 6, state: "merged" },
		external.branch,
	);
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	git(path, "switch", "-c", "outside-b");
	syncWorkspaceBranch(external.id);

	const refreshed = listWorkspaceRecords("p1").find((workspace) => workspace.id === external.id);
	if (!refreshed) throw new Error("expected the refreshed external workspace");
	expect(refreshed.branch).toBe("outside-b");
	expect(refreshed.review).toBeUndefined();
	expect(events).toEqual([{ kind: "updated", workspace: refreshed }]);
});

function managedRecord(id: string): Workspace {
	const record = listWorkspaceRecords("p1").find((workspace) => workspace.id === id);
	if (!record) throw new Error(`expected workspace ${id}`);
	return record;
}

function localBranches(): string[] {
	return gitOut(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
}

test("a managed workspace adopts a branch checked out in its terminal, once", async () => {
	const ws = await createWorkspace("p1");
	setWorkspaceReview(ws.id, { kind: "pull-request", number: 7, state: "merged" }, ws.branch);
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	git(ws.worktreePath, "switch", "-c", "feature/live");
	syncWorkspaceBranch(ws.id);

	const adopted = managedRecord(ws.id);
	expect(adopted).toMatchObject({
		branch: "feature/live",
		name: ws.name,
		baseBranch: ws.baseBranch,
	});
	expect(adopted.review).toBeUndefined();
	expect(events).toEqual([{ kind: "updated", workspace: adopted }]);

	syncWorkspaceBranch(ws.id);
	expect(events).toHaveLength(1);
});

test("listWorkspaces adopts managed drift and answers with the live branch", async () => {
	const ws = await createWorkspace("p1");
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));
	git(ws.worktreePath, "switch", "-c", "feature/listed");

	expect((await worktrees()).find((w) => w.id === ws.id)?.branch).toBe("feature/listed");
	expect(managedRecord(ws.id).renamed).toBeUndefined();
	expect(events.filter((e) => e.kind === "updated")).toHaveLength(1);
	expect((await listWorkspaces("p1", { includeDiffStats: false })).length).toBe(2);
	expect(events.filter((e) => e.kind === "updated")).toHaveLength(1);
});

test("a detached or missing managed checkout keeps its stored branch", async () => {
	const detached = await createWorkspace("p1");
	const missing = await createWorkspace("p1");
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	git(detached.worktreePath, "switch", "--detach");
	rmSync(missing.worktreePath, { recursive: true, force: true });
	syncWorkspaceBranch(detached.id);
	syncWorkspaceBranch(missing.id);
	await listWorkspaces("p1");

	expect(managedRecord(detached.id).branch).toBe(detached.branch);
	expect(managedRecord(missing.id).branch).toBe(missing.branch);
	expect(events.filter((e) => e.kind === "updated")).toHaveLength(0);
});

test("switching a managed workspace to its base branch is adopted", async () => {
	const ws = await createWorkspace("p1");
	git(repo, "switch", "-c", "elsewhere");
	git(ws.worktreePath, "switch", "main");

	syncWorkspaceBranch(ws.id);
	expect(managedRecord(ws.id)).toMatchObject({ branch: "main", baseBranch: "main" });
});

test("renameWorkspace never moves a branch the user just switched away from", async () => {
	const ws = await createWorkspace("p1");
	git(ws.worktreePath, "switch", "-c", "feature/mine");

	const { workspace: renamed, branchKept } = renameWorkspace(ws.id, "Named later", {
		branch: "named later",
	});
	expect(branchKept).toBe("not-own");
	expect(renamed.branch).toBe("feature/mine");
	expect(renamed.name).toBe("Named later");
	expect(localBranches()).toContain(ws.branch);
	expect(localBranches()).not.toContain("named-later");
	expect(gitOut(ws.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe("feature/mine");

	expect(renameWorkspace(ws.id, "Named again", { branch: "named again" }).workspace.branch).toBe(
		"feature/mine",
	);
	expect(localBranches()).not.toContain("named-again");
});

test("a managed folder that lost its .git never adopts an enclosing repo's branch", async () => {
	const ws = await createWorkspace("p1");
	git(dataDir, "init", "-b", "outer-branch");
	git(dataDir, "config", "user.email", "t@thinkrail.test");
	git(dataDir, "config", "user.name", "test");
	git(dataDir, "commit", "--allow-empty", "-m", "outer");
	rmSync(join(ws.worktreePath, ".git"), { force: true });

	syncWorkspaceBranch(ws.id);
	await listWorkspaces("p1");
	expect(managedRecord(ws.id)).toMatchObject({ branch: ws.branch });
});

test("a detached HEAD keeps the branch but still names the workspace", async () => {
	const ws = await createWorkspace("p1");
	git(ws.worktreePath, "switch", "--detach");

	const { workspace, branchKept } = renameWorkspace(ws.id, "Named later", {
		branch: "named later",
	});
	expect(branchKept).toBe("detached");
	expect(workspace).toMatchObject({ name: "Named later", branch: ws.branch, renamed: true });
	expect(localBranches()).toContain(ws.branch);
	expect(localBranches()).not.toContain("named-later");
});

test("a round trip back to the own branch makes it movable again", async () => {
	const ws = await createWorkspace("p1");
	git(ws.worktreePath, "switch", "-c", "detour");
	syncWorkspaceBranch(ws.id);
	expect(managedRecord(ws.id).branch).toBe("detour");
	git(ws.worktreePath, "switch", "-");

	const { workspace, branchKept } = renameWorkspace(ws.id, "Back home", { branch: "back home" });
	expect(branchKept).toBeUndefined();
	expect(workspace.branch).toBe("back-home");
	expect(gitOut(ws.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe("back-home");
	expect(basename(workspace.worktreePath)).toBe(ws.branch);
});

test("a gitfile with a relative gitdir and a CRLF HEAD still read the live branch", async () => {
	const ws = await createWorkspace("p1");
	const gitFile = join(ws.worktreePath, ".git");
	const gitDir = readFileSync(gitFile, "utf8")
		.trim()
		.replace(/^gitdir:\s*/, "");
	writeFileSync(gitFile, `gitdir: ${relative(ws.worktreePath, gitDir)}\r\n`);
	writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/feature/crlf \r\n");

	syncWorkspaceBranch(ws.id);
	expect(managedRecord(ws.id).branch).toBe("feature/crlf");
});

test("adopting a terminal branch -m never re-points stacked children", async () => {
	const parent = await createWorkspace("p1");
	const child = await createWorkspace("p1", undefined, parent.branch);
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));

	git(parent.worktreePath, "branch", "-m", "feature/renamed");
	syncWorkspaceBranch(parent.id);

	expect(managedRecord(parent.id).branch).toBe("feature/renamed");
	expect(managedRecord(child.id).baseBranch).toBe(parent.branch);
	expect(events.map((e) => e.kind === "updated" && e.workspace.id)).toEqual([parent.id]);
});

test("the Default workspace is non-removable and non-renamable — loud server-side guards", async () => {
	const def = (await listWorkspaces("p1"))[0];
	if (!def) throw new Error("expected the ensured Default workspace");

	expect(() => forgetWorkspace(def.id)).toThrow("The Default workspace cannot be removed");
	await expect(removeWorkspace(def.id)).rejects.toThrow("The Default workspace cannot be removed");
	expect(() => renameWorkspace(def.id, "anything")).toThrow(
		"The Default workspace cannot be renamed",
	);
	await reclaimWorktree(def);
	expect(existsSync(join(repo, "README.md"))).toBe(true);
	expect((await listWorkspaces("p1"))[0]?.id).toBe(def.id);
});

test("duplicate Default records (out-of-band corruption) collapse to the oldest", async () => {
	const def = (await listWorkspaces("p1"))[0];
	if (!def) throw new Error("expected the ensured Default workspace");

	const raw = JSON.parse(readFileSync(join(dataDir, "workspaces.json"), "utf8"));
	raw.push({ ...def, id: "dupe" });
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify(raw));

	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));
	const rows = await listWorkspaces("p1");
	expect(rows.filter((w) => w.kind === "default")).toHaveLength(1);
	expect(rows[0]?.id).toBe(def.id);
	expect(events).toEqual([{ kind: "removed", projectId: "p1", id: "dupe" }]);
});

test("a concurrent list's Default-ensure survives createWorkspace's awaited fallback fetch", async () => {
	const remoteRepo = join(dataDir, "remote.git");
	git(repo, "init", "--bare", remoteRepo);
	git(repo, "remote", "add", "origin", remoteRepo);
	git(repo, "push", "origin", "main");
	git(repo, "push", "origin", "main:feature-x");
	git(repo, "update-ref", "-d", "refs/remotes/origin/feature-x");

	const pending = createWorkspace("p1", undefined, "origin/feature-x");
	const def = (await listWorkspaces("p1"))[0];
	expect(def?.kind).toBe("default");

	const ws = await pending;
	expect(ws.baseBranch).toBe("origin/feature-x");
	const rows = await listWorkspaces("p1");
	expect(rows.filter((w) => w.kind === "default")).toHaveLength(1);
	expect(rows[0]?.id).toBe(def?.id);
	expect(rows).toHaveLength(2);
});

test("ensureWorkspaceScratchDir refuses a missing workspace root instead of resurrecting it", async () => {
	const ws = await createWorkspace("p1");
	rmSync(ws.worktreePath, { recursive: true, force: true });
	expect(() => ensureWorkspaceScratchDir(ws)).toThrow("Workspace directory is missing");
	expect(existsSync(ws.worktreePath)).toBe(false);
});

test.skipIf(!canSymlink)(
	"ensureWorkspaceScratchDir never follows symlinks — the checkout controls these paths",
	async () => {
		const def = (await listWorkspaces("p1"))[0];
		if (!def) throw new Error("expected the ensured Default workspace");
		const outside = join(dataDir, "outside");
		mkdirSync(outside);

		symlinkSync(outside, join(repo, ".thinkrail"));
		expect(() => ensureWorkspaceScratchDir(def)).toThrow("not a real directory");
		expect(existsSync(join(outside, "context"))).toBe(false);
		rmSync(join(repo, ".thinkrail"));

		mkdirSync(join(repo, ".thinkrail", "context"), { recursive: true });
		const planted = join(outside, "planted");
		symlinkSync(planted, join(repo, ".thinkrail", "context", ".gitignore"));
		expect(() => ensureWorkspaceScratchDir(def)).not.toThrow();
		expect(existsSync(planted)).toBe(false);
	},
);

test("reclaimWorktree refuses a record pointing at the project folder even without the kind flag", async () => {
	const def = (await listWorkspaces("p1"))[0];
	if (!def) throw new Error("expected the ensured Default workspace");
	const { kind: _dropped, ...corrupt } = def;
	await reclaimWorktree(corrupt);
	expect(existsSync(join(repo, "README.md"))).toBe(true);
});

test("an unborn repo's Default never persists the literal HEAD as its base", async () => {
	const bare = join(dataDir, "unborn");
	mkdirSync(bare);
	git(bare, "init", "-b", "main");
	const projects = JSON.parse(readFileSync(join(dataDir, "projects.json"), "utf8"));
	projects.push({ id: "p2", name: "unborn", path: bare, slug: "unborn", lastOpened: 1 });
	writeFileSync(join(dataDir, "projects.json"), JSON.stringify(projects));

	const def = (await listWorkspaces("p2"))[0];
	expect(def?.branch).toBe("main");
	expect(def?.baseBranch).toBe("main");
});

test("ensuring the Default emits created once; listing never writes into the project folder", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));

	await listWorkspaces("p1");
	await listWorkspaces("p1");
	expect(events.map((e) => e.kind)).toEqual(["created"]);

	expect(existsSync(join(repo, ".thinkrail"))).toBe(false);
	const def = (await listWorkspaces("p1"))[0];
	if (!def) throw new Error("expected the ensured Default workspace");
	ensureWorkspaceScratchDir(def);
	expect(readFileSync(join(repo, ".thinkrail", "context", ".gitignore"), "utf8")).toBe("*\n");
	expect(gitOut(repo, "status", "--porcelain")).not.toContain(".thinkrail");
});

test("a diff-range execution failure omits only that workspace's badge", async () => {
	const workspace = {
		id: "bad-range",
		projectId: "p1",
		name: "bad range",
		branch: "main",
		baseBranch: "main",
		diffBase: "bad\u0000ref",
		worktreePath: repo,
		createdAt: 1,
	} as Workspace;
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify([workspace]));

	const row = (await listWorkspaces("p1")).find((candidate) => candidate.id === workspace.id);
	expect(row?.id).toBe(workspace.id);
	expect(row && "diffStats" in row).toBe(false);
});

test("includeDiffStats: false keeps membership/order/Default ensure while skipping the diff-stat fan-out", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((e) => events.push(e));

	const ws = await createWorkspace("p1", "Iso");
	writeFileSync(join(ws.worktreePath, "work.txt"), "one\ntwo\n");
	git(ws.worktreePath, "add", "-A");
	git(ws.worktreePath, "commit", "-m", "branch work");

	const light = await listWorkspaces("p1", { includeDiffStats: false });
	expect(light.map((w) => w.kind ?? "worktree")).toEqual(["default", "worktree"]);
	expect(events.map((e) => e.kind)).toContain("created");
	expect(light.every((w) => w.diffStats === undefined)).toBe(true);

	for (const full of await Promise.all([
		listWorkspaces("p1"),
		listWorkspaces("p1", { includeDiffStats: true }),
	])) {
		expect(full.map((w) => w.id)).toEqual(light.map((w) => w.id));
		expect(full.find((w) => w.id === ws.id)?.diffStats).toEqual({ added: 2, removed: 0 });
	}
});

test("a new workspace is live by construction: creation stamps lastActiveAt", async () => {
	const before = Date.now();
	const ws = await createWorkspace("p1");
	expect(ws.lastActiveAt).toBeGreaterThanOrEqual(before);
	const attached = await (async () => {
		const path = join(dataDir, "outside");
		git(repo, "worktree", "add", "-b", "outside", path);
		return openExistingWorktree("p1", path);
	})();
	expect(attached.lastActiveAt).toBeGreaterThanOrEqual(before);
});

test("recordWorkspaceActivity coalesces within a minute, never moves backwards, and clears an override", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));
	const ws = await createWorkspace("p1");
	const t0 = ws.lastActiveAt ?? 0;
	events.length = 0;

	expect(recordWorkspaceActivity(ws.id, t0 + 30_000)?.lastActiveAt).toBe(t0);
	expect(events).toHaveLength(0);

	expect(recordWorkspaceActivity(ws.id, t0 + 61_000)?.lastActiveAt).toBe(t0 + 61_000);
	expect(events.map((e) => e.kind)).toEqual(["updated"]);

	expect(recordWorkspaceActivity(ws.id, t0 - 10_000_000)?.lastActiveAt).toBe(t0 + 61_000);

	setWorkspaceReview(
		ws.id,
		{ kind: "pull-request", number: 3, state: "merged", changedAt: t0 + 61_500 },
		ws.branch,
	);
	events.length = 0;
	expect(recordWorkspaceActivity(ws.id, t0 + 62_000)?.lastActiveAt).toBe(t0 + 62_000);
	expect(events.map((e) => e.kind)).toEqual(["updated"]);
	expect(recordWorkspaceActivity(ws.id, t0 + 63_000)?.lastActiveAt).toBe(t0 + 62_000);
	expect(events).toHaveLength(1);
	setWorkspaceReview(ws.id, null, ws.branch);

	settleWorkspace(ws.id);
	events.length = 0;
	const cleared = recordWorkspaceActivity(ws.id, t0 + 64_000);
	expect(cleared?.settledOverride).toBeUndefined();
	expect(cleared?.settledAt).toBeUndefined();
	expect(cleared?.lastActiveAt).toBe(t0 + 64_000);
	expect(events.map((e) => e.kind)).toEqual(["updated"]);
	expect(recordWorkspaceActivity("missing")).toBeNull();
});

test("coalesced activity is reconciled before a later merge snapshot can settle the row", async () => {
	const ws = await createWorkspace("p1");
	const t0 = ws.lastActiveAt ?? 0;
	setWorkspaceReview(ws.id, { kind: "pull-request", number: 4, state: "open" }, ws.branch);

	expect(recordWorkspaceActivity(ws.id, t0 + 30_000)?.lastActiveAt).toBe(t0);
	const merged = setWorkspaceReview(
		ws.id,
		{ kind: "pull-request", number: 4, state: "merged", changedAt: t0 + 20_000 },
		ws.branch,
	);
	expect(merged?.lastActiveAt).toBe(t0 + 30_000);
});

test("settle and unsettle set the override with a stamp, and the Default workspace refuses both", async () => {
	const ws = await createWorkspace("p1");
	const settled = settleWorkspace(ws.id);
	expect(settled.settledOverride).toBe("settled");
	expect(settled.settledAt).toBeGreaterThan(0);
	const active = unsettleWorkspace(ws.id);
	expect(active.settledOverride).toBe("active");
	expect(listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.settledOverride).toBe(
		"active",
	);

	const def = (await listWorkspaces("p1", { includeDiffStats: false })).find(
		(w) => w.kind === "default",
	);
	if (!def) throw new Error("no default");
	expect(() => settleWorkspace(def.id)).toThrow("The Default workspace cannot be settled");
	expect(() => unsettleWorkspace(def.id)).toThrow("The Default workspace cannot be settled");
	expect(() => settleWorkspace("missing")).toThrow("Unknown workspace: missing");
});

test("clearWorkspaceSettledOverride clears only a manual settled override without touching lastActiveAt or active pins", async () => {
	const ws = await createWorkspace("p1");
	const originalActiveAt = ws.lastActiveAt;
	settleWorkspace(ws.id);
	const cleared = clearWorkspaceSettledOverride(ws.id);
	expect(cleared?.settledOverride).toBeUndefined();
	expect(cleared?.settledAt).toBeUndefined();
	expect(cleared?.lastActiveAt).toBe(originalActiveAt);

	unsettleWorkspace(ws.id);
	const stillActive = clearWorkspaceSettledOverride(ws.id);
	expect(stillActive?.settledOverride).toBe("active");
	expect(clearWorkspaceSettledOverride("missing")).toBeNull();
});

test("backfillWorkspaceActivity fills only a missing stamp and touches no override", async () => {
	const ws = await createWorkspace("p1");
	settleWorkspace(ws.id);
	const stamped = ws.lastActiveAt;
	expect(backfillWorkspaceActivity(ws.id, 5)?.lastActiveAt).toBe(stamped);

	const all = JSON.parse(readFileSync(join(dataDir, "workspaces.json"), "utf8")) as Workspace[];
	const legacy = all.find((row) => row.id === ws.id);
	if (!legacy) throw new Error("missing");
	delete legacy.lastActiveAt;
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify(all));

	const filled = backfillWorkspaceActivity(ws.id, 5);
	expect(filled?.lastActiveAt).toBe(5);
	expect(filled?.settledOverride).toBe("settled");
	expect(backfillWorkspaceActivity("missing", 5)).toBeNull();
});

test("recordWorkspaceHead stamps activity only when the sha actually moved after the first look", async () => {
	const ws = await createWorkspace("p1");
	const t0 = ws.lastActiveAt ?? 0;
	const all = JSON.parse(readFileSync(join(dataDir, "workspaces.json"), "utf8")) as Workspace[];
	for (const row of all) if (row.id === ws.id) row.lastActiveAt = t0 - 3_600_000;
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify(all));

	recordWorkspaceHead(ws.id);
	expect(listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.lastActiveAt).toBe(
		t0 - 3_600_000,
	);
	recordWorkspaceHead(ws.id);
	expect(listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.lastActiveAt).toBe(
		t0 - 3_600_000,
	);

	writeFileSync(join(ws.worktreePath, "work.txt"), "work\n");
	git(ws.worktreePath, "add", "-A");
	git(ws.worktreePath, "commit", "-m", "work");
	recordWorkspaceHead(ws.id);
	expect(
		listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.lastActiveAt ?? 0,
	).toBeGreaterThan(t0 - 3_600_000);
});

test("watch-start observation compares a retained HEAD baseline after watcher recreation", async () => {
	const ws = await createWorkspace("p1");
	const stale = (ws.lastActiveAt ?? 0) - 3_600_000;
	const all = JSON.parse(readFileSync(join(dataDir, "workspaces.json"), "utf8")) as Workspace[];
	for (const row of all) if (row.id === ws.id) row.lastActiveAt = stale;
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify(all));

	seedWorkspaceHead(ws.id);
	seedWorkspaceHead(ws.id);
	writeFileSync(join(ws.worktreePath, "work.txt"), "work\n");
	git(ws.worktreePath, "add", "-A");
	git(ws.worktreePath, "commit", "-m", "work");
	seedWorkspaceHead(ws.id);
	expect(
		listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.lastActiveAt ?? 0,
	).toBeGreaterThan(stale);
	expect(() => seedWorkspaceHead("missing")).not.toThrow();
});

test("setWorkspaceReview persists a trimmed snapshot and stays silent when nothing changed", async () => {
	const events: WorkspaceLifecycleEvent[] = [];
	setWorkspacePublisher((event) => events.push(event));
	const ws = await createWorkspace("p1");
	events.length = 0;

	const review = {
		kind: "pull-request" as const,
		number: 42,
		url: "https://github.com/acme/app/pull/42",
		state: "open" as const,
		unpushedCommits: 3,
	};
	expect(setWorkspaceReview(ws.id, review, ws.branch)?.review).toEqual({
		kind: "pull-request",
		number: 42,
		url: "https://github.com/acme/app/pull/42",
		state: "open",
	});
	expect(events.map((e) => e.kind)).toEqual(["updated"]);
	expect(setWorkspaceReview(ws.id, review, ws.branch)?.review?.number).toBe(42);
	expect(events).toHaveLength(1);

	const merged = setWorkspaceReview(
		ws.id,
		{ ...review, state: "merged", changedAt: 1_700_000_000_000 },
		ws.branch,
	);
	expect(merged?.review).toMatchObject({ state: "merged", changedAt: 1_700_000_000_000 });
	expect(events).toHaveLength(2);
	expect(setWorkspaceReview(ws.id, null, ws.branch)?.review).toBeUndefined();
	expect(events).toHaveLength(3);
	expect(setWorkspaceReview("missing", null, "main")).toBeNull();
	expect(setWorkspaceReview(ws.id, review, "some-other-branch")).toBeNull();
	expect(listWorkspaceRecords("p1").find((row) => row.id === ws.id)?.review).toBeUndefined();
	expect(events).toHaveLength(3);
});
