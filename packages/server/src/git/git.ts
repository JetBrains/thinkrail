import {
	existsSync,
	lstatSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { lstat, open, readlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type {
	BranchList,
	GitCommit,
	GitDiffScope,
	GitFileChange,
	GitFileStatus,
	GitStatus,
	RemoteBranchGroup,
	ResourceMeta,
	Workspace,
} from "@thinkrail/contracts";
import {
	CONTENT_SNIFF_BYTES,
	classifyBytes,
	decodeText,
	resolveWorktreeEntry,
	resolveWorktreeFile,
	resourceMeta,
} from "../fs";
import { logger } from "../log";
import { loadProjects, loadWorkspaces } from "../persistence";
import {
	changedFileArgs,
	type DiffRange,
	diffBaseRef,
	emptyTreeOid,
	resolveCommitOid,
	resolveDiffRange,
} from "./diffScope";
import {
	type GitResult,
	type GitSyncOptions,
	git,
	gitAsync,
	gitAsyncBytes,
	gitAsyncStream,
	gitBytes,
	INDEX_WRITE_TIMEOUT_MS,
	nonInteractiveGitEnv,
	SLOW_GIT_TIMEOUT_MS,
	throwOnTimeout,
} from "./gitExec";
import { isSafeRef, remoteNameOf } from "./refs";

const log = logger("git");

function workspace(workspaceId: string): Workspace {
	const ws = loadWorkspaces().find((w) => w.id === workspaceId);
	if (!ws) throw new Error(`Unknown workspace: ${workspaceId}`);
	return ws;
}

const COMMIT_PATHS = "commit the TODO's changes";

export function gitCommitPaths(
	workspaceId: string,
	message: string,
	paths: string[],
): { sha: string } | null {
	if (paths.length === 0) return null;
	const cwd = workspace(workspaceId).worktreePath;
	const unmerged = git(cwd, ["ls-files", "-u"]);
	if (!unmerged.ok || unmerged.out) return null;
	const indexOut = git(cwd, ["rev-parse", "--git-path", "index"]);
	if (!indexOut.ok || !indexOut.out) return null;
	const before = headShaAt(cwd);
	const indexPath = isAbsolute(indexOut.out) ? indexOut.out : resolve(cwd, indexOut.out);
	let saved: Buffer | null = null;
	try {
		saved = readFileSync(indexPath);
	} catch {
		saved = null;
	}
	const restoreIndex = (result: GitResult): null => {
		try {
			if (saved === null) rmSync(indexPath, { force: true });
			else writeFileSync(indexPath, saved);
		} catch {}
		throwOnTimeout(result, COMMIT_PATHS);
		return null;
	};
	const writer = { timeoutMs: INDEX_WRITE_TIMEOUT_MS, action: COMMIT_PATHS };
	const staging = { ...writer, onTimeout: "return" as const };
	const added = git(cwd, ["--literal-pathspecs", "add", "-A", "--", ...paths], staging);
	if (!added.ok) return restoreIndex(added);
	const staged = git(
		cwd,
		["--literal-pathspecs", "diff", "--cached", "--quiet", "--", ...paths],
		staging,
	);
	if (staged.ok || staged.failure === "timeout") return restoreIndex(staged);
	const committed = git(
		cwd,
		["--literal-pathspecs", "commit", "--no-verify", "-m", message, "--", ...paths],
		staging,
	);
	const sha = headShaAt(cwd, writer);
	if (committed.ok) return sha ? { sha } : null;
	if (sha === before) return restoreIndex(committed);
	return sha && isOurCommit(cwd, { sha, before, message, paths }, writer) ? { sha } : null;
}

function isOurCommit(
	cwd: string,
	commit: { sha: string; before: string | null; message: string; paths: string[] },
	opts: GitSyncOptions,
) {
	if (parentOf(cwd, commit.sha, opts) !== commit.before) return false;
	const body = git(cwd, ["log", "-1", "--format=%B", "--end-of-options", commit.sha, "--"], opts);
	if (!body.ok || body.out !== commit.message.trim()) return false;
	const touched = git(
		cwd,
		[
			"--literal-pathspecs",
			"diff-tree",
			"--quiet",
			"-r",
			"--root",
			"--end-of-options",
			commit.sha,
			"--",
			...commit.paths,
		],
		opts,
	);
	return !touched.ok && !touched.err;
}

function parentOf(cwd: string, sha: string, opts: GitSyncOptions) {
	const parent = git(
		cwd,
		["rev-parse", "--verify", "--quiet", "--end-of-options", `${sha}^`],
		opts,
	);
	return parent.ok && parent.out ? parent.out : null;
}

export function gitHeadSha(workspaceId: string): string | null {
	return headShaAt(workspace(workspaceId).worktreePath);
}

export function headShaAt(repoPath: string, opts: GitSyncOptions = {}): string | null {
	const head = git(repoPath, ["rev-parse", "--verify", "--quiet", "HEAD"], {
		action: "read HEAD",
		...opts,
	});
	return head.ok && head.out ? head.out : null;
}

export function readCommitSubject(workspaceId: string, sha: string): string | null {
	if (!/^[0-9a-f]{4,64}$/.test(sha)) return null;
	const cwd = workspace(workspaceId).worktreePath;
	const out = git(cwd, ["log", "-1", "--format=%s", "--end-of-options", `${sha}^{commit}`, "--"], {
		action: "read the commit subject",
	});
	return out.ok ? plainText(out.out) : null;
}

// MUST stay in lock-step with listCommits' capped base..HEAD set (same COMMIT_LIST_MAX + range). see submodule-server-todos
export function resolveListedCommit(workspaceId: string, sha: string): string | null {
	if (!/^[0-9a-f]{4,64}$/.test(sha)) return null;
	const ws = workspace(workspaceId);
	const cwd = ws.worktreePath;
	const canonical = resolveCommitOid(cwd, sha);
	if (!canonical) return null;
	const listed = git(
		cwd,
		[
			"rev-list",
			`--max-count=${COMMIT_LIST_MAX}`,
			"--end-of-options",
			`${diffBaseRef(ws)}..HEAD`,
			"--",
		],
		{ action: "list the branch commits" },
	);
	if (!listed.ok) return null;
	return listed.out.split("\n").includes(canonical) ? canonical : null;
}

function lines(out: string): string[] {
	return out
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);
}

const LOCAL_REF_PREFIX = "refs/heads/";
const REMOTE_REF_PREFIX = "refs/remotes/";

function refWithin(ref: string, prefix: string): string | null {
	if (!ref.startsWith(prefix)) return null;
	const name = ref.slice(prefix.length);
	return name || null;
}

function groupRemoteRefs(refs: string[], remotes: string[]): RemoteBranchGroup[] {
	const groups = new Map<string | null, RemoteBranchGroup>();
	for (const ref of refs) {
		const remote = remoteNameOf(ref, remotes);
		const branch = remote ? ref.slice(`${remote}/`.length) : ref;
		const group = groups.get(remote);
		if (group) group.branches.push({ ref, branch });
		else groups.set(remote, { remote, branches: [{ ref, branch }] });
	}
	return [...groups.values()];
}

export async function listBranches(projectId: string): Promise<BranchList> {
	const project = loadProjects().find((p) => p.id === projectId);
	if (!project) throw new Error(`Unknown project: ${projectId}`);
	const repo = project.path;

	const [localRefs, remoteRefs, remoteNames] = await Promise.all([
		gitAsync(repo, ["for-each-ref", "--format=%(refname)", "refs/heads"]),
		gitAsync(repo, ["for-each-ref", "--format=%(refname)\t%(symref)", "refs/remotes"]),
		gitAsync(repo, ["remote"]),
	]);
	if (!localRefs.ok)
		throw new Error(`Could not list local branches: ${localRefs.err || "git failed"}`);
	if (!remoteRefs.ok)
		throw new Error(`Could not list remote branches: ${remoteRefs.err || "git failed"}`);
	if (!remoteNames.ok)
		throw new Error(`Could not list remotes: ${remoteNames.err || "git failed"}`);
	const local = lines(localRefs.out)
		.map((ref) => refWithin(ref, LOCAL_REF_PREFIX) ?? "")
		.filter(Boolean);
	const remote = lines(remoteRefs.out)
		.map((line) => line.split("\t"))
		.filter((parts) => !parts[1])
		.map((parts) => refWithin(parts[0] ?? "", REMOTE_REF_PREFIX) ?? "")
		.filter(Boolean);

	return {
		local,
		remote,
		remoteGroups: groupRemoteRefs(remote, lines(remoteNames.out)),
		defaultBranch: resolveDefaultBranch(repo),
	};
}

export function listRemotes(repoPath: string): string[] {
	return lines(git(repoPath, ["remote"], { action: "list the remotes" }).out);
}

export function resolveDefaultBranch(repoPath: string): string {
	const originHeadRef = `${REMOTE_REF_PREFIX}origin/HEAD`;
	const action = "resolve the default branch";
	const originHead = git(repoPath, ["symbolic-ref", originHeadRef], { action });
	const originDefault = originHead.ok ? refWithin(originHead.out, REMOTE_REF_PREFIX) : null;
	if (originDefault) return originDefault;
	const rows = lines(
		git(repoPath, ["for-each-ref", "--format=%(refname)\t%(symref)", "refs/remotes"], { action })
			.out,
	).map((line) => line.split("\t"));
	const otherHead = rows.find(
		([ref, symref]) =>
			ref !== originHeadRef &&
			ref?.startsWith(REMOTE_REF_PREFIX) &&
			ref.endsWith("/HEAD") &&
			symref?.startsWith(REMOTE_REF_PREFIX),
	)?.[1];
	const otherDefault = refWithin(otherHead ?? "", REMOTE_REF_PREFIX);
	if (otherDefault) return otherDefault;
	if (rows.some(([ref, symref]) => ref === `${REMOTE_REF_PREFIX}origin/main` && !symref))
		return "origin/main";
	return currentBranch(repoPath);
}

export function canonicalPath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

const HEAD_BRANCH_ARGS = ["symbolic-ref", "--short", "HEAD"];
const TOP_LEVEL_ARGS = ["rev-parse", "--show-toplevel"];
const READ_BRANCH = "read the current branch";

function detachedAtTopLevel(repoPath: string, topLevel: GitResult): "HEAD" | null {
	return topLevel.ok && canonicalPath(topLevel.out) === canonicalPath(repoPath) ? "HEAD" : null;
}

/**
 * Reads the checked-out branch straight from `<gitdir>/HEAD`, avoiding a git spawn on a path that
 * `listWorkspaces` walks for every project. `undefined` means the layout was not understood, so the
 * caller falls back to git rather than guessing.
 */
function branchFromHeadFile(repoPath: string): string | null | undefined {
	try {
		const entry = resolve(repoPath, ".git");
		const gitDir = statSync(entry).isDirectory()
			? entry
			: (() => {
					const match = /^gitdir: (.+)$/m.exec(readFileSync(entry, "utf8"));
					return match?.[1] ? resolve(repoPath, match[1].trim()) : undefined;
				})();
		if (!gitDir) return undefined;
		const match = /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(resolve(gitDir, "HEAD"), "utf8"));
		if (!match?.[1]) return undefined;
		const branch = match[1].trim();
		return isValidBranchName(branch) ? branch : undefined;
	} catch {
		return undefined;
	}
}

function isValidBranchName(branch: string): boolean {
	const forbidden = ["\\", " ", "\t", "~", "^", ":", "?", "*", "[", "]"];
	return (
		branch.length > 0 &&
		branch.length <= 255 &&
		!forbidden.some((character) => branch.includes(character)) &&
		!branch.startsWith("-") &&
		!branch.includes("..") &&
		!branch.endsWith("/") &&
		!branch.startsWith("/")
	);
}

export function tryCurrentBranch(repoPath: string): string | null {
	const fast = branchFromHeadFile(repoPath);
	if (fast !== undefined) return fast;
	const head = git(repoPath, HEAD_BRANCH_ARGS, { action: READ_BRANCH });
	if (head.ok && head.out) return head.out;
	return detachedAtTopLevel(repoPath, git(repoPath, TOP_LEVEL_ARGS, { action: READ_BRANCH }));
}

export function currentBranch(repoPath: string): string {
	return tryCurrentBranch(repoPath) ?? "HEAD";
}

async function currentBranchAsync(repoPath: string): Promise<string> {
	const head = throwOnTimeout(await gitAsync(repoPath, HEAD_BRANCH_ARGS), READ_BRANCH);
	if (head.ok && head.out) return head.out;
	const topLevel = throwOnTimeout(await gitAsync(repoPath, TOP_LEVEL_ARGS), READ_BRANCH);
	return detachedAtTopLevel(repoPath, topLevel) ?? "HEAD";
}

function remoteRefArgs(ref: string): string[] {
	return ["rev-parse", "--verify", "--quiet", "--end-of-options", `${REMOTE_REF_PREFIX}${ref}`];
}

const RESOLVE_REMOTE_BRANCH = "resolve a remote branch";

function remoteOidFrom(result: GitResult): string | null {
	throwOnTimeout(result, RESOLVE_REMOTE_BRANCH);
	return result.ok && result.out !== "" ? result.out : null;
}

export function remoteRefOid(repoPath: string, ref: string): string | null {
	if (!isSafeRef(ref)) return null;
	return remoteOidFrom(git(repoPath, remoteRefArgs(ref), { action: RESOLVE_REMOTE_BRANCH }));
}

export async function remoteRefOidAsync(repoPath: string, ref: string): Promise<string | null> {
	if (!isSafeRef(ref)) return null;
	return remoteOidFrom(await gitAsync(repoPath, remoteRefArgs(ref)));
}

export async function prefetchBranch(
	projectId: string,
	ref: string,
	signal?: AbortSignal,
): Promise<{ ok: boolean; moved: boolean }> {
	const project = loadProjects().find((p) => p.id === projectId);
	if (!project || !isSafeRef(ref)) return { ok: false, moved: false };
	const remoteName = remoteNameOf(ref, listRemotes(project.path));
	if (!remoteName) return { ok: false, moved: false };
	const before = await remoteRefOidAsync(project.path, ref);
	const result = await gitAsync(
		project.path,
		["fetch", remoteName, "--", ref.slice(`${remoteName}/`.length)],
		{ network: true, ...(signal ? { signal } : {}) },
	);
	const after = await remoteRefOidAsync(project.path, ref);
	const moved = after !== null && after !== before;
	return { ok: result.ok, moved };
}

function mapStatus(code: string): GitFileStatus {
	if (code.startsWith("A") || code.startsWith("C")) return "added";
	if (code.startsWith("D")) return "deleted";
	if (code.startsWith("R")) return "renamed";
	return "modified";
}

async function trackedChanges(worktreePath: string, range: DiffRange): Promise<GitFileChange[]> {
	const counts = new Map<string, { added: number; removed: number }>();
	const out = await gitAsync(worktreePath, changedFileArgs(range, ["--raw", "--numstat"], true), {
		raw: true,
	});
	if (!out.ok) throw diffFailure(out.err);
	const fields = nulFields(out.out);
	const changes: GitFileChange[] = [];
	let index = 0;
	while (fields[index]?.startsWith(":")) {
		const header = fields[index++] ?? "";
		const code = header.slice(header.lastIndexOf(" ") + 1);
		let path = fields[index++] ?? "";
		if (code.startsWith("R") || code.startsWith("C")) path = fields[index++] ?? "";
		if (path) changes.push({ path, status: mapStatus(code) });
	}
	while (index < fields.length) {
		const header = fields[index++] ?? "";
		const firstTab = header.indexOf("\t");
		const secondTab = firstTab < 0 ? -1 : header.indexOf("\t", firstTab + 1);
		if (firstTab < 0 || secondTab < 0) continue;
		const added = Number(header.slice(0, firstTab));
		const removed = Number(header.slice(firstTab + 1, secondTab));
		let path = header.slice(secondTab + 1);
		if (!path) {
			index++;
			path = fields[index++] ?? "";
		}
		if (!path || !Number.isFinite(added) || !Number.isFinite(removed)) continue;
		counts.set(path, { added, removed });
	}
	return changes.map((change) => ({ ...change, ...counts.get(change.path) }));
}

function lineCount(content: string): number {
	if (content.length === 0) return 0;
	return content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
}

const UNTRACKED_COUNT_MAX_BYTES = 2 * 1024 * 1024;
const UNTRACKED_COUNT_TOTAL_BYTES = 32 * 1024 * 1024;
const UNTRACKED_COUNT_CONCURRENCY = 8;

async function mapPathsConcurrent<R>(
	paths: readonly string[],
	concurrency: number,
	map: (path: string) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(paths.length);
	let next = 0;
	const worker = async () => {
		while (true) {
			const index = next++;
			const path = paths[index];
			if (path === undefined) return;
			results[index] = await map(path);
		}
	};
	await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, () => worker()));
	return results;
}

async function untrackedLineCounts(
	worktreePath: string,
	paths: readonly string[],
): Promise<Map<string, number>> {
	const counts = new Map<string, number>();
	const entries = await mapPathsConcurrent(paths, UNTRACKED_COUNT_CONCURRENCY, async (path) => {
		try {
			return await lstat(resolve(worktreePath, path));
		} catch {
			return null;
		}
	});
	let budget = UNTRACKED_COUNT_TOTAL_BYTES;
	for (const [index, path] of paths.entries()) {
		try {
			if (budget <= 0) break;
			const abs = resolve(worktreePath, path);
			const entry = entries[index];
			if (entry == null) continue;
			const limit = Math.min(UNTRACKED_COUNT_MAX_BYTES, budget);
			if (entry.size > limit) continue;
			if (entry.isSymbolicLink()) {
				const link = await readlink(abs, { encoding: "buffer" });
				budget -= link.byteLength;
				if (link.byteLength <= limit && classifyBytes(link).text) {
					counts.set(path, lineCount(decodeText(link)));
				}
				continue;
			}
			const file = await open(abs, "r");
			try {
				const chunks: Buffer[] = [];
				let total = 0;
				while (total <= limit) {
					const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1 - total));
					const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
					if (bytesRead === 0) break;
					total += bytesRead;
					budget -= bytesRead;
					chunks.push(chunk.subarray(0, bytesRead));
				}
				if (total > limit) continue;
				const bytes = Buffer.concat(chunks, total);
				if (classifyBytes(bytes).text) counts.set(path, lineCount(decodeText(bytes)));
			} finally {
				await file.close();
			}
		} catch {}
	}
	return counts;
}

function diffFailure(stderr: string): Error {
	return new Error(`Could not read the changed files: ${stderr || "git failed"}`);
}

function nulFields(output: string): string[] {
	const fields = output.split("\0");
	if (fields.at(-1) === "") fields.pop();
	return fields;
}

const UNTRACKED_FILE_ARGS = [
	"ls-files",
	"-z",
	"--others",
	"--exclude-standard",
	"--exclude=.DS_Store",
];

export function gitUncommittedPaths(workspaceId: string): string[] {
	const cwd = workspace(workspaceId).worktreePath;
	const slow = { raw: true, timeoutMs: SLOW_GIT_TIMEOUT_MS };
	let base = resolveCommitOid(cwd, "HEAD");
	if (base === null) {
		const format = git(cwd, ["rev-parse", "--show-object-format"], {
			action: "read the repository object format",
		});
		if (!format.ok) throw diffFailure(format.err);
		base = emptyTreeOid(format.out);
		if (base === null) throw diffFailure(`Unknown object format: ${format.out}`);
	}
	const tracked = git(
		cwd,
		["diff", "--name-only", "-z", "--no-ext-diff", "--end-of-options", base, "--"],
		{ ...slow, action: "read the changed files" },
	);
	if (!tracked.ok) throw diffFailure(tracked.err);
	const untracked = git(cwd, UNTRACKED_FILE_ARGS, {
		...slow,
		action: "read the untracked files",
	});
	if (!untracked.ok) throw diffFailure(untracked.err);
	return [...new Set([...nulFields(tracked.out), ...nulFields(untracked.out)])].sort();
}

export async function gitStatus(workspaceId: string, scope?: GitDiffScope): Promise<GitStatus> {
	const ws = workspace(workspaceId);
	const range = await resolveDiffRange(ws, scope);
	const changes = await trackedChanges(ws.worktreePath, range);

	if (range.untracked) {
		const untracked = await gitAsync(ws.worktreePath, UNTRACKED_FILE_ARGS, { raw: true });
		if (!untracked.ok) throw diffFailure(untracked.err);
		const paths = nulFields(untracked.out).filter((path) => path !== "");
		const counts = await untrackedLineCounts(ws.worktreePath, paths);
		for (const path of paths) {
			const added = counts.get(path);
			changes.push({
				path,
				status: "untracked",
				...(added !== undefined && { added, removed: 0 }),
			});
		}
	}

	changes.sort((a, b) => a.path.localeCompare(b.path));
	const branch =
		ws.kind === "default" || ws.kind === "external"
			? await currentBranchAsync(ws.worktreePath)
			: ws.branch;
	return { branch, changes };
}

function objectName(ref: string, path: string): string {
	return `${ref}:${process.platform === "win32" ? path.replaceAll("\\", "/") : path}`;
}

function blobArgs(ref: string, path: string): string[] {
	return ["cat-file", "blob", "--", objectName(ref, path)];
}

export function readBlobAt(worktreePath: string, ref: string, path: string): string | null {
	return blobFrom(git(worktreePath, blobArgs(ref, path), { raw: true, onTimeout: "return" }));
}

export function readBlobBytesAt(
	worktreePath: string,
	ref: string,
	path: string,
): Uint8Array | null {
	return strictBlobFrom(
		gitBytes(worktreePath, blobArgs(ref, path), {
			env: { ...nonInteractiveGitEnv(), LC_ALL: "C" },
			action: "read the file diff",
		}),
	);
}

export async function readBlobBytesAtAsync(
	worktreePath: string,
	ref: string,
	path: string,
	opts: { timeoutMs?: number; treeIsAbsent?: boolean } = {},
): Promise<Uint8Array | null> {
	const options = {
		env: { ...nonInteractiveGitEnv(), LC_ALL: "C" },
		...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
	};
	const shown = await gitAsyncBytes(worktreePath, blobArgs(ref, path), options);
	if (opts.treeIsAbsent && !shown.ok && !shown.failure && !blobIsMissing(shown.err)) {
		const type = await gitAsync(
			worktreePath,
			["cat-file", "-t", "--", objectName(ref, path)],
			options,
		);
		if (type.ok && type.out === "tree") return null;
	}
	return strictBlobFrom(shown);
}

export interface BlobStream {
	head: Uint8Array;
	body: ReadableStream<Uint8Array>;
}

export async function readBlobStreamAtAsync(
	worktreePath: string,
	ref: string,
	path: string,
	opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<BlobStream | null> {
	if (opts.signal?.aborted) throw new Error("Blob read aborted before it started");
	const run = gitAsyncStream(worktreePath, blobArgs(ref, path), {
		env: { ...nonInteractiveGitEnv(), LC_ALL: "C" },
		...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
	});
	const reader = run.stdout.getReader();
	const abort = () => {
		void reader.cancel(new Error("Blob read aborted by the client")).catch(() => {});
	};
	opts.signal?.addEventListener("abort", abort, { once: true });
	const chunks: Uint8Array[] = [];
	let length = 0;
	while (length < CONTENT_SNIFF_BYTES) {
		let next: Awaited<ReturnType<typeof reader.read>>;
		try {
			next = await reader.read();
		} catch {
			opts.signal?.removeEventListener("abort", abort);
			const exit = await run.exited;
			return strictBlobFrom({
				ok: false,
				out: null,
				err: exit.err,
				...(exit.timedOut ? { failure: "timeout" as const } : {}),
			});
		}
		if (opts.signal?.aborted) {
			opts.signal.removeEventListener("abort", abort);
			await run.exited;
			throw new Error("Blob read aborted by the client");
		}
		if (next.done || next.value === undefined) break;
		chunks.push(next.value);
		length += next.value.byteLength;
	}
	const head = new Uint8Array(Math.min(length, CONTENT_SNIFF_BYTES));
	let offset = 0;
	for (const chunk of chunks) {
		const part = chunk.subarray(0, head.byteLength - offset);
		head.set(part, offset);
		offset += part.byteLength;
		if (offset >= head.byteLength) break;
	}
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
		},
		async pull(controller) {
			const next = await reader.read();
			if (next.done) {
				opts.signal?.removeEventListener("abort", abort);
				controller.close();
			} else controller.enqueue(next.value);
		},
		cancel(reason) {
			opts.signal?.removeEventListener("abort", abort);
			void reader.cancel(reason).catch(() => {});
		},
	});
	return { head, body };
}

export async function readBlobSizeAtAsync(
	worktreePath: string,
	ref: string,
	path: string,
): Promise<number | null> {
	const output = strictBlobFrom(
		await gitAsync(worktreePath, ["cat-file", "-s", "--", objectName(ref, path)], {
			env: { ...nonInteractiveGitEnv(), LC_ALL: "C" },
		}),
	);
	if (output === null) return null;
	if (!/^\d+$/.test(output)) throw new Error("Could not read the file size: invalid git output");
	const size = Number(output);
	if (!Number.isSafeInteger(size))
		throw new Error("Could not read the file size: invalid git output");
	return size;
}

export async function readPathModeAtAsync(
	worktreePath: string,
	ref: string,
	path: string,
): Promise<number | null> {
	const shown = await gitAsync(worktreePath, ["ls-tree", "-z", ref, "--", path], {
		raw: true,
		env: { ...nonInteractiveGitEnv(), LC_ALL: "C" },
	});
	if (!shown.ok) throw new Error(`Could not read the file mode: ${shown.err || "git failed"}`);
	if (shown.out === "") return null;
	const match = /^([0-7]{6}) /.exec(shown.out);
	if (!match?.[1]) throw new Error("Could not read the file mode: invalid git output");
	return Number.parseInt(match[1], 8);
}

function blobIsMissing(stderr: string): boolean {
	return /^fatal: path .+ (?:does not exist in|exists on disk, but not in) .+$/s.test(stderr);
}

function blobFrom<T>(shown: { ok: boolean; out: T; err: string }): T | null {
	if (shown.ok) return shown.out;
	if (!blobIsMissing(shown.err)) log.warn("git blob read failed");
	return null;
}

function strictBlobFrom<T>(shown: {
	ok: boolean;
	out: T;
	err: string;
	failure?: GitResult["failure"];
}): T | null {
	if (shown.ok) return shown.out;
	if (!shown.failure && blobIsMissing(shown.err)) return null;
	throw new Error(`Could not read the file diff: ${shown.err || "git failed"}`);
}

export function readWorktreeEntryBytes(workspaceId: string, path: string): Uint8Array | null {
	try {
		const { abs } = resolveWorktreeEntry(workspaceId, path);
		const entry = lstatSync(abs);
		if (entry.isDirectory() && !existsSync(join(abs, ".git"))) return null;
		return entry.isSymbolicLink()
			? readlinkSync(abs, { encoding: "buffer" })
			: readFileSync(resolveWorktreeFile(workspaceId, path));
	} catch (error) {
		const code =
			typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
		if (code === "ENOENT") return null;
		throw error;
	}
}

function diffSide(bytes: Uint8Array | null, path: string): { text: string; meta: ResourceMeta } {
	const meta = resourceMeta(bytes, path);
	return { text: bytes !== null && meta.text ? decodeText(bytes) : "", meta };
}

export async function gitDiffFile(
	workspaceId: string,
	path: string,
	scope?: GitDiffScope,
): Promise<{
	original: string;
	modified: string;
	originalOid: string | null;
	meta: { original: ResourceMeta; modified: ResourceMeta };
}> {
	const ws = workspace(workspaceId);
	const range = await resolveDiffRange(ws, scope);

	resolveWorktreeEntry(workspaceId, path);
	const worktreeModified =
		range.modifiedRef === null ? readWorktreeEntryBytes(workspaceId, path) : null;
	const originalRef = range.resolvedOriginalOid ?? range.originalRef;
	const [originalBytes, modifiedBytes] = await Promise.all([
		originalRef
			? readBlobBytesAtAsync(ws.worktreePath, originalRef, path, { treeIsAbsent: true })
			: null,
		range.modifiedRef
			? readBlobBytesAtAsync(ws.worktreePath, range.modifiedRef, path, { treeIsAbsent: true })
			: worktreeModified,
	]);
	const original = diffSide(originalBytes, path);
	const modified = diffSide(modifiedBytes, path);
	return {
		original: original.text,
		modified: modified.text,
		originalOid: range.resolvedOriginalOid,
		meta: { original: original.meta, modified: modified.meta },
	};
}

const COMMIT_LIST_MAX = 200;
const LOG_SEP = "\u0000";

const LOG_LEADING_FIELDS = 4;

function plainText(raw: string): string {
	let out = "";
	for (const char of raw) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f) continue; // C0 controls + DEL
		if (code >= 0x80 && code <= 0x9f) continue; // C1 controls
		if (code >= 0x200b && code <= 0x200f) continue; // zero-width + LRM/RLM
		if (code >= 0x202a && code <= 0x202e) continue; // bidi embeddings/overrides
		if (code >= 0x2066 && code <= 0x2069) continue; // bidi isolates
		if (code === 0x061c) continue; // Arabic letter mark
		if (code === 0xfeff) continue; // BOM / zero-width no-break space
		if (code === 0x00ad) continue; // soft hyphen
		out += char;
	}
	return out;
}

export async function listCommits(workspaceId: string): Promise<{ commits: GitCommit[] }> {
	const ws = workspace(workspaceId);
	const log = await gitAsync(ws.worktreePath, [
		"log",
		`--max-count=${COMMIT_LIST_MAX}`,
		`--format=%H%x00%h%x00%cI%x00%an%x00%s`,
		"--end-of-options",
		`${diffBaseRef(ws)}..HEAD`,
		"--",
	]);
	if (log.failure) throw new Error(`Could not list commits: ${log.err || "git failed"}`);
	if (!log.ok || !log.out) return { commits: [] };
	const commits: GitCommit[] = [];
	for (const line of log.out.split("\n")) {
		const parts = line.split(LOG_SEP);
		const [sha, shortSha, committedAt, author] = parts;
		if (!sha || !shortSha) continue;
		const subject = parts.slice(LOG_LEADING_FIELDS).join(LOG_SEP);
		commits.push({
			sha,
			shortSha,
			subject: plainText(subject),
			author: plainText(author ?? ""),
			committedAt: committedAt ?? "",
		});
	}
	return { commits };
}

// Commits made in `sinceSha..HEAD`, oldest-first, for the TODO work-window commit-adoption
// (see submodule-server-todos): subagent/loose commits landed while an item was in_progress. `sinceSha`
// comes from the item's own baseline sidecar (`gitHeadSha` at in_progress); it is shape-checked and
// bracketed by `--end-of-options` regardless. A null/unborn baseline head has no range → no commits.
export async function listCommitsSince(
	workspaceId: string,
	sinceSha: string | null,
): Promise<{ sha: string; subject: string }[]> {
	if (!sinceSha || !/^[0-9a-f]{4,64}$/.test(sinceSha)) return [];
	const ws = workspace(workspaceId);
	const log = await gitAsync(ws.worktreePath, [
		"log",
		"--reverse",
		`--max-count=${COMMIT_LIST_MAX}`,
		"--format=%H%x00%s",
		"--end-of-options",
		`${sinceSha}..HEAD`,
		"--",
	]);
	if (log.failure)
		throw new Error(`Could not list commits since ${sinceSha}: ${log.err || "git failed"}`);
	if (!log.ok || !log.out) return [];
	const commits: { sha: string; subject: string }[] = [];
	for (const line of log.out.split("\n")) {
		const sep = line.indexOf(LOG_SEP);
		const sha = sep === -1 ? line : line.slice(0, sep);
		if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
		commits.push({ sha, subject: plainText(sep === -1 ? "" : line.slice(sep + 1)) });
	}
	return commits;
}

export interface OriginUrls {
	fetch: string | null;
	push: string | null;
}

export async function originUrls(worktreePath: string): Promise<OriginUrls> {
	const [url, pushurl] = await Promise.all([
		gitAsync(worktreePath, ["config", "--get", "remote.origin.url"]),
		gitAsync(worktreePath, ["config", "--get", "remote.origin.pushurl"]),
	]);
	const fetch = url.ok && url.out ? url.out : null;
	return { fetch, push: pushurl.ok && pushurl.out ? pushurl.out : fetch };
}

export type PushTargetStatus =
	| { published: false }
	| ({ published: true } & Partial<PushDivergence>);

export async function readPushBranchSha(
	worktreePath: string,
	branch: string,
	pushUrl: string,
): Promise<string | null> {
	if (!isSafeRef(branch)) throw new Error("Invalid push branch.");
	const ref = `refs/heads/${branch}`;
	const listed = await gitAsync(worktreePath, ["ls-remote", "--end-of-options", pushUrl, ref], {
		network: true,
	});
	if (!listed.ok) throw new Error("Could not read the push branch.");
	const lines = listed.out.trim() ? listed.out.trim().split("\n") : [];
	if (!lines.length) return null;
	const [sha, actualRef] = lines[0]?.split("\t") ?? [];
	if (
		lines.length !== 1 ||
		actualRef !== ref ||
		!sha ||
		!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)
	)
		throw new Error("Invalid push branch response.");
	return sha;
}

export async function countPushTargetDivergence(
	worktreePath: string,
	branch: string,
	pushUrl: string,
): Promise<PushTargetStatus> {
	if (!isSafeRef(branch)) throw new Error(`Not a usable git ref: ${branch}`);
	const ref = `refs/heads/${branch}`;
	const listed = await gitAsync(worktreePath, ["ls-remote", "--end-of-options", pushUrl, ref], {
		network: true,
	});
	if (!listed.ok) throw new Error(`Could not read the push target: ${listed.err || "git failed"}`);
	const tip = listed.out
		.split("\n")
		.find((line) => line.endsWith(`\t${ref}`))
		?.split("\t")[0];
	if (!tip) return { published: false };
	const present = async () =>
		(await gitAsync(worktreePath, ["cat-file", "-e", "--end-of-options", `${tip}^{commit}`])).ok;
	if (!(await present())) {
		await gitAsync(
			worktreePath,
			["fetch", "--no-tags", "--no-write-fetch-head", "--end-of-options", pushUrl, ref],
			{ network: true },
		);
		if (!(await present())) return { published: true };
	}
	const counted = await gitAsync(worktreePath, [
		"rev-list",
		"--left-right",
		"--count",
		"--end-of-options",
		`${tip}...HEAD`,
		"--",
	]);
	const [behindStr, aheadStr] = counted.out.split(/\s+/);
	const behind = Number(behindStr);
	const ahead = Number(aheadStr);
	return counted.ok && Number.isSafeInteger(ahead) && Number.isSafeInteger(behind)
		? { published: true, ahead, behind }
		: { published: true };
}

export async function commitsAheadOf(worktreePath: string, baseRef: string): Promise<number> {
	if (!isSafeRef(baseRef)) return 0;
	const counted = await gitAsync(worktreePath, [
		"rev-list",
		"--count",
		"--end-of-options",
		`${baseRef}..HEAD`,
		"--",
	]);
	const count = counted.ok ? Number(counted.out) : 0;
	return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

export interface PushDivergence {
	/** Local commits origin/<branch> lacks (a plain push would deliver these). */
	ahead: number;
	/** Commits on origin/<branch> that HEAD lacks; > 0 means a plain push is non-fast-forward. */
	behind: number;
}

/**
 * How the local branch stands against origin/<branch>: `ahead` (unpushed commits) and `behind` (remote
 * commits HEAD lacks). `behind > 0` means the branch diverged, so only `--force-with-lease` will land.
 * `null` when there is no remote ref yet. With `fetch`, best-effort refreshes origin/<branch> first so the
 * comparison reflects the real remote; offline falls back to the last-known ref rather than failing.
 */
export async function countPushDivergence(
	worktreePath: string,
	branch: string,
	opts?: { fetch?: boolean },
): Promise<PushDivergence | null> {
	if (opts?.fetch && isSafeRef(branch)) {
		await gitAsync(worktreePath, ["fetch", "origin", "--", branch], { network: true });
	}
	const counted = await gitAsync(worktreePath, [
		"rev-list",
		"--left-right",
		"--count",
		"--end-of-options",
		`origin/${branch}...HEAD`,
		"--",
	]);
	if (counted.failure)
		throw new Error(`Could not measure push divergence: ${counted.err || "git failed"}`);
	if (!counted.ok) {
		if ((await remoteRefOidAsync(worktreePath, `origin/${branch}`)) === null) return null;
		throw new Error(`Could not measure push divergence: ${counted.err || "git failed"}`);
	}
	const [behindStr, aheadStr] = counted.out.split(/\s+/);
	const behind = Number(behindStr);
	const ahead = Number(aheadStr);
	if (!Number.isSafeInteger(ahead) || !Number.isSafeInteger(behind) || ahead < 0 || behind < 0)
		return null;
	return { ahead, behind };
}
