import type {
	CheckConclusionState,
	CheckStatusState,
	MergeStateStatus,
	PullRequestReviewDecision,
	StatusState,
} from "@octokit/graphql-schema";
import type {
	BranchReviewState,
	MergeMethod,
	OpenBranchReview,
	ReviewChecks,
	ReviewDecision,
	ReviewDetails,
	ReviewMergeState,
	ReviewProvider,
} from "@thinkrail/contracts";
import { gitAsync, nonInteractiveGitEnv } from "../git";
import { runBounded } from "../subprocess";
import {
	type CheckItem,
	headRepositorySlug,
	type LatestReview,
	OPEN_REVIEW_FIELDS,
	REPO_SETTINGS_FIELDS,
	type ReviewListRow,
	readCheckItems,
	readLatestReviews,
	readRepoSettings,
	readReviewListRows,
	SETTLED_REVIEW_FIELDS,
} from "./providerReply";

export const LOOKUP_TIMEOUT_MS = 8_000;
export const OPEN_BRANCH_REVIEW_CACHE_TTL_MS = 60_000;
const REPO_MERGE_SETTINGS_TTL_MS = 10 * 60_000;

type ProviderDetection = {
	provider: ReviewProvider | null;
	cacheable: boolean;
	remoteUrl?: string;
};
type CommandResult = { ok: boolean; out: string; err?: string };
type CommandRunner = (cwd: string, command: string[]) => Promise<CommandResult>;
type LookupResult = { value: OpenBranchReview | null; cacheable: boolean };
type LookupOptions = { fresh?: boolean; now?: () => number };
type ReviewRow = {
	number: number;
	url?: string;
	state?: BranchReviewState;
	changedAt?: number;
	createdAt?: number;
	details?: ReviewDetails;
	head?: string;
};
type RepoMergeSettings = Pick<ReviewDetails, "mergeMethods" | "deleteBranchOnMerge">;
type ParsedReviewRows = { valid: true; rows: ReviewRow[] } | { valid: false };
const SETTLED_REVIEW_ROW_LIMIT = "5";
const FAILING_NAMES_LIMIT = 10;
const REVIEWERS_LIMIT = 5;

function inspect(cwd: string, args: string[]) {
	return gitAsync(cwd, args, { timeoutMs: LOOKUP_TIMEOUT_MS });
}

async function detectReviewProviderResult(cwd: string, branch: string): Promise<ProviderDetection> {
	const [pushRemote, pushDefault, branchRemote, listed] = await Promise.all([
		inspect(cwd, ["config", "--get", `branch.${branch}.pushRemote`]),
		inspect(cwd, ["config", "--get", "remote.pushDefault"]),
		inspect(cwd, ["config", "--get", `branch.${branch}.remote`]),
		inspect(cwd, ["remote"]),
	]);
	if (!listed.ok) return { provider: null, cacheable: false };
	const configured = [pushRemote.out, pushDefault.out, branchRemote.out];
	const listedNames = new Set(listed.out.split("\n").filter(Boolean));
	const names = [...new Set([...configured, "origin", ...listedNames])];
	let failedListedRemote = false;

	for (const name of names) {
		if (!name || name === ".") continue;
		let resolved = false;
		for (const args of [
			["remote", "get-url", "--push", name],
			["remote", "get-url", name],
		]) {
			const remote = await inspect(cwd, args);
			if (!remote.ok) continue;
			resolved = true;
			const provider = providerFromRemoteUrl(remote.out);
			if (provider) return { provider, cacheable: true, remoteUrl: remote.out };
		}
		if (listedNames.has(name) && !resolved) failedListedRemote = true;
	}
	return { provider: null, cacheable: !failedListedRemote };
}

export async function detectReviewProvider(
	cwd: string,
	branch: string,
): Promise<ReviewProvider | null> {
	return (await detectReviewProviderResult(cwd, branch)).provider;
}

function remotePath(url: string): string {
	try {
		const parsed = new URL(url);
		if (parsed.hostname) return parsed.pathname;
	} catch {}
	return /^(?:[^@/:\s]+@)?[^/:\s]+:(.*)$/.exec(url)?.[1] ?? "";
}

export function githubSlug(remoteUrl: string): string | null {
	const url = remoteUrl.trim();
	if (providerFromRemoteUrl(url) !== "github") return null;
	const match = /^\/*([^/\s]+)\/([^/\s]+?)(?:\.git)?\/*$/.exec(remotePath(url));
	return match ? `${match[1]}/${match[2]}` : null;
}

export function gitlabProject(remoteUrl: string): string | null {
	const url = remoteUrl.trim();
	if (providerFromRemoteUrl(url) !== "gitlab") return null;
	return /^\/*((?:[^/\s]+\/)+[^/\s]+?)(?:\.git)?\/*$/.exec(remotePath(url))?.[1] ?? null;
}

export function providerFromRemoteUrl(remoteUrl: string): ReviewProvider | null {
	const host = remoteHost(remoteUrl);
	if (host === "github.com") return "github";
	if (host === "gitlab.com") return "gitlab";
	return null;
}

function remoteHost(remoteUrl: string): string | null {
	try {
		const host = new URL(remoteUrl).hostname;
		if (host) return host.toLowerCase();
	} catch {}
	return /^(?:[^@/:\s]+@)?([^/:\s]+):/.exec(remoteUrl)?.[1]?.toLowerCase() ?? null;
}

/** `reliable` = the provider answered (a `null` then truly means "no review"); unreliable nulls are failures. */
export type BranchReviewOutcome = { value: OpenBranchReview | null; reliable: boolean };

const cached = new Map<string, { at: number; value: OpenBranchReview | null }>();
const inFlight = new Map<string, Promise<BranchReviewOutcome>>();

const cacheKey = (cwd: string, branch: string) => `${cwd}\u0000${branch}`;

export function findBranchReviewOutcome(
	cwd: string,
	branch: string,
	options: { fresh?: boolean } = {},
): Promise<BranchReviewOutcome> {
	return findBranchReviewOutcomeWithRunner(cwd, branch, runProviderCommand, options);
}

export function forgetOpenBranchReview(cwd: string): void {
	const prefix = `${cwd}\u0000`;
	for (const map of [cached, inFlight]) {
		for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
	}
}

function pruneCached(now: number): void {
	for (const [key, entry] of cached) {
		if (now - entry.at >= OPEN_BRANCH_REVIEW_CACHE_TTL_MS) cached.delete(key);
	}
}

export function findOpenBranchReviewWithRunner(
	cwd: string,
	branch: string,
	run: CommandRunner,
	options: LookupOptions = {},
): Promise<OpenBranchReview | null> {
	return findBranchReviewOutcomeWithRunner(cwd, branch, run, options).then(
		(outcome) => outcome.value,
	);
}

export function findBranchReviewOutcomeWithRunner(
	cwd: string,
	branch: string,
	run: CommandRunner,
	options: LookupOptions = {},
): Promise<BranchReviewOutcome> {
	const now = options.now ?? Date.now;
	const key = cacheKey(cwd, branch);
	pruneCached(now());
	const running = inFlight.get(key);
	if (running && !options.fresh) return running;
	if (!options.fresh) {
		const hit = cached.get(key);
		if (hit) return Promise.resolve({ value: hit.value, reliable: true });
	} else {
		cached.delete(key);
	}
	const lookup: Promise<BranchReviewOutcome> = lookupOpenBranchReview(cwd, branch, run).then(
		(result) => {
			if (inFlight.get(key) !== lookup) {
				return findBranchReviewOutcomeWithRunner(cwd, branch, run, { now });
			}
			inFlight.delete(key);
			if (result.cacheable) cached.set(key, { at: now(), value: result.value });
			else cached.delete(key);
			return { value: result.value, reliable: result.cacheable };
		},
	);
	inFlight.set(key, lookup);
	return lookup;
}

function reviewListCommand(
	provider: ReviewProvider,
	branch: string,
	scope: "open" | "settled",
): string[] {
	if (provider === "github") {
		return [
			"gh",
			"pr",
			"list",
			"--head",
			branch,
			"--state",
			scope === "open" ? "open" : "all",
			"--json",
			scope === "open" ? OPEN_REVIEW_FIELDS : SETTLED_REVIEW_FIELDS,
			"--limit",
			scope === "open" ? "1" : SETTLED_REVIEW_ROW_LIMIT,
		];
	}
	return [
		"glab",
		"mr",
		"list",
		"--source-branch",
		branch,
		...(scope === "open" ? [] : ["--all"]),
		"--output",
		"json",
		"--per-page",
		scope === "open" ? "1" : SETTLED_REVIEW_ROW_LIMIT,
	];
}

async function listReviewRows(
	cwd: string,
	provider: ReviewProvider,
	branch: string,
	scope: "open" | "settled",
	run: CommandRunner,
	ownSlug: string | null = null,
): Promise<ReviewRow[] | null> {
	const result = await run(cwd, reviewListCommand(provider, branch, scope));
	if (!result.ok) return null;
	const parsed = parseReviewRows(result.out, provider === "github" ? "number" : "iid", ownSlug);
	return parsed.valid ? parsed.rows : null;
}

/**
 * Open reviews are asked for on their own and win outright; only when there is none does the lookup
 * page through the newest merged/closed rows — a bounded combined page could bury an older open review
 * under newer settled ones.
 */
async function lookupOpenBranchReview(
	cwd: string,
	branch: string,
	run: CommandRunner,
): Promise<LookupResult> {
	try {
		const detection = await detectReviewProviderResult(cwd, branch);
		const provider = detection.provider;
		if (!provider) return { value: null, cacheable: detection.cacheable };

		const ownSlug =
			provider === "github" && detection.remoteUrl ? githubSlug(detection.remoteUrl) : null;
		const open = await listReviewRows(cwd, provider, branch, "open", run, ownSlug);
		if (open === null) return { value: null, cacheable: false };
		let row = pickReviewRow(open);
		if (row === null) {
			const settled = await listReviewRows(cwd, provider, branch, "settled", run);
			if (settled === null) return { value: null, cacheable: false };
			row = pickReviewRow(
				ownSlug ? settled.filter((r) => !r.head || r.head === ownSlug.toLowerCase()) : settled,
			);
		}
		const settings =
			row?.details && detection.remoteUrl
				? await repoMergeSettings(cwd, detection.remoteUrl, run)
				: null;
		return {
			value:
				row === null
					? null
					: {
							kind: provider === "github" ? "pull-request" : "merge-request",
							number: row.number,
							...(row.url ? { url: row.url } : {}),
							...(row.state ? { state: row.state } : {}),
							...(row.changedAt !== undefined ? { changedAt: row.changedAt } : {}),
							...(row.details ? { details: { ...row.details, ...settings } } : {}),
						},
			cacheable: true,
		};
	} catch {
		return { value: null, cacheable: false };
	}
}

function reviewRowUrl(row: ReviewListRow): string | undefined {
	return [row.url, row.web_url, row.webUrl].find(
		(value) => value !== undefined && /^https:\/\/\S+$/.test(value),
	);
}

function reviewRowState(row: ReviewListRow): BranchReviewState | undefined {
	switch (row.state?.toLowerCase()) {
		case "open":
		case "opened":
		case "locked":
			return "open";
		case "merged":
			return "merged";
		case "closed":
			return "closed";
		default:
			return undefined;
	}
}

function reviewRowTime(...values: (string | undefined)[]): number | undefined {
	return values.map((value) => Date.parse(value ?? "")).find(Number.isFinite);
}

const REVIEW_DECISIONS: Record<string, ReviewDecision> = {
	APPROVED: "approved",
	CHANGES_REQUESTED: "changes_requested",
	REVIEW_REQUIRED: "review_required",
} satisfies Record<PullRequestReviewDecision, ReviewDecision>;

const MERGE_STATES: Record<string, ReviewMergeState> = {
	CLEAN: "clean",
	UNSTABLE: "unstable",
	HAS_HOOKS: "has_hooks",
	BLOCKED: "blocked",
	BEHIND: "behind",
	DIRTY: "dirty",
	DRAFT: "draft",
	UNKNOWN: "unknown",
} satisfies Record<MergeStateStatus, ReviewMergeState>;

type CheckVerdict = "passing" | "pending" | "failing";

const CONCLUSION_VERDICTS: Record<string, CheckVerdict | null> = {
	SUCCESS: "passing",
	NEUTRAL: "passing",
	SKIPPED: "passing",
	FAILURE: "failing",
	TIMED_OUT: "failing",
	CANCELLED: "failing",
	ACTION_REQUIRED: "failing",
	STARTUP_FAILURE: "failing",
	STALE: null,
} satisfies Record<CheckConclusionState, CheckVerdict | null>;
const CONTEXT_VERDICTS: Record<string, CheckVerdict> = {
	SUCCESS: "passing",
	FAILURE: "failing",
	ERROR: "failing",
	PENDING: "pending",
	EXPECTED: "pending",
} satisfies Record<StatusState, CheckVerdict>;
const COMPLETED: CheckStatusState = "COMPLETED";

function checkVerdict(check: CheckItem): CheckVerdict | null {
	if (check.__typename === "StatusContext") {
		return CONTEXT_VERDICTS[check.state?.toUpperCase() ?? ""] ?? "pending";
	}
	if (check.status?.toUpperCase() !== COMPLETED) return "pending";
	return CONCLUSION_VERDICTS[check.conclusion?.toUpperCase() ?? ""] ?? null;
}

function checkName(check: CheckItem): string {
	return check.name || check.context || "";
}

function checkStartedAt(check: CheckItem): string {
	return check.startedAt || check.completedAt || check.createdAt || "";
}

function latestChecks(rollup: readonly CheckItem[]): CheckItem[] {
	const byName = new Map<string, CheckItem>();
	for (const check of rollup) {
		const name = checkName(check);
		if (!name) continue;
		const key = `${check.workflowName ?? ""}\u0000${name}`;
		const seen = byName.get(key);
		if (!seen || checkStartedAt(check) >= checkStartedAt(seen)) byName.set(key, check);
	}
	return [...byName.values()];
}

function reviewChecks(rollup: readonly CheckItem[]): ReviewChecks | undefined {
	const checks: ReviewChecks = { passing: 0, pending: 0, failing: 0, failingNames: [] };
	for (const check of latestChecks(rollup)) {
		const verdict = checkVerdict(check);
		if (!verdict) continue;
		checks[verdict] += 1;
		if (verdict === "failing" && checks.failingNames.length < FAILING_NAMES_LIMIT) {
			checks.failingNames.push(checkName(check));
		}
	}
	return checks.passing + checks.pending + checks.failing > 0 ? checks : undefined;
}

function reviewers(latest: readonly LatestReview[]): ReviewDetails["reviewers"] {
	const found: ReviewDetails["reviewers"] = [];
	for (const { author, state } of latest) {
		if (found.length >= REVIEWERS_LIMIT) break;
		const { login } = author;
		if (!login) continue;
		if (state.toUpperCase() === "APPROVED") found.push({ login, state: "approved" });
		else if (state.toUpperCase() === "CHANGES_REQUESTED") {
			found.push({ login, state: "changes_requested" });
		}
	}
	return found;
}

function reviewRowDetails(row: ReviewListRow, ownSlug: string | null): ReviewDetails | undefined {
	if (row.isDraft === undefined) return undefined;
	if (!ownSlug || headRepositorySlug(row) !== ownSlug.toLowerCase()) return undefined;
	const checks = reviewChecks(readCheckItems(row.statusCheckRollup ?? []));
	const decision = REVIEW_DECISIONS[row.reviewDecision?.toUpperCase() ?? ""];
	return {
		draft: row.isDraft,
		...(row.baseRefName ? { base: row.baseRefName } : {}),
		...(checks ? { checks } : {}),
		...(decision ? { reviewDecision: decision } : {}),
		reviewers: reviewers(readLatestReviews(row.latestReviews ?? [])),
		mergeState: MERGE_STATES[row.mergeStateStatus?.toUpperCase() ?? ""] ?? "unknown",
	};
}

const repoSettingsCache = new Map<string, { at: number; value: RepoMergeSettings }>();

async function repoMergeSettings(
	cwd: string,
	remoteUrl: string,
	run: CommandRunner,
): Promise<RepoMergeSettings | null> {
	const hit = repoSettingsCache.get(remoteUrl);
	if (hit && Date.now() - hit.at < REPO_MERGE_SETTINGS_TTL_MS) return hit.value;
	const result = await run(cwd, ["gh", "repo", "view", "--json", REPO_SETTINGS_FIELDS]).catch(
		() => null,
	);
	if (!result?.ok) return null;
	const repo = readRepoSettings(result.out);
	if (!repo) return null;
	const allowed: [MergeMethod, boolean | undefined][] = [
		["squash", repo.squashMergeAllowed],
		["merge", repo.mergeCommitAllowed],
		["rebase", repo.rebaseMergeAllowed],
	];
	const { deleteBranchOnMerge } = repo;
	const value: RepoMergeSettings = {
		mergeMethods: allowed.filter(([, on]) => on).map(([method]) => method),
		...(deleteBranchOnMerge !== undefined ? { deleteBranchOnMerge } : {}),
	};
	repoSettingsCache.set(remoteUrl, { at: Date.now(), value });
	return value;
}

function parseReviewRows(
	output: string,
	field: "number" | "iid",
	ownSlug: string | null = null,
): ParsedReviewRows {
	const rows = readReviewListRows(output);
	if (!rows) return { valid: false };
	const parsed: ReviewRow[] = [];
	for (const row of rows) {
		const number = row[field];
		if (number === undefined) return { valid: false };
		const url = reviewRowUrl(row);
		const state = reviewRowState(row);
		const changedAt =
			state === "merged"
				? reviewRowTime(row.mergedAt, row.merged_at)
				: state === "closed"
					? reviewRowTime(row.closedAt, row.closed_at)
					: undefined;
		if ((state === "merged" || state === "closed") && changedAt === undefined) {
			return { valid: false };
		}
		const createdAt = reviewRowTime(row.createdAt, row.created_at);
		const details = state === "open" ? reviewRowDetails(row, ownSlug) : undefined;
		const head = headRepositorySlug(row);
		parsed.push({
			...(head ? { head } : {}),
			number,
			...(url ? { url } : {}),
			...(state ? { state } : {}),
			...(changedAt !== undefined ? { changedAt } : {}),
			...(createdAt !== undefined ? { createdAt } : {}),
			...(details ? { details } : {}),
		});
	}
	return { valid: true, rows: parsed };
}

/** An open review wins; otherwise the most recently merged/closed one (newest-created on a tie). */
export function pickReviewRow(rows: readonly ReviewRow[]): ReviewRow | null {
	if (rows.length === 0) return null;
	const open = rows.find((row) => row.state === "open" || row.state === undefined);
	if (open) return open;
	return rows.reduce((best, row) => {
		const bestAt = best.changedAt ?? best.createdAt ?? 0;
		const rowAt = row.changedAt ?? row.createdAt ?? 0;
		return rowAt > bestAt ? row : best;
	});
}

export function reviewNumber(output: string, field: "number" | "iid"): number | null {
	const parsed = parseReviewRows(output, field);
	return parsed.valid ? (parsed.rows[0]?.number ?? null) : null;
}

export async function runProviderCommand(
	cwd: string,
	command: string[],
	timeoutMs: number = LOOKUP_TIMEOUT_MS,
): Promise<CommandResult> {
	const run = await runBounded(command, {
		cwd,
		timeoutMs,
		env: {
			...nonInteractiveGitEnv(),
			GH_PROMPT_DISABLED: "1",
			GLAB_PROMPT_DISABLED: "1",
			NO_COLOR: "1",
		},
	});
	return { ok: run.ok, out: run.out.trim(), err: run.err.trim() };
}
