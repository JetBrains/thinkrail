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

type LargeIndexPlan = "index" | "rules" | { probe: string[] };

async function rootIgnoreHint(worktreePath: string) {
	const ignoreFile = join(worktreePath, ".gitignore");
	if (!constants.O_NOFOLLOW && !(await lstat(ignoreFile)).isFile()) return;
	const file = await open(
		ignoreFile,
		constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
	);
	try {
		if (!(await file.stat()).isFile()) return;
		const { buffer, bytesRead } = await file.read(Buffer.alloc(HINT_BYTES));
		const patterns = new Set<string>();
		const globs: Bun.Glob[] = [];
		for (const line of buffer.toString("utf8", 0, bytesRead).split(/\r?\n/)) {
			if (!line || line.startsWith("#") || line.startsWith("!")) continue;
			const pattern = line.replace(/^\/|\/$/g, "");
			patterns.add(pattern);
			if (/[?*]/.test(pattern) && !pattern.includes("{")) globs.push(new Bun.Glob(pattern));
		}
		const matches = (name: string) => patterns.has(name) || globs.some((glob) => glob.match(name));
		return (path: string, dir = directory(path)) => {
			return matches(path) || matches(dir.slice(0, -1)) || matches(path.slice(dir.length));
		};
	} finally {
		await file.close();
	}
}

async function largeIndexPlan(
	worktreePath: string,
	paths: readonly string[],
): Promise<LargeIndexPlan> {
	const matches = await rootIgnoreHint(worktreePath);
	if (!matches) return "rules";
	const likely = new Set<string>();
	for (const path of paths) {
		const dir = directory(path);
		if (!likely.has(dir) && matches(path, dir)) likely.add(dir);
	}
	if (!likely.size) return "rules";
	const probe = paths.filter((path) => !likely.has(directory(path)));
	return probe.length ? { probe } : "index";
}

function inspectIndex(gitDir: string, smallGroup?: readonly string[]) {
	let fd: number | undefined;
	try {
		fd = openSync(join(gitDir, "index"), constants.O_RDONLY | constants.O_NONBLOCK);
		const stat = fstatSync(fd);
		if (!stat.isFile()) return "index";
		if (smallGroup && stat.size < LARGE_INDEX_BYTES) {
			if (smallGroup.length >= MIN_RETRY_PATHS) return "index";
			const prefix = Buffer.alloc(Math.min(stat.size, HINT_BYTES));
			readSync(fd, prefix);
			if (!prefix.includes(GITLINK_MODE)) return "index";
			const dir = smallGroup
				.map(directory)
				.find((name) => prefix.includes(`${name.slice(0, -1)}\0`));
			return dir ? { separate: dir } : "index";
		}
		const header = Buffer.alloc(stat.size <= HINT_BYTES ? stat.size : 8);
		if (
			header.length < 8 ||
			readSync(fd, header) !== header.length ||
			header.toString("latin1", 0, 4) !== "DIRC"
		)
			return "index";
		const version = header.readUInt32BE(4);
		if (version === 4) return "check-v4";
		if (version !== 2) return "index";
		return header.length === stat.size && !header.includes("link") ? "rules" : "check-split";
	} catch (error) {
		return fd === undefined && !smallGroup && (error as NodeJS.ErrnoException).code === "ENOENT"
			? "rules"
			: "index";
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

async function directV4Plan(
	worktreePath: string,
	paths: readonly string[],
	shared: boolean,
): Promise<"index" | { batches: string[][] } | undefined> {
	if (paths.length > PARALLEL_RUNS * PATHS_PER_RUN) return;
	const runs = Math.max(
		Math.ceil(paths.length / PATHS_PER_RUN),
		Math.ceil(argSize(paths) / MAX_ARGS_CHARS),
	);
	if (runs > PARALLEL_RUNS) return;
	const matches = await rootIgnoreHint(worktreePath).catch(() => undefined);
	if (!matches || !paths.every((path) => matches(path))) return;
	if (shared) {
		const commands = groupDirectories(paths).reduce(
			(total, group) => total + argBatches(group.paths).length,
			0,
		);
		return commands <= PARALLEL_RUNS ? "index" : undefined;
	}
	const batches = argBatches(paths, Math.ceil(paths.length / runs));
	return batches.length === runs ? { batches } : undefined;
}

async function checkPlan(
	worktreePath: string,
	paths: readonly string[],
	shared: boolean,
): Promise<LargeIndexPlan | "discover" | { separate: string } | { batches: string[][] }> {
	if (process.env.GIT_DIR || process.env.GIT_INDEX_FILE || process.env.GIT_WORK_TREE)
		return "index";
	const small = shared && smallListing(paths) ? paths : undefined;
	let gitDir = gitDirOf(worktreePath);
	if (!gitDir && !small && !existsSync(join(worktreePath, ".git")))
		gitDir = await enclosingGitDir(worktreePath).catch(() => null);
	if (!gitDir) return small ? "index" : "discover";
	if (existsSync(join(gitDir, "info", "sparse-checkout"))) return "index";

	const plan = inspectIndex(gitDir, small);
	if (plan !== "check-split" && plan !== "check-v4") return plan;
	if (plan === "check-v4" && fitsCommand(paths.length, argSize(paths))) return "index";
	const [direct, files] = await Promise.all([
		plan === "check-v4" ? directV4Plan(worktreePath, paths, shared) : undefined,
		readdir(gitDir).catch(() => undefined),
	]);
	if (direct) return direct;
	if (!files || files.some((file) => file.startsWith("sharedindex."))) return "index";
	if (plan === "check-v4") {
		const rules =
			process.env.GIT_GLOB_PATHSPECS || process.env.GIT_NOGLOB_PATHSPECS
				? [":(top,glob,icase)**/.gitignore"]
				: [":(top,icase).gitignore", ":(top,icase)*/.gitignore"];
		const run = await runIgnore(worktreePath, [
			"--no-literal-pathspecs",
			"ls-files",
			"-t",
			"-z",
			"--",
			...rules,
		]);
		const entries = run.out.split("\0");
		return run.ok && !run.err && entries.pop() === "" && entries.every((s) => s.startsWith("H "))
			? "rules"
			: "index";
	}
	return small ? largeIndexPlan(worktreePath, small).catch(() => "rules" as const) : "rules";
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

function fitsCommand(count: number, chars: number, limit = PATHS_PER_RUN) {
	return count <= limit && chars <= MAX_ARGS_CHARS;
}

function argBatches(paths: readonly string[], limit = PATHS_PER_RUN): string[][] {
	const batches: string[][] = [];
	let current: string[] = [];
	let length = 0;
	for (const path of paths) {
		const size = path.length + 3;
		if (current.length && !fitsCommand(current.length + 1, length + size, limit)) {
			batches.push(current);
			current = [];
			length = 0;
		}
		current.push(path);
		length += size;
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

function groupDirectories(paths: readonly string[]) {
	const listings = new Map<string, string[]>();
	for (const path of paths) {
		const dir = directory(path);
		const listing = listings.get(dir);
		if (listing) listing.push(path);
		else listings.set(dir, [path]);
	}

	const groups: { dirs: string[]; paths: string[]; chars: number }[] = [];
	for (const [dir, listing] of listings) {
		const chars = argSize(listing);
		let group = groups.at(-1);
		if (!group || !fitsCommand(group.paths.length + listing.length, group.chars + chars)) {
			group = { dirs: [], paths: [], chars: 0 };
			groups.push(group);
		}
		group.dirs.push(dir);
		group.paths.push(...listing);
		group.chars += chars;
	}
	return groups;
}

function smallListing(paths: readonly string[]) {
	return paths.length <= 128 && argSize(paths) <= 16_000;
}

function failed(run: GitResult): boolean {
	return !run.ok && Boolean(run.failure || run.err || run.out);
}

let activeChecks = 0;
let preparingGroups = 0;
const waiting: Array<() => void> = [];

async function runIgnore(worktreePath: string, args: string[], stdin?: Blob) {
	if (activeChecks < MAX_ACTIVE_CHECKS) activeChecks++;
	else await new Promise<void>((resolve) => waiting.push(resolve));
	try {
		const env = nonInteractiveGitEnv();
		env.LC_ALL = "C";
		return await gitAsync(worktreePath, args, {
			env,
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

function pathInput(paths: readonly string[]) {
	return new Blob(["./", paths.join("\0./"), "\0"]);
}

async function allUnmatched(worktreePath: string, paths: readonly string[]) {
	const run = await runIgnore(
		worktreePath,
		["check-ignore", "--no-index", "--stdin", "-z", "--verbose", "--non-matching"],
		pathInput(paths),
	);
	return !run.failure && !run.err && run.out === paths.map((path) => `\0\0\0./${path}\0`).join("");
}

function refusedPath(run: GitResult, paths: readonly string[]) {
	if (run.failure) return;
	return paths.find((path) => run.err.includes(`'./${path}'`));
}

async function checkBatch(
	worktreePath: string,
	paths: readonly string[],
	plan: "index" | "rules" | "discover",
	shared: boolean,
) {
	async function check(input: readonly string[]) {
		if (plan === "index") {
			const args = input.map((path) => `./${path}`);
			const run = await runIgnore(worktreePath, [
				"-c",
				"core.quotePath=false",
				"check-ignore",
				"--",
				...args,
			]);
			return { run, matched: indexMatches(run.out) };
		}
		const args = plan === "rules" ? ["check-ignore", "--no-index"] : ["check-ignore"];
		const run = await runIgnore(worktreePath, [...args, "--stdin", "-z"], pathInput(input));
		const matched = run.out
			.split("\0")
			.filter((path) => path.startsWith("./"))
			.map((path) => path.slice(2));
		return { run, matched };
	}

	const { run, matched } = await check(paths);
	if (!failed(run)) return { matched };
	if (shared) return { matched, failedRun: run };
	const refused = refusedPath(run, paths);
	if (!refused || paths.length === 1) return { matched };
	const reported = new Set(matched);
	const rest = paths.filter((path) => path !== refused && !reported.has(path));
	if (rest.length) {
		const retry = await check(rest);
		for (const path of retry.matched) matched.push(path);
	}
	return { matched };
}

async function checkIndex(worktreePath: string, batches: string[][], shared: boolean) {
	const ignored = new Set<string>();
	let failedRun: GitResult | undefined;
	for (let at = 0; at < batches.length; at += PARALLEL_RUNS) {
		const runs = batches
			.slice(at, at + PARALLEL_RUNS)
			.map((batch) => checkBatch(worktreePath, batch, "index", shared));
		for (const run of await Promise.all(runs)) {
			if (run.failedRun) failedRun = run.failedRun;
			for (const path of run.matched) ignored.add(path);
		}
		if (shared && failedRun) break;
	}
	return { ignored, failedRun };
}

export async function ignoredPaths(worktreePath: string, paths: readonly string[]) {
	if (!paths.length) return new Set<string>();
	const plan = await checkPlan(worktreePath, paths, false);
	let candidates = paths;
	if (plan === "rules" || plan === "discover") {
		const { matched } = await checkBatch(worktreePath, paths, plan, false);
		if (plan === "discover") return new Set(matched);
		candidates = matched;
	}
	const batches =
		typeof plan === "object" && "batches" in plan ? plan.batches : argBatches(candidates);
	return (await checkIndex(worktreePath, batches, false)).ignored;
}

type Lookup = (listing: readonly string[]) => Set<string> | Promise<Set<string>>;

async function sharedChecks(
	worktreePath: string,
	paths: readonly string[],
	retry?: "rules" | "index",
): Promise<Lookup> {
	async function isolated(listing: readonly string[]) {
		if (listing.length === 1 && smallListing(listing))
			return (await checkIndex(worktreePath, argBatches(listing), false)).ignored;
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
		if (retry || paths.length < MIN_RETRY_PATHS) return isolated;
		const failedPaths = indexed ?? paths;
		const refused = refusedPath(run, failedPaths);
		if (!refused) return isolated;
		const dir = directory(refused);
		const rest = failedPaths.filter((path) => !path.startsWith(dir));
		if (rest.length < PARALLEL_RUNS) return isolated;

		return separate(dir, rest, indexed ? "index" : "rules");
	}

	async function confirm(group: readonly string[]): Promise<Lookup> {
		const { ignored, failedRun } = await checkIndex(worktreePath, argBatches(group), true);
		return failedRun ? recover(failedRun, group) : () => ignored;
	}

	async function indexed(candidates: readonly string[]): Promise<Lookup> {
		if (fitsCommand(candidates.length, argSize(candidates))) return confirm(candidates);

		const pending = new Map<string, Promise<Lookup>>();
		for (const group of groupDirectories(candidates)) {
			const result = confirm(group.paths);
			for (const dir of group.dirs) pending.set(dir, result);
		}
		return async (listing) => {
			const job = pending.get(directory(listing[0] ?? ""));
			return job ? (await job)(listing) : isolated(listing);
		};
	}

	const plan = retry === "index" ? "index" : await checkPlan(worktreePath, paths, true);
	if (typeof plan === "object" && "separate" in plan)
		return separate(
			plan.separate,
			paths.filter((path) => !path.startsWith(plan.separate)),
			"index",
		);
	if (plan === "index" || (typeof plan === "object" && "batches" in plan)) return indexed(paths);
	if (typeof plan === "object") {
		if (retry || activeChecks || preparingGroups > 1) return indexed(paths);
		const result = indexed(paths);
		const early = allUnmatched(worktreePath, plan.probe).then<Lookup, Lookup>(
			(unmatched) => {
				if (!unmatched) return result;
				const clean = new Set(plan.probe);
				return (listing) =>
					listing.every((path) => clean.has(path))
						? new Set<string>()
						: result.then((lookup) => lookup(listing));
			},
			() => result,
		);
		return Promise.race([result, early]);
	}
	const { matched, failedRun } = await checkBatch(worktreePath, paths, plan, true);
	if (failedRun) return recover(failedRun);
	const candidates = new Set(matched);
	if (plan === "discover" || !candidates.size) return () => candidates;
	const empty = new Set<string>();
	const confirmed = indexed(matched);
	return (listing) =>
		listing.some((path) => candidates.has(path))
			? confirmed.then((lookup) => lookup(listing))
			: empty;
}

export async function prepareSiblingIgnores(worktreePath: string, paths: readonly string[]) {
	preparingGroups++;
	try {
		return await sharedChecks(worktreePath, paths);
	} finally {
		preparingGroups--;
	}
}
