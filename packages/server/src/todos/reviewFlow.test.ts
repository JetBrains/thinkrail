import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TodoArtifact, type TodoStatus, TodoStore } from "pi-todos/core";
import { gitCommitPaths, gitHeadSha } from "../git";
import {
	enqueueTodoMutation,
	maybeAttachChangeArtifacts,
	reconcileChangeArtifacts,
} from "./artifacts";
import { otherSessionWindows, readBaselines, readWindows } from "./baselines";
import {
	clearAllPendingReviews,
	dropReviewRecord,
	putReviewRecord,
	readAutoCycles,
	readReviewMeta,
	readReviewRecords,
	setAutoCycles,
} from "./reviews";
import {
	alreadyAutoReReviewed,
	approveTodoReview,
	cancelTodoReview,
	listStoredReviewStates,
	listTodos,
	pendingReviewCurrent,
	recordAgentChangesRequested,
	removeSessionTodoWindows,
	removeTodo,
	renderFixPackage,
	requestTodoFix,
	reviewedShaSuperseded,
	rollbackTodoFix,
	startTodoReview,
	todoReviewAutoCycles,
	updateTodo,
} from "./todos";

// --- The TODO review workflow: the review sidecar, the listTodos review decoration, approve /
// ask-to-fix, and the revision watermark (real git + registry, the decoration.test harness) ---

let dataDir: string;
let repo: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;
const SESSION = "sess-review";

function sh(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
}

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-todos-review-"));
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
				branch: "main",
				worktreePath: repo,
				baseBranch: "main",
				createdAt: 1,
			},
		]),
	);
});

afterEach(() => {
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
});

/** A committed done item the way artifacts.ts leaves one, returning its id + sha. */
function committedItem(store: TodoStore, title: string, file: string): { id: string; sha: string } {
	writeFileSync(join(repo, file), "export {};\n");
	const committed = gitCommitPaths("w1", title, [file]);
	if (!committed) throw new Error("commit failed");
	const todo = store.add({
		title,
		artifacts: [{ kind: "commit", sha: committed.sha, label: title }],
	});
	store.update(todo.id, { status: "done" });
	return { id: todo.id, sha: committed.sha };
}

test("reviewedShaSuperseded: true when an older sha lost the newest slot, else false", () => {
	const store = new TodoStore(repo, SESSION);
	const todo = store.add({
		title: "two commits",
		artifacts: [
			{ kind: "commit", sha: "sha1", label: "a" },
			{ kind: "commit", sha: "sha2", label: "b" },
		],
	});
	const ref = { workspaceId: "w1", sessionId: SESSION, id: todo.id };
	expect(reviewedShaSuperseded(ref, "sha1")).toBe(true);
	expect(reviewedShaSuperseded(ref, "sha2")).toBe(false);
	expect(reviewedShaSuperseded(ref, "")).toBe(false);
	expect(reviewedShaSuperseded({ ...ref, id: "t_nope" }, "sha1")).toBe(false);
});

test("review sidecar: put/read round-trip, rollback restore, corrupt file reads as none", () => {
	const record = {
		state: "changes_requested" as const,
		reviewedShas: ["abc"],
		feedback: "propagate it",
		at: "2026-01-01T00:00:00Z",
	};
	expect(putReviewRecord(repo, SESSION, "t_1", record)).toBeUndefined();
	expect(readReviewRecords(repo, SESSION)).toEqual({ t_1: record });
	// Replace returns the previous record; rollback (drop with previous) restores it.
	const next = {
		state: "reviewed" as const,
		reviewedShas: ["abc", "def"],
		at: "2026-01-02T00:00:00Z",
	};
	expect(putReviewRecord(repo, SESSION, "t_1", next)).toEqual(record);
	dropReviewRecord(repo, SESSION, "t_1", record);
	expect(readReviewRecords(repo, SESSION)).toEqual({ t_1: record });
	// Plain drop removes; a corrupt file reads as none.
	dropReviewRecord(repo, SESSION, "t_1");
	expect(readReviewRecords(repo, SESSION)).toEqual({});
	writeFileSync(join(repo, ".thinkrail/context/todos", `${SESSION}.reviews.json`), "{nope");
	expect(readReviewRecords(repo, SESSION)).toEqual({});
});

test("an exhausted sidecar read fails closed without overwriting or deleting state; boot skips only that session", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	recordAgentChangesRequested({ ...ref, autoCycles: 1 });
	startTodoReview(ref);
	const other = "zzz-healthy";
	const sibling = committedItem(new TodoStore(repo, other), "sibling", "other.ts");
	startTodoReview({ ...ref, sessionId: other, id: sibling.id });
	const path = join(repo, ".thinkrail/context/todos", `${SESSION}.reviews.json`);
	const read = fs.readFileSync;
	const before = read(path, "utf8");
	let attempts = 0;
	const fail = (...args: Parameters<typeof read>) => {
		if (String(args[0]) === path) {
			attempts++;
			throw Object.assign(new Error("sidecar unavailable"), { code: "EIO" });
		}
		return read(...args);
	};
	const spy = spyOn(fs, "readFileSync").mockImplementation(fail as typeof read);
	try {
		expect(() => pendingReviewCurrent(ref)).toThrow("sidecar unavailable");
		expect(attempts).toBe(2);
		expect(() => listStoredReviewStates("w1", SESSION)).toThrow("sidecar unavailable");
		expect(() => startTodoReview(ref)).toThrow("sidecar unavailable");
		expect(() => setAutoCycles(repo, SESSION, id, 2)).toThrow("sidecar unavailable");
		expect(() => cancelTodoReview(ref)).toThrow("sidecar unavailable");
		expect(clearAllPendingReviews(repo)).toEqual([{ sessionId: other, itemIds: [sibling.id] }]);
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		expect(readBaselines(repo, SESSION)[id]).toBeDefined();
	} finally {
		spy.mockRestore();
	}
	expect(read(path, "utf8")).toBe(before);
	expect(pendingReviewCurrent(ref)).toBe(true);
	expect(todoReviewAutoCycles(ref)).toBe(1);
});

test("listTodos decorates reviewable items (unreviewed, revision) and leaves diff-less items alone", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	const research = store.add({ title: "research step" });
	store.update(research.id, { status: "done" });

	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	const wire = plan.todos.find((t) => t.id === id);
	expect(wire?.review).toEqual({ state: "unreviewed", revision: 1 });
	// No change set → not reviewable → no review decoration, ever.
	expect(plan.todos.find((t) => t.id === research.id)?.review).toBeUndefined();
});

test("approve records the watermark; a later revision commit reads as the unreviewed delta", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id, sha } = committedItem(store, "step", "impl.ts");

	approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id });
	let plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	let review = plan.todos.find((t) => t.id === id)?.review;
	expect(review?.state).toBe("reviewed");
	expect(review?.unreviewedShas).toBeUndefined();
	expect(review?.at).toBeString();

	// A fix cycle appends a second commit — only IT is the unreviewed delta.
	writeFileSync(join(repo, "impl2.ts"), "export {};\n");
	const second = gitCommitPaths("w1", "feat: step", ["impl2.ts"]);
	if (!second) throw new Error("commit failed");
	store.update(id, {
		artifacts: [
			{ kind: "commit", sha, label: "step" },
			{ kind: "commit", sha: second.sha, label: "step" },
		],
	});
	plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	review = plan.todos.find((t) => t.id === id)?.review;
	expect(review?.revision).toBe(2);
	expect(review?.unreviewedShas).toEqual([second.sha]);
});

test("an agent verdict watermarks the START-time shas — a commit landed mid-review stays the unreviewed delta", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id, sha } = committedItem(store, "step", "impl.ts");

	// Reopening a commit-only step does not invalidate an explicit review's immutable snapshot.
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	startTodoReview(ref);
	store.update(id, { status: "pending" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	expect(pendingReviewCurrent(ref)).toBe(true);

	// The worker lands another commit WHILE the reviewer's turn is streaming.
	writeFileSync(join(repo, "impl2.ts"), "export {};\n");
	const second = gitCommitPaths("w1", "feat: step", ["impl2.ts"]);
	if (!second) throw new Error("commit failed");
	store.update(id, {
		status: "done",
		artifacts: [
			{ kind: "commit", sha, label: "step" },
			{ kind: "commit", sha: second.sha, label: "step" },
		],
	});
	expect(pendingReviewCurrent(ref)).toBe(true);
	approveTodoReview(ref, "agent");
	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	const review = plan.todos.find((t) => t.id === id)?.review;
	expect(review?.state).toBe("reviewed");
	expect(review?.reviewing).toBeUndefined();
	expect(review?.unreviewedShas).toEqual([second.sha]);
	expect(readReviewRecords(repo, SESSION)[id]?.reviewedShas).toEqual([sha]);
});

test("requestTodoFix records changes_requested + feedback and renders the context package", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id, sha } = committedItem(store, "Implement FloodWait handling", "flood.ts");
	store.update(id, { summary: "Added throttling and fallback for failed batch sends." });

	const { pkg, previous, requested } = requestTodoFix({
		workspaceId: "w1",
		sessionId: SESSION,
		id,
		feedback: "Don't retry RetryAfter here. Propagate it.",
	});
	expect(previous).toBeUndefined();
	expect(pkg).toContain(`step ${id}`);
	expect(pkg).toContain("Implement FloodWait handling");
	expect(pkg).toContain("Added throttling and fallback");
	expect(pkg).toContain(sha.slice(0, 12));
	expect(pkg).toContain("Don't retry RetryAfter here. Propagate it.");
	expect(pkg).toContain("Do not create a new item");

	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	const review = plan.todos.find((t) => t.id === id)?.review;
	expect(review?.state).toBe("changes_requested");
	expect(review?.feedback).toBe("Don't retry RetryAfter here. Propagate it.");

	// A pre-turn send rejection rolls the record back to what it replaced (here: none).
	rollbackTodoFix({ workspaceId: "w1", sessionId: SESSION, id }, previous, requested);
	const after = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	expect(after.todos.find((t) => t.id === id)?.review?.state).toBe("unreviewed");
});

test("a failed fix request cannot roll back a newer review decision", () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	const { previous, requested } = requestTodoFix({
		workspaceId: "w1",
		sessionId: SESSION,
		id,
		feedback: "change it",
	});
	approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id });

	expect(rollbackTodoFix({ workspaceId: "w1", sessionId: SESSION, id }, previous, requested)).toBe(
		false,
	);
	expect(readReviewRecords(repo, SESSION)[id]?.state).toBe("reviewed");
});

test("review ops reject diff-less or unknown items; empty feedback is refused", () => {
	const store = new TodoStore(repo, SESSION);
	const research = store.add({ title: "research" });
	expect(() =>
		approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id: research.id }),
	).toThrow(/no change set/);
	expect(() =>
		approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id: "t_missing" }),
	).toThrow(/No TODO/);
	const { id } = committedItem(store, "step", "impl.ts");
	expect(() =>
		requestTodoFix({ workspaceId: "w1", sessionId: SESSION, id, feedback: "  " }),
	).toThrow(/must not be empty/);
});

test("a path-list fallback redo resets the review record (no sha to watermark against)", async () => {
	const store = new TodoStore(repo, SESSION);
	const todo = store.add({ title: "step" });
	store.update(todo.id, { status: "in_progress" });
	await reconcileChangeArtifacts(store, repo, SESSION, async () => []); // window (clean start)
	store.update(todo.id, { status: "done" });
	// No commit fn → path-list fallback.
	await reconcileChangeArtifacts(store, repo, SESSION, async () => ["a.ts"]);
	approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id: todo.id });
	// Re-open and re-work, landing in the fallback again — the stale decision is dropped.
	store.update(todo.id, { status: "in_progress" });
	await reconcileChangeArtifacts(store, repo, SESSION, async () => []);
	store.update(todo.id, { status: "done" });
	await reconcileChangeArtifacts(store, repo, SESSION, async () => ["b.ts"]);
	expect(readReviewRecords(repo, SESSION)[todo.id]).toBeUndefined();
});

test("removeTodo drops a pending/in_progress item plus its baseline + review record", async () => {
	const store = new TodoStore(repo, SESSION);
	const pending = store.add({ title: "pending work" });
	const active = store.add({ title: "active work" });
	store.update(active.id, { status: "in_progress" });
	setAutoCycles(repo, SESSION, active.id, 1);

	await removeTodo({ workspaceId: "w1", sessionId: SESSION, id: pending.id });
	const reads = spyOn(fs, "readFileSync");
	try {
		await removeTodo({ workspaceId: "w1", sessionId: SESSION, id: active.id });
		expect(
			reads.mock.calls.filter(([path]) => String(path).endsWith(".reviews.json")),
		).toHaveLength(1);
	} finally {
		reads.mockRestore();
	}

	const plan = new TodoStore(repo, SESSION).read();
	expect(plan.todos.find((t) => t.id === pending.id)).toBeUndefined();
	expect(plan.todos.find((t) => t.id === active.id)).toBeUndefined();
	expect(readAutoCycles(repo, SESSION, active.id)).toBeUndefined();
});

test.each(["discard", "plan", "plan and restore"])(
	"removeTodo keeps a wire owner retryable after failed %s",
	async (failure) => {
		const store = new TodoStore(repo, SESSION);
		const { id } = store.add({ title: "wire" });
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		await updateTodo({ ...ref, status: "in_progress" });
		setAutoCycles(repo, SESSION, id, 1);
		const remove = fs.rmSync;
		const rename = fs.renameSync;
		const spy =
			failure === "discard"
				? spyOn(fs, "rmSync").mockImplementation((path, options) => {
						if (String(path).endsWith(".baselines.json")) throw new Error("discard failed");
						remove(path, options);
					})
				: spyOn(fs, "renameSync").mockImplementation((from, to) => {
						if (to === store.file) {
							expect(otherSessionWindows(repo, "sibling")).toBe(false);
							throw new Error("plan failed");
						}
						if (failure === "plan and restore" && String(to).endsWith(".baselines.json"))
							throw new Error("restore failed");
						rename(from, to);
					});
		try {
			await expect(removeTodo(ref)).rejects.toThrow(
				failure === "discard" ? "discard failed" : "plan failed",
			);
			expect(store.get(id)?.status).toBe("in_progress");
			expect(otherSessionWindows(repo, "sibling")).toBe(true);
			expect(readAutoCycles(repo, SESSION, id)).toBe(1);
		} finally {
			spy.mockRestore();
		}
		expect(readWindows(repo, SESSION)).toEqual({ [id]: { wire: true } });
		await removeTodo(ref);
		expect(store.get(id)).toBeUndefined();
		expect(otherSessionWindows(repo, "sibling")).toBe(false);
		expect(readAutoCycles(repo, SESSION, id)).toBeUndefined();
	},
);

test("removeTodo refuses a done item \u2014 completed steps are the plan's history", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");

	await expect(removeTodo({ workspaceId: "w1", sessionId: SESSION, id })).rejects.toThrow(
		/already done/,
	);
	expect(new TodoStore(repo, SESSION).get(id)).toBeDefined();
});

test("removeTodo on an unknown id is a no-op (idempotent)", async () => {
	await expect(
		removeTodo({ workspaceId: "w1", sessionId: SESSION, id: "t_nope" }),
	).resolves.toEqual({ ok: true });
});

test("renderFixPackage names changed paths for the fallback change set", () => {
	const item = {
		id: "t_1",
		title: "step",
		status: "done" as const,
		origin: "agent" as const,
		artifacts: [
			{ kind: "change" as const, path: "a.ts" },
			{ kind: "change" as const, path: "b.ts" },
		],
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
	const pkg = renderFixPackage(item, "fix it");
	expect(pkg).toContain("changed paths: a.ts, b.ts");
});

test("review sidecar meta: pending marks; decoration ships reviewing/reviewedBy", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	const { startTodoReview } = await import("./todos");

	// Start review marks the item in flight (the `reviewing` decoration) and renders the package: a
	// change-set REFERENCE only — the reviewer role and output contract belong to host/reviewerRole.
	const { pkg } = startTodoReview({ workspaceId: "w1", sessionId: SESSION, id });
	expect(pkg).toContain(`Plan step ${id}`);
	expect(pkg).not.toContain("review_verdict");
	expect(pkg).not.toContain("add_review_comment");
	let plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	expect(plan.todos.find((t) => t.id === id)?.review?.reviewing).toBe(true);

	// An agent approve settles it, labeled, and clears the mark.
	approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id }, "agent");
	plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	const review = plan.todos.find((t) => t.id === id)?.review;
	expect(review?.state).toBe("reviewed");
	expect(review?.reviewedBy).toBe("agent");
	expect(review?.reviewing).toBeUndefined();
});

test("recordAgentChangesRequested stores the verdict note + autoCycles (fix rounds delivered)", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	const { recordAgentChangesRequested, todoReviewAutoCycles, todoReviewRecord, startTodoReview } =
		await import("./todos");
	startTodoReview({ workspaceId: "w1", sessionId: SESSION, id });
	recordAgentChangesRequested({
		workspaceId: "w1",
		sessionId: SESSION,
		id,
		note: "propagate RetryAfter",
		autoCycles: 1,
	});
	const record = todoReviewRecord({ workspaceId: "w1", sessionId: SESSION, id });
	expect(record?.state).toBe("changes_requested");
	expect(record?.feedback).toBe("propagate RetryAfter");
	expect(todoReviewAutoCycles({ workspaceId: "w1", sessionId: SESSION, id })).toBe(1);
	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	expect(plan.todos.find((t) => t.id === id)?.review?.reviewing).toBeUndefined();
});

test("a version-1 sidecar's terminal autoCycles (2) reads as terminal; a mid-cycle 1 stays 1", async () => {
	const { AUTO_CYCLES_TERMINAL } = await import("./reviews");
	const { todoReviewAutoCycles } = await import("./todos");
	mkdirSync(join(repo, ".thinkrail/context/todos"), { recursive: true });
	writeFileSync(
		join(repo, ".thinkrail/context/todos", `${SESSION}.reviews.json`),
		JSON.stringify({ version: 1, items: {}, autoCycles: { done: 2, mid: 1 } }),
	);
	const ref = (id: string) => ({ workspaceId: "w1", sessionId: SESSION, id });
	expect(todoReviewAutoCycles(ref("done"))).toBe(AUTO_CYCLES_TERMINAL);
	expect(todoReviewAutoCycles(ref("mid"))).toBe(1);
});

test("recordAgentChangesRequested writes record + cycle + pending-clear as one snapshot (no partial state on a late sidecar rename)", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	const { recordAgentChangesRequested, todoReviewAutoCycles, todoReviewRecord, startTodoReview } =
		await import("./todos");
	startTodoReview(ref);

	// Fail the SECOND sidecar rename. A three-write recorder would already have the record + autoCycles on
	// disk before clearing pending fails, stranding changes_requested at a spent cycle with pending still
	// set. One snapshot write means only ONE rename happens, so the injected failure never fires and the
	// transition is all-or-nothing.
	const realRename = fs.renameSync;
	let renames = 0;
	const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
		renames += 1;
		if (renames >= 2) throw new Error("sidecar rename failed");
		realRename(from, to);
	});
	try {
		recordAgentChangesRequested({ ...ref, note: "propagate RetryAfter", autoCycles: 1 });
	} finally {
		spy.mockRestore();
	}

	expect(renames).toBe(1);
	expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
	expect(todoReviewAutoCycles(ref)).toBe(1);
	const plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	expect(plan.todos.find((t) => t.id === id)?.review?.reviewing).toBeUndefined();
});

test("clearAllPendingReviews clears every session's stale in-flight mark under a workspace root, leaving a prior verdict untouched (host-restart reconciliation)", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");

	// A settled EARLIER round already recorded a verdict...
	approveTodoReview({ workspaceId: "w1", sessionId: SESSION, id }, "agent");
	// ...then a re-review starts (a later commit added an unreviewed delta) and marks the item
	// in-flight, but — this is the crash being simulated — no verdict is ever recorded for it: that's
	// exactly what makes the mark "stuck" (nothing durable or in-memory will ever settle it).
	startTodoReview({ workspaceId: "w1", sessionId: SESSION, id });

	let plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	expect(plan.todos.find((t) => t.id === id)?.review?.reviewing).toBe(true);

	// Simulates the boot-time sweep finding a mark from a process that no longer exists: nothing was
	// registered in this call's (fresh) in-memory maps, so every mark it finds predates it by construction.
	expect(clearAllPendingReviews(repo)).toEqual([{ sessionId: SESSION, itemIds: [id] }]);

	plan = await listTodos({ workspaceId: "w1", sessionId: SESSION });
	const review = plan.todos.find((t) => t.id === id)?.review;
	expect(review?.reviewing).toBeUndefined();
	// Only the spinner is a lease — the verdict already recorded (from before the interrupted
	// re-review) survives, same as the live per-session crash path (maybeCleanupStuckReviewSession)
	// this mirrors at boot: clearing `pending` never touches `items`.
	expect(review?.state).toBe("reviewed");

	// Idempotent: nothing left pending, so a repeat sweep (or a workspace with no reviews at all) is a
	// cheap no-op rather than an error.
	expect(clearAllPendingReviews(repo)).toEqual([]);
});

function toolStatus(store: TodoStore, id: string, status: TodoStatus) {
	store.update(id, { status });
	return maybeAttachChangeArtifacts("w1", SESSION);
}

test("resuming clean forgets reverted candidates but keeps owned artifacts", async () => {
	const store = new TodoStore(repo, SESSION);
	const owned = { kind: "change" as const, path: "README.md" };
	const { id } = store.add({ title: "first", artifacts: [owned] });
	const other = store.add({ title: "second" });
	const file = join(repo, "shared.ts");
	await toolStatus(store, id, "in_progress");
	writeFileSync(file, "temporary");
	await toolStatus(store, id, "pending");
	rmSync(file);
	await toolStatus(store, id, "in_progress");
	await toolStatus(store, id, "pending");
	await toolStatus(store, other.id, "in_progress");
	writeFileSync(file, "other step");
	await toolStatus(store, id, "done");
	expect(store.get(id)?.artifacts).toEqual([owned]);
});

test("a paused delta gets one check after a failed verification-only follow-up", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	const fix = { reviewId: "review", findingIds: ["rc_1"] };
	recordAgentChangesRequested({ ...ref, autoCycles: 1, fix });
	await toolStatus(store, id, "in_progress");
	await toolStatus(store, id, "done");
	expect(startTodoReview(ref, () => true, true).followUp).toBe(true);
	cancelTodoReview(ref);
	await toolStatus(store, id, "in_progress");
	writeFileSync(join(repo, "fix.ts"), "fix");
	await toolStatus(store, id, "pending");
	const completed = await toolStatus(store, id, "done");
	expect(completed).toEqual([id]);
	expect(listStoredReviewStates("w1", SESSION, completed)).toMatchObject([{ needsFollowUp: true }]);
	expect(readReviewMeta(repo, SESSION).droppedWatermarks?.[id]?.fix).toBeUndefined();
	await toolStatus(store, id, "pending");
	expect(await toolStatus(store, id, "done")).toEqual([]);
});

test.each(["current", "legacy", "legacy dropped", "legacy interrupted"])(
	"a first live fallback qualifies a %s commit-only round without resetting the cap",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id, sha } = committedItem(store, "step", "impl.ts");
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		recordAgentChangesRequested({ ...ref, autoCycles: 1 });
		const fix = { reviewId: "review", findingIds: ["rc_1"] };
		if (kind !== "current") {
			putReviewRecord(repo, SESSION, id, {
				state: "changes_requested",
				...(kind === "legacy interrupted" && { fix }),
				reviewedShas: [sha],
				at: new Date().toISOString(),
			});
			if (kind === "legacy dropped") dropReviewRecord(repo, SESSION, id);
		}
		expect(listStoredReviewStates("w1", SESSION)).toMatchObject([{ id, needsFollowUp: false }]);
		store.update(id, { status: "in_progress" });
		await reconcileChangeArtifacts(store, repo, SESSION, async () => []);
		store.update(id, { status: "done" });
		const failed =
			kind === "legacy interrupted" && spyOn(store, "update").mockReturnValueOnce(undefined);
		await reconcileChangeArtifacts(store, repo, SESSION, async () => ["fix.ts"]);
		if (failed) {
			failed.mockRestore();
			expect(await toolStatus(store, id, "pending")).toEqual([]);
			expect(readReviewMeta(repo, SESSION).droppedWatermarks?.[id]?.fix).toEqual(fix);
			expect(await toolStatus(store, id, "done")).toEqual([id]);
		}
		expect(readReviewRecords(repo, SESSION)[id]).toBeUndefined();
		expect(todoReviewAutoCycles(ref)).toBe(1);
		expect(listStoredReviewStates("w1", SESSION)).toMatchObject([{ id, needsFollowUp: true }]);
		const review = (await listTodos(ref)).todos.find((t) => t.id === id)?.review;
		expect(review?.state).toBe("unreviewed");
		expect(review?.reviewing).toBeUndefined();
		expect(startTodoReview(ref, undefined, true).followUp).toBe(true);
	},
);

test.each(["restore", "remove", "edit", "extend"])(
	"%s an owned path invalidates review without losing the other live path",
	async (action) => {
		const store = new TodoStore(repo, SESSION);
		const paths = ["README.md", "new.ts"];
		const artifacts = paths.map((path) => ({ kind: "change" as const, path }));
		const { id } = store.add({ title: "step", artifacts });
		writeFileSync(join(repo, "README.md"), "dirty");
		writeFileSync(join(repo, "new.ts"), "new");
		const commit = () => {
			throw new Error("baseline dirt must never be committed");
		};
		const redo = async (edit: () => void, now: string[], expected = artifacts) => {
			recordAgentChangesRequested({
				workspaceId: "w1",
				sessionId: SESSION,
				id,
				autoCycles: 1,
				autoReReviewed: true,
			});
			store.update(id, { status: "in_progress" });
			await reconcileChangeArtifacts(store, repo, SESSION, async () => paths, commit);
			edit();
			store.update(id, { status: "done" });
			await reconcileChangeArtifacts(store, repo, SESSION, async () => now, commit);
			expect(readReviewRecords(repo, SESSION)[id]).toBeUndefined();
			expect(readAutoCycles(repo, SESSION, id)).toBe(1);
			expect(store.get(id)?.artifacts).toEqual(expected);
		};
		if (action === "extend")
			await redo(
				() => writeFileSync(join(repo, "another.ts"), "added"),
				[...paths, "another.ts"],
				[...artifacts, { kind: "change", path: "another.ts" }],
			);
		else if (action === "restore")
			await redo(() => writeFileSync(join(repo, "README.md"), "# repo\n"), ["new.ts"]);
		else if (action === "remove") await redo(() => rmSync(join(repo, "new.ts")), ["README.md"]);
		else {
			await redo(() => writeFileSync(join(repo, "README.md"), "edited"), paths);
			await redo(() => writeFileSync(join(repo, "new.ts"), "also edited"), paths);
		}
	},
);

test("live review identity distinguishes bytes, Git mode, symlink target, type and missing entries", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = store.add({ title: "step", artifacts: [{ kind: "change", path: "entry" }] });
	store.update(id, { status: "done" });
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	const file = join(repo, "entry");
	const approve = () => approveTodoReview({ ...ref, autoReReviewed: true }, "agent");
	const current = () => alreadyAutoReReviewed(ref);
	approve();
	expect(current()).toBe(true);
	writeFileSync(file, "README.md", { mode: 0o644 });
	expect(current()).toBe(false);
	approve();
	fs.chmodSync(file, 0o600);
	expect(current()).toBe(true);
	fs.chmodSync(file, 0o755);
	expect(current()).toBe(false);
	approve();
	rmSync(file);
	fs.symlinkSync("README.md", file);
	expect(current()).toBe(false);
	approve();
	writeFileSync(join(repo, "README.md"), "changed referent");
	expect(current()).toBe(true);
	rmSync(file);
	fs.symlinkSync("other", file);
	expect(current()).toBe(false);
	approve();
	rmSync(file);
	expect(current()).toBe(false);
	approve();
	writeFileSync(file, Buffer.from([0xff]));
	approve();
	writeFileSync(file, Buffer.from([0xfe]));
	expect(current()).toBe(false);
	expect((await listTodos(ref)).todos[0]?.review?.state).toBe("unreviewed");
});

test("an oversized live path is never read into a review or mistaken for a missing file", () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = store.add({ title: "step", artifacts: [{ kind: "change", path: "large" }] });
	store.update(id, { status: "done" });
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	approveTodoReview({ ...ref, autoReReviewed: true }, "agent");
	const path = join(repo, "large");
	writeFileSync(path, "");
	fs.truncateSync(path, 64 * 1024 * 1024);
	expect(() => alreadyAutoReReviewed(ref)).toThrow("Cannot snapshot");
	expect(() => startTodoReview(ref)).toThrow("Cannot snapshot");
});

test.each(["same step", "other step", "persistent failure"])(
	"a review rename failure on reopen cannot lose the new work window (%s)",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id } = store.add({ title: "A", artifacts: [{ kind: "change", path: "removed" }] });
		store.update(id, { status: "done" });
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		startTodoReview(ref);
		const active = kind === "same step" ? id : store.add({ title: "B" }).id;
		store.update(id, { status: "pending" });
		store.update(active, { status: "in_progress" });
		const head = gitHeadSha("w1");
		const rename = fs.renameSync;
		let attempts = 0;
		const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
			if (String(to).endsWith(".reviews.json")) {
				attempts++;
				if (attempts === 1 || kind === "persistent failure") throw new Error("review write failed");
			}
			rename(from, to);
		});
		try {
			const opening = maybeAttachChangeArtifacts("w1", SESSION);
			expect(readBaselines(repo, SESSION)[active]?.head).toBe(head);
			writeFileSync(join(repo, "work.ts"), "new work");
			await opening;
		} finally {
			spy.mockRestore();
		}
		expect(attempts).toBe(2);
		if (kind !== "persistent failure") {
			expect(readReviewMeta(repo, SESSION).replacements).toEqual([id]);
			store.update(id, { status: "done", verification: "new check" });
		}
		if (active !== id) store.update(active, { status: "done" });
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual(
			kind === "other step" ? [active, id] : [active],
		);
		expect(readReviewMeta(repo, SESSION)).toMatchObject({ pending: {}, replacements: [id] });
		expect(pendingReviewCurrent(ref)).toBe(false);
		const sha = gitHeadSha("w1");
		expect(sha).not.toBe(head);
		expect(store.get(active)?.artifacts).toMatchObject([{ kind: "commit", sha }]);
	},
);

test.each(["automatic commit", "live", "cancel", "failed read"])(
	"a missed reopen survives unchanged done until superseded or cancelled (%s)",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id } = store.add({
			title: "step",
			artifacts:
				kind === "automatic commit"
					? [{ kind: "commit", sha: "sha1" }]
					: [{ kind: "change", path: "README.md" }],
		});
		store.update(id, { status: "done" });
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		startTodoReview({ ...ref, autoReReviewed: kind === "automatic commit" });
		const rename = fs.renameSync;
		const read = fs.readFileSync;
		let attempts = 0;
		const check = (path: unknown) => {
			if (String(path).endsWith(".reviews.json")) {
				attempts++;
				throw new Error("sidecar unavailable");
			}
		};
		const failRead = (...args: Parameters<typeof read>) => {
			check(args[0]);
			return read(...args);
		};
		const spy =
			kind === "failed read"
				? spyOn(fs, "readFileSync").mockImplementation(failRead as typeof read)
				: spyOn(fs, "renameSync").mockImplementation((from, to) => {
						check(to);
						rename(from, to);
					});
		try {
			store.update(id, { status: "pending" });
			await maybeAttachChangeArtifacts("w1", SESSION);
			expect(attempts).toBe(2);
			store.update(id, { status: "done", verification: "changed claim" });
			if (kind === "live") expect(pendingReviewCurrent(ref)).toBe(false);
		} finally {
			spy.mockRestore();
		}
		if (kind === "cancel") cancelTodoReview(ref);
		expect(pendingReviewCurrent(ref)).toBe(false);
		expect(readReviewMeta(repo, SESSION).replacements).toEqual(kind === "cancel" ? [] : [id]);
		startTodoReview({ ...ref, autoReReviewed: true });
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
		expect(pendingReviewCurrent(ref)).toBe(true);
	},
);

test("queued tool ends cannot commit the next active step's work under the previous step", async () => {
	const store = new TodoStore(repo, SESSION);
	const first = store.add({ title: "first" });
	const second = store.add({ title: "second" });
	const head = gitHeadSha("w1");
	store.update(first.id, { status: "in_progress" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	writeFileSync(join(repo, "first.ts"), "first");
	const gate = Promise.withResolvers<void>();
	const blocker = enqueueTodoMutation("w1", () => gate.promise);
	store.update(first.id, { status: "done" });
	const closing = maybeAttachChangeArtifacts("w1", SESSION);
	store.update(second.id, { status: "in_progress" });
	const opening = maybeAttachChangeArtifacts("w1", SESSION);
	writeFileSync(join(repo, "second.ts"), "second");
	gate.resolve();
	await blocker;
	expect((await Promise.all([closing, opening])).flat()).toEqual([first.id]);
	expect(gitHeadSha("w1")).toBe(head);
	expect(readBaselines(repo, SESSION)[second.id]?.paths).toEqual(["first.ts"]);
});

function failBaselineReads(sessionId: string, count = Infinity) {
	const read = fs.readFileSync;
	const fail = (...args: Parameters<typeof read>) => {
		if (String(args[0]).endsWith(`${sessionId}.baselines.json`) && count-- > 0)
			throw Object.assign(new Error("baseline unavailable"), { code: "EIO" });
		return read(...args);
	};
	return spyOn(fs, "readFileSync").mockImplementation(fail as typeof read);
}

test("a failed capture keeps an older window shared even if both steps finish before the queue drains", async () => {
	const store = new TodoStore(repo, SESSION);
	const first = store.add({ title: "first" });
	const second = store.add({ title: "second" });
	const head = gitHeadSha("w1");
	store.update(first.id, { status: "in_progress" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	writeFileSync(join(repo, "first.ts"), "first");
	const gate = Promise.withResolvers<void>();
	const blocker = enqueueTodoMutation("w1", () => gate.promise);
	store.update(first.id, { status: "done" });
	const closing = maybeAttachChangeArtifacts("w1", SESSION);
	store.update(second.id, { status: "in_progress" });
	const spy = failBaselineReads(SESSION, 2);
	const queued = [closing];
	try {
		queued.push(maybeAttachChangeArtifacts("w1", SESSION));
		writeFileSync(join(repo, "second.ts"), "second");
		store.update(second.id, { status: "done" });
		queued.push(maybeAttachChangeArtifacts("w1", SESSION));
	} finally {
		spy.mockRestore();
		gate.resolve();
	}
	await blocker;
	expect((await Promise.all(queued)).flat()).toEqual([first.id]);
	expect(gitHeadSha("w1")).toBe(head);
});

test("an unreadable sibling stays shared even if it recovers only after the newer window closes", async () => {
	const store = new TodoStore(repo, SESSION);
	const sibling = new TodoStore(repo, "sibling");
	const first = store.add({ title: "first" });
	const second = sibling.add({ title: "second" });
	const head = gitHeadSha("w1");
	store.update(first.id, { status: "in_progress" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	const spy = failBaselineReads(SESSION);
	try {
		sibling.update(second.id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", "sibling");
		expect(readBaselines(repo, "sibling")[second.id]?.shared).toBe(true);
		writeFileSync(join(repo, "second.ts"), "second");
		sibling.update(second.id, { status: "done" });
		expect(await maybeAttachChangeArtifacts("w1", "sibling")).toEqual([second.id]);
	} finally {
		spy.mockRestore();
	}
	expect(readBaselines(repo, SESSION)[first.id]).toMatchObject({ head, shared: true });
	store.update(first.id, { status: "done" });
	expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([first.id]);
	expect(gitHeadSha("w1")).toBe(head);
});

test.each(["success", "read failure", "discard failure"])(
	"a tool pause invalidates a held window before direct done (%s)",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id, sha } = committedItem(store, "step", "impl.ts");
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		const fix = { reviewId: "review", findingIds: ["rc_1"] };
		recordAgentChangesRequested({ ...ref, autoCycles: 1, fix });
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		const gate = Promise.withResolvers<void>();
		const blocker = enqueueTodoMutation("w1", () => gate.promise);
		const remove = fs.rmSync;
		const spy =
			kind === "read failure"
				? failBaselineReads(SESSION)
				: spyOn(fs, "rmSync").mockImplementation((path, options) => {
						if (kind === "discard failure" && String(path).endsWith(".baselines.json"))
							throw new Error("cannot discard");
						remove(path, options);
					});
		store.update(id, { status: "pending" });
		const paused = maybeAttachChangeArtifacts("w1", SESSION);
		let done: Promise<string[]>;
		try {
			if (kind !== "read failure") expect(readBaselines(repo, SESSION)).toEqual({});
			if (kind === "read failure") spy.mockRestore();
			writeFileSync(join(repo, "unrelated.ts"), "not a fix");
			store.update(id, { status: "done" });
			done = maybeAttachChangeArtifacts("w1", SESSION);
		} finally {
			if (kind !== "read failure") spy.mockRestore();
			gate.resolve();
		}
		await blocker;
		expect(await paused).toEqual([]);
		expect(await done).toEqual([id]);
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
		expect(readBaselines(repo, SESSION)).toEqual({});
		expect(readReviewRecords(repo, SESSION)[id]?.fix).toEqual(fix);
		expect(gitHeadSha("w1")).toBe(sha);
		expect(store.get(id)?.artifacts).toEqual([{ kind: "commit", sha, label: "step" }]);
	},
);

test.each(["same session", "other session", "shared write failure"])(
	"a wire-only step permanently overlaps an ordinary done window (%s)",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const sessionId = kind === "other session" ? "sibling" : SESSION;
		const { id } = store.add({ title: "tool" });
		const second = new TodoStore(repo, sessionId).add({ title: "wire" });
		const head = gitHeadSha("w1");
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		await updateTodo({ workspaceId: "w1", sessionId: SESSION, id, status: "done" });
		const ref = { workspaceId: "w1", sessionId, id: second.id };
		const rename = fs.renameSync;
		const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
			if (kind === "shared write failure" && String(to).endsWith(".baselines.json"))
				throw new Error("cannot mark shared");
			rename(from, to);
		});
		await updateTodo({ ...ref, status: "in_progress" }).finally(() => spy.mockRestore());
		expect(readBaselines(repo, sessionId)[second.id]).toBeUndefined();
		writeFileSync(join(repo, "wire.ts"), "wire only");
		await updateTodo({ ...ref, status: "done" });
		expect(readBaselines(repo, SESSION)[id]?.shared).toBe(true);
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([id]);
		expect(gitHeadSha("w1")).toBe(head);
		expect(store.get(id)?.artifacts).toEqual([{ kind: "change", path: "wire.ts" }]);
	},
);

test("only a matching tool start takes over a wire owner, from the current dirt", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = store.add({ title: "wire" });
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	const head = gitHeadSha("w1");
	await updateTodo({ ...ref, status: "in_progress" });
	const event = {
		type: "tool_execution_end" as const,
		toolName: "todo_update",
		toolCallId: "call",
		isError: false,
		result: { details: { startedId: id } },
	};
	const edit = store.update(id, { note: "no status change" });
	await maybeAttachChangeArtifacts("w1", SESSION, { ...event, result: { details: edit } });
	await maybeAttachChangeArtifacts("w1", SESSION, { ...event, isError: true });
	await maybeAttachChangeArtifacts("w1", SESSION, {
		...event,
		result: { details: { startedId: "other" } },
	});
	expect(readWindows(repo, SESSION)[id]).toEqual({ wire: true });
	writeFileSync(join(repo, "before.ts"), "wire only");
	store.update(id, { status: "in_progress" });
	const capture = maybeAttachChangeArtifacts("w1", SESSION, event);
	const window = readWindows(repo, SESSION)[id];
	expect(window?.wire).toBeUndefined();
	expect(window?.base).toMatchObject({ head, paths: ["before.ts"] });
	writeFileSync(join(repo, "after.ts"), "tool work");
	await capture;
	await updateTodo({ ...ref, status: "done" });
	await updateTodo({ ...ref, status: "done" });
	expect(readWindows(repo, SESSION)[id]).toEqual(window);
	expect(store.get(id)?.artifacts).toBeUndefined();
	expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([id]);
	expect(store.get(id)?.artifacts).toEqual([{ kind: "change", path: "after.ts" }]);
	expect(gitHeadSha("w1")).toBe(head);
});

test.each(["done", "pending", "demotion", "removal", "tool finish"])(
	"a wire-only owner overlaps a later sibling until %s",
	async (end) => {
		const store = new TodoStore(repo, SESSION);
		const sibling = new TodoStore(repo, "sibling");
		const { id } = store.add({ title: "wire" });
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		const step = sibling.add({ title: "tool" });
		const head = gitHeadSha("w1");
		await updateTodo({ ...ref, status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION, {
			type: "tool_execution_end",
			toolName: "todo_list",
			toolCallId: "list",
			result: {},
			isError: false,
		});
		expect(readWindows(repo, SESSION)[id]).toEqual({ wire: true });
		expect(otherSessionWindows(repo, "sibling")).toBe(true);
		sibling.update(step.id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", "sibling");
		expect(readBaselines(repo, "sibling")[step.id]?.shared).toBe(true);
		writeFileSync(join(repo, "wire.ts"), "mine");
		writeFileSync(join(repo, "tool.ts"), "theirs");
		if (end === "removal") await removeTodo(ref);
		else if (end === "demotion") {
			const next = store.add({ title: "next" });
			await updateTodo({ ...ref, id: next.id, status: "in_progress" });
			expect(readWindows(repo, SESSION)).toEqual({ [next.id]: { wire: true } });
			await updateTodo({ ...ref, id: next.id, status: "done" });
		} else if (end === "tool finish") {
			store.update(id, { status: "done" });
			expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
		} else await updateTodo({ ...ref, status: end === "done" ? "done" : "pending" });
		expect(otherSessionWindows(repo, "sibling")).toBe(false);
		expect(store.get(id)?.artifacts).toBeUndefined();
		sibling.update(step.id, { status: "done" });
		expect(await maybeAttachChangeArtifacts("w1", "sibling")).toEqual([step.id]);
		expect(gitHeadSha("w1")).toBe(head);
	},
);

function failOwnerScan(store: TodoStore, code: string, count = Infinity) {
	const read = fs.readdirSync;
	const fail = (...args: Parameters<typeof read>) => {
		if (String(args[0]) === dirname(store.file) && count-- > 0)
			throw Object.assign(new Error("scan failed"), { code });
		return read(...args);
	};
	return spyOn(fs, "readdirSync").mockImplementation(fail as typeof read);
}

test("owner scans retry EIO once and only treat ENOENT as empty", () => {
	const store = new TodoStore(repo, SESSION);
	for (const [code, count, blocked] of [
		["ENOENT", 2, false],
		["EIO", 1, false],
		["EIO", 2, true],
	] as const) {
		const spy = failOwnerScan(store, code, count);
		try {
			expect(otherSessionWindows(repo, SESSION)).toBe(blocked);
			expect(spy).toHaveBeenCalledTimes(code === "ENOENT" ? 1 : 2);
		} finally {
			spy.mockRestore();
		}
	}
});

test("an unknown owner stays shared through scan recovery after another chat closes", async () => {
	const store = new TodoStore(repo, SESSION);
	const sibling = new TodoStore(repo, "sibling");
	const { id } = store.add({ title: "first" });
	const second = sibling.add({ title: "second" });
	const head = gitHeadSha("w1");
	store.update(id, { status: "in_progress" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	const spy = failOwnerScan(store, "EIO");
	try {
		sibling.update(second.id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", "sibling");
		expect(readBaselines(repo, "sibling")[second.id]?.shared).toBe(true);
		writeFileSync(join(repo, "second.ts"), "theirs");
		sibling.update(second.id, { status: "done" });
		expect(await maybeAttachChangeArtifacts("w1", "sibling")).toEqual([second.id]);
	} finally {
		spy.mockRestore();
	}
	expect(otherSessionWindows(repo, SESSION)).toBe(false);
	expect(readBaselines(repo, SESSION)[id]?.shared).toBe(true);
	store.update(id, { status: "done" });
	expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([id]);
	expect(gitHeadSha("w1")).toBe(head);
	store.update(id, { status: "in_progress" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	expect(readBaselines(repo, SESSION)[id]?.shared).toBeUndefined();
});

test.each(["pause", "demotion with failed restore"])(
	"a failed wire plan rename restores the original active window (%s)",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id } = store.add({ title: "active" });
		const second = store.add({ title: "next" });
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		const original = readBaselines(repo, SESSION);
		writeFileSync(join(repo, "active.ts"), "already edited");
		const rename = fs.renameSync;
		const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
			if (to === store.file) throw new Error("plan failed");
			if (kind !== "pause" && String(to).endsWith(".baselines.json"))
				throw new Error("restore failed");
			rename(from, to);
		});
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		try {
			const interrupt =
				kind === "pause"
					? updateTodo({ ...ref, status: "pending" })
					: updateTodo({ ...ref, id: second.id, status: "in_progress" });
			await expect(interrupt).rejects.toThrow("plan failed");
			expect(store.get(id)?.status).toBe("in_progress");
			expect(readBaselines(repo, SESSION)).toEqual(original);
		} finally {
			spy.mockRestore();
		}
		expect(readBaselines(repo, SESSION)).toEqual(original);
		store.update(id, { status: "done" });
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([id]);
		expect(gitHeadSha("w1")).not.toBe(original[id]?.head);
		expect(store.get(id)?.artifacts).toMatchObject([{ kind: "commit", sha: gitHeadSha("w1") }]);
	},
);

test.each(["checkpoint", "plan read", "attachment", "removal", "ordinary tool removal"])(
	"wire done retries only attachment and closure after failed %s",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id, sha } = committedItem(store, "step", "first.ts");
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		const fix = { reviewId: "review", findingIds: ["rc_1"] };
		const ordinary = kind === "ordinary tool removal";
		if (!ordinary) recordAgentChangesRequested({ ...ref, autoCycles: 1, fix });
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		writeFileSync(join(repo, "fix.ts"), "fixed");
		const completed: string[][] = [];
		const done = () =>
			updateTodo({ ...ref, status: "done" }, (ids) => {
				completed.push(ids);
			});
		const rename = fs.renameSync;
		const read = fs.readFileSync;
		let failedRead = false;
		const fail = (...args: Parameters<typeof read>) => {
			if (args[0] === store.file && !failedRead && gitHeadSha("w1") !== sha) {
				failedRead = true;
				throw Object.assign(new Error("post-commit EIO"), { code: "EIO" });
			}
			return read(...args);
		};
		let planWrites = 0;
		const spy =
			kind === "plan read"
				? spyOn(fs, "readFileSync").mockImplementation(fail as typeof read)
				: kind === "removal" || ordinary
					? failWindowRemoval()
					: spyOn(fs, "renameSync").mockImplementation((from, to) => {
							if (kind === "checkpoint" && String(to).endsWith(".baselines.json"))
								throw new Error("cannot seal");
							if (kind === "attachment" && to === store.file && ++planWrites === 2)
								throw new Error("cannot attach");
							rename(from, to);
						});
		try {
			if (ordinary) {
				store.update(id, { status: "done" });
				expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
			} else await done();
		} finally {
			spy.mockRestore();
		}
		const fixed = gitHeadSha("w1");
		expect(failedRead).toBe(kind === "plan read");
		expect(fixed).not.toBe(sha);
		expect(completed).toEqual([]);
		if (!ordinary) expect(readReviewRecords(repo, SESSION)[id]?.fix).toEqual(fix);
		expect(() => startTodoReview(ref)).toThrow();
		writeFileSync(join(repo, "later.ts"), "unrelated commit");
		const later = gitCommitPaths("w1", "later", ["later.ts"]);
		writeFileSync(join(repo, "dirty.ts"), "not part of the fix");
		await done();
		await done();
		expect(completed).toEqual([[id]]);
		expect(gitHeadSha("w1")).toBe(later?.sha ?? null);
		expect(store.get(id)?.artifacts).toMatchObject([
			{ kind: "commit", sha },
			{ kind: "commit", sha: fixed },
		]);
		if (!ordinary) expect(readReviewRecords(repo, SESSION)[id]?.fix?.completedAt).toBeNumber();
		expect(readBaselines(repo, SESSION)).toEqual({});
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
	},
);

function failWindowRemoval() {
	const remove = fs.rmSync;
	return spyOn(fs, "rmSync").mockImplementation((path, options) => {
		if (String(path).endsWith(".baselines.json")) throw new Error("cannot remove");
		remove(path, options);
	});
}

test.each([
	["todo_remove", false],
	["session.delete", false],
	["todo_remove", true],
	["session.delete", true],
] as const)("sibling scans retry failed %s cleanup (replacement: %p)", async (action, replaced) => {
	const store = new TodoStore(repo, SESSION);
	const { id } = store.add({ title: "wire" });
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	await updateTodo({ ...ref, status: "in_progress" });
	const path = join(dirname(store.file), `${SESSION}.baselines.json`);
	const spy = failWindowRemoval();
	try {
		if (action === "session.delete") await removeSessionTodoWindows(ref);
		else {
			store.remove(id);
			await maybeAttachChangeArtifacts("w1", SESSION);
		}
		expect(otherSessionWindows(repo, "sibling")).toBe(false);
		expect(fs.existsSync(path)).toBe(true);
	} finally {
		spy.mockRestore();
	}
	const fresh = { [id]: { base: { paths: [], head: null, windowId: "new" } } };
	if (replaced) writeFileSync(path, JSON.stringify({ version: 2, items: fresh }));
	expect(otherSessionWindows(repo, "sibling")).toBe(replaced);
	expect(fs.existsSync(path)).toBe(replaced);
	if (replaced) expect(readWindows(repo, SESSION)).toEqual(fresh);
});

test.each(["verification", "adoption", "live"])(
	"retrying a failed %s closure ignores later commits and dirt",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id, sha } = committedItem(store, "step", "impl.ts");
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		if (kind === "live") writeFileSync(join(repo, "foreign.ts"), "existing");
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		if (kind !== "verification") writeFileSync(join(repo, "fix.ts"), "fixed");
		const adopted = kind === "adoption" ? gitCommitPaths("w1", "worker", ["fix.ts"]) : null;
		store.update(id, { status: "done" });
		const spy = failWindowRemoval();
		expect(
			await maybeAttachChangeArtifacts("w1", SESSION).finally(() => spy.mockRestore()),
		).toEqual([]);
		const expected: TodoArtifact[] = [{ kind: "commit", sha, label: "step" }];
		if (adopted) expected.push({ kind: "commit", sha: adopted.sha, label: "worker" });
		if (kind === "live") expected.push({ kind: "change", path: "fix.ts" });
		expect(store.get(id)?.artifacts).toEqual(expected);
		writeFileSync(join(repo, "later.ts"), "later");
		const later = gitCommitPaths("w1", "later", ["later.ts"]);
		writeFileSync(join(repo, "dirty.ts"), "not a fix");
		const completed: string[][] = [];
		await updateTodo({ ...ref, status: "done" }, (ids) => {
			completed.push(ids);
		});
		expect(completed).toEqual([[id]]);
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
		expect(gitHeadSha("w1")).toBe(later?.sha ?? null);
		expect(store.get(id)?.artifacts).toEqual(expected);
	},
);

test.each(["reopen after removal", "reopen before attachment", "tool pause", "wire pause"])(
	"%s retains sealed history without completing the old window",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const { id, sha } = committedItem(store, "step", "impl.ts");
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		const fix = { reviewId: "review", findingIds: ["rc_1"] };
		recordAgentChangesRequested({ ...ref, autoCycles: 1, fix });
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		writeFileSync(join(repo, "fix.ts"), "first fix");
		store.update(id, { status: "done" });
		const rename = fs.renameSync;
		const spy =
			kind === "reopen after removal"
				? failWindowRemoval()
				: spyOn(fs, "renameSync").mockImplementation((from, to) => {
						if (to === store.file) throw new Error("cannot attach");
						rename(from, to);
					});
		expect(
			await maybeAttachChangeArtifacts("w1", SESSION).finally(() => spy.mockRestore()),
		).toEqual([]);
		const fixed = gitHeadSha("w1");
		if (!fixed) throw new Error("missing commit");
		expect(fixed).not.toBe(sha);
		const paused = kind.endsWith("pause");
		if (kind === "wire pause") await updateTodo({ ...ref, status: "pending" });
		else {
			store.update(id, { status: paused ? "pending" : "in_progress" });
			const removal = paused ? failWindowRemoval() : undefined;
			try {
				expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
				if (paused) {
					store.update(id, { status: "done" });
					expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
				}
			} finally {
				removal?.mockRestore();
			}
		}
		expect(readReviewRecords(repo, SESSION)[id]?.fix).toEqual(fix);
		expect(store.get(id)?.artifacts?.map((a) => a.sha)).toEqual([sha, fixed]);
		expect(readBaselines(repo, SESSION)[id]?.head).toBe(paused ? undefined : fixed);
		writeFileSync(join(repo, "next.ts"), "later work");
		store.update(id, { status: "done" });
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([id]);
		if (paused) {
			expect(gitHeadSha("w1")).toBe(fixed);
			expect(readReviewRecords(repo, SESSION)[id]?.fix).toEqual(fix);
		} else {
			const next = gitHeadSha("w1");
			if (!next) throw new Error("missing redo commit");
			expect(next).not.toBe(fixed);
			expect(store.get(id)?.artifacts?.map((a) => a.sha)).toEqual([sha, fixed, next]);
			expect(readReviewRecords(repo, SESSION)[id]?.fix?.completedAt).toBeNumber();
		}
		expect(readWindows(repo, SESSION)).toEqual({});
	},
);

test.each(["pause", "demotion"])(
	"wire %s discards an interrupted tool window before another step's edits",
	async (kind) => {
		const store = new TodoStore(repo, SESSION);
		const first = committedItem(store, "tool step", "first.ts");
		const second = store.add({ title: "wire step" });
		const ref = { workspaceId: "w1", sessionId: SESSION, id: first.id };
		startTodoReview({ ...ref, autoReReviewed: true });
		store.update(first.id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		expect(readBaselines(repo, SESSION)[first.id]).toBeDefined();
		const interrupt = () =>
			kind === "pause"
				? updateTodo({ ...ref, status: "pending" })
				: updateTodo({ ...ref, id: second.id, status: "in_progress" });
		const remove = fs.rmSync;
		const spy = spyOn(fs, "rmSync").mockImplementation((path, options) => {
			if (String(path).endsWith(".baselines.json")) throw new Error("cannot discard window");
			remove(path, options);
		});
		try {
			await expect(interrupt()).rejects.toThrow("cannot discard window");
		} finally {
			spy.mockRestore();
		}
		expect(store.get(first.id)?.status).toBe("in_progress");
		expect(store.get(second.id)?.status).toBe("pending");
		await interrupt();
		if (kind === "pause") await updateTodo({ ...ref, id: second.id, status: "in_progress" });
		expect(store.get(first.id)?.status).toBe("pending");
		expect(readBaselines(repo, SESSION)).toEqual({});
		writeFileSync(join(repo, "unrelated.ts"), "second step only");
		await updateTodo({ ...ref, id: second.id, status: "done" });
		const completed: string[][] = [];
		await updateTodo({ ...ref, status: "done" }, (ids) => {
			completed.push(ids);
		});
		expect(completed).toEqual([[first.id]]);
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
		expect(gitHeadSha("w1")).toBe(first.sha);
		expect(store.get(first.id)?.artifacts).toEqual([
			{ kind: "commit", sha: first.sha, label: "tool step" },
		]);
		expect(store.get(second.id)?.artifacts).toBeUndefined();
	},
);

test.each(["preflight", "reconcile"])(
	"wire done defers a replacement on exhausted baseline reads during %s",
	async (stage) => {
		const store = new TodoStore(repo, SESSION);
		const { id, sha } = committedItem(store, "step", "first.ts");
		const ref = { workspaceId: "w1", sessionId: SESSION, id };
		startTodoReview({ ...ref, autoReReviewed: true });
		store.update(id, { status: "in_progress" });
		await maybeAttachChangeArtifacts("w1", SESSION);
		writeFileSync(join(repo, "fix.ts"), "fixed");
		const read = fs.readFileSync;
		let attempts = 0;
		const fail = (...args: Parameters<typeof read>) => {
			if (
				String(args[0]).endsWith(".baselines.json") &&
				++attempts > (stage === "preflight" ? 0 : 1)
			)
				throw Object.assign(new Error("baseline unavailable"), { code: "EIO" });
			return read(...args);
		};
		const completed: string[][] = [];
		const done = () =>
			updateTodo({ ...ref, status: "done" }, (ids) => {
				completed.push(ids);
			});
		const spy = spyOn(fs, "readFileSync").mockImplementation(fail as typeof read);
		try {
			if (stage === "preflight") await expect(done()).rejects.toThrow("baseline unavailable");
			else await done();
		} finally {
			spy.mockRestore();
		}
		expect(store.get(id)?.status).toBe(stage === "preflight" ? "in_progress" : "done");
		expect(completed).toEqual([]);
		expect(gitHeadSha("w1")).toBe(sha);
		expect(readBaselines(repo, SESSION)[id]?.head).toBe(sha);
		expect(readReviewMeta(repo, SESSION).replacements).toEqual([id]);
		expect(listStoredReviewStates("w1", SESSION, [id])).toMatchObject([
			{ id, needsFollowUp: false },
		]);
		expect(() => startTodoReview(ref)).toThrow();
		await done();
		expect(completed).toEqual([[id]]);
		expect(gitHeadSha("w1")).not.toBe(sha);
		expect(startTodoReview(ref).reviewedSha).toBe(gitHeadSha("w1") ?? "");
	},
);

test.each(["pending", "in_progress"] as const)(
	"exhausted baseline classification preserves a single completion after %s",
	async (status) => {
		const store = new TodoStore(repo, SESSION);
		const { id } = committedItem(store, "step", "impl.ts");
		startTodoReview({ workspaceId: "w1", sessionId: SESSION, id, autoReReviewed: true });
		store.update(id, { status });
		await maybeAttachChangeArtifacts("w1", SESSION);
		store.update(id, { status: "done" });
		const spy = failBaselineReads(SESSION, 2);
		try {
			// A real window can still close in the queued pass if reads recover then.
			expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual(
				status === "pending" ? [] : [id],
			);
		} finally {
			spy.mockRestore();
		}
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual(
			status === "pending" ? [id] : [],
		);
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
	},
);

test("a queued window closure and the replacement edge report one completion between them", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = committedItem(store, "step", "impl.ts");
	startTodoReview({ workspaceId: "w1", sessionId: SESSION, id, autoReReviewed: true });
	const gate = Promise.withResolvers<void>();
	const blocker = enqueueTodoMutation("w1", () => gate.promise);
	store.update(id, { status: "in_progress" });
	const opening = maybeAttachChangeArtifacts("w1", SESSION);
	store.update(id, { status: "done" });
	const closing = maybeAttachChangeArtifacts("w1", SESSION);
	gate.resolve();
	await blocker;
	expect((await Promise.all([opening, closing])).flat()).toEqual([id]);
	expect(readReviewMeta(repo, SESSION).replacements).toEqual([id]);
});

test("a replacement completion without a baseline is once-only even after a failed rename, not worker verification", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = store.add({ title: "step", artifacts: [{ kind: "change", path: "README.md" }] });
	store.update(id, { status: "done" });
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	const fix = { reviewId: "review", findingIds: ["rc_1"] };
	recordAgentChangesRequested({ ...ref, autoCycles: 1, fix });
	startTodoReview(ref);
	store.update(id, { status: "pending" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	store.update(id, { status: "done" });
	const rename = fs.renameSync;
	const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
		if (String(to).endsWith(".reviews.json")) throw new Error("unavailable");
		rename(from, to);
	});
	try {
		expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([id]);
	} finally {
		spy.mockRestore();
	}
	store.update(id, { summary: "summary only" });
	expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
	expect(readReviewRecords(repo, SESSION)[id]?.fix).toEqual(fix);
	expect(readReviewMeta(repo, SESSION).replacements).toEqual([id]);
	expect(readBaselines(repo, SESSION)).toEqual({});
});

test("a failed review sidecar update cannot reopen a committed window to unrelated edits", async () => {
	const store = new TodoStore(repo, SESSION);
	const { id } = store.add({ title: "step", artifacts: [{ kind: "change", path: "removed" }] });
	const ref = { workspaceId: "w1", sessionId: SESSION, id };
	recordAgentChangesRequested({ ...ref, autoCycles: 1 });
	store.update(id, { status: "in_progress" });
	await maybeAttachChangeArtifacts("w1", SESSION);
	writeFileSync(join(repo, "step.ts"), "work");
	store.update(id, { status: "done" });
	const rename = fs.renameSync;
	let failed = false;
	const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
		if (String(to).endsWith(".reviews.json")) {
			failed = true;
			throw new Error("failed review write");
		}
		rename(from, to);
	});
	const completed = await maybeAttachChangeArtifacts("w1", SESSION).finally(() =>
		spy.mockRestore(),
	);
	expect(failed).toBe(true);
	expect(completed).toEqual([id]);
	expect(listStoredReviewStates("w1", SESSION, completed)).toMatchObject([
		{ id, needsFollowUp: true },
	]);
	const sha = gitHeadSha("w1");
	expect(store.get(id)?.artifacts).toMatchObject([{ kind: "commit", sha }]);
	writeFileSync(join(repo, "unrelated.ts"), "do not commit");
	expect(await maybeAttachChangeArtifacts("w1", SESSION)).toEqual([]);
	const plan = await listTodos(ref);
	expect(gitHeadSha("w1")).toBe(sha);
	expect(plan.unattributed?.map((c) => c.path)).toContain("unrelated.ts");
	expect(readBaselines(repo, SESSION)).toEqual({});
});

test("a regular file replacing a directory leaves its deleted descendants reviewable as missing", () => {
	const store = new TodoStore(repo, SESSION);
	const nested = { kind: "change" as const, path: "src/lib/old.ts" };
	const { id } = store.add({ title: "step", artifacts: [nested] });
	store.update(id, { status: "done" });
	const ref = { workspaceId: "w1", sessionId: SESSION, id, autoReReviewed: true };
	const parent = join(repo, "src");
	approveTodoReview(ref, "agent");
	writeFileSync(parent, "one");
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	store.update(id, { artifacts: [nested, { kind: "change", path: "src" }] });
	startTodoReview(ref);
	approveTodoReview(ref, "agent");
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	writeFileSync(parent, "two");
	expect(alreadyAutoReReviewed(ref)).toBe(false);
	rmSync(parent);
	fs.symlinkSync("README.md", parent);
	expect(() => startTodoReview(ref)).toThrow("Cannot snapshot");
});

test("a tracked file replaced by a directory is missing, with nested changes fingerprinted separately", () => {
	const store = new TodoStore(repo, SESSION);
	const path = "README.md";
	const { id } = store.add({ title: "step", artifacts: [{ kind: "change", path }] });
	store.update(id, { status: "done" });
	const ref = { workspaceId: "w1", sessionId: SESSION, id, autoReReviewed: true };
	const dir = join(repo, path);
	rmSync(dir);
	approveTodoReview(ref, "agent");
	mkdirSync(dir);
	writeFileSync(join(dir, "nested"), "one");
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	store.update(id, {
		artifacts: [
			{ kind: "change", path },
			{ kind: "change", path: `${path}/nested` },
		],
	});
	startTodoReview(ref);
	approveTodoReview(ref, "agent");
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	writeFileSync(join(dir, "nested"), "two");
	expect(alreadyAutoReReviewed(ref)).toBe(false);
	writeFileSync(join(dir, ".git"), "gitdir: ../.git/modules/readme\n");
	expect(() => startTodoReview(ref)).toThrow("Cannot snapshot");
});
