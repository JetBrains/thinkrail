import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TodoArtifact, type TodoStatus, TodoStore } from "pi-todos/core";
import * as git from "../git";
import { gitCommitPaths, gitHeadSha } from "../git";
import {
	maybeAttachChangeArtifacts as attach,
	enqueueTodoMutation,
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
let store: TodoStore;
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
	store = new TodoStore(repo, SESSION);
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
	mock.restore();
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
	const ref = refFor(id);
	startTodoReview(ref);
	await tool(id, "pending");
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
	using reads = spyOn(fs, "readFileSync");
	await removeTodo({ workspaceId: "w1", sessionId: SESSION, id: active.id });
	expect(reads.mock.calls.filter(([path]) => path === reviewsFile())).toHaveLength(1);

	const plan = new TodoStore(repo, SESSION).read();
	expect(plan.todos.find((t) => t.id === pending.id)).toBeUndefined();
	expect(plan.todos.find((t) => t.id === active.id)).toBeUndefined();
	expect(readAutoCycles(repo, SESSION, active.id)).toBeUndefined();
});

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

// Tool writes bypass the wire; observe them at tool end, including while the queue is held.
const refFor = (id: string, sessionId = SESSION) => ({ workspaceId: "w1", sessionId, id });
const add = (title: string, session = SESSION) => new TodoStore(repo, session).add({ title }).id;
const head = () => gitHeadSha("w1") ?? expect.unreachable("Missing HEAD");
const observe = attach.bind(null, "w1", SESSION);
const windows = () => readWindows(repo, SESSION);
const bases = () => readBaselines(repo, SESSION);
const meta = () => readReviewMeta(repo, SESSION);
const states = listStoredReviewStates.bind(null, "w1", SESSION);
const record = (id: string) => readReviewRecords(repo, SESSION)[id];
const fix = { reviewId: "review", findingIds: ["rc_1"] };
const change = (path: string) => ({ kind: "change" as const, path });
const write = (path: string, text = "work") => writeFileSync(join(repo, path), text);
const baselineFile = () => join(dirname(store.file), `${SESSION}.baselines.json`);
const reviewsFile = () => join(dirname(store.file), `${SESSION}.reviews.json`);

function committed() {
	const { id, sha } = committedItem(store, "step", "impl.ts");
	return { id, sha, ref: refFor(id) };
}

async function openFix() {
	const step = committed();
	recordAgentChangesRequested({ ...step.ref, autoCycles: 1, fix });
	await tool(step.id, "in_progress");
	return step;
}

function live(...paths: string[]) {
	const { id } = store.add({ title: "step", artifacts: paths.map(change) });
	store.update(id, { status: "done" });
	return refFor(id);
}

function tool(id: string, status: TodoStatus, session = SESSION) {
	new TodoStore(repo, session).update(id, { status });
	return attach("w1", session);
}

const wire = (id: string, status: TodoStatus, session = SESSION) =>
	updateTodo({ ...refFor(id, session), status });

function wireCompletion(id: string) {
	const completed: string[][] = [];
	const done = () =>
		updateTodo({ ...refFor(id), status: "done" }, (ids) => {
			completed.push(ids);
		});
	return { done, completed };
}

function holdQueue() {
	const gate = Promise.withResolvers<void>();
	void enqueueTodoMutation("w1", () => gate.promise);
	return { release: gate.resolve, [Symbol.dispose]: gate.resolve };
}

// Fail only the selected filesystem boundary; restore at the recovery point or afterEach.
function failReads(path: string, when = (_attempt: number) => true) {
	const read = fs.readFileSync;
	let attempts = 0;
	const fail = (...args: Parameters<typeof read>) => {
		if (args[0] === path && when(++attempts))
			throw Object.assign(new Error("read failed"), { code: "EIO" });
		return read(...args);
	};
	spyOn(fs, "readFileSync").mockImplementation(fail as typeof read);
	return () => attempts;
}

function failRenames(path: string, when = (_attempt: number) => true) {
	const rename = fs.renameSync;
	let attempts = 0;
	spyOn(fs, "renameSync").mockImplementation((from, to) => {
		if (to === path && when(++attempts)) throw new Error("rename failed");
		rename(from, to);
	});
	return () => attempts;
}

function failRemoval() {
	const remove = fs.rmSync;
	spyOn(fs, "rmSync").mockImplementation((path, options) => {
		if (path === baselineFile()) throw new Error("discard failed");
		remove(path, options);
	});
}

function failOwnerScan(code = "EIO", count = Infinity) {
	const read = fs.readdirSync;
	const fail = (...args: Parameters<typeof read>) => {
		if (args[0] === dirname(store.file) && count-- > 0)
			throw Object.assign(new Error("scan failed"), { code });
		return read(...args);
	};
	return spyOn(fs, "readdirSync").mockImplementation(fail as typeof read);
}

test("exhausted review reads fail closed; boot skips only the unreadable session", async () => {
	const { id, ref } = committed();
	recordAgentChangesRequested({ ...ref, autoCycles: 1 });
	startTodoReview(ref);
	const sessionId = "zzz-healthy";
	const sibling = committedItem(new TodoStore(repo, sessionId), "other", "other.ts");
	startTodoReview(refFor(sibling.id, sessionId));
	const before = fs.readFileSync(reviewsFile());
	const attempts = failReads(reviewsFile());
	expect(() => pendingReviewCurrent(ref)).toThrow("read failed");
	expect(attempts()).toBe(2);
	expect(() => states()).toThrow("read failed");
	expect(() => startTodoReview(ref)).toThrow("read failed");
	expect(() => setAutoCycles(repo, SESSION, id, 2)).toThrow("read failed");
	expect(() => cancelTodoReview(ref)).toThrow("read failed");
	expect(clearAllPendingReviews(repo)).toEqual([{ sessionId, itemIds: [sibling.id] }]);
	await tool(id, "in_progress");
	expect(bases()[id]).toBeDefined();
	mock.restore();
	expect(fs.readFileSync(reviewsFile())).toEqual(before);
	expect(pendingReviewCurrent(ref)).toBe(true);
	expect(todoReviewAutoCycles(ref)).toBe(1);
});

test.each(["tool", "wire"])("clean %s resume retires provisional paths", async (kind) => {
	const { id } = live("README.md");
	await tool(id, "in_progress");
	write("shared.ts");
	await tool(id, "pending");
	rmSync(join(repo, "shared.ts"));
	await (kind === "wire" ? wire : tool)(id, "in_progress");
	if (kind === "wire") expect(windows()[id]).toEqual({ wire: true });
	await tool(id, "pending");
	await tool(add("other"), "in_progress");
	write("shared.ts", "other");
	await tool(id, "done");
	expect(store.get(id)?.artifacts).toEqual([change("README.md")]);
});

test.each(["git", "baseline", "unknown"])("freeze pause dirt across %s failure", async (kind) => {
	const { ref, id } = committed();
	approveTodoReview({ ...ref, autoReReviewed: true }, "agent");
	write("before");
	await tool(id, "in_progress");
	write("fix");
	if (kind === "baseline") failReads(baselineFile());
	else {
		const read = git.gitUncommittedPaths;
		let fail = true;
		spyOn(git, "gitUncommittedPaths").mockImplementation((id) => {
			if (!fail) return read(id);
			fail = kind === "unknown";
			throw new Error("private git stderr");
		});
	}
	await tool(id, "pending");
	mock.restore();
	write("later");
	await tool(id, "done");
	expect((await listTodos(ref)).todos[0]?.review?.state).toBe("unreviewed");
	if (kind === "unknown") {
		expect(() => alreadyAutoReReviewed(ref)).toThrow("clean worktree");
		expect(() => approveTodoReview(ref)).toThrow("clean worktree");
	} else expect(alreadyAutoReReviewed(ref)).toBe(false);
	expect(store.get(id)?.artifacts?.slice(1)).toEqual(kind === "unknown" ? [] : [change("fix")]);
});

test.each([false, true])(
	"retry verification on matching round only (replaced: %p)",
	async (replaced) => {
		const { ref, id } = committed();
		recordAgentChangesRequested({ ...ref, autoCycles: 1, autoReReviewed: true, fix });
		await tool(id, "in_progress");
		const attempts = failRenames(reviewsFile());
		const completed = await tool(id, "done");
		expect(attempts()).toBe(2);
		mock.restore();
		const disk = JSON.parse(fs.readFileSync(reviewsFile(), "utf8"));
		if (replaced) disk.autoCycleRequests[id] = "new";
		writeFileSync(reviewsFile(), JSON.stringify(disk));
		expect(states(completed, "defer")[0]?.needsFollowUp).toBe(replaced ? false : null);
		expect(alreadyAutoReReviewed(ref, () => true)).toBe(replaced);
		if (!replaced) expect(startTodoReview(ref, () => true, "tool")?.followUp).toBe(true);
	},
);

test.each([false, true])("replay first live fix (dropped: %p)", async (dropped) => {
	const { id, sha } = committed();
	setAutoCycles(repo, SESSION, id, 1);
	// A prior completion in the same millisecond must not suppress first-live proof.
	const completedAt = Date.now();
	if (dropped) spyOn(Date, "now").mockReturnValue(completedAt);
	putReviewRecord(repo, SESSION, id, {
		state: "changes_requested",
		reviewedShas: [sha],
		at: new Date().toISOString(),
		fix: dropped ? { ...fix, completedAt } : fix,
	});
	if (dropped) dropReviewRecord(repo, SESSION, id);
	write("foreign.ts");
	await tool(id, "in_progress");
	write("fix.ts");
	const attempts = failRenames(reviewsFile());
	const completed = await tool(id, "done");
	expect(attempts()).toBe(2);
	mock.restore();
	expect(states(completed)).toMatchObject([{ id, needsFollowUp: true }]);
	expect(record(id)).toBeUndefined();
	expect(meta().droppedWatermarks?.[id]?.fix?.completedAt).toBeNumber();
});

test("a paused delta gets one check after a failed verification-only follow-up", async () => {
	const { id, ref } = await openFix();
	await tool(id, "done");
	expect(startTodoReview(ref, () => true, true).followUp).toBe(true);
	cancelTodoReview(ref);
	await tool(id, "in_progress");
	write("fix.ts");
	await tool(id, "pending");
	const completed = await tool(id, "done");
	expect(completed).toEqual([id]);
	expect(states(completed)).toMatchObject([{ needsFollowUp: true }]);
	expect(meta().droppedWatermarks?.[id]?.fix).toBeUndefined();
	await tool(id, "pending");
	expect(await tool(id, "done")).toEqual([]);
});

test.each(["current", "legacy", "dropped", "interrupted"])("first live delta: %s", async (kind) => {
	const { id, sha, ref } = committed();
	recordAgentChangesRequested({ ...ref, autoCycles: 1 });
	if (kind !== "current") {
		putReviewRecord(repo, SESSION, id, {
			state: "changes_requested",
			reviewedShas: [sha],
			at: new Date().toISOString(),
			...(kind === "interrupted" && { fix }),
		});
		if (kind === "dropped") dropReviewRecord(repo, SESSION, id);
	}

	expect(states()).toMatchObject([{ id, needsFollowUp: false }]);
	await tool(id, "in_progress");
	store.update(id, { status: "done" });
	if (kind === "interrupted") spyOn(store, "update").mockReturnValueOnce(undefined);
	await reconcileChangeArtifacts(store, repo, SESSION, async () => ["fix.ts"]);
	if (kind === "interrupted") {
		mock.restore();
		const attempts = failRenames(reviewsFile());
		expect(await tool(id, "pending")).toEqual([]);
		expect(attempts()).toBe(2);
		mock.restore();
		expect(meta().droppedWatermarks?.[id]?.fix).toEqual(fix);
		expect(await tool(id, "done")).toEqual([id]);
	}
	expect(record(id)).toBeUndefined();
	expect(todoReviewAutoCycles(ref)).toBe(1);
	expect(states()).toMatchObject([{ id, needsFollowUp: true }]);
	const review = (await listTodos(ref)).todos[0]?.review;
	expect(review?.state).toBe("unreviewed");
	expect(review?.reviewing).toBeUndefined();
	expect(startTodoReview(ref, undefined, true).followUp).toBe(true);
});

test.each(["restore", "remove", "edit", "extend"])("%s keeps owned paths", async (action) => {
	const paths = ["README.md", "new.ts"];
	const ref = live(...paths);
	for (const path of paths) write(path);
	const original = head();
	using commit = spyOn(git, "gitCommitPaths");
	// Each owned path must independently invalidate a fresh verdict.
	for (const path of action === "edit" ? paths : ["README.md"]) {
		recordAgentChangesRequested({ ...ref, autoCycles: 1, autoReReviewed: true });
		await tool(ref.id, "in_progress");
		if (action === "extend") write("another.ts");
		else if (action === "restore") write(path, "# repo\n");
		else if (action === "remove") rmSync(join(repo, "new.ts"));
		else write(path, "edited");
		await tool(ref.id, "done");
		expect(commit).not.toHaveBeenCalled();
		expect(head()).toBe(original);
		expect(record(ref.id)).toBeUndefined();
		expect(todoReviewAutoCycles(ref)).toBe(1);
		const expected = action === "extend" ? [...paths, "another.ts"] : paths;
		expect(store.get(ref.id)?.artifacts).toEqual(expected.map(change));
	}
});

test("live identity covers bytes, Git mode, link target (not referent), type and missing entries", async () => {
	const ref = { ...live("entry"), autoReReviewed: true };
	const file = join(repo, "entry");
	const approve = () => approveTodoReview(ref, "agent");
	const reapproveChange = () => {
		expect(alreadyAutoReReviewed(ref)).toBe(false);
		approve();
	};
	approve();
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	writeFileSync(file, "README.md", { mode: 0o644 });
	reapproveChange();
	fs.chmodSync(file, 0o600);
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	fs.chmodSync(file, 0o755);
	reapproveChange();
	rmSync(file);
	fs.symlinkSync("README.md", file);
	reapproveChange();
	write("README.md", "changed referent");
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	rmSync(file);
	fs.symlinkSync("other", file);
	reapproveChange();
	rmSync(file);
	reapproveChange();
	writeFileSync(file, Buffer.from([0xff]));
	reapproveChange();
	writeFileSync(file, Buffer.from([0xfe]));
	expect(alreadyAutoReReviewed(ref)).toBe(false);
	expect((await listTodos(ref)).todos[0]?.review?.state).toBe("unreviewed");
});

test("oversized files cannot match a missing entry or start a review", () => {
	const ref = { ...live("large"), autoReReviewed: true };
	approveTodoReview(ref, "agent");
	write("large");
	fs.truncateSync(join(repo, "large"), 64 * 1024 * 1024);
	expect(() => alreadyAutoReReviewed(ref)).toThrow("Cannot snapshot");
	expect(() => startTodoReview(ref)).toThrow("Cannot snapshot");
});

test.each(["file", "directory"])("fingerprint replacement %s separately", (kind) => {
	const file = kind === "file";
	const parent = file ? "src" : "README.md";
	const child = `${parent}/lib/old.ts`;
	const ref = { ...live(file ? child : parent), autoReReviewed: true };
	const replacement = file ? parent : child;
	if (!file) rmSync(join(repo, parent));
	approveTodoReview(ref, "agent");
	if (!file) mkdirSync(join(repo, parent, "lib"), { recursive: true });
	write(replacement, "one");
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	store.update(ref.id, { artifacts: [parent, child].map(change) });
	startTodoReview(ref);
	approveTodoReview(ref, "agent");
	expect(alreadyAutoReReviewed(ref)).toBe(true);
	write(replacement, "two");
	expect(alreadyAutoReReviewed(ref)).toBe(false);
	if (file) {
		rmSync(join(repo, parent));
		fs.symlinkSync("README.md", join(repo, parent));
	} else write(`${parent}/.git`, "gitdir: ../.git/modules/readme\n");
	expect(() => startTodoReview(ref)).toThrow("Cannot snapshot");
	if (file)
		rmSync(join(repo, "README.md")); // dangling ancestor
	else rmSync(join(repo, child));
	store.update(ref.id, { artifacts: [change(child)] });
	expect(() => startTodoReview(ref)).toThrow("Cannot snapshot");
});

test.each(["same", "other", "persistent"])("rename retry keeps %s window", async (kind) => {
	const ref = live("removed");
	const { id } = ref;
	startTodoReview(ref);
	const active = kind === "same" ? id : add("other");
	store.update(id, { status: "pending" });
	const original = head();
	const attempts = failRenames(reviewsFile(), (n) => n === 1 || kind === "persistent");
	const opening = tool(active, "in_progress");
	expect(bases()[active]?.head).toBe(original);
	write("work.ts");
	await opening;
	mock.restore();
	expect(attempts()).toBe(2);
	if (kind !== "persistent") {
		expect(meta().replacements).toEqual([id]);
		store.update(id, { status: "done", verification: "new check" });
	}
	if (active !== id) store.update(active, { status: "done" });
	expect(await observe()).toEqual(kind === "other" ? [active, id] : [active]);
	expect(meta()).toMatchObject({ pending: {}, replacements: [id] });
	expect(pendingReviewCurrent(ref)).toBe(false);
	expect(head()).not.toBe(original);
	expect(store.get(active)?.artifacts).toMatchObject([{ kind: "commit", sha: head() }]);
});

test.each(["auto", "live", "cancel", "read"])("missed reopen: %s", async (kind) => {
	const automatic = kind === "auto";
	const ref = automatic ? committed().ref : live("README.md");
	startTodoReview({ ...ref, autoReReviewed: automatic });
	const attempts = (kind === "read" ? failReads : failRenames)(reviewsFile());
	await tool(ref.id, "pending");
	expect(attempts()).toBe(2);
	store.update(ref.id, { status: "done", verification: "changed claim" });
	if (kind === "live") expect(pendingReviewCurrent(ref)).toBe(false);
	mock.restore();
	if (kind === "cancel") cancelTodoReview(ref);
	expect(pendingReviewCurrent(ref)).toBe(false);
	expect(meta().replacements).toEqual(kind === "cancel" ? [] : [ref.id]);
	startTodoReview({ ...ref, autoReReviewed: true });
	expect(await observe()).toEqual([]);
	expect(pendingReviewCurrent(ref)).toBe(true);
});

test.each(["pending", "active", "held"])("report replacement once: %s", async (kind) => {
	const { id, ref } = committed();
	startTodoReview({ ...ref, autoReReviewed: true });
	if (kind === "held") {
		using queue = holdQueue();
		const queued = [tool(id, "in_progress"), tool(id, "done")];
		queue.release();
		expect((await Promise.all(queued)).flat()).toEqual([id]);
	} else {
		await tool(id, kind === "pending" ? "pending" : "in_progress");
		failReads(baselineFile(), (n) => n <= 2);
		// Only a real window can close in the queued pass once reads recover.
		expect(await tool(id, "done")).toEqual(kind === "pending" ? [] : [id]);
		expect(await observe()).toEqual(kind === "pending" ? [id] : []);
	}
	expect(await observe()).toEqual([]);
	expect(meta().replacements).toEqual([id]);
});

test.each(["windowless", "committed"])("no %s replay after rename failure", async (kind) => {
	const windowless = kind === "windowless";
	const ref = live(windowless ? "README.md" : "removed");
	const { id } = ref;
	recordAgentChangesRequested({ ...ref, autoCycles: 1, ...(windowless && { fix }) });
	if (windowless) startTodoReview(ref);
	await tool(id, windowless ? "pending" : "in_progress");
	if (!windowless) write("step.ts");
	const attempts = failRenames(reviewsFile());
	const completed = await tool(id, "done");
	mock.restore();
	expect(attempts()).toBeGreaterThan(0);
	expect(completed).toEqual([id]);
	const sha = head();
	store.update(id, { summary: "summary only" });
	write("unrelated.ts");
	expect(await observe()).toEqual([]);
	expect(bases()).toEqual({});
	expect(head()).toBe(sha);
	if (windowless) {
		expect(record(id)?.fix).toEqual(fix);
		expect(meta().replacements).toEqual([id]);
	} else {
		expect(states(completed)).toMatchObject([{ id, needsFollowUp: true }]);
		expect(store.get(id)?.artifacts).toMatchObject([{ kind: "commit", sha }]);
		expect((await listTodos(ref)).unattributed?.map((c) => c.path)).toContain("unrelated.ts");
	}
});

test.each(["captured", "uncaptured"])("queued %s work cannot leak backwards", async (kind) => {
	const first = add("first");
	const second = add("second");
	const original = head();
	await tool(first, "in_progress");
	write("first.ts");
	using queue = holdQueue();
	const queued = [tool(first, "done")];
	if (kind === "uncaptured") failReads(baselineFile(), (n) => n <= 2);
	queued.push(tool(second, "in_progress"));
	write("second.ts");
	if (kind === "uncaptured") queued.push(tool(second, "done"));
	queue.release();
	expect((await Promise.all(queued)).flat()).toEqual([first]);
	expect(head()).toBe(original);
	if (kind === "captured") expect(bases()[second]?.paths).toEqual(["first.ts"]);
});

test.each(["success", "read", "discard"])("held pause blocks stale commit: %s", async (kind) => {
	const { id, sha } = await openFix();
	using queue = holdQueue();
	if (kind === "read") failReads(baselineFile());
	if (kind === "discard") failRemoval();
	const paused = tool(id, "pending");
	if (kind === "read") mock.restore();
	else expect(bases()).toEqual({});
	write("unrelated.ts");
	const done = tool(id, "done");
	mock.restore();
	queue.release();
	expect(await paused).toEqual([]);
	expect(await done).toEqual([id]);
	expect(await observe()).toEqual([]);
	expect(bases()).toEqual({});
	expect(record(id)?.fix).toEqual(fix);
	expect(head()).toBe(sha);
	expect(store.get(id)?.artifacts).toEqual([{ kind: "commit", sha, label: "step" }]);
});

test.each([
	["ENOENT", 2, false],
	["EIO", 1, false],
	["EIO", 2, true],
] as const)("owner scan: %s x %i blocks: %p", (code, count, blocked) => {
	const spy = failOwnerScan(code, count);
	expect(otherSessionWindows(repo, SESSION)).toBe(blocked);
	expect(spy).toHaveBeenCalledTimes(code === "ENOENT" ? 1 : 2);
});

test.each(["scan", "read", "local wire", "sibling wire", "write failure"])(
	"older window stays shared even after the newer owner closes: %s",
	async (kind) => {
		const first = add("first");
		const original = head();
		const siblingTool = kind === "read" || kind === "scan";
		const session = siblingTool || kind === "sibling wire" ? "sibling" : SESSION;
		const second = add("second", session);
		await tool(first, "in_progress");
		if (siblingTool) {
			if (kind === "scan") failOwnerScan();
			else failReads(baselineFile());
			await tool(second, "in_progress", "sibling");
			expect(readBaselines(repo, "sibling")[second]?.shared).toBe(true);
			write("second.ts");
			expect(await tool(second, "done", "sibling")).toEqual([second]);
			mock.restore();
		} else {
			await wire(first, "done");
			if (kind === "write failure") failRenames(baselineFile());
			await wire(second, "in_progress", session);
			mock.restore();
			expect(readBaselines(repo, session)[second]).toBeUndefined();
			write("second.ts");
			await wire(second, "done", session);
		}
		expect(otherSessionWindows(repo, SESSION)).toBe(false);
		expect(bases()[first]).toMatchObject({ head: original, shared: true });
		expect(await (siblingTool ? tool(first, "done") : observe())).toEqual([first]);
		expect(head()).toBe(original);
		expect(store.get(first)?.artifacts).toEqual([change("second.ts")]);
		await tool(first, "in_progress");
		expect(bases()[first]?.shared).toBeUndefined();
	},
);

const toolEnd = {
	type: "tool_execution_end" as const,
	toolCallId: "call",
	toolName: "todo_update",
	isError: false,
	result: {},
};

test.each(["retry", "pending", "demotion"])("tool %s survives an unreadable plan", async (kind) => {
	const { ref, id } = committed();
	startTodoReview({ ...ref, autoReReviewed: true });
	store.update(id, { status: "in_progress" });
	const details =
		kind === "demotion"
			? store.update(add("next"), { status: "in_progress" })
			: store.update(id, { status: "pending" });
	failReads(store.file, (n) => kind !== "retry" || n === 1);
	await observe(kind === "retry" ? undefined : { ...toolEnd, result: { details } });
	mock.restore();
	store.update(id, { status: "done" });
	expect(pendingReviewCurrent(ref)).toBe(false);
	expect(meta().replacements).toEqual([id]);
});

test.each(["recovered", "unreadable"])(
	"tool done fallback: plan %s at queue drain",
	async (kind) => {
		const id = add("step");
		await tool(id, "in_progress");
		const before = windows();
		using queue = holdQueue();
		const details = store.update(id, { status: "done" });
		failReads(store.file);
		const completed = observe({ ...toolEnd, result: { details } });
		if (kind === "recovered") mock.restore();
		queue.release();
		expect(await completed).toEqual(kind === "recovered" ? [id] : []);
		expect(windows()).toEqual(kind === "recovered" ? {} : before);
	},
);

test.each(["observation", "drain", "recheck"])(
	"a failed plan read at %s cannot prune a window without tool details",
	async (phase) => {
		const id = add("step");
		await tool(id, "in_progress");
		const before = windows();
		using queue = holdQueue();
		if (phase === "observation") failReads(store.file);
		const completed = observe(toolEnd);
		if (phase === "drain") failReads(store.file);
		if (phase === "recheck") {
			store.remove(id);
			failReads(store.file, (n) => n > 1);
		}
		queue.release();
		expect(await completed).toEqual([]);
		expect(windows()).toEqual(before);
	},
);

test("only a matching tool start takes over a wire owner, from the current dirt", async () => {
	const id = add("wire");
	const original = head();
	await wire(id, "in_progress");
	const event = { ...toolEnd, result: { details: { startedId: id } } };
	const edit = store.update(id, { note: "no status change" });
	for (const ignored of [
		{ ...event, result: { details: edit } },
		{ ...event, isError: true },
		{ ...event, result: { details: { startedId: "other" } } },
	])
		await observe(ignored);
	expect(windows()[id]).toEqual({ wire: true });
	write("before.ts");
	store.update(id, { status: "in_progress" });
	const capture = observe(event);
	const window = windows()[id];
	expect(window?.wire).toBeUndefined();
	expect(window?.base).toMatchObject({ head: original, paths: ["before.ts"] });
	write("after.ts");
	await capture;
	await wire(id, "done");
	await wire(id, "done");
	expect(windows()[id]).toEqual(window);
	expect(store.get(id)?.artifacts).toBeUndefined();
	expect(await observe()).toEqual([id]);
	expect(store.get(id)?.artifacts).toEqual([change("after.ts")]);
	expect(head()).toBe(original);
});

test.each(["done", "pending", "demotion", "removal", "tool finish"] as const)(
	"wire owner overlaps a later sibling until %s",
	async (end) => {
		const id = add("wire");
		const step = add("tool", "sibling");
		const original = head();
		await wire(id, "in_progress");
		await observe({ ...toolEnd, toolName: "todo_list" });
		expect(windows()[id]).toEqual({ wire: true });
		expect(otherSessionWindows(repo, "sibling")).toBe(true);
		await tool(step, "in_progress", "sibling");
		expect(readBaselines(repo, "sibling")[step]?.shared).toBe(true);
		write("wire.ts");
		write("tool.ts");
		if (end === "removal") await removeTodo(refFor(id));
		else if (end === "demotion") {
			const next = add("next");
			await wire(next, "in_progress");
			expect(windows()).toEqual({ [next]: { wire: true } });
			await wire(next, "done");
		} else if (end === "tool finish") expect(await tool(id, "done")).toEqual([]);
		else await wire(id, end);
		expect(otherSessionWindows(repo, "sibling")).toBe(false);
		expect(store.get(id)?.artifacts).toBeUndefined();
		expect(await tool(step, "done", "sibling")).toEqual([step]);
		expect(head()).toBe(original);
	},
);

function failPlanWrite(restore: boolean) {
	const rename = fs.renameSync;
	spyOn(fs, "renameSync").mockImplementation((from, to) => {
		if (to === store.file) {
			expect(otherSessionWindows(repo, "sibling")).toBe(false);
			throw new Error("plan failed");
		}
		if (restore && to === baselineFile()) throw new Error("restore failed");
		rename(from, to);
	});
}

test.each(["discard", "plan", "plan and restore"])("retry failed %s removal", async (failure) => {
	const id = add("wire");
	await wire(id, "in_progress");
	setAutoCycles(repo, SESSION, id, 1);
	if (failure === "discard") failRemoval();
	else failPlanWrite(failure === "plan and restore");
	await expect(removeTodo(refFor(id))).rejects.toThrow(
		failure === "discard" ? "discard failed" : "plan failed",
	);
	expect(store.get(id)?.status).toBe("in_progress");
	expect(otherSessionWindows(repo, "sibling")).toBe(true);
	expect(readAutoCycles(repo, SESSION, id)).toBe(1);
	mock.restore();
	expect(windows()).toEqual({ [id]: { wire: true } });
	await removeTodo(refFor(id));
	expect(store.get(id)).toBeUndefined();
	expect(otherSessionWindows(repo, "sibling")).toBe(false);
	expect(readAutoCycles(repo, SESSION, id)).toBeUndefined();
});

test.each(["pause", "demotion"])("wire %s rolls back, then discards on retry", async (kind) => {
	const id = add("active");
	const next = add("next");
	const pause = kind === "pause";
	const interrupt = () => (pause ? wire(id, "pending") : wire(next, "in_progress"));
	await tool(id, "in_progress");
	const original = bases();
	write("active.ts");
	failPlanWrite(!pause);
	await expect(interrupt()).rejects.toThrow("plan failed");
	expect(store.get(id)?.status).toBe("in_progress");
	expect(bases()).toEqual(original);
	mock.restore();
	expect(bases()).toEqual(original);
	expect(await tool(id, "done")).toEqual([id]);
	const sha = head();
	expect(sha).not.toBe(original[id]?.head);
	const artifacts: TodoArtifact[] = [{ kind: "commit", sha, label: "active" }];
	expect(store.get(id)?.artifacts).toEqual(artifacts);

	startTodoReview({ ...refFor(id), autoReReviewed: true });
	await tool(id, "in_progress");
	expect(bases()[id]).toBeDefined();
	failRemoval();
	await expect(interrupt()).rejects.toThrow("discard failed");
	mock.restore();
	expect(store.get(id)?.status).toBe("in_progress");
	expect(store.get(next)?.status).toBe("pending");
	await interrupt();
	if (pause) await wire(next, "in_progress");
	expect(store.get(id)?.status).toBe("pending");
	expect(bases()).toEqual({});
	write("unrelated.ts");
	await wire(next, "done");
	const { done, completed } = wireCompletion(id);
	await done();
	expect(completed).toEqual([[id]]);
	expect(await observe()).toEqual([]);
	expect(head()).toBe(sha);
	expect(store.get(id)?.artifacts).toEqual(artifacts);
	expect(store.get(next)?.artifacts).toBeUndefined();
});

test.each([
	["todo_remove", false],
	["session.delete", false],
	["todo_remove", true],
	["session.delete", true],
] as const)("sibling scans retry failed %s cleanup (replacement: %p)", async (action, replaced) => {
	const id = add("wire");
	await wire(id, "in_progress");
	const path = baselineFile();
	failRemoval();
	if (action === "session.delete") await removeSessionTodoWindows(refFor(id));
	else {
		store.remove(id);
		await observe();
	}
	expect(otherSessionWindows(repo, "sibling")).toBe(false);
	expect(fs.existsSync(path)).toBe(true);
	mock.restore();
	const fresh = { [id]: { base: { paths: [], head: null, windowId: "new" } } };
	if (replaced) writeFileSync(path, JSON.stringify({ version: 2, items: fresh }));
	expect(otherSessionWindows(repo, "sibling")).toBe(replaced);
	expect(fs.existsSync(path)).toBe(replaced);
	if (replaced) expect(windows()).toEqual(fresh);
});

test.each(["preflight", "reconcile"])("defer review after %s read failure", async (stage) => {
	const { id, sha, ref } = committed();
	startTodoReview({ ...ref, autoReReviewed: true });
	await tool(id, "in_progress");
	write("fix.ts");
	const { completed, done } = wireCompletion(id);
	const preflight = stage === "preflight";
	failReads(baselineFile(), (n) => preflight || n > 1);
	if (preflight) await expect(done()).rejects.toThrow("read failed");
	else await done();
	mock.restore();
	expect(store.get(id)?.status).toBe(preflight ? "in_progress" : "done");
	expect(completed).toEqual([]);
	expect(head()).toBe(sha);
	expect(bases()[id]?.head).toBe(sha);
	expect(meta().replacements).toEqual([id]);
	expect(states([id])).toMatchObject([{ id, needsFollowUp: false }]);
	expect(() => startTodoReview(ref)).toThrow();
	await done();
	expect(completed).toEqual([[id]]);
	expect(head()).not.toBe(sha);
	expect(startTodoReview(ref).reviewedSha).toBe(head());
});

const toolClosures = ["tool commit", "verification", "adoption", "live"];
test.each(["checkpoint", "plan read", "attachment", "removal", ...toolClosures])(
	"wire done retries only sealed work after failed %s",
	async (kind) => {
		const { id, sha, ref } = committed();
		const ordinary = toolClosures.includes(kind);
		if (!ordinary) recordAgentChangesRequested({ ...ref, autoCycles: 1, fix });
		if (kind === "live") write("foreign.ts");
		await tool(id, "in_progress");
		if (kind !== "verification") write("fix.ts");
		const adopted = kind === "adoption" ? gitCommitPaths("w1", "worker", ["fix.ts"]) : null;
		const { completed, done } = wireCompletion(id);
		let failedRead = false;
		if (kind === "plan read")
			failReads(store.file, () => {
				if (failedRead || head() === sha) return false;
				failedRead = true;
				return true;
			});
		else if (kind === "checkpoint") failRenames(baselineFile());
		else if (kind === "attachment") failRenames(store.file, (n) => n === 2);
		else failRemoval();
		if (ordinary) expect(await tool(id, "done")).toEqual([]);
		else await done();
		mock.restore();
		const fixed = head();
		if (kind === "adoption") expect(adopted?.sha).toBe(fixed);
		expect(failedRead).toBe(kind === "plan read");
		const expected: TodoArtifact[] = [{ kind: "commit", sha, label: "step" }];
		if (kind === "live") expected.push(change("fix.ts"));
		else if (kind !== "verification") {
			expect(fixed).not.toBe(sha);
			expected.push({ kind: "commit", sha: fixed, label: kind === "adoption" ? "worker" : "step" });
		}
		expect(completed).toEqual([]);
		if (ordinary) expect(store.get(id)?.artifacts).toEqual(expected);
		else expect(record(id)?.fix).toEqual(fix);
		expect(() => startTodoReview(ref)).toThrow();
		write("later.ts");
		const later = gitCommitPaths("w1", "later", ["later.ts"]) ?? expect.unreachable("No commit");
		write("dirty.ts");
		await done();
		await done();
		expect(completed).toEqual([[id]]);
		expect(head()).toBe(later.sha);
		expect(store.get(id)?.artifacts).toEqual(expected);
		if (!ordinary) expect(record(id)?.fix?.completedAt).toBeNumber();
		expect(bases()).toEqual({});
		expect(await observe()).toEqual([]);
	},
);

test.each(["reopen after removal", "reopen before attachment", "tool pause", "wire pause"])(
	"%s retains sealed history without completing the old window",
	async (kind) => {
		const { id, sha } = await openFix();
		write("fix.ts");
		store.update(id, { status: "done" });
		if (kind === "reopen after removal") failRemoval();
		else failRenames(store.file);
		expect(await observe()).toEqual([]);
		mock.restore();
		const fixed = head();
		expect(fixed).not.toBe(sha);
		const paused = kind.endsWith("pause");
		if (kind === "wire pause") await wire(id, "pending");
		else if (paused) {
			failRemoval();
			expect(await tool(id, "pending")).toEqual([]);
			expect(await tool(id, "done")).toEqual([]);
			mock.restore();
		} else expect(await tool(id, "in_progress")).toEqual([]);
		const shas = () => store.get(id)?.artifacts?.map((a) => a.sha);
		expect(record(id)?.fix).toEqual(fix);
		expect(shas()).toEqual([sha, fixed]);
		expect(bases()[id]?.head).toBe(paused ? undefined : fixed);
		write("next.ts");
		expect(await tool(id, "done")).toEqual([id]);
		if (paused) {
			expect(head()).toBe(fixed);
			expect(record(id)?.fix).toEqual(fix);
		} else {
			expect(head()).not.toBe(fixed);
			expect(shas()).toEqual([sha, fixed, head()]);
			expect(record(id)?.fix?.completedAt).toBeNumber();
		}
		expect(windows()).toEqual({});
	},
);
