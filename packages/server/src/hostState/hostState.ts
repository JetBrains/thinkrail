import { statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { CodedError } from "@thinkrail/shared/codedError";
import { chatsRoot, dataDir, loadWorkspaces, realThroughAncestors } from "../persistence";

function identity(path: string): string | null {
	try {
		const stats = statSync(path, { bigint: true });
		return stats.ino === 0n ? null : `${stats.dev}:${stats.ino}`;
	} catch {
		return null;
	}
}

function ancestry(path: string): string[] {
	const parent = dirname(path);
	return parent === path ? [path] : [path, ...ancestry(parent)];
}

function contains(root: string, path: string): boolean {
	if (path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)) return true;
	const wanted = identity(root);
	return wanted !== null && ancestry(path).some((folder) => identity(folder) === wanted);
}

const stateRoots = (): string[] => [dataDir(), getAgentDir()].map(realThroughAncestors);

function servedInside(root: string, path: string): boolean {
	const servedFrom = (folder: string) => contains(root, folder) && contains(folder, path);
	const shared = [chatsRoot(), join(dataDir(), "worktrees")].map(realThroughAncestors);
	if (shared.some((folder) => servedFrom(folder) && !contains(path, folder))) return true;
	return loadWorkspaces()
		.filter((workspace) => workspace.kind === undefined)
		.some((workspace) => servedFrom(realThroughAncestors(workspace.worktreePath)));
}

/** Whether a path is ThinkRail's or pi's own state, rather than a chat or managed worktree kept beside it. */
export function isHostState(path: string): boolean {
	const real = realThroughAncestors(path);
	return stateRoots().some((root) => contains(root, real) && !servedInside(root, real));
}

/** Whether a folder has the ThinkRail data dir or the pi agent dir somewhere in it. */
export function holdsHostState(path: string): boolean {
	const real = realThroughAncestors(path);
	return stateRoots().some((root) => contains(real, root));
}

export function assertOutsideHostState(path: string, use = "opened as a project"): void {
	if (isHostState(path) || holdsHostState(path)) {
		throw new CodedError(
			"HOST_STATE",
			`This folder is or contains ThinkRail's or pi's own data, so it cannot be ${use}: ${path}`,
		);
	}
}
