import { randomBytes } from "node:crypto";
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	isUnappliedIsolated,
	type Project,
	type SubagentIsolatedSummary,
} from "@thinkrail/contracts";
import { seedArtifactsDir } from "@thinkrail/shared/artifactsDir";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	applyTreeDiff,
	commitTree,
	GitTooOldError,
	gitAsync,
	ignoredPaths,
	mergeCommits,
	SLOW_GIT_TIMEOUT_MS,
	type SnapshotCommit,
	snapshotCommit,
	snapshotWorktree,
	supportsTreeMerge,
	treeDiffStats,
	updateRef,
} from "../git";
import { logger } from "../log";
import {
	dataDir,
	loadProjects,
	loadSubagentWorktrees,
	loadWorkspaces,
	type SubagentWorktreeRecord,
	saveSubagentWorktrees,
} from "../persistence";
import { setProjectIsolatedCopyPaths } from "../projects";
import { runBounded } from "../subprocess";
import { noHooksDir } from "./creations";

const log = logger("subagent-worktrees");

const REF_PREFIX = "refs/thinkrail/isolated/";
const SHARED_BASES = 64;
const COPY_TIMEOUT_MS = 10 * 60_000;
const SETUP_TIMEOUT_MS = 15 * 60_000;
const SETUP_IDLE_MS = 5 * 60_000;
const SEED_DEPTH = 3;
const SKIPPED_DIRS = new Set([".git", "node_modules", ".thinkrail"]);

export type IsolatedApplyMode = "apply" | "markers" | "undo";

export interface PrepareSubagentWorktree {
	workspaceId: string;
	targetPath: string;
	rootSessionId: string;
	spawnerSessionId: string;
	roleName: string;
	/** Unapplied isolated worktrees this workspace may keep. */
	limit: number;
	/** The install command for when copy-on-write is unavailable; `""` = none. */
	setupCommand: string;
	baseKey?: string;
	signal?: AbortSignal;
}

export function isolatedRoot(): string {
	return join(dataDir(), "isolated");
}

function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function isUnderIsolatedRoot(path: string): boolean {
	return inside(resolve(isolatedRoot()), resolve(path));
}

function refOf(record: Pick<SubagentWorktreeRecord, "id">): string {
	return `${REF_PREFIX}${record.id}`;
}

export function subagentWorktreeSummary(record: SubagentWorktreeRecord): SubagentIsolatedSummary {
	return {
		state: record.state,
		baseTree: record.baseTree,
		...(record.headTree ? { headTree: record.headTree } : {}),
		...(record.files !== undefined ? { files: record.files } : {}),
		...(record.added !== undefined ? { added: record.added } : {}),
		...(record.removed !== undefined ? { removed: record.removed } : {}),
		...(record.conflicts?.length ? { conflicts: [...record.conflicts] } : {}),
		...(record.unmarkable?.length ? { unmarkable: [...record.unmarkable] } : {}),
		...(record.appliedBy ? { appliedBy: record.appliedBy } : {}),
		...(record.worktreeRemoved ? { worktreeRemoved: true as const } : {}),
		...(record.dependencies ? { dependencies: record.dependencies } : {}),
	};
}

export function subagentWorktreeRecords(
	filter: { workspaceId?: string; rootSessionId?: string } = {},
): SubagentWorktreeRecord[] {
	return loadSubagentWorktrees().filter(
		(record) =>
			(filter.workspaceId === undefined || record.workspaceId === filter.workspaceId) &&
			(filter.rootSessionId === undefined || record.rootSessionId === filter.rootSessionId),
	);
}

export function subagentWorktreeOf(childSessionId: string): SubagentWorktreeRecord | undefined {
	return loadSubagentWorktrees().find((record) => record.childSessionId === childSessionId);
}

function findRecord(id: string): SubagentWorktreeRecord | undefined {
	return loadSubagentWorktrees().find((record) => record.id === id);
}

function update(
	id: string,
	mutate: (record: SubagentWorktreeRecord) => void,
): SubagentWorktreeRecord | undefined {
	const all = loadSubagentWorktrees();
	const record = all.find((candidate) => candidate.id === id);
	if (!record) return undefined;
	mutate(record);
	record.updatedAt = Date.now();
	saveSubagentWorktrees(all);
	return record;
}

function drop(id: string): void {
	saveSubagentWorktrees(loadSubagentWorktrees().filter((record) => record.id !== id));
}

const queues = new Map<string, Promise<void>>();

function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
	const next = (queues.get(key) ?? Promise.resolve()).then(work);
	const tail = next.then(
		() => {},
		() => {},
	);
	queues.set(key, tail);
	void tail.then(() => {
		if (queues.get(key) === tail) queues.delete(key);
	});
	return next;
}

const bases = new Map<string, Promise<SnapshotCommit>>();

function sharedBase(targetPath: string, key: string | undefined): Promise<SnapshotCommit> {
	const take = () => snapshotCommit(targetPath, "ThinkRail isolated subagent base");
	if (key === undefined) return take();
	const shared = `${resolve(targetPath)}\0${key}`;
	let base = bases.get(shared);
	if (!base) {
		base = take();
		base.catch(() => bases.delete(shared));
		bases.set(shared, base);
		for (const old of bases.keys()) {
			if (bases.size <= SHARED_BASES) break;
			bases.delete(old);
		}
	}
	return base;
}

function limitRefusal(kept: number, limit: number): string {
	return `Refused: this workspace already keeps ${kept} isolated subagent${kept === 1 ? "'s" : "s'"} changes nobody has applied or discarded (the user's limit is ${limit}). Ask the user to apply or discard them; do not retry.`;
}

async function detectCopyPaths(root: string): Promise<string[]> {
	const candidates: string[] = [];
	const walk = (rel: string, depth: number) => {
		let entries: Dirent[];
		try {
			entries = readdirSync(join(root, rel), { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.name === "node_modules" && entry.isDirectory()) candidates.push(path);
			else if (entry.name.startsWith(".env") && entry.isFile()) candidates.push(path);
			else if (entry.isDirectory() && depth < SEED_DEPTH && !SKIPPED_DIRS.has(entry.name))
				walk(path, depth + 1);
		}
	};
	walk("", 1);
	if (candidates.length === 0) return [];
	const ignored = await ignoredPaths(root, candidates);
	return candidates.filter((path) => ignored.has(path));
}

async function copyPathsFor(project: Project, targetPath: string): Promise<string[]> {
	if (project.isolatedCopyPaths !== undefined) return project.isolatedCopyPaths;
	const detected = await detectCopyPaths(targetPath);
	try {
		setProjectIsolatedCopyPaths(project.id, detected);
	} catch (error) {
		log.warn(`could not record the copied paths of project ${project.id}`, error);
	}
	return detected;
}

function cloneArgs(): string[] | null {
	if (process.platform === "darwin") return ["cp", "-c", "-R"];
	if (process.platform === "linux") return ["cp", "-R", "--reflink=always"];
	return null;
}

async function cloneIntoWorktree(
	from: string,
	to: string,
	paths: readonly string[],
	signal?: AbortSignal,
): Promise<boolean> {
	const clone = cloneArgs();
	const wanted = paths.filter(
		(path) =>
			lstatSync(join(from, path), { throwIfNoEntry: false }) !== undefined &&
			lstatSync(join(to, path), { throwIfNoEntry: false }) === undefined,
	);
	if (wanted.length === 0) return true;
	if (!clone) return false;
	const made: string[] = [];
	for (const path of wanted) {
		const target = join(to, path);
		mkdirSync(dirname(target), { recursive: true });
		const run = await runBounded([...clone, join(from, path), target], {
			timeoutMs: COPY_TIMEOUT_MS,
			...(signal ? { signal } : {}),
		});
		if (!run.ok) {
			await Promise.all(
				[...made, target].map((done) => rm(done, { recursive: true, force: true })),
			);
			return false;
		}
		made.push(target);
	}
	return true;
}

function shellArgv(command: string): string[] {
	if (process.platform === "win32") return ["cmd.exe", "/d", "/s", "/c", command];
	return [process.env.SHELL || "/bin/sh", "-c", command];
}

async function runSetup(cwd: string, command: string, signal?: AbortSignal): Promise<boolean> {
	const run = await runBounded(shellArgv(command), {
		cwd,
		timeoutMs: SETUP_TIMEOUT_MS,
		idleTimeoutMs: SETUP_IDLE_MS,
		...(signal ? { signal } : {}),
	});
	if (!run.ok) log.warn(`setup command failed in ${cwd}: ${run.err.slice(-500)}`);
	return run.ok;
}

async function provideDependencies(
	input: PrepareSubagentWorktree,
	worktreePath: string,
): Promise<"missing" | undefined> {
	const workspace = loadWorkspaces().find((candidate) => candidate.id === input.workspaceId);
	const project = loadProjects().find((candidate) => candidate.id === workspace?.projectId);
	const paths = project ? await copyPathsFor(project, input.targetPath) : [];
	if (await cloneIntoWorktree(input.targetPath, worktreePath, paths, input.signal))
		return undefined;
	if (input.setupCommand && (await runSetup(worktreePath, input.setupCommand, input.signal)))
		return undefined;
	return "missing";
}

async function removeWorktree(record: SubagentWorktreeRecord): Promise<void> {
	if (existsSync(record.worktreePath)) {
		const removed = await gitAsync(
			record.gitDir,
			["worktree", "remove", "--force", "--force", record.worktreePath],
			{ timeoutMs: SLOW_GIT_TIMEOUT_MS },
		);
		if (!removed.ok) await rm(record.worktreePath, { recursive: true, force: true });
	}
	await gitAsync(record.gitDir, ["worktree", "prune"], { timeoutMs: SLOW_GIT_TIMEOUT_MS });
}

async function deleteRef(record: SubagentWorktreeRecord): Promise<void> {
	await updateRef(record.gitDir, refOf(record), null);
}

async function commonGitDir(targetPath: string): Promise<string> {
	const common = await gitAsync(
		targetPath,
		["rev-parse", "--path-format=absolute", "--git-common-dir"],
		{ timeoutMs: SLOW_GIT_TIMEOUT_MS },
	);
	if (!common.ok || !isAbsolute(common.out)) throw new Error(`Not a git worktree: ${targetPath}`);
	return common.out;
}

export async function prepareSubagentWorktree(
	input: PrepareSubagentWorktree,
): Promise<SubagentWorktreeRecord> {
	if (!(await supportsTreeMerge())) throw new GitTooOldError();
	const refuseOverLimit = () => {
		const kept = subagentWorktreeRecords({ workspaceId: input.workspaceId }).filter((record) =>
			isUnappliedIsolated(record),
		).length;
		if (kept >= input.limit) throw new Error(limitRefusal(kept, input.limit));
	};
	refuseOverLimit();
	const gitDir = await commonGitDir(input.targetPath);
	const base = await sharedBase(input.targetPath, input.baseKey);
	refuseOverLimit();
	const id = randomBytes(5).toString("hex");
	const now = Date.now();
	const record: SubagentWorktreeRecord = {
		id,
		workspaceId: input.workspaceId,
		rootSessionId: input.rootSessionId,
		spawnerSessionId: input.spawnerSessionId,
		roleName: input.roleName,
		targetPath: input.targetPath,
		gitDir,
		worktreePath: join(isolatedRoot(), input.workspaceId, id),
		baseCommit: base.commit,
		baseTree: base.tree,
		state: "preparing",
		createdAt: now,
		updatedAt: now,
	};
	saveSubagentWorktrees([...loadSubagentWorktrees(), record]);
	try {
		mkdirSync(dirname(record.worktreePath), { recursive: true });
		const added = await gitAsync(
			gitDir,
			[
				"-c",
				`core.hooksPath=${noHooksDir()}`,
				"worktree",
				"add",
				"--detach",
				record.worktreePath,
				base.commit,
			],
			{ timeoutMs: SLOW_GIT_TIMEOUT_MS, ...(input.signal ? { signal: input.signal } : {}) },
		);
		if (!added.ok) throw new Error(`Could not create the isolated worktree: ${added.err}`);
		await updateRef(gitDir, refOf(record), base.commit);
		seedArtifactsDir(record.worktreePath);
		const dependencies = await provideDependencies(input, record.worktreePath);
		return (
			update(id, (stored) => {
				stored.state = "working";
				if (dependencies) stored.dependencies = dependencies;
			}) ?? record
		);
	} catch (error) {
		await abandonSubagentWorktree(id);
		throw error;
	}
}

export function bindSubagentWorktree(id: string, childSessionId: string): void {
	update(id, (record) => {
		record.childSessionId = childSessionId;
	});
}

export async function abandonSubagentWorktree(id: string): Promise<void> {
	const record = findRecord(id);
	if (!record) return;
	try {
		await removeWorktree(record);
		await deleteRef(record);
	} catch (error) {
		log.warn(`could not remove isolated worktree ${id}`, error);
	} finally {
		drop(id);
	}
}

export function resumeSubagentWorktree(id: string): SubagentWorktreeRecord | undefined {
	return update(id, (record) => {
		record.state = "working";
		delete record.conflicts;
		delete record.unmarkable;
	});
}

async function recordHead(
	record: SubagentWorktreeRecord,
	state: "ready" | "interrupted",
): Promise<SubagentWorktreeRecord | undefined> {
	if (!existsSync(record.worktreePath))
		return update(record.id, (stored) => {
			if (stored.headCommit) {
				stored.state = state;
				stored.worktreeRemoved = true;
			} else stored.state = "lost";
		});
	try {
		const head = await snapshotCommit(
			record.worktreePath,
			"ThinkRail isolated subagent head",
			record.baseCommit,
		);
		await updateRef(record.gitDir, refOf(record), head.commit);
		const stats = await treeDiffStats(record.worktreePath, record.baseTree, head.tree);
		return update(record.id, (stored) => {
			stored.headCommit = head.commit;
			stored.headTree = head.tree;
			stored.files = stats.files;
			stored.added = stats.added;
			stored.removed = stats.removed;
			stored.state = state;
			delete stored.conflicts;
			delete stored.unmarkable;
		});
	} catch (error) {
		update(record.id, (stored) => {
			stored.state = "interrupted";
		});
		throw new CodedError(
			"ISOLATED_SETTLE_FAILED",
			`Could not record the changes in its worktree: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

export function settleSubagentWorktree(id: string): Promise<SubagentWorktreeRecord | undefined> {
	return serialized(id, async () => {
		const record = findRecord(id);
		if (record?.state !== "working") return record;
		return recordHead(record, "ready");
	});
}

function unavailable(message: string): CodedError<"ISOLATED_UNAVAILABLE"> {
	return new CodedError("ISOLATED_UNAVAILABLE", message);
}

const APPLICABLE = new Set(["ready", "conflict", "interrupted"]);

export function applySubagentWorktree(
	id: string,
	mode: IsolatedApplyMode,
	by: "user" | "agent",
): Promise<SubagentWorktreeRecord> {
	const target = findRecord(id)?.targetPath ?? id;
	return serialized(`target:${resolve(target)}`, () =>
		serialized(id, async () => {
			const record = findRecord(id);
			if (!record) throw unavailable("These changes are gone.");
			const undo = mode === "undo" ? record.applyDelta : undefined;
			const allowed =
				mode === "undo"
					? record.state === "applied" && undo !== undefined
					: APPLICABLE.has(record.state);
			if (!allowed || !record.headCommit)
				throw unavailable(
					mode === "undo"
						? "Only applied changes can be undone."
						: "These changes are not ready to apply.",
				);
			const head = record.headCommit;
			const [mergeBase, theirs] = undo ? [undo.after, undo.before] : [record.baseCommit, head];
			let delta: { before: string; after: string } | undefined;
			for (let attempt = 0; ; attempt++) {
				const current = await snapshotCommit(record.targetPath, "ThinkRail apply target");
				const merge = await mergeCommits(record.targetPath, mergeBase, current.commit, theirs);
				if (merge.conflicts.length > 0 && (mode !== "markers" || merge.unmarkable.length > 0)) {
					if (mode === "undo")
						throw unavailable(
							`Undo would conflict with later changes to ${merge.conflicts.join(", ")}.`,
						);
					const conflicted = update(id, (stored) => {
						stored.state = "conflict";
						stored.conflicts = merge.conflicts;
						if (merge.unmarkable.length > 0) stored.unmarkable = merge.unmarkable;
						else delete stored.unmarkable;
					});
					if (!conflicted) throw unavailable("These changes are gone.");
					return conflicted;
				}
				if ((await snapshotWorktree(record.targetPath)) !== current.tree) {
					if (attempt === 0) continue;
					throw new CodedError(
						"ISOLATED_TARGET_CHANGED",
						"The workspace kept changing while the changes were being written; try again.",
					);
				}
				if (!undo) {
					const after = await commitTree(
						record.gitDir,
						merge.tree,
						[current.commit, head],
						"ThinkRail isolated apply",
					);
					await updateRef(record.gitDir, refOf(record), after);
					delta = { before: current.commit, after };
				}
				await applyTreeDiff(record.targetPath, current.tree, merge.tree);
				break;
			}
			if (undo) {
				const undone = update(id, (stored) => {
					stored.state = "ready";
					delete stored.appliedBy;
					delete stored.applyDelta;
				});
				if (!undone) throw unavailable("These changes are gone.");
				await updateRef(record.gitDir, refOf(record), head).catch((error) =>
					log.warn(`could not move the ref of undone isolated worktree ${id}`, error),
				);
				return undone;
			}
			await removeWorktree(record).catch((error) =>
				log.warn(`could not remove applied isolated worktree ${id}`, error),
			);
			const applied = update(id, (stored) => {
				stored.state = "applied";
				stored.appliedBy = by;
				stored.worktreeRemoved = true;
				if (delta) stored.applyDelta = delta;
				delete stored.conflicts;
				delete stored.unmarkable;
			});
			if (!applied) throw unavailable("These changes are gone.");
			return applied;
		}),
	);
}

export function discardSubagentWorktree(id: string): Promise<void> {
	return serialized(id, async () => {
		const record = findRecord(id);
		if (!record) throw unavailable("These changes are gone.");
		if (record.state === "preparing" || record.state === "working")
			throw unavailable("Stop the subagent before discarding its changes.");
		if (record.state === "applied") throw unavailable("Applied changes are undone, not discarded.");
		await removeWorktree(record);
		await deleteRef(record);
		drop(id);
	});
}

export async function removeSubagentWorktrees(filter: {
	workspaceId?: string;
	rootSessionId?: string;
}): Promise<number> {
	const records = subagentWorktreeRecords(filter);
	for (const record of records)
		await serialized(record.id, async () => {
			try {
				await removeWorktree(record);
				await deleteRef(record);
			} catch (error) {
				log.warn(`could not remove isolated worktree ${record.id}`, error);
			}
			drop(record.id);
		});
	return records.length;
}

export async function sweepSubagentWorktrees(): Promise<void> {
	const workspaces = new Set(loadWorkspaces().map((workspace) => workspace.id));
	const repositories = new Set<string>();
	for (const record of loadSubagentWorktrees()) {
		repositories.add(record.gitDir);
		try {
			if (!workspaces.has(record.workspaceId)) {
				await removeSubagentWorktrees({ workspaceId: record.workspaceId });
			} else if (record.state === "preparing") await abandonSubagentWorktree(record.id);
			else if (record.state === "working") await recordHead(record, "interrupted");
			else if (
				!record.worktreeRemoved &&
				record.state !== "applied" &&
				!existsSync(record.worktreePath)
			)
				update(record.id, (stored) => {
					if (stored.headCommit) stored.worktreeRemoved = true;
					else stored.state = "lost";
				});
		} catch (error) {
			log.warn(`could not sweep isolated worktree ${record.id}`, error);
		}
	}
	const known = new Set(loadSubagentWorktrees().map((record) => resolve(record.worktreePath)));
	const root = isolatedRoot();
	for (const workspaceDir of safeList(root))
		for (const id of safeList(join(root, workspaceDir))) {
			const path = resolve(root, workspaceDir, id);
			if (!known.has(path)) await rm(path, { recursive: true, force: true }).catch(() => {});
		}
	for (const project of loadProjects())
		if (project.kind !== "chats") repositories.add(project.path);
	for (const repository of repositories)
		if (existsSync(repository))
			await gitAsync(repository, ["worktree", "prune"], { timeoutMs: SLOW_GIT_TIMEOUT_MS });
}

function safeList(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

export function subagentWorktreeNote(record: SubagentWorktreeRecord | undefined): string {
	if (!record || record.state === "lost")
		return "Its worktree is gone, so its changes cannot be applied.";
	const files = record.files ?? 0;
	if (files === 0) return "It changed no files in its own worktree.";
	const deps =
		record.dependencies === "missing"
			? " Its worktree had no dependencies installed, so it could not run the project's tools."
			: "";
	return `Changes are in its own worktree (${files} file${files === 1 ? "" : "s"}, +${record.added ?? 0} −${record.removed ?? 0}), not in your workspace yet.${deps}`;
}
