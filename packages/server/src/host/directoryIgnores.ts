import { posix } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { FileNode } from "@thinkrail/contracts";
import { ignoredPaths } from "../git";

const MAX_PATHS = 4096;

const pending = new Map<string, { paths: Set<string>; result: Promise<Set<string>> }>();

function checkDirectory(worktree: string, paths: string[]): Promise<Set<string>> {
	const first = paths[0];
	if (!first?.includes("/") || paths.length >= MAX_PATHS) return ignoredPaths(worktree, paths);
	const parent = posix.dirname(posix.dirname(first));
	const key = `${worktree}\0${parent}`;
	const batch = pending.get(key);
	if (batch && batch.paths.size + paths.length <= MAX_PATHS) {
		for (const path of paths) batch.paths.add(path);
		return batch.result;
	}

	const group = new Set(paths);
	const result = setImmediate().then(() => {
		if (pending.get(key)?.paths === group) pending.delete(key);
		return ignoredPaths(worktree, [...group]);
	});
	pending.set(key, { paths: group, result });
	return result;
}

export async function markIgnoredNodes(worktree: string, nodes: FileNode[]): Promise<FileNode[]> {
	if (nodes.length === 0) return nodes;
	const ignored = await checkDirectory(
		worktree,
		nodes.map((node) => node.path),
	);
	return ignored.size === 0
		? nodes
		: nodes.map((node) => (ignored.has(node.path) ? { ...node, gitignored: true } : node));
}
