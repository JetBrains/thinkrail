import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { HistoryScope, Project, Workspace } from "@thinkrail/contracts";
import { seedArtifactsDir } from "@thinkrail/shared/artifactsDir";
import { WORKSPACE_CONTEXT_DIR } from "@thinkrail/shared/paths";
import {
	delegationRootDir,
	getPiRuntimeGeneration,
	hasSession,
	isPiSessionId,
	sessionCompletionOf,
} from "../agent";
import type {
	ExtensionArtifactsDir,
	ExtensionHostProject,
	ExtensionHostServices,
	ExtensionMessageAnchor,
	ExtensionSessionPlacement,
	ExtensionSessionView,
	ExtensionTreeFile,
	ExtensionTurnReceipt,
	ExtensionTurnTree,
} from "../extensions";
import { gitAsync, nonInteractiveGitEnv, readBlobBytesAtAsync } from "../git";
import { locateEntry } from "../history";
import { logger } from "../log";
import { dataDir } from "../persistence";
import { listProjects } from "../projects";
import { listTurns } from "../turns";
import { listAllWorkspaceRecords, listWorkspaceRecords, managedWorktreeRoots } from "../workspaces";
import { historyHiddenCwd } from "./chats";
import { buildHistoryScope } from "./historyScope";

function strictlyInside(root: string, path: string): string | null {
	const rel = relative(root, path);
	if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
	return rel;
}

function hostProject(project: Project, workspaces: readonly Workspace[]): ExtensionHostProject {
	return {
		id: project.id,
		name: project.name,
		kind: project.kind === "chats" ? "chats" : "repository",
		workspaces: workspaces.map((workspace) => ({
			id: workspace.id,
			name: workspace.name,
			kind: workspace.kind ?? "worktree",
			branch: workspace.branch,
		})),
	};
}

function sessionScope(scope: HistoryScope): ExtensionSessionView {
	const projects = listProjects();
	const recordsByProject = new Map(projects.map((p) => [p.id, listWorkspaceRecords(p.id)]));
	const workspacesOf = (projectId: string) => recordsByProject.get(projectId) ?? [];
	const view = projects.map((project) => hostProject(project, workspacesOf(project.id)));
	if (scope.kind === "chat") return { projects: view, locate: () => null };

	const hidden = historyHiddenCwd(undefined);
	const { filter } = buildHistoryScope(scope, projects, workspacesOf);
	const byPath = new Map<string, Workspace>();
	for (const records of recordsByProject.values()) {
		for (const workspace of records) byPath.set(workspace.worktreePath, workspace);
	}
	const bySlug = new Map(
		projects.filter((project) => project.kind !== "chats").map((p) => [p.slug, p]),
	);
	const worktreeRoots = managedWorktreeRoots();

	const removedUnder = (root: string, cwd: string): ExtensionSessionPlacement | null => {
		const rel = strictlyInside(root, cwd);
		if (rel === null) return null;
		const [slug = "", ...folder] = rel.split(sep);
		const project = bySlug.get(slug);
		if (!project || folder.length === 0) return null;
		for (const path of byPath.keys()) if (strictlyInside(path, cwd) !== null) return null;
		return {
			projectId: project.id,
			workspaceId: null,
			workspaceName: folder.join("/"),
			workspace: "removed",
		};
	};
	const removed = (cwd: string): ExtensionSessionPlacement | null => {
		for (const root of worktreeRoots) {
			const placement = removedUnder(root, cwd);
			if (placement) return placement;
		}
		return null;
	};

	const inScope = (projectId: string | null) =>
		scope.kind === "all" || (scope.kind === "project" && scope.projectId === projectId);

	return {
		projects: view,
		locate: (cwd) => {
			if (hidden(cwd)) return null;
			const open = byPath.get(cwd);
			if (open) {
				if (!filter(cwd, "")) return null;
				return {
					projectId: open.projectId,
					workspaceId: open.id,
					workspaceName: open.name,
					workspace: "open",
				};
			}
			const placement = removed(cwd) ?? {
				projectId: null,
				workspaceId: null,
				workspaceName: null,
				workspace: "none",
			};
			return inScope(placement.projectId) ? placement : null;
		},
	};
}

async function isDirectory(path: string): Promise<boolean> {
	return stat(path).then(
		(entry) => entry.isDirectory(),
		() => false,
	);
}

async function childTranscriptDirs(parentSessionId: string, cwd: string): Promise<string[]> {
	if (!isPiSessionId(parentSessionId)) return [];
	const root = delegationRootDir();
	const known = listAllWorkspaceRecords().filter((workspace) => workspace.worktreePath === cwd);
	const scopes =
		known.length > 0
			? known.map((workspace) => workspace.id)
			: await readdir(root).catch(() => [] as string[]);
	const candidates = scopes.map((scope) => join(root, scope, parentSessionId));
	const present = await Promise.all(candidates.map(isDirectory));
	return candidates.filter((_, index) => present[index]);
}

const sessionsRoot = () => join(getAgentDir(), "sessions");

export async function messageAnchor(
	sessionFile: string,
	entryId: string,
	root: string = sessionsRoot(),
): Promise<ExtensionMessageAnchor | null> {
	const file = resolve(sessionFile);
	if (!file.endsWith(".jsonl") || strictlyInside(resolve(root), file) === null) return null;
	const realRoot = await realpath(root).catch(() => null);
	const realFile = await realpath(file).catch(() => null);
	if (!realRoot || !realFile || strictlyInside(realRoot, realFile) === null) return null;
	const text = await readFile(realFile, "utf8").catch(() => null);
	return text === null ? null : locateEntry(text, entryId);
}

export async function modelContextWindow(provider: string, model: string): Promise<number | null> {
	try {
		const { runtime } = await getPiRuntimeGeneration();
		const window = runtime.getModel(provider, model)?.contextWindow;
		return typeof window === "number" && window > 0 ? window : null;
	} catch {
		return null;
	}
}

/** A session's turn receipts across the registered workspaces, oldest first; paths stay repo-relative. */
export async function turnReceipts(sessionId: string): Promise<ExtensionTurnReceipt[]> {
	return listAllWorkspaceRecords()
		.flatMap((workspace) => listTurns(workspace.id))
		.filter((turn) => turn.sessionId === sessionId)
		.sort((a, b) => a.startedAt - b.startedAt)
		.map((turn) => ({
			startedAt: turn.startedAt,
			settledAt: turn.settledAt,
			changes: turn.changes.map(({ path, status, added, removed }) => ({
				path,
				status,
				...(added !== undefined ? { added } : {}),
				...(removed !== undefined ? { removed } : {}),
			})),
		}));
}

const TREE_TIMEOUT_MS = 20_000;
const TREE_ENTRY = /^(\d{6}) (\w+) [0-9a-f]+ +(-|\d+)\t([\s\S]+)$/;

/** A tree's regular files (no links, no submodules) with their sizes, from `git ls-tree -r --long`. */
async function treeEntries(
	worktreePath: string,
	tree: string,
): Promise<{ path: string; size: number }[] | null> {
	const listed = await gitAsync(
		worktreePath,
		["ls-tree", "-r", "-z", "--long", "--end-of-options", tree],
		{ raw: true, env: { ...nonInteractiveGitEnv(), LC_ALL: "C" }, timeoutMs: TREE_TIMEOUT_MS },
	);
	if (!listed.ok) return null;
	const out: { path: string; size: number }[] = [];
	for (const record of listed.out.split("\0")) {
		const match = TREE_ENTRY.exec(record);
		if (!match) continue;
		const [, mode = "", type, size = "-", path = ""] = match;
		if (type !== "blob" || (mode !== "100644" && mode !== "100755")) continue;
		out.push({ path, size: size === "-" ? 0 : Number(size) });
	}
	return out;
}

/** The workspace as a session's receipt left it: its recorded head tree, read from the worktree's repository. */
export async function turnTree(
	sessionId: string,
	startedAt: number,
	limits: { files: number; bytes: number },
	signal?: AbortSignal,
): Promise<ExtensionTurnTree | null> {
	const maxFiles = Math.min(400, limits.files);
	const maxBytes = Math.min(20 * 1024 * 1024, limits.bytes);
	if (!(maxFiles >= 0 && maxBytes >= 0)) return null;
	signal?.throwIfAborted();
	for (const workspace of listAllWorkspaceRecords()) {
		const turn = listTurns(workspace.id).find(
			(candidate) => candidate.sessionId === sessionId && candidate.startedAt === startedAt,
		);
		if (!turn) continue;
		const entries = await treeEntries(workspace.worktreePath, turn.headTree);
		if (!entries) return null;
		const bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
		if (entries.length > maxFiles || bytes > maxBytes)
			return { kind: "tooLarge", files: entries.length, bytes };
		const files: ExtensionTreeFile[] = [];
		for (const entry of entries) {
			signal?.throwIfAborted();
			const content = await readBlobBytesAtAsync(
				workspace.worktreePath,
				turn.headTree,
				entry.path,
				{
					timeoutMs: TREE_TIMEOUT_MS,
				},
			).catch(() => null);
			if (content === null || content.byteLength !== entry.size) return null;
			files.push({ path: entry.path, bytes: content });
		}
		return { kind: "files", files };
	}
	return null;
}

/** An open workspace's artifacts folder, seeded (with its self-ignoring `.gitignore`) when missing. */
export async function ensureArtifactsDir(
	workspaceId: string,
): Promise<ExtensionArtifactsDir | null> {
	const workspace = listAllWorkspaceRecords().find((candidate) => candidate.id === workspaceId);
	if (!workspace) return null;
	try {
		return { dir: seedArtifactsDir(workspace.worktreePath), relative: `${WORKSPACE_CONTEXT_DIR}/` };
	} catch {
		return null;
	}
}

/** Preserve existing simple names, but never hand out the installer, shim or status paths. */
function storagePath(name: string): string {
	const root = join(dataDir(), "extensions");
	if (
		/^[a-z0-9-][a-z0-9_-]*$/.test(name) &&
		!/^(host|installs|con|prn|aux|nul|com\d|lpt\d)$/.test(name)
	) {
		return join(root, name);
	}
	return join(root, ".data", `ext-${encodeURIComponent(name)}-data`);
}

export function extensionHostServices(
	name: string,
	signal: AbortSignal,
	history = false,
): ExtensionHostServices {
	const services: ExtensionHostServices = {
		dataDir: storagePath(name),
		log: logger(`extension:${name}`),
		signal,
		ensureArtifactsDir,
	};
	if (!history) return services;
	return {
		...services,
		history: {
			sessionsRoot,
			sessionScope,
			childTranscriptDirs,
			sessionStatus: (sessionId) => {
				const completion = sessionCompletionOf(sessionId);
				return { live: hasSession(sessionId), completion: completion ? { ...completion } : null };
			},
			messageAnchor: (sessionFile, entryId) => messageAnchor(sessionFile, entryId),
			contextWindow: modelContextWindow,
			turnReceipts,
			turnTree: (sessionId, startedAt, limits) => turnTree(sessionId, startedAt, limits, signal),
		},
	};
}
