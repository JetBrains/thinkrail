import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	DEFAULT_WORKSPACE_NAME,
	type DiffStats,
	type ExistingWorktreeCandidate,
	isRepositoryWorkspace,
	isSubagentMaxConcurrent,
	type OpenBranchReview,
	type Project,
	type SubagentOverride,
	type Workspace,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { WORKSPACE_CONTEXT_DIR } from "@thinkrail/shared/paths";
import {
	assertSafeRef,
	canonicalPath,
	changedFileArgs,
	currentBranch,
	git,
	gitAsync,
	headBranchAt,
	headShaAt,
	listRemotes,
	remoteNameOf,
	remoteRefOid,
	remoteTrackingRef,
	resolveCommitOid,
	resolveDefaultBranch,
	resolveDiffRange,
	SLOW_GIT_TIMEOUT_MS,
	tryCurrentBranch,
} from "../git";
import { logger } from "../log";
import {
	dataDir,
	landsInChatsRoot,
	loadProjects,
	loadWorkspaces,
	saveWorkspaces,
} from "../persistence";
import { assertOutsideChatsRoot, getProjects, listProjects } from "../projects";
import { assertNotChatsContainer, assertNotChatWorkspace, isChatsContainer } from "./chats";
import { creationBranchReserved, creationRecords, repointCreationBases } from "./creationRecords";
import { ensureGroupWorkspaceRecord } from "./group";
import { gitWorktreeEntries } from "./worktreeRegistry";

const log = logger("workspaces");

export type WorkspaceLifecycleEvent =
	| { kind: "created"; workspace: Workspace }
	| { kind: "updated"; workspace: Workspace }
	| { kind: "removed"; projectId: string; id: string };

type WorkspacePublisher = (event: WorkspaceLifecycleEvent) => void;

let publishLifecycle: WorkspacePublisher | null = null;

export function setWorkspacePublisher(fn: WorkspacePublisher | null): void {
	publishLifecycle = fn;
}

function emit(event: WorkspaceLifecycleEvent): void {
	publishLifecycle?.(event);
}

const MAX_BRANCH_SLUG = 60;

function branchSlug(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+/, "")
		.slice(0, MAX_BRANCH_SLUG)
		.replace(/-+$/, "");
}

function toBranch(name: string): string {
	return branchSlug(name) || "workspace";
}

const MAX_DISPLAY_NAME = 60;

function toDisplayName(raw: string): string | null {
	const name = raw.trim().replace(/\s+/g, " ").slice(0, MAX_DISPLAY_NAME).trimEnd();
	return name.length > 0 ? name : null;
}

function existingHeads(project: Project): Set<string> {
	const result = git(
		project.path,
		["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"],
		{
			action: "list the project's branches",
		},
	);
	const heads = new Set<string>();
	if (result.ok) {
		for (const name of result.out.split("\n")) {
			if (name !== "") heads.add(name.toLowerCase());
		}
	}
	return heads;
}

function nameTakenFor(project: Project, pathOwned?: (path: string) => boolean) {
	const heads = existingHeads(project);
	return (candidate: string): boolean => {
		if (heads.has(candidate.toLowerCase())) return true;
		const path = managedWorktreePath(project, candidate);
		return (
			existsSync(path) ||
			pathOwned?.(path) === true ||
			creationBranchReserved(project.id, candidate)
		);
	};
}

function uniqueBranch(base: string, nameTaken: (candidate: string) => boolean): string {
	if (!nameTaken(base)) return base;
	let n = 2;
	while (nameTaken(`${base}-${n}`)) n += 1;
	return `${base}-${n}`;
}

function nextAutoBranch(nameTaken: (candidate: string) => boolean): string {
	let n = 1;
	while (nameTaken(`workspace-${n}`)) n += 1;
	return `workspace-${n}`;
}

function managedWorktreePath(project: Project, branch: string): string {
	return join(dataDir(), "worktrees", project.slug, branch);
}

function creationPaths(): Set<string> {
	return new Set(creationRecords().map((record) => canonicalPath(record.worktreePath)));
}

function openProjectById(projectId: string): Project {
	const project = listProjects().find((candidate) => candidate.id === projectId);
	if (!project) throw new Error(`Unknown project: ${projectId}`);
	assertNotChatsContainer(project);
	return project;
}

export async function listGitWorktrees(
	projectId: string,
): Promise<readonly Readonly<{ path: string; branch: string | null; prunable: boolean }>[]> {
	const project = openProjectById(projectId);
	const entries = await gitWorktreeEntries(project.path);
	return entries.map((entry) => ({ ...entry, branch: entry.branch ?? null }));
}

export async function listExistingWorktrees(
	projectId: string,
): Promise<ExistingWorktreeCandidate[]> {
	const project = openProjectById(projectId);
	const entries = await gitWorktreeEntries(project.path);
	const projectPath = canonicalPath(project.path);
	const representedPaths = new Set([
		...loadProjects().map((knownProject) => canonicalPath(knownProject.path)),
		...loadWorkspaces().map((workspace) => canonicalPath(workspace.worktreePath)),
		...creationPaths(),
	]);
	return entries.flatMap((entry): ExistingWorktreeCandidate[] => {
		const path = canonicalPath(entry.path);
		if (entry.prunable || path === projectPath || representedPaths.has(path)) return [];
		if (landsInChatsRoot(entry.path)) return [];
		return entry.branch
			? [{ path: entry.path, branch: entry.branch, status: "available" }]
			: [{ path: entry.path, status: "detached" }];
	});
}

export async function openExistingWorktree(
	projectId: string,
	requestedPath: string,
): Promise<Workspace> {
	const project = openProjectById(projectId);
	if (!requestedPath) throw new Error("An existing worktree path is required");
	assertOutsideChatsRoot(requestedPath, "attached as a workspace");
	const wantedPath = canonicalPath(requestedPath);
	const projectPath = canonicalPath(project.path);
	if (wantedPath === projectPath) return ensureDefaultWorkspace(project);
	const assertNotCreating = () => {
		if (creationPaths().has(wantedPath))
			throw new Error("This worktree is still being created by ThinkRail");
	};
	assertNotCreating();

	const entries = await gitWorktreeEntries(project.path);
	assertNotCreating();
	const entry = entries.find(
		(candidate) => !candidate.prunable && canonicalPath(candidate.path) === wantedPath,
	);
	if (!entry) throw new Error("The selected path is not a registered worktree of this project");
	if (!entry.branch)
		throw new Error("Detached HEAD worktrees cannot be opened; create a branch first");
	const baseBranch = resolveDefaultBranch(project.path);

	const projectOwner = loadProjects().find(
		(candidate) => candidate.id !== projectId && canonicalPath(candidate.path) === wantedPath,
	);
	if (projectOwner)
		throw new Error("This worktree is already open under another ThinkRail project");

	const all = loadWorkspaces();
	const existing = all.find((workspace) => canonicalPath(workspace.worktreePath) === wantedPath);
	if (existing) {
		if (existing.projectId === projectId) return existing;
		throw new Error("This worktree is already open under another ThinkRail project");
	}

	return registerExistingWorktree(project, entry.path, entry.branch, baseBranch);
}

/** Register an already-existing Git worktree without changing its checkout or branch. */
export async function registerExistingWorktreeAtPath(
	projectId: string,
	requestedPath: string,
	branch: string,
	workspaceId?: string,
): Promise<Workspace> {
	const project = openProjectById(projectId);
	if (!requestedPath || !branch)
		throw new Error("An existing worktree path and branch are required");
	assertOutsideChatsRoot(requestedPath, "registered as an Issue workspace");
	const wantedPath = canonicalPath(requestedPath);
	if (wantedPath === canonicalPath(project.path))
		throw new Error("The project root cannot be registered as an Issue worktree");
	if (creationPaths().has(wantedPath))
		throw new Error("This worktree is still being created by ThinkRail");
	const entries = await gitWorktreeEntries(project.path);
	if (creationPaths().has(wantedPath))
		throw new Error("This worktree is still being created by ThinkRail");
	const matches = entries.filter((candidate) => canonicalPath(candidate.path) === wantedPath);
	if (matches.length !== 1 || matches[0]?.prunable || matches[0]?.branch !== branch)
		throw new Error("The existing worktree path or branch does not match its Git registration");
	const projectOwner = loadProjects().find(
		(candidate) => candidate.id !== projectId && canonicalPath(candidate.path) === wantedPath,
	);
	if (projectOwner) throw new Error("This worktree belongs to another project");
	const existing = loadWorkspaces().find(
		(workspace) => canonicalPath(workspace.worktreePath) === wantedPath,
	);
	if (existing) {
		if (
			existing.projectId === projectId &&
			existing.branch === branch &&
			(!workspaceId || existing.id === workspaceId)
		)
			return existing;
		throw new Error("This worktree is already registered to another workspace or project");
	}
	if (workspaceId && loadWorkspaces().some((workspace) => workspace.id === workspaceId))
		throw new Error("The requested workspace id is already in use");
	const baseBranch = resolveDefaultBranch(project.path);
	return registerExistingWorktree(project, matches[0].path, branch, baseBranch, workspaceId);
}

function registerExistingWorktree(
	project: Project,
	worktreePath: string,
	branch: string,
	baseBranch: string,
	workspaceId?: string,
): Workspace {
	const displayName =
		toDisplayName(basename(worktreePath)) ?? toDisplayName(branch) ?? "Existing worktree";
	const workspace: Workspace = {
		id: workspaceId ?? randomUUID(),
		projectId: project.id,
		...(workspaceId ? {} : { kind: "external" as const }),
		name: displayName,
		branch,
		worktreePath,
		baseBranch,
		renamed: true,
		initialTerminalPending: true,
		lastActiveAt: Date.now(),
	};
	const all = loadWorkspaces();
	all.push(workspace);
	saveWorkspaces(all);
	emit({ kind: "created", workspace });
	return workspace;
}

function folderTruth(repoPath: string): { branch: string; baseBranch: string } {
	return { branch: currentBranch(repoPath), baseBranch: resolveDefaultBranch(repoPath) };
}

function applyFolderTruth(ws: Workspace, truth: { branch: string; baseBranch: string }): boolean {
	if (ws.branch === truth.branch && ws.baseBranch === truth.baseBranch) return false;
	if (ws.branch !== truth.branch) delete ws.review;
	ws.branch = truth.branch;
	ws.baseBranch = truth.baseBranch;
	return true;
}

function adoptBranch(ws: Workspace, branch: string | null): boolean {
	return branch !== null && applyFolderTruth(ws, { branch, baseBranch: ws.baseBranch });
}

async function diffStats(ws: Workspace): Promise<DiffStats | undefined> {
	try {
		const result = await gitAsync(
			ws.worktreePath,
			changedFileArgs(await resolveDiffRange(ws), "--shortstat"),
		);
		if (!result.ok) throw new Error(result.err);
		if (!result.out) return { added: 0, removed: 0 };
		return {
			added: Number(/(\d+) insertion/.exec(result.out)?.[1] ?? 0),
			removed: Number(/(\d+) deletion/.exec(result.out)?.[1] ?? 0),
		};
	} catch {
		log.warn(`git diff --shortstat failed for workspace ${ws.id}`);
		return undefined;
	}
}

export interface ManagedWorkspacePlan {
	project: Project;
	name: string;
	branch: string;
	worktreePath: string;
	baseBranch: string;
	renamed?: true;
}

export function planManagedWorkspace(
	projectId: string,
	name?: string,
	baseRef?: string,
): ManagedWorkspacePlan {
	const project = openProjectById(projectId);
	const displayName = name ? toDisplayName(name) : null;
	const nameTaken = nameTakenFor(project, snapshotManagedPathOwnership());
	const branch = displayName
		? uniqueBranch(toBranch(displayName), nameTaken)
		: nextAutoBranch(nameTaken);
	const base = baseRef?.trim();
	let baseBranch: string;
	if (base) baseBranch = base;
	else {
		const head = git(project.path, ["rev-parse", "--abbrev-ref", "HEAD"], {
			action: "read the current branch",
		});
		baseBranch = head.ok ? head.out : "HEAD";
	}
	assertSafeRef(baseBranch);
	return {
		project,
		name: displayName ?? branch,
		branch,
		worktreePath: managedWorktreePath(project, branch),
		baseBranch,
		...(displayName ? { renamed: true as const } : {}),
	};
}

/** Server-only capability; deliberately separate from the public createWorkspace wire door. */
export async function createWorkspaceAtPath(
	projectId: string,
	targetPath: string,
	name?: string,
	baseRef?: string,
): Promise<Workspace> {
	return createExplicitWorkspace(projectId, name, baseRef, targetPath);
}

export async function createWorkspaceAtPathWithBranch(
	projectId: string,
	targetPath: string,
	branch: string,
	baseRef?: string,
	name?: string,
	placement: ExplicitPlacement = {},
): Promise<Workspace> {
	return createExplicitWorkspace(projectId, name, baseRef, targetPath, branch, placement);
}

/**
 * `layoutRoot` (a real ancestor-or-self of the project folder) widens the allowed target from a
 * direct child of `<project>/.worktrees` to `<layoutRoot>/.worktrees/<slot>/<project relative to
 * layoutRoot>`, so sibling repositories of one project group keep their relative layout.
 */
export interface ExplicitPlacement {
	layoutRoot?: string;
}

function exactBranch(project: Project, branch: string): string {
	assertSafeRef(branch);
	if (!git(project.path, ["check-ref-format", `refs/heads/${branch}`]).ok)
		throw new Error(`Invalid workspace branch: ${branch}`);
	if (
		creationBranchReserved(project.id, branch) ||
		existingHeads(project).has(branch.toLowerCase())
	)
		throw new Error(`Workspace branch already exists: ${branch}`);
	return branch;
}

function assertRealDirectory(dir: string): void {
	const entry = lstatSync(dir, { throwIfNoEntry: false });
	if (entry && (!entry.isDirectory() || realpathSync.native(dir) !== dir))
		throw new Error(`Workspace target parent must be a real directory: ${dir}`);
}

function layoutParents(root: string, target: string, layoutRoot: string): string[] {
	const base = realpathSync.native(layoutRoot);
	const position = relative(base, root);
	if (position === ".." || position.startsWith(`..${sep}`) || isAbsolute(position))
		throw new Error("Workspace layout root must contain the project folder");
	const worktrees = join(base, ".worktrees");
	const slot = relative(worktrees, target).split(sep)[0];
	if (!slot || slot === "." || slot === ".." || join(worktrees, slot, position) !== target)
		throw new Error(
			"Workspace target must mirror the project's place below the layout root's .worktrees slot",
		);
	const parents = [worktrees];
	for (const segment of relative(worktrees, dirname(target)).split(sep).filter(Boolean))
		parents.push(join(parents[parents.length - 1] ?? worktrees, segment));
	return parents;
}

function explicitTarget(
	project: Project,
	targetPath: string,
	placement: ExplicitPlacement,
): string {
	const root = realpathSync.native(project.path);
	const target = resolve(targetPath);
	if (placement.layoutRoot === undefined) {
		const parent = join(root, ".worktrees");
		if (!isAbsolute(targetPath) || dirname(target) !== parent)
			throw new Error(
				"Workspace target must be a direct child of the real project .worktrees directory",
			);
		assertRealDirectory(parent);
	} else {
		if (!isAbsolute(targetPath)) throw new Error("Workspace target must be an absolute path");
		for (const dir of layoutParents(root, target, placement.layoutRoot)) assertRealDirectory(dir);
	}
	if (lstatSync(target, { throwIfNoEntry: false }))
		throw new Error(`Workspace target already exists: ${target}`);
	if (
		loadWorkspaces().some((ws) => canonicalPath(ws.worktreePath) === canonicalPath(target)) ||
		creationPaths().has(canonicalPath(target))
	)
		throw new Error(`Workspace target is already registered: ${target}`);
	return target;
}

async function validateExplicitTarget(
	project: Project,
	targetPath: string,
	placement: ExplicitPlacement,
): Promise<string> {
	const target = explicitTarget(project, targetPath, placement);
	validateGitEntry(project);
	const entries = await gitWorktreeEntries(project.path);
	if (!entries[0] || canonicalPath(entries[0].path) !== canonicalPath(project.path))
		throw new Error("Explicit workspace targets require the project's main working tree");
	if (entries.some((entry) => canonicalPath(entry.path) === canonicalPath(target)))
		throw new Error(`Workspace target is already registered with Git: ${target}`);
	// The registry read yielded; re-check repository-controlled parents and app records.
	return explicitTarget(project, targetPath, placement);
}

function validateGitEntry(project: Pick<Project, "path">): void {
	// Git may canonicalize a symlinked .git directory. A regular gitfile is allowed.
	const gitEntry = join(realpathSync.native(project.path), ".git");
	if (lstatSync(gitEntry, { throwIfNoEntry: false })?.isSymbolicLink())
		throw new Error(`Git metadata must be a real directory: ${gitEntry}`);
}

function localExcludePath(project: Pick<Project, "path">): string {
	validateGitEntry(project);
	const located = git(project.path, [
		"rev-parse",
		"--path-format=absolute",
		"--git-path",
		"info/exclude",
	]);
	if (!located.ok) throw new Error(`Could not locate the local Git exclude file: ${located.err}`);
	if (!isAbsolute(located.out)) throw new Error("Git exclude path must be absolute");
	// --path-format=absolute can resolve symlinks (verified on Git for Windows).
	// Keep Git's default spelling too, so canonicalization cannot hide a redirected leaf/parent.
	const lexical = git(project.path, ["rev-parse", "--git-path", "info/exclude"]);
	if (!lexical.ok) throw new Error(`Could not locate the local Git exclude file: ${lexical.err}`);
	const file = resolve(located.out);
	validateExcludeComponents(resolve(project.path, lexical.out));
	validateExcludeComponents(file);
	return file;
}

// Metadata can live outside the repo. Walk from the root so lstat never intentionally
// traverses a linked parent. External replacement after a check is still possible.
function validateExcludeComponents(file: string): void {
	const directories: string[] = [];
	for (let dir = dirname(file); ; dir = dirname(dir)) {
		directories.unshift(dir);
		if (dirname(dir) === dir) break;
	}
	for (const dir of directories) {
		const entry = lstatSync(dir, { throwIfNoEntry: false });
		if (!entry) continue;
		if (entry.isSymbolicLink() || !entry.isDirectory())
			throw new Error(`Git metadata must be a real directory: ${dir}`);
	}
	const entry = lstatSync(file, { throwIfNoEntry: false });
	if (entry && (entry.isSymbolicLink() || !entry.isFile()))
		throw new Error(`Git exclude must be a regular file: ${file}`);
}

function excludeLocalWorktrees(project: Pick<Project, "path">): void {
	const file = localExcludePath(project);
	mkdirSync(dirname(file), { recursive: true });
	// Revalidate created directories too, before reading/appending the leaf.
	validateExcludeComponents(file);
	const entry = lstatSync(file, { throwIfNoEntry: false });
	const content = entry ? readFileSync(file, "utf8") : "";
	if (content.split(/\r?\n/).includes("/.worktrees/")) return;
	appendFileSync(file, `${content && !content.endsWith("\n") ? "\n" : ""}/.worktrees/\n`);
}

/**
 * A layout root that is itself a repository's top level (a group folder that happens to be a
 * repository, joined or not; usually it is a plain folder and this does nothing)
 * would otherwise show the shared `.worktrees` folder as untracked in its main working tree.
 */
function excludeLayoutRootWorktrees(layoutRoot: string): void {
	const root = realpathSync.native(layoutRoot);
	if (!lstatSync(join(root, ".git"), { throwIfNoEntry: false })) return;
	const top = git(root, ["rev-parse", "--show-toplevel"]);
	if (!top.ok || canonicalPath(top.out) !== root) return;
	excludeLocalWorktrees({ path: root });
}

async function createExplicitWorkspace(
	projectId: string,
	name?: string,
	baseRef?: string,
	targetPath?: string,
	requestedBranch?: string,
	placement: ExplicitPlacement = {},
): Promise<Workspace> {
	const project = openProjectById(projectId);
	if (targetPath !== undefined) await validateExplicitTarget(project, targetPath, placement);

	// A caller that reserves an exact ref may still want a readable name (`issue-42` on `issue-42-<uuid>`).
	const displayName = name ? toDisplayName(name) : (requestedBranch ?? null);
	const branch =
		requestedBranch !== undefined
			? exactBranch(project, requestedBranch)
			: displayName
				? uniqueBranch(toBranch(displayName), nameTakenFor(project))
				: nextAutoBranch(nameTakenFor(project));
	const wsName = displayName ?? branch;

	const base = baseRef?.trim();
	let baseBranch: string;
	if (base) baseBranch = base;
	else {
		const head = git(project.path, ["rev-parse", "--abbrev-ref", "HEAD"], {
			action: "read the current branch",
		});
		baseBranch = head.ok ? head.out : "HEAD";
	}
	assertSafeRef(baseBranch);
	const remotes = listRemotes(project.path);
	const remoteName = remoteNameOf(baseBranch, remotes);
	const remoteBase = remoteTrackingRef(baseBranch, remotes);
	const baseMissing = () => remoteRefOid(project.path, baseBranch) === null;
	if (remoteName && baseMissing()) {
		const fetched = await gitAsync(
			project.path,
			["fetch", remoteName, "--", baseBranch.slice(`${remoteName}/`.length)],
			{ network: true },
		);
		if (baseMissing())
			throw new Error(
				fetched.ok
					? `Could not fetch ${baseBranch}: ${remoteName} does not map it into refs/remotes — check remote.${remoteName}.fetch`
					: `Could not fetch ${baseBranch}: ${fetched.err || "git wrote no error output"}`,
			);
	}

	const worktreePath =
		targetPath === undefined
			? join(dataDir(), "worktrees", project.slug, branch)
			: await validateExplicitTarget(project, targetPath, placement);
	if (targetPath !== undefined) excludeLocalWorktrees(project);
	if (placement.layoutRoot !== undefined) excludeLayoutRootWorktrees(placement.layoutRoot);
	mkdirSync(dirname(worktreePath), { recursive: true });
	if (targetPath !== undefined) explicitTarget(project, targetPath, placement);
	// Explicit issue-owned paths deliberately do not enter the retry/cleanup job registry.
	const added = await gitAsync(
		project.path,
		[
			"worktree",
			"add",
			worktreePath,
			"-b",
			branch,
			"--no-track",
			"--end-of-options",
			resolveCommitOid(project.path, remoteBase ?? baseBranch) ?? baseBranch,
		],
		{ timeoutMs: Number.POSITIVE_INFINITY },
	);
	if (!added.ok) throw new Error(`git worktree add failed: ${added.err}`);

	return registerManagedWorkspace({
		id: randomUUID(),
		projectId,
		name: wsName,
		branch,
		worktreePath,
		baseBranch,
		...(displayName ? { renamed: true } : {}),
	});
}

function projectInsideManagedPath(path: string, projectPath: string): boolean {
	const rel = relative(path, projectPath);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function snapshotManagedPathOwnership() {
	const worktreePaths = new Set(
		loadWorkspaces().map(({ worktreePath }) => canonicalPath(worktreePath)),
	);
	const projectPaths = loadProjects().map(({ path }) => canonicalPath(path));
	return (path: string): boolean => {
		const wanted = canonicalPath(path);
		return (
			worktreePaths.has(wanted) ||
			projectPaths.some((projectPath) => projectInsideManagedPath(wanted, projectPath))
		);
	};
}

export function managedPathOwned(path: string): boolean {
	const wanted = canonicalPath(path);
	return (
		loadWorkspaces().some(({ worktreePath }) => canonicalPath(worktreePath) === wanted) ||
		loadProjects().some((project) => projectInsideManagedPath(wanted, canonicalPath(project.path)))
	);
}

export function assertManagedPathFree(path: string): void {
	if (managedPathOwned(path))
		throw new CodedError(
			"WORKSPACE_PATH_TAKEN",
			`The workspace folder is already open in ThinkRail: ${path}`,
		);
}

export function registerManagedWorkspace(
	entry: Pick<Workspace, "id" | "projectId" | "name" | "branch" | "worktreePath" | "baseBranch"> & {
		renamed?: true;
	},
): Workspace {
	assertManagedPathFree(entry.worktreePath);
	const all = loadWorkspaces();
	const workspace: Workspace = {
		id: entry.id,
		projectId: entry.projectId,
		name: entry.name,
		branch: entry.branch,
		worktreePath: entry.worktreePath,
		baseBranch: entry.baseBranch,
		initialTerminalPending: true,
		lastActiveAt: Date.now(),
		...(entry.renamed ? { renamed: true } : {}),
	};
	ensureWorkspaceScratchDir(workspace);
	all.push(workspace);
	saveWorkspaces(all);
	emit({ kind: "created", workspace });
	return workspace;
}

export function ensureWorkspaceScratchDir(ws: Workspace): void {
	if (!statSync(ws.worktreePath, { throwIfNoEntry: false })?.isDirectory())
		throw new Error(`Workspace directory is missing: ${ws.worktreePath}`);
	let dir = ws.worktreePath;
	for (const part of WORKSPACE_CONTEXT_DIR.split("/")) {
		dir = join(dir, part);
		const entry = lstatSync(dir, { throwIfNoEntry: false });
		if (!entry) mkdirSync(dir);
		else if (!entry.isDirectory())
			throw new Error(`Refusing to seed the scratch dir: not a real directory: ${dir}`);
	}
	const gitignore = join(dir, ".gitignore");
	if (lstatSync(gitignore, { throwIfNoEntry: false })) return;
	try {
		writeFileSync(gitignore, "*\n", { flag: "wx" });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
	}
}

function ensureDefaultWorkspace(project: Project): Workspace {
	const all = loadWorkspaces();
	const defaults = all.filter((w) => w.projectId === project.id && w.kind === "default");

	const existing = defaults[0];
	let truth: ReturnType<typeof folderTruth>;
	try {
		truth = folderTruth(project.path);
	} catch (err) {
		if (!existing) throw err;
		log.warn(`kept the stored branch of workspace ${existing.id}`, err);
		return existing;
	}
	const { branch, baseBranch } = truth;
	if (existing) {
		const extras = defaults.slice(1);
		if (extras.length > 0) {
			const keep = all.filter((w) => !extras.includes(w));
			all.length = 0;
			all.push(...keep);
		}
		const drifted = applyFolderTruth(existing, truth);
		if (extras.length > 0 || drifted) saveWorkspaces(all);
		for (const extra of extras) emit({ kind: "removed", projectId: project.id, id: extra.id });
		if (drifted) emit({ kind: "updated", workspace: existing });
		return existing;
	}

	const workspace: Workspace = {
		id: randomUUID(),
		projectId: project.id,
		kind: "default",
		name: DEFAULT_WORKSPACE_NAME,
		branch,
		worktreePath: project.path,
		baseBranch,
		renamed: true,
		initialTerminalPending: true,
	};
	all.push(workspace);
	saveWorkspaces(all);
	emit({ kind: "created", workspace });
	return workspace;
}

export function ensureGroupWorkspace(project: Project): Workspace {
	return ensureGroupWorkspaceRecord(project, emit);
}

export function completeInitialTerminalReservation(workspaceId: string): Workspace {
	const all = loadWorkspaces();
	const workspace = all.find((candidate) => candidate.id === workspaceId);
	if (!workspace) throw new Error(`Unknown workspace: ${workspaceId}`);
	if (!workspace.initialTerminalPending) return workspace;
	delete workspace.initialTerminalPending;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace });
	return workspace;
}

function readUserOwnedTruth(peek: Workspace) {
	if (peek.kind === "default")
		return { kind: "default" as const, ...folderTruth(peek.worktreePath) };
	const branch = tryCurrentBranch(peek.worktreePath);
	return branch === null ? null : { kind: "external" as const, branch };
}

function adoptManagedBranches(projectId: string): void {
	const all = loadWorkspaces();
	const changed: Workspace[] = [];
	for (const workspace of all) {
		if (workspace.kind !== undefined || workspace.projectId !== projectId) continue;
		if (adoptBranch(workspace, headBranchAt(workspace.worktreePath))) changed.push(workspace);
	}
	if (changed.length === 0) return;
	saveWorkspaces(all);
	for (const workspace of changed) emit({ kind: "updated", workspace });
}

function syncManagedBranch(workspaceId: string, strict = false): string | null {
	const all = loadWorkspaces();
	const workspace = all.find((candidate) => candidate.id === workspaceId);
	if (!workspace || workspace.kind !== undefined) return null;
	const live = headBranchAt(workspace.worktreePath, { strict });
	if (adoptBranch(workspace, live)) {
		saveWorkspaces(all);
		emit({ kind: "updated", workspace });
	}
	return live;
}

export function syncWorkspaceBranch(workspaceId: string, opts: { strict?: boolean } = {}): void {
	const peek = loadWorkspaces().find((workspace) => workspace.id === workspaceId);
	if (!peek) return;
	if (peek.kind === undefined) {
		syncManagedBranch(workspaceId, opts.strict);
		return;
	}
	let truth: ReturnType<typeof readUserOwnedTruth>;
	try {
		truth = readUserOwnedTruth(peek);
	} catch (err) {
		if (opts.strict) throw err;
		log.warn(`kept the stored branch of workspace ${workspaceId}`, err);
		return;
	}
	if (!truth) return;

	const all = loadWorkspaces();
	const workspace = all.find((candidate) => candidate.id === workspaceId);
	const drifted =
		workspace?.kind === truth.kind &&
		(truth.kind === "default"
			? applyFolderTruth(workspace, truth)
			: adoptBranch(workspace, truth.branch));
	if (!drifted) return;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace });
}

function onOwnBranch(workspace: Pick<Workspace, "branch" | "worktreePath">): boolean {
	return workspace.branch === basename(workspace.worktreePath);
}

export function branchMoveOwed(
	workspace: Pick<Workspace, "renamed" | "branchNamePending">,
	by: string | undefined,
): boolean {
	return !workspace.renamed || (by !== undefined && workspace.branchNamePending === by);
}

function keptBranchReason(workspace: Workspace, live: string | null) {
	if (live === null) return "detached" as const;
	if (!onOwnBranch(workspace)) return "not-own" as const;
	const localRef = `refs/heads/${workspace.branch}`;
	const refs = git(
		workspace.worktreePath,
		[
			"for-each-ref",
			"--format=%(refname)%09%(upstream)%09%(symref)%09%(objectname)",
			localRef,
			"refs/remotes",
		],
		{ onTimeout: "return" },
	);
	if (!refs.ok) return "unverified" as const;
	const rows = refs.out.split("\n").map((line) => line.split("\t"));
	const local = rows.find(([ref]) => ref === localRef);
	if (!local?.[3]) return "unverified" as const;
	if (local[1]) return "published" as const;
	const remote = git(
		workspace.worktreePath,
		["config", "--get", "--default", "", `branch.${workspace.branch}.remote`],
		{ onTimeout: "return" },
	);
	if (!remote.ok) return "unverified" as const;
	if (remote.out) {
		const merge = git(
			workspace.worktreePath,
			["config", "--get", "--default", "", `branch.${workspace.branch}.merge`],
			{ onTimeout: "return" },
		);
		if (!merge.ok) return "unverified" as const;
		if (merge.out) return "published" as const;
	}
	const remotes = git(workspace.worktreePath, ["remote"], { onTimeout: "return" });
	if (!remotes.ok) return "unverified" as const;
	const remoteNames = remotes.out.split("\n").filter(Boolean);
	const publishedRefs = new Set(
		remoteNames.map((remote) => remoteTrackingRef(`${remote}/${workspace.branch}`, remoteNames)),
	);
	for (const [ref, _upstream, symref, oid] of rows) {
		if (!ref || symref || !publishedRefs.has(ref)) continue;
		if (!oid) return "unverified" as const;
		if (oid === local[3]) return "published" as const;
		const contained = historyContains(workspace.worktreePath, local[3], oid);
		if (contained === null) return "unverified" as const;
		if (contained) return "published" as const;
	}
	return undefined;
}

function historyContains(worktreePath: string, tip: string, commit: string): boolean | null {
	const promisors = git(
		worktreePath,
		["config", "--get-regexp", "^(extensions\\.partialclone|remote\\..*\\.promisor)$"],
		{ onTimeout: "return" },
	);
	if (!promisors.ok && (promisors.err || promisors.failure)) return null;
	const noLazyFetch = promisors.ok && promisors.out ? ["--no-lazy-fetch"] : [];
	const unseen = git(
		worktreePath,
		[...noLazyFetch, "rev-list", "--max-count=1", commit, "--not", tip, "--"],
		{ onTimeout: "return" },
	);
	return unseen.ok ? !unseen.out : null;
}

export function renameWorkspace(
	id: string,
	requestedName: string,
	opts: { branch?: string; by?: string } = {},
) {
	const peek = loadWorkspaces().find((w) => w.id === id);
	if (peek?.kind === "default") throw new Error("The Default workspace cannot be renamed");
	if (peek?.kind === "external")
		throw new Error("An existing worktree cannot be renamed by ThinkRail");
	if (peek) assertNotChatWorkspace(peek, "renamed");
	const live = syncManagedBranch(id);
	const ws = loadWorkspaces().find((w) => w.id === id);
	if (!ws) throw new Error(`Unknown workspace: ${id}`);
	const project = getProjects().find((p) => p.id === ws.projectId);
	if (!project) throw new Error(`Unknown project: ${ws.projectId}`);

	const displayName = toDisplayName(requestedName);
	if (!displayName) throw new Error(`Invalid workspace name: ${requestedName}`);
	const requested = opts.branch?.trim() ? opts.branch : undefined;
	const movable = requested !== undefined && branchMoveOwed(ws, opts.by);
	const branchKept = movable ? keptBranchReason(ws, live) : undefined;
	const wanted = movable && !branchKept ? branchSlug(requested) : "";
	const branch =
		!wanted || wanted === ws.branch ? ws.branch : uniqueBranch(wanted, nameTakenFor(project));
	const branchChanged = branch !== ws.branch;
	if (branchChanged) {
		const moved = git(project.path, ["branch", "-m", ws.branch, branch], { timeoutMs: null });
		if (!moved.ok) throw new Error(`git branch -m failed: ${moved.err}`);
		repointCreationBases(project.id, ws.branch, branch);
	}

	const all = loadWorkspaces();
	const target = all.find((w) => w.id === id);
	if (!target) throw new Error(`Unknown workspace: ${id}`);
	const repointed: Workspace[] = [];
	if (branchChanged) {
		for (const w of all) {
			if (w.projectId !== target.projectId || w.id === target.id) continue;
			const changed = w.baseBranch === ws.branch || w.diffBase === ws.branch;
			if (w.baseBranch === ws.branch) w.baseBranch = branch;
			if (w.diffBase === ws.branch) w.diffBase = branch;
			if (changed) repointed.push(w);
		}
		if (target.baseBranch === ws.branch) target.baseBranch = branch;
		if (target.diffBase === ws.branch) target.diffBase = branch;
	}
	target.name = displayName;
	if (branchChanged) delete target.review;
	target.branch = branch;
	target.renamed = true;
	if (branchKept && branchKept !== "published" && opts.by) target.branchNamePending = opts.by;
	else delete target.branchNamePending;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: target });
	for (const w of repointed) emit({ kind: "updated", workspace: w });
	return { workspace: target, branchKept };
}

export function setWorkspaceSkillOverride(
	id: string,
	name: string,
	override: "on" | "off" | null,
): Workspace {
	const all = loadWorkspaces();
	const ws = all.find((w) => w.id === id);
	if (!ws) throw new Error(`Unknown workspace: ${id}`);
	const overrides = { ...(ws.skillOverrides ?? {}) };
	if (override === null) delete overrides[name];
	else overrides[name] = override;
	if (Object.keys(overrides).length > 0) ws.skillOverrides = overrides;
	else delete ws.skillOverrides;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

export function setWorkspaceSubagentsOverride(
	id: string,
	override: SubagentOverride | null,
): Workspace {
	const all = loadWorkspaces();
	const ws = all.find((workspace) => workspace.id === id);
	if (!ws) throw new Error(`Unknown workspace: ${id}`);
	if (override !== null && override !== "on" && override !== "off") {
		throw new Error("Invalid subagent override");
	}
	if (override === null) delete ws.subagentsOverride;
	else ws.subagentsOverride = override;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

export function setWorkspaceSubagentMaxConcurrent(id: string, value: number | null): Workspace {
	const all = loadWorkspaces();
	const ws = all.find((workspace) => workspace.id === id);
	if (!ws) throw new Error(`Unknown workspace: ${id}`);
	if (value !== null && !isSubagentMaxConcurrent(value)) {
		throw new Error("Subagent limit must be a whole number from 1 to 16");
	}
	if (value === null) delete ws.subagentMaxConcurrentOverride;
	else ws.subagentMaxConcurrentOverride = value;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

export function setWorkspaceDiffBase(id: string, ref: string | null): Workspace {
	const all = loadWorkspaces();
	const ws = all.find((w) => w.id === id);
	if (!ws) throw new Error(`Unknown workspace: ${id}`);
	assertNotChatWorkspace(ws, "given a diff base");
	const wanted = ref?.trim();
	if (ref !== null && !wanted) throw new Error("A diff base must be a ref or null");
	if (wanted) assertSafeRef(wanted);
	if (!wanted || wanted === ws.baseBranch) delete ws.diffBase;
	else ws.diffBase = wanted;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

const ACTIVITY_COALESCE_MS = 60_000;
const observedActivityAt = new Map<string, number>();
const observedHeadSha = new Map<string, string>();

export function recordWorkspaceActivity(id: string, at: number = Date.now()): Workspace | null {
	const all = loadWorkspaces();
	const ws = all.find((workspace) => workspace.id === id);
	if (!ws) return null;
	const previous = ws.lastActiveAt ?? 0;
	const observed = Math.max(observedActivityAt.get(id) ?? 0, at);
	observedActivityAt.set(id, observed);
	const overridden = ws.settledOverride !== undefined;
	const changedAt =
		ws.review?.state === "merged" || ws.review?.state === "closed"
			? ws.review.changedAt
			: undefined;
	const reviewSettles = changedAt !== undefined && previous <= changedAt;
	if (!overridden && !reviewSettles && observed - previous < ACTIVITY_COALESCE_MS) return ws;
	if (observed > previous) ws.lastActiveAt = observed;
	if (overridden) {
		delete ws.settledOverride;
		delete ws.settledAt;
	}
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

/**
 * Re-announce a stored row so a client converges on host-owned facts that no row mutation carried
 * (an Issue binding appears once its ownership record completes). No write, no activity stamp.
 */
export function republishWorkspace(id: string): Workspace | null {
	const ws = loadWorkspaces().find((workspace) => workspace.id === id);
	if (!ws) return null;
	emit({ kind: "updated", workspace: ws });
	return ws;
}

export function backfillWorkspaceActivity(id: string, at: number): Workspace | null {
	const all = loadWorkspaces();
	const ws = all.find((workspace) => workspace.id === id);
	if (!ws) return null;
	if (ws.lastActiveAt !== undefined) return ws;
	ws.lastActiveAt = at;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

export function recordWorkspaceHead(id: string): void {
	const workspace = loadWorkspaces().find((candidate) => candidate.id === id);
	if (!workspace || !isRepositoryWorkspace(workspace)) return;
	const sha = headShaAt(workspace.worktreePath, { onTimeout: "return" });
	if (!sha) return;
	const previous = observedHeadSha.get(id);
	observedHeadSha.set(id, sha);
	if (previous !== undefined && previous !== sha) recordWorkspaceActivity(id);
}

export function seedWorkspaceHead(id: string): void {
	recordWorkspaceHead(id);
}

function setSettledOverride(id: string, override: "settled" | "active"): Workspace {
	const all = loadWorkspaces();
	const ws = all.find((workspace) => workspace.id === id);
	if (!ws) throw new Error(`Unknown workspace: ${id}`);
	if (ws.kind === "default") throw new Error("The Default workspace cannot be settled");
	assertNotChatWorkspace(ws, "settled");
	ws.settledOverride = override;
	ws.settledAt = Date.now();
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

export function settleWorkspace(id: string): Workspace {
	return setSettledOverride(id, "settled");
}

export function unsettleWorkspace(id: string): Workspace {
	return setSettledOverride(id, "active");
}

function reviewSnapshot(review: OpenBranchReview): OpenBranchReview {
	return {
		kind: review.kind,
		number: review.number,
		...(review.url ? { url: review.url } : {}),
		...(review.state ? { state: review.state } : {}),
		...(review.changedAt !== undefined ? { changedAt: review.changedAt } : {}),
	};
}

function sameReview(a: OpenBranchReview | undefined, b: OpenBranchReview | undefined): boolean {
	if (!a || !b) return a === b;
	return (
		a.kind === b.kind &&
		a.number === b.number &&
		a.url === b.url &&
		a.state === b.state &&
		a.changedAt === b.changedAt
	);
}

export function setWorkspaceReview(
	id: string,
	review: OpenBranchReview | null,
	branch: string,
): Workspace | null {
	const all = loadWorkspaces();
	const ws = all.find((workspace) => workspace.id === id);
	if (!ws || ws.branch !== branch || !isRepositoryWorkspace(ws)) return null;
	const next = review ? reviewSnapshot(review) : undefined;
	const observed = observedActivityAt.get(id) ?? 0;
	const activityChanged = observed > (ws.lastActiveAt ?? 0);
	if (sameReview(ws.review, next) && !activityChanged) return ws;
	if (activityChanged) ws.lastActiveAt = observed;
	if (next) ws.review = next;
	else delete ws.review;
	saveWorkspaces(all);
	emit({ kind: "updated", workspace: ws });
	return ws;
}

export async function listWorkspaces(
	projectId: string,
	opts: { includeDiffStats?: boolean } = {},
): Promise<Workspace[]> {
	const project = getProjects().find((p) => p.id === projectId);
	if (project?.kind === "group") {
		ensureGroupWorkspace(project);
		return projectRows(projectId);
	}
	if (project && isChatsContainer(project)) return projectRows(projectId);
	if (project) ensureDefaultWorkspace(project);
	for (const workspace of loadWorkspaces()) {
		if (workspace.projectId === projectId && workspace.kind === "external") {
			syncWorkspaceBranch(workspace.id);
		}
	}
	adoptManagedBranches(projectId);
	const rows = projectRows(projectId);
	if (opts.includeDiffStats === false) return rows;
	const statsByKey = new Map(
		await Promise.all(rows.map(async (w) => [workspaceDiffKey(w), await diffStats(w)] as const)),
	);
	return projectRows(projectId).map((w) => {
		const stats = statsByKey.get(workspaceDiffKey(w));
		return stats ? { ...w, diffStats: stats } : w;
	});
}

function projectRows(projectId: string): Workspace[] {
	const rows = loadWorkspaces().filter((w) => w.projectId === projectId);
	rows.sort((a, b) => (a.kind === "default" ? -1 : 0) - (b.kind === "default" ? -1 : 0));
	return rows;
}

export function workspaceDiffKey(
	ws: Pick<Workspace, "id" | "worktreePath" | "baseBranch" | "diffBase">,
): string {
	return `${ws.id}\u0000${ws.worktreePath}\u0000${ws.baseBranch}\u0000${ws.diffBase ?? ""}`;
}

/** A project's Default workspace record, registering it on first use; null when unknown or unreadable. */
export function defaultWorkspaceOf(projectId: string): Workspace | null {
	const existing = loadWorkspaces().find((w) => w.projectId === projectId && w.kind === "default");
	if (existing) return existing;
	const project = getProjects().find((p) => p.id === projectId);
	if (!project) return null;
	if (project.kind === "group") return ensureGroupWorkspace(project);
	try {
		return ensureDefaultWorkspace(project);
	} catch (err) {
		log.warn(`could not register the Default workspace of ${projectId}`, err);
		return null;
	}
}

export function listWorkspaceRecords(projectId: string): Workspace[] {
	return loadWorkspaces().filter((w) => w.projectId === projectId);
}

export function listAllWorkspaceRecords(): Workspace[] {
	return loadWorkspaces();
}

export function forgetWorkspace(id: string): Workspace | null {
	const all = loadWorkspaces();
	const ws = all.find((w) => w.id === id);
	if (!ws) return null;
	if (ws.kind === "default") throw new Error("The Default workspace cannot be removed");
	assertNotChatWorkspace(ws, "removed here; delete the chat instead");
	saveWorkspaces(all.filter((w) => w.id !== id));
	observedActivityAt.delete(id);
	observedHeadSha.delete(id);
	emit({ kind: "removed", projectId: ws.projectId, id: ws.id });
	return ws;
}

/**
 * Managed workspaces whose folder lies strictly inside `id`'s: a project group's layout nests member
 * worktrees inside an ancestor member's, and `worktree remove --force` on the outer one deletes them.
 */
export function nestedWorkspaces(id: string): Workspace[] {
	const workspaces = loadWorkspaces();
	const outer = workspaces.find((ws) => ws.id === id);
	if (!outer || outer.kind === "default" || outer.kind === "external") return [];
	const prefix = canonicalPath(outer.worktreePath) + sep;
	return workspaces.filter(
		(ws) => ws.id !== id && canonicalPath(ws.worktreePath).startsWith(prefix),
	);
}

export async function reclaimWorktree(ws: Workspace): Promise<void> {
	if (ws.kind === "default" || ws.kind === "external" || !isRepositoryWorkspace(ws)) return;
	const project = loadProjects().find((p) => p.id === ws.projectId);
	if (!project) return;
	if (resolve(ws.worktreePath) === resolve(project.path)) return;
	const removed = await gitAsync(project.path, ["worktree", "remove", "--force", ws.worktreePath], {
		timeoutMs: SLOW_GIT_TIMEOUT_MS,
	});
	if (!removed.ok) {
		await rm(ws.worktreePath, { recursive: true, force: true });
		await gitAsync(project.path, ["worktree", "prune"]);
	}
}

export async function removeWorkspace(id: string): Promise<void> {
	const ws = forgetWorkspace(id);
	if (ws) await reclaimWorktree(ws);
}

export async function workspaceDiffStats(id: string): Promise<DiffStats> {
	const ws = getWorkspace(id);
	assertNotChatWorkspace(ws, "diffed");
	const stats = await diffStats(ws);
	if (!stats) throw new Error(`Could not read the diff stats of ${ws.name}`);
	return stats;
}

export function getWorkspace(id: string): Workspace {
	const ws = loadWorkspaces().find((w) => w.id === id);
	if (!ws) throw new Error(`Unknown workspace: ${id}`);
	return ws;
}
