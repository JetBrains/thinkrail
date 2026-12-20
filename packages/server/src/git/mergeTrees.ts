import type { GitFileChange } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { gitAsync, gitAsyncBytes, nonInteractiveGitEnv } from "./gitExec";
import { snapshotWorktree } from "./snapshot";

const MERGE_TIMEOUT_MS = 60_000;
const MERGE_TREE_MINIMUM: readonly [number, number] = [2, 40];
const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SNAPSHOT_IDENTITY = {
	GIT_AUTHOR_NAME: "ThinkRail",
	GIT_AUTHOR_EMAIL: "isolated@thinkrail.invalid",
	GIT_COMMITTER_NAME: "ThinkRail",
	GIT_COMMITTER_EMAIL: "isolated@thinkrail.invalid",
};

let versionProbe: Promise<readonly number[] | null> | undefined;

async function gitVersion(): Promise<readonly number[] | null> {
	const result = await gitAsync(".", ["--version"], { timeoutMs: 10_000 });
	const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(result.out);
	return result.ok && match ? match.slice(1).map((part) => Number(part ?? 0)) : null;
}

export async function supportsTreeMerge(): Promise<boolean> {
	versionProbe ??= gitVersion();
	const version = await versionProbe;
	if (!version) return false;
	const [major = 0, minor = 0] = version;
	const [needMajor, needMinor] = MERGE_TREE_MINIMUM;
	return major > needMajor || (major === needMajor && minor >= needMinor);
}

export class GitTooOldError extends CodedError {
	constructor() {
		super("ISOLATED_GIT_TOO_OLD", "Isolated subagents need git 2.40 or newer.");
	}
}

async function headCommit(worktreePath: string): Promise<string | null> {
	const head = await gitAsync(worktreePath, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], {
		timeoutMs: MERGE_TIMEOUT_MS,
	});
	if (head.failure) throw new Error(`Could not read HEAD: ${head.err}`);
	return head.ok && OID.test(head.out) ? head.out : null;
}

export async function commitTree(
	repoPath: string,
	tree: string,
	parents: readonly string[],
	message: string,
): Promise<string> {
	const created = await gitAsync(
		repoPath,
		["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", message],
		{ env: { ...nonInteractiveGitEnv(), ...SNAPSHOT_IDENTITY }, timeoutMs: MERGE_TIMEOUT_MS },
	);
	if (!created.ok || !OID.test(created.out))
		throw new Error(`Could not record a snapshot commit: ${created.err}`);
	return created.out;
}

export interface SnapshotCommit {
	commit: string;
	tree: string;
}

export async function snapshotCommit(
	worktreePath: string,
	message: string,
	parent?: string,
): Promise<SnapshotCommit> {
	const tree = await snapshotWorktree(worktreePath);
	if (!tree) throw new Error(`Could not snapshot ${worktreePath}`);
	const base = parent ?? (await headCommit(worktreePath));
	return { tree, commit: await commitTree(worktreePath, tree, base ? [base] : [], message) };
}

export interface TreeMerge {
	tree: string;
	conflicts: string[];
	unmarkable: string[];
}

const STAGE_ENTRY = /^(\d{6}) [0-9a-f]+ ([123])\t(.+)$/s;
const REGULAR_FILE = /^100(644|755)$/;
const CONTENT_CONFLICT = "CONFLICT (contents)";

function conflictTypes(fields: readonly string[]): Map<string, string[]> {
	const types = new Map<string, string[]>();
	for (let index = 0; index < fields.length; ) {
		const raw = fields[index] ?? "";
		if (!/^\d+$/.test(raw)) break;
		const count = Number(raw);
		const paths = fields.slice(index + 1, index + 1 + count);
		const type = fields[index + 1 + count] ?? "";
		index += count + 3;
		if (!type.startsWith("CONFLICT")) continue;
		for (const path of paths) types.set(path, [...(types.get(path) ?? []), type]);
	}
	return types;
}

function readConflicts(fields: readonly string[]): Omit<TreeMerge, "tree"> {
	const end = fields.indexOf("");
	const entries = fields.slice(0, end === -1 ? fields.length : end);
	const types = conflictTypes(end === -1 ? [] : fields.slice(end + 1));
	const sides = new Map<string, Map<string, string>>();
	for (const entry of entries) {
		const match = STAGE_ENTRY.exec(entry);
		if (!match?.[1] || !match[2] || !match[3]) continue;
		const stages = sides.get(match[3]) ?? new Map<string, string>();
		stages.set(match[2], match[1]);
		sides.set(match[3], stages);
	}
	const conflicts = [...sides.keys()];
	const markable = (path: string) => {
		const stages = sides.get(path);
		const pathTypes = types.get(path) ?? [];
		return (
			REGULAR_FILE.test(stages?.get("2") ?? "") &&
			REGULAR_FILE.test(stages?.get("3") ?? "") &&
			pathTypes.length > 0 &&
			pathTypes.every((type) => type === CONTENT_CONFLICT)
		);
	};
	return { conflicts, unmarkable: conflicts.filter((path) => !markable(path)) };
}

export async function mergeCommits(
	repoPath: string,
	base: string,
	ours: string,
	theirs: string,
): Promise<TreeMerge> {
	if (!(await supportsTreeMerge())) throw new GitTooOldError();
	const merged = await gitAsync(
		repoPath,
		["merge-tree", "--write-tree", "--messages", "-z", `--merge-base=${base}`, ours, theirs],
		{ timeoutMs: MERGE_TIMEOUT_MS, raw: true },
	);
	const [tree = "", ...rest] = merged.out.split("\0");
	if (merged.failure || !OID.test(tree)) throw new Error(`Could not merge: ${merged.err.trim()}`);
	if (merged.ok) return { tree, conflicts: [], unmarkable: [] };
	return { tree, ...readConflicts(rest) };
}

export interface TreeStats {
	files: number;
	added: number;
	removed: number;
}

export async function treeDiffStats(
	repoPath: string,
	from: string,
	to: string,
): Promise<TreeStats> {
	const numstat = await gitAsync(
		repoPath,
		["diff", "--numstat", "-z", "--no-renames", "--end-of-options", from, to, "--"],
		{ timeoutMs: MERGE_TIMEOUT_MS, raw: true },
	);
	if (!numstat.ok) throw new Error(`Could not count the changes: ${numstat.err.trim()}`);
	const stats: TreeStats = { files: 0, added: 0, removed: 0 };
	for (const row of numstat.out.split("\0")) {
		const [added, removed] = row.split("\t");
		if (added === undefined || removed === undefined) continue;
		stats.files++;
		stats.added += Number(added) || 0;
		stats.removed += Number(removed) || 0;
	}
	return stats;
}

const NAME_STATUS: Readonly<Record<string, GitFileChange["status"]>> = {
	A: "added",
	D: "deleted",
};

/** The files that differ between two trees, with their line counts (binary files carry none). */
export async function treeFileChanges(
	repoPath: string,
	from: string,
	to: string,
	limit: number,
): Promise<GitFileChange[]> {
	const args = ["--no-renames", "--end-of-options", from, to, "--"];
	const [names, numstat] = await Promise.all([
		gitAsync(repoPath, ["diff", "--name-status", "-z", ...args], {
			timeoutMs: MERGE_TIMEOUT_MS,
			raw: true,
		}),
		gitAsync(repoPath, ["diff", "--numstat", "-z", ...args], {
			timeoutMs: MERGE_TIMEOUT_MS,
			raw: true,
		}),
	]);
	if (!names.ok || !numstat.ok)
		throw new Error(`Could not list the changes: ${(names.err || numstat.err).trim()}`);
	const counts = new Map<string, { added?: number; removed?: number }>();
	for (const row of numstat.out.split("\0")) {
		const [added, removed, path] = row.split("\t");
		if (added === undefined || removed === undefined || !path) continue;
		counts.set(path, added === "-" ? {} : { added: Number(added), removed: Number(removed) });
	}
	const fields = names.out.split("\0");
	const changes: GitFileChange[] = [];
	for (let index = 0; index + 1 < fields.length && changes.length < limit; index += 2) {
		const status = fields[index];
		const path = fields[index + 1];
		if (!status || !path) continue;
		changes.push({
			path,
			status: NAME_STATUS[status.charAt(0)] ?? "modified",
			...counts.get(path),
		});
	}
	return changes;
}

export async function applyTreeDiff(worktreePath: string, from: string, to: string): Promise<void> {
	if (from === to) return;
	const patch = await gitAsyncBytes(
		worktreePath,
		[
			"diff-tree",
			"-r",
			"-p",
			"--binary",
			"--full-index",
			"--no-renames",
			"--no-ext-diff",
			"--no-textconv",
			"--no-color",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--end-of-options",
			from,
			to,
			"--",
		],
		{ timeoutMs: MERGE_TIMEOUT_MS },
	);
	if (!patch.ok) throw new Error(`Could not build the patch: ${patch.err}`);
	if (patch.out.length === 0) return;
	const applied = await gitAsync(worktreePath, ["apply", "--whitespace=nowarn", "-"], {
		stdin: new Blob([new Uint8Array(patch.out)]),
		timeoutMs: MERGE_TIMEOUT_MS,
	});
	if (!applied.ok) throw new Error(`Could not write the changes: ${applied.err}`);
}

export async function updateRef(repoPath: string, ref: string, oid: string | null): Promise<void> {
	const updated = await gitAsync(
		repoPath,
		oid === null ? ["update-ref", "-d", ref] : ["update-ref", ref, oid],
		{ timeoutMs: MERGE_TIMEOUT_MS },
	);
	if (!updated.ok && oid !== null) throw new Error(`Could not record ${ref}: ${updated.err}`);
}
