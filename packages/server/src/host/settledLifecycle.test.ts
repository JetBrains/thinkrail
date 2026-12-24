import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLE_IDLE_DAYS, type SessionStateRecord, type Workspace } from "@thinkrail/contracts";
import { onBaseBranch } from "../pr";
import { resetConfigCache, updateConfig } from "../settings";
import {
	createWorkspace,
	listWorkspaceRecords,
	openExistingWorktree,
	settleWorkspace,
	setWorkspaceReview,
	syncWorkspaceBranch,
} from "../workspaces";
import {
	findWorkspaceReviewOutcome,
	reviewRefreshRows,
	scheduleLifecyclePass,
	stampSessionActivity,
} from "./settledLifecycle";

let tempRoot: string;
let dataDir: string;
let repo: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
const DAY_MS = 24 * 60 * 60_000;

function git(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
}

function row(overrides: Partial<Workspace>): Workspace {
	return {
		id: overrides.id ?? "w",
		projectId: "p1",
		name: "w",
		branch: "w",
		worktreePath: "/tmp/w",
		baseBranch: "main",
		...overrides,
	};
}

beforeEach(() => {
	tempRoot = realpathSync(mkdtempSync(join(tmpdir(), "trpi-settled-")));
	dataDir = join(tempRoot, "data");
	mkdirSync(dataDir);
	process.env.THINKRAIL_DATA_DIR = dataDir;
	process.env.PI_CODING_AGENT_DIR = join(tempRoot, "pi");
	resetConfigCache();
	repo = join(tempRoot, "repo");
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
	rmSync(tempRoot, { recursive: true, force: true });
	resetConfigCache();
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
	if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
});

test("review refresh covers live and Default feature rows, paces idle rows, and skips parked or closed managed rows", () => {
	const now = Date.now();
	const rows = [
		row({ id: "default-base", kind: "default", branch: "main", lastActiveAt: now }),
		row({ id: "default-feature", kind: "default", lastActiveAt: now }),
		row({ id: "default-idle", kind: "default", lastActiveAt: now - 40 * DAY_MS }),
		row({
			id: "default-merged",
			kind: "default",
			review: { kind: "pull-request", number: 5, state: "merged", changedAt: now - DAY_MS },
		}),
		row({ id: "parked", settledOverride: "settled", lastActiveAt: now }),
		row({
			id: "merged",
			review: { kind: "pull-request", number: 1, state: "merged", changedAt: now - DAY_MS },
		}),
		row({
			id: "closed",
			review: { kind: "pull-request", number: 2, state: "closed", changedAt: now - DAY_MS },
		}),
		row({ id: "incomplete-merged", review: { kind: "pull-request", number: 4, state: "merged" } }),
		row({ id: "pinned", settledOverride: "active", lastActiveAt: now - 40 * DAY_MS }),
		row({
			id: "open-stale",
			review: { kind: "pull-request", number: 3, state: "open" },
			lastActiveAt: now - 40 * DAY_MS,
		}),
		row({ id: "idle", lastActiveAt: now - (SETTLE_IDLE_DAYS.default + 1) * DAY_MS }),
		row({ id: "fresh", lastActiveAt: now - 1 * DAY_MS }),
		row({ id: "unstamped" }),
	];
	const never = new Map<string, { branch: string; at: number }>();
	expect(reviewRefreshRows(rows, now, never).map((r) => r.id)).toEqual([
		"default-feature",
		"default-idle",
		"default-merged",
		"incomplete-merged",
		"pinned",
		"open-stale",
		"idle",
		"fresh",
		"unstamped",
	]);

	const justRefreshed = new Map([
		["idle", { branch: "w", at: now - 5 * 60_000 }],
		["default-idle", { branch: "w", at: now - 5 * 60_000 }],
	]);
	const paced = reviewRefreshRows(rows, now, justRefreshed).map((r) => r.id);
	expect(paced).not.toContain("idle");
	expect(paced).not.toContain("default-idle");
	expect(paced).toContain("default-feature");
	const stale = new Map([
		["idle", { branch: "w", at: now - 31 * 60_000 }],
		["default-idle", { branch: "w", at: now - 31 * 60_000 }],
	]);
	expect(reviewRefreshRows(rows, now, stale).map((r) => r.id)).toEqual(
		expect.arrayContaining(["idle", "default-idle"]),
	);
	const previousBranch = new Map([["idle", { branch: "old", at: now }]]);
	expect(reviewRefreshRows(rows, now, previousBranch).map((r) => r.id)).toContain("idle");

	updateConfig({ settleIdleDays: null });
	expect(reviewRefreshRows(rows, now, justRefreshed).map((r) => r.id)).toContain("idle");
});

test("the lifecycle pass backfills an external worktree from its gitfile, not from now", async () => {
	const path = join(tempRoot, "outside");
	git(repo, "worktree", "add", "-b", "outside", path);
	const attached = await openExistingWorktree("p1", path);
	const all = JSON.parse(readFileSync(join(dataDir, "workspaces.json"), "utf8")) as Workspace[];
	for (const record of all) if (record.id === attached.id) delete record.lastActiveAt;
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify(all));
	const gitfileAt = statSync(join(path, ".git")).mtimeMs;

	await scheduleLifecyclePass("p1");

	const after = listWorkspaceRecords("p1").find((r) => r.id === attached.id);
	expect(after?.lastActiveAt).toBe(gitfileAt);
});

test("no review lookup runs on the base branch, and the lifecycle pass clears a stored foreign review", async () => {
	expect(await findWorkspaceReviewOutcome(row({ branch: "main" }), { fresh: true })).toEqual({
		reliable: true,
		value: null,
	});
	expect(
		await findWorkspaceReviewOutcome(
			row({ kind: "default", branch: "main", baseBranch: "origin/main" }),
			{ fresh: true },
		),
	).toEqual({ reliable: true, value: null });

	const ws = await createWorkspace("p1");
	git(repo, "switch", "-c", "elsewhere");
	git(ws.worktreePath, "switch", "main");
	syncWorkspaceBranch(ws.id);
	setWorkspaceReview(ws.id, { kind: "pull-request", number: 501, state: "open" }, "main");

	await scheduleLifecyclePass("p1");

	const after = listWorkspaceRecords("p1").find((r) => r.id === ws.id);
	expect(after).toMatchObject({ branch: "main" });
	expect(after?.review).toBeUndefined();
});

test("a base on a non-origin remote still counts as the base branch", async () => {
	git(repo, "remote", "add", "upstream", repo);
	const base = { worktreePath: repo, branch: "main" };
	expect(onBaseBranch({ ...base, baseBranch: "upstream/main" })).toBe(true);
	expect(onBaseBranch({ ...base, baseBranch: "fork/main" })).toBe(false);
	expect(
		await findWorkspaceReviewOutcome(row({ ...base, baseBranch: "upstream/main" }), {
			fresh: true,
		}),
	).toEqual({ reliable: true, value: null });
});

test("an actively working session stamps its workspace; idle and paused-question updates do not", async () => {
	const ws = await createWorkspace("p1");
	const all = JSON.parse(readFileSync(join(dataDir, "workspaces.json"), "utf8")) as Workspace[];
	for (const record of all) if (record.id === ws.id) record.lastActiveAt = 1;
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify(all));
	settleWorkspace(ws.id);

	const base: SessionStateRecord = {
		sessionId: "s1",
		workspaceId: ws.id,
		projectId: "p1",
		state: {
			execution: "idle",
			runId: null,
			needsInput: null,
			completion: null,
			completionUnread: true,
			queuedCount: 0,
			backgroundWork: false,
		},
	};
	stampSessionActivity(base);
	expect(listWorkspaceRecords("p1").find((r) => r.id === ws.id)?.lastActiveAt).toBe(1);
	expect(listWorkspaceRecords("p1").find((r) => r.id === ws.id)?.settledOverride).toBe("settled");

	stampSessionActivity({
		...base,
		state: {
			...base.state,
			execution: "running",
			runId: "r1",
			needsInput: {
				interactionId: "tool:q1",
				kind: "tool-response",
				toolCallId: "q1",
				blocksTurn: true,
			},
		},
	});
	expect(listWorkspaceRecords("p1").find((r) => r.id === ws.id)?.lastActiveAt).toBe(1);
	expect(listWorkspaceRecords("p1").find((r) => r.id === ws.id)?.settledOverride).toBe("settled");

	stampSessionActivity({ ...base, state: { ...base.state, execution: "running", runId: "r1" } });
	expect(listWorkspaceRecords("p1").find((r) => r.id === ws.id)?.lastActiveAt ?? 0).toBeGreaterThan(
		1,
	);
	expect(listWorkspaceRecords("p1").find((r) => r.id === ws.id)?.settledOverride).toBeUndefined();
});

test("the lifecycle pass backfills a legacy row from its worktree and leaves stamped rows alone", async () => {
	const legacy = await createWorkspace("p1", "Legacy");
	const stamped = await createWorkspace("p1", "Stamped");
	const all = JSON.parse(readFileSync(join(dataDir, "workspaces.json"), "utf8")) as Workspace[];
	for (const record of all) {
		if (record.id === legacy.id) delete record.lastActiveAt;
		if (record.id === stamped.id) record.lastActiveAt = 1234;
	}
	writeFileSync(join(dataDir, "workspaces.json"), JSON.stringify(all));
	settleWorkspace(legacy.id);

	await scheduleLifecyclePass("p1");

	const after = listWorkspaceRecords("p1");
	const legacyAfter = after.find((r) => r.id === legacy.id);
	expect(legacyAfter?.lastActiveAt).toBeGreaterThan(0);
	expect(legacyAfter?.settledOverride).toBe("settled");
	expect(after.find((r) => r.id === stamped.id)?.lastActiveAt).toBe(1234);
	expect(after.find((r) => r.kind === "default")?.review).toBeUndefined();
});
