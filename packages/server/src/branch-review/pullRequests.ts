import type { PullRequestState as GithubPullRequestState } from "@octokit/graphql-schema";
import type {
	GhSetupProblem,
	PullRequestAuthorPage,
	PullRequestFilter,
	PullRequestPage,
	PullRequestSize,
	PullRequestSizeEntry,
	PullRequestState,
	PullRequestSummary,
} from "@thinkrail/contracts";
import { parseJson } from "@thinkrail/shared/checkedJson";
import { gitAsync } from "../git";
import { ghSetupProblem } from "../github";
import { githubSlug, LOOKUP_TIMEOUT_MS, runProviderCommand } from "./branchReview";
import {
	authorsQuery,
	isPullRequestNode,
	type PullRequestRow,
	type PullRequestSizeRow,
	readAuthorLogins,
	readPullRequestRow,
	readPullRequestSizes,
	readRequestedLogins,
	readSearch,
	searchQuery,
	sizesQuery,
	VIEW_FIELDS,
} from "./providerReply";

type CommandResult = { ok: boolean; out: string; err?: string };
export type PullRequestRunner = (
	cwd: string,
	command: string[],
	timeoutMs: number,
) => Promise<CommandResult>;
export type PullRequestDeps = {
	run?: PullRequestRunner;
	setupProblem?: () => Promise<GhSetupProblem | null>;
	now?: () => number;
};
export type PullRequestListParams = { filter: PullRequestFilter; query?: string; cursor?: string };

type GithubRemote = { name: string; slug: string };

export const PULL_REQUEST_PAGE_SIZE = 20;
export const PULL_REQUEST_CACHE_TTL_MS = 60_000;
const MAX_SIZES = 50;
const REMOTE_PREFERENCE = ["upstream", "github", "origin"];
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;
const SEARCH_QUERY = searchQuery(PULL_REQUEST_PAGE_SIZE);

const pageCache = new Map<string, { at: number; value: PullRequestPage }>();
const sizeCache = new Map<string, { at: number; value: PullRequestSize }>();

function deadline(now: () => number): () => number {
	const end = now() + LOOKUP_TIMEOUT_MS;
	return () => Math.max(1, end - now());
}

async function githubRemote(
	cwd: string,
	left: () => number,
): Promise<GithubRemote | null | "failed"> {
	const listed = await gitAsync(cwd, ["remote"], { timeoutMs: left() });
	if (!listed.ok) return "failed";
	const names = listed.out.split("\n").filter(Boolean);
	const ordered = [
		...REMOTE_PREFERENCE.filter((name) => names.includes(name)),
		...names.filter((name) => !REMOTE_PREFERENCE.includes(name)),
	];
	for (const name of ordered) {
		const url = await gitAsync(cwd, ["remote", "get-url", name], { timeoutMs: left() });
		const slug = url.ok ? githubSlug(url.out) : null;
		if (slug) return { name, slug };
	}
	return null;
}

const PR_STATES: Record<string, PullRequestState> = {
	OPEN: "open",
	MERGED: "merged",
	CLOSED: "closed",
} satisfies Record<GithubPullRequestState, PullRequestState>;

function prState(value: string): PullRequestState | null {
	return PR_STATES[value.toUpperCase()] ?? null;
}

function size(row: PullRequestSizeRow): PullRequestSize {
	return {
		additions: row.additions ?? 0,
		deletions: row.deletions ?? 0,
		changedFiles: row.changedFiles ?? 0,
	};
}

function summary(
	row: PullRequestRow,
	remote: GithubRemote,
	reviewRequested: boolean,
	withSize: boolean,
): PullRequestSummary | null {
	const { number, baseRefName, url } = row;
	const state = prState(row.state);
	if (!state || !baseRefName || !/^https:\/\/\S+$/.test(url)) return null;
	return {
		number,
		title: row.title ?? "",
		author: row.author?.login ?? "",
		state,
		draft: row.isDraft ?? false,
		headRefName: row.headRefName ?? "",
		baseRefName,
		baseRef: `${remote.name}/${baseRefName}`,
		url,
		...(withSize ? { size: size(row) } : {}),
		updatedAt: row.updatedAt ?? "",
		reviewRequested,
	};
}

async function problemWithin(
	probe: () => Promise<GhSetupProblem | null>,
	timeoutMs: number,
): Promise<GhSetupProblem | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), timeoutMs);
	});
	try {
		return await Promise.race([probe().catch(() => null), expired]);
	} finally {
		clearTimeout(timer);
	}
}

const unavailable = (reason: PullRequestPage["unavailable"]): PullRequestPage => ({
	pullRequests: [],
	...(reason ? { unavailable: reason } : {}),
});

export function pullRequestSearch(
	slug: string,
	filter: PullRequestFilter,
	query: string | undefined,
): string {
	const parts = [`repo:${slug}`, "is:pr", "is:open", "sort:updated-desc"];
	if (filter.scope === "review-requested") parts.push("review-requested:@me");
	if (filter.scope === "mine") parts.push("author:@me");
	if (!filter.drafts) parts.push("draft:false");
	if (filter.scope !== "mine" && filter.author && LOGIN.test(filter.author)) {
		parts.push(`author:${filter.author}`);
	}
	const words = searchWords(query);
	if (words.length > 0) parts.push(...words, "in:title");
	return parts.join(" ");
}

const SEARCH_OPERATORS = new Set(["AND", "OR", "NOT"]);

function searchWords(query: string | undefined): string[] {
	return (query ?? "")
		.replace(/["\\]/g, " ")
		.split(/\s+/)
		.map((word) => word.replace(/^[-+]+/, ""))
		.filter((word) => word && !word.includes(":") && !SEARCH_OPERATORS.has(word));
}

function pruneExpired<V>(cache: Map<string, { at: number; value: V }>, now: number): void {
	for (const [key, entry] of cache) {
		if (now - entry.at >= PULL_REQUEST_CACHE_TTL_MS) cache.delete(key);
	}
}

function inRepository(url: string, slug: string): boolean {
	return url.toLowerCase().startsWith(`https://github.com/${slug.toLowerCase()}/pull/`);
}

function parsePage(
	output: string,
	remote: GithubRemote,
	filter: PullRequestFilter,
): PullRequestPage | null {
	const search = readSearch(output);
	if (!search) return null;
	const viewer = search.viewer.toLowerCase();
	const pullRequests: PullRequestSummary[] = [];
	for (const node of search.nodes.filter(isPullRequestNode)) {
		const row = readPullRequestRow(node);
		if (!row) return null;
		const requested =
			filter.scope === "review-requested" ||
			(viewer !== "" && readRequestedLogins(row).some((login) => login.toLowerCase() === viewer));
		const pr = summary(row, remote, requested, false);
		if (!pr) return null;
		if (!inRepository(pr.url, remote.slug)) continue;
		pullRequests.push(pr);
	}
	return { pullRequests, ...(search.nextCursor ? { nextCursor: search.nextCursor } : {}) };
}

export async function listPullRequests(
	cwd: string,
	params: PullRequestListParams,
	deps: PullRequestDeps = {},
): Promise<PullRequestPage> {
	const now = deps.now ?? Date.now;
	const run = deps.run ?? runProviderCommand;
	const left = deadline(now);
	try {
		const remote = await githubRemote(cwd, left);
		if (remote === "failed") return unavailable("failed");
		if (remote === null) return unavailable("not-github");
		const q = pullRequestSearch(remote.slug, params.filter, params.query);
		const key = `${cwd}\u0000${q}\u0000${params.cursor ?? ""}`;
		const hit = pageCache.get(key);
		if (hit && now() - hit.at < PULL_REQUEST_CACHE_TTL_MS) return hit.value;
		const command = ["gh", "api", "graphql", "-f", `query=${SEARCH_QUERY}`, "-f", `q=${q}`];
		if (params.cursor) command.push("-f", `after=${params.cursor}`);
		const result = await run(cwd, command, left());
		if (!result.ok) {
			const problem = await problemWithin(deps.setupProblem ?? ghSetupProblem, left());
			return unavailable(problem ?? "failed");
		}
		const page = parsePage(result.out, remote, params.filter);
		if (!page) return unavailable("failed");
		pruneExpired(pageCache, now());
		pageCache.set(key, { at: now(), value: page });
		return page;
	} catch {
		return unavailable("failed");
	}
}

export const PULL_REQUEST_AUTHOR_PAGE_SIZE = 100;
const AUTHORS_QUERY = authorsQuery(PULL_REQUEST_AUTHOR_PAGE_SIZE);
const authorCache = new Map<string, { at: number; value: PullRequestAuthorPage }>();

export async function listPullRequestAuthors(
	cwd: string,
	cursor: string | undefined,
	deps: PullRequestDeps = {},
): Promise<PullRequestAuthorPage> {
	const now = deps.now ?? Date.now;
	const run = deps.run ?? runProviderCommand;
	const left = deadline(now);
	try {
		const remote = await githubRemote(cwd, left);
		if (remote === null || remote === "failed") return { authors: [] };
		const key = `${remote.slug}\u0000${cursor ?? ""}`;
		const hit = authorCache.get(key);
		if (hit && now() - hit.at < PULL_REQUEST_CACHE_TTL_MS) return hit.value;
		const q = `repo:${remote.slug} is:pr is:open sort:updated-desc`;
		const command = ["gh", "api", "graphql", "-f", `query=${AUTHORS_QUERY}`, "-f", `q=${q}`];
		if (cursor) command.push("-f", `after=${cursor}`);
		const result = await run(cwd, command, left());
		const search = result.ok ? readSearch(result.out) : null;
		if (!search) return { authors: [] };
		const authors = [...new Set(readAuthorLogins(search.nodes).filter((login) => login !== ""))];
		const value: PullRequestAuthorPage = {
			authors,
			...(search.nextCursor ? { nextCursor: search.nextCursor } : {}),
		};
		pruneExpired(authorCache, now());
		authorCache.set(key, { at: now(), value });
		return value;
	} catch {
		return { authors: [] };
	}
}

export async function pullRequestSizes(
	cwd: string,
	numbers: readonly number[],
	deps: PullRequestDeps = {},
): Promise<PullRequestSizeEntry[]> {
	const now = deps.now ?? Date.now;
	const run = deps.run ?? runProviderCommand;
	const left = deadline(now);
	const wanted = [...new Set(numbers)]
		.filter((number) => Number.isSafeInteger(number) && number > 0)
		.slice(0, MAX_SIZES);
	if (wanted.length === 0) return [];
	try {
		const remote = await githubRemote(cwd, left);
		if (remote === null || remote === "failed") return [];
		const cached = (number: number) => {
			const hit = sizeCache.get(`${remote.slug}#${number}`);
			return hit && now() - hit.at < PULL_REQUEST_CACHE_TTL_MS ? hit.value : null;
		};
		const missing = wanted.filter((number) => cached(number) === null);
		if (missing.length > 0) {
			const [owner = "", name = ""] = remote.slug.split("/");
			const result = await run(
				cwd,
				[
					"gh",
					"api",
					"graphql",
					"-f",
					`query=${sizesQuery(missing)}`,
					"-f",
					`owner=${owner}`,
					"-f",
					`name=${name}`,
				],
				left(),
			);
			const sizeOf = result.ok ? readPullRequestSizes(result.out) : () => null;
			pruneExpired(sizeCache, now());
			for (const number of missing) {
				const row = sizeOf(number);
				if (row) sizeCache.set(`${remote.slug}#${number}`, { at: now(), value: size(row) });
			}
		}
		return wanted.flatMap((number) => {
			const value = cached(number);
			return value ? [{ number, ...value }] : [];
		});
	} catch {
		return [];
	}
}

export async function getPullRequest(
	cwd: string,
	number: number,
	deps: PullRequestDeps = {},
): Promise<PullRequestSummary | null> {
	if (!Number.isSafeInteger(number) || number <= 0) return null;
	const run = deps.run ?? runProviderCommand;
	const left = deadline(deps.now ?? Date.now);
	try {
		const remote = await githubRemote(cwd, left);
		if (remote === null || remote === "failed") return null;
		const viewed = await run(
			cwd,
			["gh", "pr", "view", String(number), "--repo", remote.slug, "--json", VIEW_FIELDS],
			left(),
		);
		if (!viewed.ok) return null;
		const row = readPullRequestRow(parseJson(viewed.out));
		return row ? summary(row, remote, false, true) : null;
	} catch {
		return null;
	}
}
