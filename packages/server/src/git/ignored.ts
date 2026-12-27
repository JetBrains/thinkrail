import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { type GitResult, gitAsync } from "./gitExec";

const TIMEOUT_MS = 10_000;
const PATHS_PER_RUN = 512;
const MAX_ARGS_CHARS = 24_000;
const PARALLEL_RUNS = 4;
const C_ESCAPES: Readonly<Record<string, number>> = {
	a: 7,
	b: 8,
	t: 9,
	n: 10,
	v: 11,
	f: 12,
	r: 13,
	'"': 34,
	"\\": 92,
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function gitDirOf(worktreePath: string): string | null {
	const dotGit = join(worktreePath, ".git");
	try {
		if (statSync(dotGit).isDirectory()) return dotGit;
		const target = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
		return target ? resolve(worktreePath, target) : null;
	} catch {
		return null;
	}
}

function mayBeSparse(worktreePath: string): boolean {
	const gitDir = gitDirOf(worktreePath);
	return gitDir !== null && existsSync(join(gitDir, "info", "sparse-checkout"));
}

function unquoteGitPath(line: string): string {
	if (line.length < 2 || !line.startsWith('"') || !line.endsWith('"')) return line;
	const body = line.slice(1, -1);
	const bytes: number[] = [];
	let at = 0;
	while (at < body.length) {
		const slash = body.indexOf("\\", at);
		bytes.push(...encoder.encode(body.slice(at, slash === -1 ? body.length : slash)));
		if (slash === -1) break;
		const octal = /^[0-3][0-7]{2}/.exec(body.slice(slash + 1, slash + 4))?.[0];
		if (octal) {
			bytes.push(Number.parseInt(octal, 8));
			at = slash + 4;
		} else {
			const escaped = body[slash + 1] ?? "\\";
			bytes.push(C_ESCAPES[escaped] ?? escaped.charCodeAt(0));
			at = slash + 2;
		}
	}
	return decoder.decode(new Uint8Array(bytes));
}

function argBatches(paths: readonly string[]): string[][] {
	const batches: string[][] = [];
	let current: string[] = [];
	let length = 0;
	for (const path of paths) {
		const arg = `./${path}`;
		if (
			current.length === PATHS_PER_RUN ||
			(current.length > 0 && length + arg.length + 1 > MAX_ARGS_CHARS)
		) {
			batches.push(current);
			current = [];
			length = 0;
		}
		current.push(arg);
		length += arg.length + 1;
	}
	if (current.length > 0) batches.push(current);
	return batches;
}

function indexMatches(out: string) {
	return out
		.split("\n")
		.map((line) => unquoteGitPath(line.endsWith("\r") ? line.slice(0, -1) : line))
		.filter((path) => path.startsWith("./"))
		.map((path) => path.slice(2));
}

function smallListing(paths: readonly string[]) {
	return paths.length <= 128 && paths.reduce((n, p) => n + p.length + 3, 0) <= 16_000;
}

function failed(run: GitResult): boolean {
	return !run.ok && Boolean(run.failure || run.err || run.out);
}

async function matchingAnyRule(worktreePath: string, paths: readonly string[]) {
	const run = await gitAsync(worktreePath, ["check-ignore", "--no-index", "--stdin", "-z"], {
		timeoutMs: TIMEOUT_MS,
		raw: true,
		stdin: new Blob(["./", paths.join("\0./"), "\0"]),
	});
	const matched = run.out
		.split("\0")
		.filter((path) => path.startsWith("./"))
		.map((path) => path.slice(2));
	return { matched, failedRun: failed(run) ? run : undefined };
}

async function checkIndex(worktreePath: string, paths: readonly string[], shared: boolean) {
	const ignored = new Set<string>();
	let failedRun: GitResult | undefined;
	const batches = argBatches(paths);
	for (let at = 0; at < batches.length; at += PARALLEL_RUNS) {
		const runs = batches.slice(at, at + PARALLEL_RUNS).map((batch) =>
			gitAsync(worktreePath, ["-c", "core.quotePath=false", "check-ignore", "--", ...batch], {
				timeoutMs: TIMEOUT_MS,
				raw: true,
			}),
		);
		for (const run of await Promise.all(runs)) {
			if (failed(run)) failedRun = run;
			for (const path of indexMatches(run.out)) ignored.add(path);
		}
		if (shared && failedRun) break;
	}
	return { ignored, failedRun };
}

export async function ignoredPaths(worktreePath: string, paths: readonly string[]) {
	if (!paths.length) return new Set<string>();
	const matched = mayBeSparse(worktreePath)
		? paths
		: (await matchingAnyRule(worktreePath, paths)).matched;
	return (await checkIndex(worktreePath, matched, false)).ignored;
}

type Lookup = (listing: readonly string[]) => Set<string> | Promise<Set<string>>;

async function sharedChecks(
	worktreePath: string,
	paths: readonly string[],
	retry?: "rules" | "index",
): Promise<Lookup> {
	async function isolated(listing: readonly string[]) {
		if (listing.length === 1 && smallListing(listing))
			return (await checkIndex(worktreePath, listing, false)).ignored;
		return ignoredPaths(worktreePath, listing);
	}

	function recover(run: GitResult, indexed?: readonly string[]): Lookup {
		if (retry || run.failure || paths.length < 16) return isolated;
		const failedPaths = indexed ?? paths;
		const refused = failedPaths.find((path) => run.err.includes(`'./${path}'`));
		if (!refused) return isolated;
		const dir = refused.slice(0, refused.lastIndexOf("/") + 1);
		const rest = failedPaths.filter((path) => !path.startsWith(dir));
		if (rest.length < PARALLEL_RUNS) return isolated;

		const remaining = sharedChecks(worktreePath, rest, indexed ? "index" : "rules");
		return async (listing) =>
			listing[0]?.startsWith(dir) ? isolated(listing) : (await remaining)(listing);
	}

	async function confirm(candidates: readonly string[]): Promise<Lookup> {
		const { ignored, failedRun } = await checkIndex(worktreePath, candidates, true);
		return failedRun ? recover(failedRun, candidates) : () => ignored;
	}

	if (retry === "index" || smallListing(paths) || mayBeSparse(worktreePath)) return confirm(paths);
	const { matched, failedRun } = await matchingAnyRule(worktreePath, paths);
	if (failedRun) return recover(failedRun);
	const empty = new Set<string>();
	if (!matched.length) return () => empty;
	const candidates = new Set(matched);
	const confirmed = confirm(matched);
	return (listing) =>
		listing.some((path) => candidates.has(path))
			? confirmed.then((lookup) => lookup(listing))
			: empty;
}

export function prepareSiblingIgnores(worktreePath: string, paths: readonly string[]) {
	return sharedChecks(worktreePath, paths);
}
