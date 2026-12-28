import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	detectReviewProvider,
	findBranchReviewOutcomeWithRunner,
	findOpenBranchReviewWithRunner,
	forgetOpenBranchReview,
	OPEN_BRANCH_REVIEW_CACHE_TTL_MS,
	providerFromRemoteUrl,
	reviewNumber,
} from "./branchReview";

const dirs: string[] = [];
const repositoryEnvironmentKeys = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE",
	"GIT_CONFIG_NOSYSTEM",
	"GIT_CONFIG_GLOBAL",
	"GIT_CONFIG_COUNT",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG",
] as const;
const savedRepositoryEnvironment = new Map<string, string | undefined>();
for (const key of repositoryEnvironmentKeys) {
	savedRepositoryEnvironment.set(key, process.env[key]);
}

beforeEach(() => {
	for (const key of repositoryEnvironmentKeys) delete process.env[key];
	process.env.GIT_CONFIG_NOSYSTEM = "1";
	process.env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
	process.env.GIT_CONFIG_COUNT = "0";
});

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		forgetOpenBranchReview(dir);
		rmSync(dir, { recursive: true, force: true });
	}
	for (const key of repositoryEnvironmentKeys) {
		const value = savedRepositoryEnvironment.get(key);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

function runGit(cwd: string, ...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args], {
		stderr: "pipe",
		env: process.env,
	});
	if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
}

function repo(remote: string): string {
	const cwd = mkdtempSync(join(tmpdir(), "thinkrail-branch-review-"));
	dirs.push(cwd);
	runGit(cwd, "init", "-q", "-b", "feature");
	runGit(cwd, "remote", "add", "origin", remote);
	return cwd;
}

/** Remote inspection is asynchronous, so a provider call starts some ticks after the lookup does. */
async function until(condition: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 1_000 && !condition(); attempt++) await Bun.sleep(5);
	if (!condition()) throw new Error("the provider was never asked");
}

test("recognizes hosted GitHub and GitLab remote URL forms only", () => {
	expect(providerFromRemoteUrl("https://github.com/acme/app.git")).toBe("github");
	expect(providerFromRemoteUrl("git@github.com:acme/app.git")).toBe("github");
	expect(providerFromRemoteUrl("ssh://git@gitlab.com/acme/app.git")).toBe("gitlab");
	expect(providerFromRemoteUrl("git@gitlab.internal:acme/app.git")).toBeNull();
	expect(providerFromRemoteUrl("/tmp/app.git")).toBeNull();
});

test("prefers the branch push remote", async () => {
	const cwd = repo("https://github.com/acme/app.git");
	runGit(cwd, "remote", "add", "mirror", "https://gitlab.com/acme/app.git");
	runGit(cwd, "config", "branch.feature.pushRemote", "mirror");
	expect(await detectReviewProvider(cwd, "feature")).toBe("gitlab");
});

test("remote inspection yields to the event loop before the provider is asked", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	let ticked = false;
	let tickedBeforeProvider = false;
	setTimeout(() => {
		ticked = true;
	}, 0);
	await findBranchReviewOutcomeWithRunner(
		cwd,
		"feature",
		async () => {
			tickedBeforeProvider = ticked;
			return { ok: true, out: "[]" };
		},
		{ fresh: true },
	);
	expect(tickedBeforeProvider).toBe(true);
});

test("queries an open GitHub PR for the explicit branch, and only that when one exists", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const commands: string[][] = [];
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", async (_cwd, args) => {
		commands.push(args);
		return { ok: true, out: '[{"number":214}]' };
	});

	expect(commands).toEqual([
		[
			"gh",
			"pr",
			"list",
			"--head",
			"feature",
			"--state",
			"open",
			"--json",
			"number,url,state,mergedAt,closedAt,createdAt,isDraft,baseRefName,reviewDecision,mergeStateStatus,statusCheckRollup,latestReviews,headRepositoryOwner,headRepository",
			"--limit",
			"1",
		],
	]);
	expect(review).toEqual({ kind: "pull-request", number: 214 });
});

test("an older open PR is found even when newer settled ones would fill a combined page", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", async (_cwd, args) => {
		if (args.includes("open")) {
			return {
				ok: true,
				out: '[{"number":100,"state":"OPEN","createdAt":"2026-01-01T00:00:00Z"}]',
			};
		}
		throw new Error("a found open review must not trigger the settled page");
	});
	expect(review).toEqual({ kind: "pull-request", number: 100, state: "open" });
});

test("an open row on the settled page still wins over newer merged or closed ones", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const commands: string[][] = [];
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", async (_cwd, args) => {
		commands.push(args);
		if (args.includes("open")) return { ok: true, out: "[]" };
		return {
			ok: true,
			out: JSON.stringify([
				{
					number: 300,
					state: "CLOSED",
					closedAt: "2026-10-05T10:00:00Z",
					createdAt: "2026-10-04T00:00:00Z",
				},
				{ number: 299, state: "OPEN", createdAt: "2026-10-01T00:00:00Z" },
			]),
		};
	});
	expect(commands.map((args) => args[args.indexOf("--state") + 1])).toEqual(["open", "all"]);
	expect(commands[1]?.slice(-2)).toEqual(["--limit", "5"]);
	expect(review).toEqual({ kind: "pull-request", number: 299, state: "open" });
});

test("without an open review the most recently merged or closed one is reported with its time", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", async (_cwd, args) => ({
		ok: true,
		out: args.includes("open")
			? "[]"
			: JSON.stringify([
					{
						number: 301,
						state: "CLOSED",
						closedAt: "2026-10-02T10:00:00Z",
						createdAt: "2026-10-02T00:00:00Z",
					},
					{
						number: 298,
						state: "MERGED",
						mergedAt: "2026-10-03T12:00:00Z",
						createdAt: "2026-09-30T00:00:00Z",
					},
				]),
	}));
	expect(review).toEqual({
		kind: "pull-request",
		number: 298,
		state: "merged",
		changedAt: Date.parse("2026-10-03T12:00:00Z"),
	});
});

test("queries an open GitLab MR for the explicit branch, paging settled ones only without it", async () => {
	const cwd = repo("https://gitlab.com/acme/app.git");
	const commands: string[][] = [];
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", async (_cwd, args) => {
		commands.push(args);
		return { ok: true, out: '[{"iid":73}]' };
	});
	expect(commands).toEqual([
		["glab", "mr", "list", "--source-branch", "feature", "--output", "json", "--per-page", "1"],
	]);
	expect(review).toEqual({ kind: "merge-request", number: 73 });

	const other = repo("https://gitlab.com/acme/other.git");
	commands.length = 0;
	await findOpenBranchReviewWithRunner(other, "feature", async (_cwd, args) => {
		commands.push(args);
		return { ok: true, out: "[]" };
	});
	expect(commands[1]).toEqual([
		"glab",
		"mr",
		"list",
		"--source-branch",
		"feature",
		"--all",
		"--output",
		"json",
		"--per-page",
		"5",
	]);
});

test("GitLab's opened/merged/closed vocabulary and snake_case times normalize to the wire state", async () => {
	const cwd = repo("https://gitlab.com/acme/app.git");
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", async (_cwd, args) => ({
		ok: true,
		out: args.includes("--all")
			? JSON.stringify([
					{
						iid: 74,
						state: "merged",
						merged_at: "2026-10-01T08:00:00Z",
						web_url: "https://gitlab.com/acme/app/-/merge_requests/74",
					},
				])
			: "[]",
	}));
	expect(review).toEqual({
		kind: "merge-request",
		number: 74,
		url: "https://gitlab.com/acme/app/-/merge_requests/74",
		state: "merged",
		changedAt: Date.parse("2026-10-01T08:00:00Z"),
	});
});

test("failed and malformed lookups degrade to null without being cached", async () => {
	const cwd = repo("https://github.com/acme/app.git");
	let calls = 0;
	const run = async () => {
		calls += 1;
		if (calls === 1) throw new Error("unavailable");
		if (calls === 2) return { ok: false, out: "" };
		if (calls === 3) return { ok: true, out: "not json" };
		return { ok: true, out: '[{"number":9}]' };
	};

	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toBeNull();
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toBeNull();
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toBeNull();
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toEqual({
		kind: "pull-request",
		number: 9,
	});
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toEqual({
		kind: "pull-request",
		number: 9,
	});
	expect(calls).toBe(4);
	expect(reviewNumber("[]", "number")).toBeNull();
	expect(reviewNumber('[{"number":0}]', "number")).toBeNull();
});

test("a failed repository inspection is retried after the worktree recovers", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const gitDir = join(cwd, ".git");
	const unavailable = join(cwd, ".git-unavailable");
	let calls = 0;
	const run = async () => {
		calls += 1;
		return { ok: true, out: '[{"number":11}]' };
	};

	renameSync(gitDir, unavailable);
	try {
		expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toBeNull();
	} finally {
		renameSync(unavailable, gitDir);
	}
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toEqual({
		kind: "pull-request",
		number: 11,
	});
	expect(calls).toBe(1);
});

test("a valid empty answer is cached while a fresh read bypasses it", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	let calls = 0;
	let opened = false;
	const run = async () => {
		calls += 1;
		return { ok: true, out: opened ? '[{"number":7}]' : "[]" };
	};

	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toBeNull();
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toBeNull();
	expect(calls).toBe(2);
	opened = true;
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run, { fresh: true })).toEqual({
		kind: "pull-request",
		number: 7,
	});
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toEqual({
		kind: "pull-request",
		number: 7,
	});
	expect(calls).toBe(3);
});

test("normal concurrent lookups share one provider call, but fresh lookups start a new one", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const releases: Array<(result: { ok: boolean; out: string }) => void> = [];
	let calls = 0;

	const run = () => {
		calls += 1;
		return new Promise<{ ok: boolean; out: string }>((resolve) => {
			releases.push(resolve);
		});
	};

	const first = findOpenBranchReviewWithRunner(cwd, "feature", run);
	await until(() => releases.length === 1);

	// Normal concurrent lookups should share the existing request.
	const concurrent = findOpenBranchReviewWithRunner(cwd, "feature", run);
	expect(calls).toBe(1);

	// A fresh lookup must start a separate request.
	const fresh = findOpenBranchReviewWithRunner(cwd, "feature", run, {
		fresh: true,
	});
	await until(() => releases.length === 2);
	expect(calls).toBe(2);

	releases[1]?.({
		ok: true,
		out: '[{"number":42}]',
	});

	expect(await fresh).toEqual({ kind: "pull-request", number: 42 });

	// Release the older request so its callers can settle too.
	releases[0]?.({
		ok: true,
		out: '[{"number":7}]',
	});

	expect(await first).toEqual({ kind: "pull-request", number: 42 });
	expect(await concurrent).toEqual({ kind: "pull-request", number: 42 });

	// The successful fresh result should be cached.
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toEqual({
		kind: "pull-request",
		number: 42,
	});
	expect(calls).toBe(2);
});

test("cache keys isolate branches and worktrees while invalidation clears one worktree", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const other = repo("git@github.com:acme/other.git");
	let calls = 0;
	const run = async () => {
		calls += 1;
		return { ok: true, out: `[{"number":${calls}}]` };
	};

	expect((await findOpenBranchReviewWithRunner(cwd, "feature", run))?.number).toBe(1);
	expect((await findOpenBranchReviewWithRunner(cwd, "other", run))?.number).toBe(2);
	expect((await findOpenBranchReviewWithRunner(other, "feature", run))?.number).toBe(3);
	expect((await findOpenBranchReviewWithRunner(cwd, "feature", run))?.number).toBe(1);
	expect((await findOpenBranchReviewWithRunner(cwd, "other", run))?.number).toBe(2);
	expect((await findOpenBranchReviewWithRunner(other, "feature", run))?.number).toBe(3);
	expect(calls).toBe(3);

	forgetOpenBranchReview(cwd);
	expect((await findOpenBranchReviewWithRunner(cwd, "feature", run))?.number).toBe(4);
	expect((await findOpenBranchReviewWithRunner(cwd, "other", run))?.number).toBe(5);
	expect((await findOpenBranchReviewWithRunner(other, "feature", run))?.number).toBe(3);
	expect(calls).toBe(5);
});

test("settled answers expire exactly one TTL after settlement", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	let calls = 0;
	let time = 1_000;
	let release: ((result: { ok: boolean; out: string }) => void) | undefined;
	const run = () => {
		calls += 1;
		if (calls > 1) return Promise.resolve({ ok: true, out: `[{"number":${calls}}]` });
		return new Promise<{ ok: boolean; out: string }>((resolve) => {
			release = resolve;
		});
	};
	const options = { now: () => time };

	const pending = findOpenBranchReviewWithRunner(cwd, "feature", run, options);
	time += OPEN_BRANCH_REVIEW_CACHE_TTL_MS * 2;
	await until(() => release !== undefined);
	release?.({ ok: true, out: '[{"number":1}]' });
	expect((await pending)?.number).toBe(1);
	time += OPEN_BRANCH_REVIEW_CACHE_TTL_MS - 1;
	expect((await findOpenBranchReviewWithRunner(cwd, "feature", run, options))?.number).toBe(1);
	time += 1;
	expect((await findOpenBranchReviewWithRunner(cwd, "feature", run, options))?.number).toBe(2);
	expect(calls).toBe(2);
});

test("a superseded lookup cannot overwrite a newer settled answer", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const releases: Array<(result: { ok: boolean; out: string }) => void> = [];
	let calls = 0;
	const run = () => {
		calls += 1;
		return new Promise<{ ok: boolean; out: string }>((resolve) => releases.push(resolve));
	};

	const stale = findOpenBranchReviewWithRunner(cwd, "feature", run);
	await until(() => releases.length === 1);
	forgetOpenBranchReview(cwd);
	const fresh = findOpenBranchReviewWithRunner(cwd, "feature", run);
	await until(() => releases.length === 2);
	releases[1]?.({ ok: true, out: '[{"number":2}]' });
	expect(await fresh).toEqual({ kind: "pull-request", number: 2 });
	releases[0]?.({ ok: true, out: '[{"number":1}]' });
	expect(await stale).toEqual({ kind: "pull-request", number: 2 });
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toEqual({
		kind: "pull-request",
		number: 2,
	});
	expect(calls).toBe(2);
});

test("a superseded lookup joins the newer in-flight generation", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const releases: Array<(result: { ok: boolean; out: string }) => void> = [];
	const run = () => new Promise<{ ok: boolean; out: string }>((resolve) => releases.push(resolve));

	const stale = findOpenBranchReviewWithRunner(cwd, "feature", run);
	await until(() => releases.length === 1);
	forgetOpenBranchReview(cwd);
	const fresh = findOpenBranchReviewWithRunner(cwd, "feature", run);
	await until(() => releases.length === 2);
	let staleSettled = false;
	void stale.then(() => {
		staleSettled = true;
	});
	releases[0]?.({ ok: true, out: '[{"number":1}]' });
	await Promise.resolve();
	await Promise.resolve();
	expect(staleSettled).toBe(false);
	releases[1]?.({ ok: true, out: '[{"number":2}]' });
	expect(await stale).toEqual({ kind: "pull-request", number: 2 });
	expect(await fresh).toEqual({ kind: "pull-request", number: 2 });
});

test("the provider's review url rides the lookup, so a fresh client can link the PR chip out", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	let asked: string[] = [];
	const run = async (_cwd: string, command: string[]) => {
		asked = command;
		return { ok: true, out: '[{"number":464,"url":"https://github.com/acme/app/pull/464"}]' };
	};
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", run)).toEqual({
		kind: "pull-request",
		number: 464,
		url: "https://github.com/acme/app/pull/464",
	});
	// The url has to be REQUESTED — `--json number` alone is what left the chip unclickable.
	expect(asked.join(" ")).toContain("number,url");
});

test("a GitLab row's web_url is the same url, and a row with none stays a plain number", async () => {
	const cwd = repo("git@gitlab.com:acme/app.git");
	const withUrl = async () => ({
		ok: true,
		out: '[{"iid":12,"web_url":"https://gitlab.com/acme/app/-/merge_requests/12"}]',
	});
	expect(await findOpenBranchReviewWithRunner(cwd, "feature", withUrl)).toEqual({
		kind: "merge-request",
		number: 12,
		url: "https://gitlab.com/acme/app/-/merge_requests/12",
	});

	const other = repo("git@github.com:acme/other.git");
	const noUrl = async () => ({ ok: true, out: '[{"number":7,"url":"javascript:alert(1)"}]' });
	expect(await findOpenBranchReviewWithRunner(other, "feature", noUrl)).toEqual({
		kind: "pull-request",
		number: 7,
	});
});

test("a settled review without its terminal timestamp is unreliable, never shelf authority", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const outcome = await findBranchReviewOutcomeWithRunner(
		cwd,
		"missing-time",
		async (_cwd, args) => ({
			ok: true,
			out: args.includes("open")
				? "[]"
				: JSON.stringify([{ number: 8, state: "MERGED", mergedAt: null }]),
		}),
	);
	expect(outcome).toEqual({ value: null, reliable: false });
});

test("the outcome form tells a provider's 'no review' apart from a failed lookup", async () => {
	const cwd = repo("git@github.com:acme/app.git");
	const empty = await findBranchReviewOutcomeWithRunner(cwd, "feature", async () => ({
		ok: true,
		out: "[]",
	}));
	expect(empty).toEqual({ value: null, reliable: true });
	const failed = await findBranchReviewOutcomeWithRunner(cwd, "other", async () => ({
		ok: false,
		out: "",
	}));
	expect(failed).toEqual({ value: null, reliable: false });

	let calls = 0;
	const settledPageDown = async (_cwd: string, args: string[]) => {
		calls += 1;
		return args.includes("open") ? { ok: true, out: "[]" } : { ok: false, out: "" };
	};
	expect(await findBranchReviewOutcomeWithRunner(cwd, "third", settledPageDown)).toEqual({
		value: null,
		reliable: false,
	});
	expect(calls).toBe(2);
	await findBranchReviewOutcomeWithRunner(cwd, "third", settledPageDown);
	expect(calls).toBe(4);
});

function openPrRow(repository: string, over: Record<string, unknown> = {}) {
	const [owner, name] = repository.split("/");
	return {
		number: 128,
		headRepositoryOwner: { login: owner },
		headRepository: { name },
		state: "OPEN",
		url: "https://github.com/acme/app/pull/128",
		isDraft: false,
		reviewDecision: "",
		mergeStateStatus: "CLEAN",
		statusCheckRollup: [],
		latestReviews: [],
		...over,
	};
}

function githubRunner(row: Record<string, unknown>, repoView: string | null) {
	const commands: string[][] = [];
	const run = async (_cwd: string, args: string[]) => {
		commands.push(args);
		if (args[1] === "repo")
			return repoView === null ? { ok: false, out: "" } : { ok: true, out: repoView };
		return { ok: true, out: JSON.stringify([row]) };
	};
	return { run, commands };
}

test("an open GitHub PR carries draft, checks, review decision, merge state and merge methods", async () => {
	const cwd = repo("git@github.com:acme/details.git");
	const { run, commands } = githubRunner(
		openPrRow("acme/details", {
			isDraft: true,
			baseRefName: "release/2",
			reviewDecision: "CHANGES_REQUESTED",
			mergeStateStatus: "BLOCKED",
			statusCheckRollup: [
				{
					__typename: "CheckRun",
					name: "lint",
					status: "COMPLETED",
					conclusion: "FAILURE",
					startedAt: "2026-01-01T00:00:00Z",
				},
				{
					__typename: "CheckRun",
					name: "lint",
					status: "COMPLETED",
					conclusion: "SUCCESS",
					startedAt: "2025-12-31T00:00:00Z",
				},
				{ __typename: "CheckRun", name: "e2e", status: "IN_PROGRESS", conclusion: "" },
				{ __typename: "CheckRun", name: "docs", status: "COMPLETED", conclusion: "SKIPPED" },
				{ __typename: "CheckRun", name: "old", status: "COMPLETED", conclusion: "STALE" },
				{ __typename: "StatusContext", context: "ci/legacy", state: "ERROR" },
				{ __typename: "StatusContext", context: "deploy", state: "PENDING" },
			],
			latestReviews: [
				{ author: { login: "anna" }, state: "CHANGES_REQUESTED" },
				{ author: { login: "bob" }, state: "COMMENTED" },
				{ author: { login: "cy" }, state: "APPROVED" },
			],
		}),
		JSON.stringify({
			mergeCommitAllowed: true,
			squashMergeAllowed: true,
			rebaseMergeAllowed: false,
			deleteBranchOnMerge: true,
		}),
	);
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", run);
	expect(review?.details).toEqual({
		draft: true,
		base: "release/2",
		checks: { passing: 1, pending: 2, failing: 2, failingNames: ["lint", "ci/legacy"] },
		reviewDecision: "changes_requested",
		reviewers: [
			{ login: "anna", state: "changes_requested" },
			{ login: "cy", state: "approved" },
		],
		mergeState: "blocked",
		mergeMethods: ["squash", "merge"],
		deleteBranchOnMerge: true,
	});
	expect(commands[1]).toEqual([
		"gh",
		"repo",
		"view",
		"--json",
		"mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,deleteBranchOnMerge",
	]);
});

test("a PR without checks or a decision omits them, and repository settings are read once per repo", async () => {
	const cwd = repo("git@github.com:acme/settings-cache.git");
	const { run, commands } = githubRunner(
		openPrRow("ACME/Settings-Cache", { mergeStateStatus: "SOMETHING_NEW" }),
		JSON.stringify({
			mergeCommitAllowed: false,
			squashMergeAllowed: true,
			rebaseMergeAllowed: true,
		}),
	);
	const first = await findOpenBranchReviewWithRunner(cwd, "feature", run, { fresh: true });
	expect(first?.details).toEqual({
		draft: false,
		reviewers: [],
		mergeState: "unknown",
		mergeMethods: ["squash", "rebase"],
	});
	await findOpenBranchReviewWithRunner(cwd, "feature", run, { fresh: true });
	expect(commands.filter((args) => args[1] === "repo")).toHaveLength(1);
});

test("a failed repository read leaves merge methods out without failing the lookup", async () => {
	const cwd = repo("git@github.com:acme/settings-down.git");
	const { run } = githubRunner(openPrRow("acme/settings-down"), null);
	const outcome = await findBranchReviewOutcomeWithRunner(cwd, "feature", run);
	expect(outcome.reliable).toBe(true);
	expect(outcome.value?.details).toEqual({ draft: false, reviewers: [], mergeState: "clean" });
});

test("a field gh adds, at any depth, changes nothing", async () => {
	const cwd = repo("git@github.com:acme/new-fields.git");
	const { run } = githubRunner(
		openPrRow("acme/new-fields", {
			autoMergeRequest: { enabledAt: "2026-10-01T08:00:00Z" },
			headRepositoryOwner: { id: "U_1", login: "acme", isBot: false },
			headRepository: { id: "R_1", name: "new-fields", visibility: "PRIVATE" },
			statusCheckRollup: [
				{
					__typename: "CheckRun",
					name: "unit",
					status: "COMPLETED",
					conclusion: "SUCCESS",
					detailsUrl: "https://ci.example/1",
				},
			],
			latestReviews: [{ author: { login: "cy", name: "Cy" }, state: "APPROVED", body: "ok" }],
		}),
		JSON.stringify({ squashMergeAllowed: true, viewerCanAdminister: false }),
	);
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", run);
	expect(review?.details).toEqual({
		draft: false,
		checks: { passing: 1, pending: 0, failing: 0, failingNames: [] },
		reviewers: [{ login: "cy", state: "approved" }],
		mergeState: "clean",
		mergeMethods: ["squash"],
	});
});

test("fields an older gh leaves out or sends as null read as not reported", async () => {
	const cwd = repo("git@github.com:acme/older.git");
	const { run } = githubRunner(
		{
			number: 128,
			state: "OPEN",
			isDraft: true,
			headRepositoryOwner: { login: "acme" },
			headRepository: { name: "older" },
			reviewDecision: null,
			statusCheckRollup: null,
			latestReviews: null,
			baseRefName: null,
		},
		JSON.stringify({ mergeCommitAllowed: true, rebaseMergeAllowed: null }),
	);
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", run);
	expect(review?.details).toEqual({
		draft: true,
		reviewers: [],
		mergeState: "unknown",
		mergeMethods: ["merge"],
	});
});

test("one unreadable check or review is skipped and the rest still count", async () => {
	const cwd = repo("git@github.com:acme/bad-entry.git");
	const { run } = githubRunner(
		openPrRow("acme/bad-entry", {
			statusCheckRollup: [
				"not a check",
				{ name: 5, status: "COMPLETED", conclusion: "FAILURE" },
				{ name: "unit", status: "COMPLETED", conclusion: "FAILURE" },
			],
			latestReviews: [null, { author: { login: "cy" }, state: "APPROVED" }],
		}),
		"{}",
	);
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", run);
	expect(review?.details?.checks).toEqual({
		passing: 0,
		pending: 0,
		failing: 1,
		failingNames: ["unit"],
	});
	expect(review?.details?.reviewers).toEqual([{ login: "cy", state: "approved" }]);
});

test("a refused field costs that field, and a refused number the whole answer", async () => {
	const cwd = repo("git@github.com:acme/wrong-field.git");
	const { run } = githubRunner(
		openPrRow("acme/wrong-field", { url: 5, reviewDecision: {}, statusCheckRollup: "none" }),
		"{}",
	);
	const outcome = await findBranchReviewOutcomeWithRunner(cwd, "feature", run);
	expect(outcome.reliable).toBe(true);
	expect(outcome.value?.url).toBeUndefined();
	expect(outcome.value?.details).toMatchObject({
		draft: false,
		reviewers: [],
		mergeState: "clean",
	});

	const other = repo("git@github.com:acme/wrong-number.git");
	const wrong = githubRunner(openPrRow("acme/wrong-number", { number: "128" }), "{}");
	expect(await findBranchReviewOutcomeWithRunner(other, "feature", wrong.run)).toEqual({
		value: null,
		reliable: false,
	});
});

test("a refused repository setting leaves only that setting out", async () => {
	const cwd = repo("git@github.com:acme/bad-settings.git");
	const { run } = githubRunner(
		openPrRow("acme/bad-settings"),
		JSON.stringify({ squashMergeAllowed: "yes", rebaseMergeAllowed: true }),
	);
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", run);
	expect(review?.details?.mergeMethods).toEqual(["rebase"]);
});

test("a same-named branch's PR from a fork carries no details, so nothing offers to act on it", async () => {
	const cwd = repo("git@github.com:acme/forked.git");
	const { run, commands } = githubRunner(openPrRow("contributor/forked", { isDraft: true }), "{}");
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", run);
	expect(review).toMatchObject({ kind: "pull-request", number: 128, state: "open" });
	expect(review?.details).toBeUndefined();
	expect(commands.filter((args) => args[1] === "repo")).toHaveLength(0);
});

test("a fork's settled same-named PR is never this branch's review, so it cannot shelve or reopen it", async () => {
	const cwd = repo("git@github.com:acme/settled-fork.git");
	const commands: string[][] = [];
	const review = await findOpenBranchReviewWithRunner(cwd, "feature", async (_cwd, args) => {
		commands.push(args);
		if (args.includes("open")) return { ok: true, out: "[]" };
		return {
			ok: true,
			out: JSON.stringify([
				{
					number: 9,
					state: "CLOSED",
					closedAt: "2026-10-05T10:00:00Z",
					headRepositoryOwner: { login: "contributor" },
					headRepository: { name: "settled-fork" },
				},
				{
					number: 7,
					state: "MERGED",
					mergedAt: "2026-10-01T10:00:00Z",
					headRepositoryOwner: { login: "acme" },
					headRepository: { name: "settled-fork" },
				},
			]),
		};
	});
	expect(commands[1]?.[commands[1].indexOf("--json") + 1]).toContain(
		"headRepositoryOwner,headRepository",
	);
	expect(review).toMatchObject({ number: 7, state: "merged" });
});
