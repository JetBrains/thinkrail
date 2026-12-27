import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type GitResult, gitAsync, nonInteractiveGitEnv } from "./gitExec";

const TIMEOUT_MS = 10_000;
const PATHS_PER_RUN = 1024;
const MAX_ARGS_CHARS = 24_000;
const PARALLEL_RUNS = 4;
const MAX_ACTIVE_CHECKS = 8;
const LARGE_INDEX_BYTES = 1024 * 1024;
const MIN_RETRY_PATHS = 16;
const HINT_BYTES = 4096;
const GITLINK_MODE = Buffer.from([0, 0, 0xe0, 0]);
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
		const entry = statSync(dotGit);
		if (entry.isDirectory()) return dotGit;
		if (!entry.isFile() || entry.size > HINT_BYTES) return null;
		const target = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
		return target ? resolve(worktreePath, target) : null;
	} catch {
		return null;
	}
}

async function enclosingGitDir(worktreePath: string) {
	let child = await realpath(worktreePath);
	while (true) {
		const parent = dirname(child);
		if (parent === child) return null;
		try {
			await lstat(join(parent, ".git"));
			return gitDirOf(parent);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
		}
		child = parent;
	}
}

async function likelyMatch(worktreePath: string, paths: readonly string[]) {
	const file = await open(
		join(worktreePath, ".gitignore"),
		constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
	);
	try {
		if (!(await file.stat()).isFile()) return false;
		const { buffer, bytesRead } = await file.read(Buffer.alloc(HINT_BYTES));
		const names = new Set(paths);
		for (const path of paths) {
			const dir = directory(path);
			names.add(dir.slice(0, -1));
			names.add(path.slice(dir.length));
		}
		for (const line of buffer.toString("utf8", 0, bytesRead).split(/\r?\n/)) {
			if (!line || line.startsWith("#") || line.startsWith("!")) continue;
			const pattern = line.replace(/^\/|\/$/g, "");
			if (names.has(pattern)) return true;
			if (!/[?*]/.test(pattern) || pattern.includes("{")) continue;
			const glob = new Bun.Glob(pattern);
			for (const name of names) if (glob.match(name)) return true;
		}
		return false;
	} finally {
		await file.close();
	}
}

async function checkPlan(
	worktreePath: string,
	group?: readonly string[],
): Promise<"index" | "rules" | "discover" | { separate: string }> {
	if (process.env.GIT_DIR || process.env.GIT_INDEX_FILE || process.env.GIT_WORK_TREE)
		return "index";
	const direct = group && smallListing(group);
	let gitDir = gitDirOf(worktreePath);
	if (!gitDir && !direct && !existsSync(join(worktreePath, ".git")))
		gitDir = await enclosingGitDir(worktreePath).catch(() => null);
	if (!gitDir) return direct ? "index" : "discover";
	if (existsSync(join(gitDir, "info", "sparse-checkout"))) return "index";
	let fd: number;
	try {
		fd = openSync(join(gitDir, "index"), constants.O_RDONLY | constants.O_NONBLOCK);
	} catch (error) {
		return !direct && (error as NodeJS.ErrnoException).code === "ENOENT" ? "rules" : "index";
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) return "index";
		if (direct && stat.size < LARGE_INDEX_BYTES) {
			if (group.length < MIN_RETRY_PATHS) {
				const prefix = Buffer.alloc(Math.min(stat.size, HINT_BYTES));
				readSync(fd, prefix);
				if (prefix.includes(GITLINK_MODE)) {
					const dir = group
						.map(directory)
						.find((name) => prefix.includes(`${name.slice(0, -1)}\0`));
					if (dir) return { separate: dir };
				}
			}
			return "index";
		}
		const header = Buffer.alloc(stat.size <= HINT_BYTES ? stat.size : 8);
		if (
			header.length < 8 ||
			readSync(fd, header) !== header.length ||
			header.toString("latin1", 0, 4) !== "DIRC" ||
			header.readUInt32BE(4) !== 2
		)
			return "index";
		if (header.length === stat.size && !header.includes("link")) return "rules";
	} catch {
		return "index";
	} finally {
		closeSync(fd);
	}
	try {
		if ((await readdir(gitDir)).some((file) => file.startsWith("sharedindex."))) return "index";
	} catch {
		return "index";
	}
	return direct && (await likelyMatch(worktreePath, group).catch(() => false)) ? "index" : "rules";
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

function directory(path: string) {
	return path.slice(0, path.lastIndexOf("/") + 1);
}

function argSize(paths: readonly string[]) {
	return paths.reduce((n, p) => n + p.length + 3, 0);
}

function smallListing(paths: readonly string[]) {
	return paths.length <= 128 && argSize(paths) <= 16_000;
}

function failed(run: GitResult): boolean {
	return !run.ok && Boolean(run.failure || run.err || run.out);
}

let activeChecks = 0;
const waiting: Array<() => void> = [];

async function runIgnore(worktreePath: string, args: string[], stdin?: Blob) {
	if (activeChecks < MAX_ACTIVE_CHECKS) activeChecks++;
	else await new Promise<void>((resolve) => waiting.push(resolve));
	try {
		return await gitAsync(worktreePath, args, {
			env: { ...nonInteractiveGitEnv(), LC_ALL: "C" },
			timeoutMs: TIMEOUT_MS,
			raw: true,
			...(stdin ? { stdin } : {}),
		});
	} finally {
		const next = waiting.shift();
		if (next) next();
		else activeChecks--;
	}
}

async function checkStdin(
	worktreePath: string,
	paths: readonly string[],
	plan: "rules" | "discover",
) {
	const args = plan === "rules" ? ["check-ignore", "--no-index"] : ["check-ignore"];
	const run = await runIgnore(
		worktreePath,
		[...args, "--stdin", "-z"],
		new Blob(["./", paths.join("\0./"), "\0"]),
	);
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
		const runs = batches
			.slice(at, at + PARALLEL_RUNS)
			.map((batch) =>
				runIgnore(worktreePath, ["-c", "core.quotePath=false", "check-ignore", "--", ...batch]),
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
	const plan = await checkPlan(worktreePath);
	if (plan === "discover") return new Set((await checkStdin(worktreePath, paths, plan)).matched);
	const matched = plan === "rules" ? (await checkStdin(worktreePath, paths, plan)).matched : paths;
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

	function separate(dir: string, rest: readonly string[], phase: "index" | "rules"): Lookup {
		const remaining = sharedChecks(worktreePath, rest, phase);
		return async (listing) =>
			listing[0]?.startsWith(dir) ? isolated(listing) : (await remaining)(listing);
	}

	function recover(run: GitResult, indexed?: readonly string[]): Lookup {
		if (
			!run.failure &&
			!run.out &&
			run.err.startsWith("fatal: not a git repository (") &&
			!gitDirOf(worktreePath)
		)
			return () => new Set<string>();
		if (retry || run.failure || paths.length < MIN_RETRY_PATHS) return isolated;
		const failedPaths = indexed ?? paths;
		const refused = failedPaths.find((path) => run.err.includes(`'./${path}'`));
		if (!refused) return isolated;
		const dir = directory(refused);
		const rest = failedPaths.filter((path) => !path.startsWith(dir));
		if (rest.length < PARALLEL_RUNS) return isolated;

		return separate(dir, rest, indexed ? "index" : "rules");
	}

	async function confirm(group: readonly string[]): Promise<Lookup> {
		const { ignored, failedRun } = await checkIndex(worktreePath, group, true);
		return failedRun ? recover(failedRun, group) : () => ignored;
	}

	async function indexed(candidates: readonly string[]): Promise<Lookup> {
		if (candidates.length <= PATHS_PER_RUN && argSize(candidates) <= MAX_ARGS_CHARS)
			return confirm(candidates);

		const pending = new Map<string, Promise<Lookup>>();
		const byDirectory = new Map<string, string[]>();
		for (const path of candidates) {
			const dir = directory(path);
			const listing = byDirectory.get(dir);
			if (listing) listing.push(path);
			else byDirectory.set(dir, [path]);
		}
		let group: string[] = [];
		let dirs: string[] = [];
		let size = 0;
		function start() {
			if (!group.length) return;
			const result = confirm(group);
			for (const dir of dirs) pending.set(dir, result);
			group = [];
			dirs = [];
			size = 0;
		}
		for (const [dir, listing] of byDirectory) {
			const chars = argSize(listing);
			if (group.length + listing.length > PATHS_PER_RUN || size + chars > MAX_ARGS_CHARS) start();
			dirs.push(dir);
			group.push(...listing);
			size += chars;
		}
		start();
		return async (listing) => {
			const job = pending.get(directory(listing[0] ?? ""));
			return job ? (await job)(listing) : isolated(listing);
		};
	}

	const plan = retry === "index" ? "index" : await checkPlan(worktreePath, paths);
	if (typeof plan === "object")
		return separate(
			plan.separate,
			paths.filter((path) => !path.startsWith(plan.separate)),
			"index",
		);
	if (plan === "index") return indexed(paths);
	const { matched, failedRun } = await checkStdin(worktreePath, paths, plan);
	if (failedRun) return recover(failedRun);
	const empty = new Set<string>();
	if (!matched.length) return () => empty;
	const candidates = new Set(matched);
	if (plan === "discover") return () => candidates;
	const confirmed = indexed(matched);
	return (listing) =>
		listing.some((path) => candidates.has(path))
			? confirmed.then((lookup) => lookup(listing))
			: empty;
}

export function prepareSiblingIgnores(worktreePath: string, paths: readonly string[]) {
	return sharedChecks(worktreePath, paths);
}
