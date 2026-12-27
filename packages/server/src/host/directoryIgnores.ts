import { posix } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { FileNode } from "@thinkrail/contracts";
import { ignoredPaths, prepareSiblingIgnores } from "../git";

const MAX_PATHS = 4096;
const MAX_REQUESTS = 128;
const SMALL_LISTING_LIMIT = 512;

const pending = new Map<
	string,
	{ paths: Set<string>; requests: number; result: ReturnType<typeof prepareSiblingIgnores> }
>();

function fitsGroup(group: ReadonlySet<string>, paths: readonly string[]) {
	let remaining = MAX_PATHS - group.size;
	if (paths.length <= remaining) return true;
	for (const path of paths) {
		if (group.has(path)) continue;
		if (!remaining) return false;
		remaining--;
	}
	return true;
}

async function checkDirectory(worktree: string, paths: string[]): Promise<Set<string>> {
	const first = paths[0];
	if (!first?.includes("/") || paths.length >= MAX_PATHS) return ignoredPaths(worktree, paths);
	const parent = posix.dirname(posix.dirname(first));
	const key = `${worktree}\0${parent}\0${paths.length > SMALL_LISTING_LIMIT}`;
	const batch = pending.get(key);
	if (batch && batch.requests < MAX_REQUESTS && fitsGroup(batch.paths, paths)) {
		batch.requests++;
		for (const path of paths) batch.paths.add(path);
		return (await batch.result)(paths);
	}

	const group = new Set(paths);
	const result = setImmediate().then(() => {
		if (pending.get(key)?.paths === group) pending.delete(key);
		if (group.size === paths.length) {
			const single = ignoredPaths(worktree, paths);
			return () => single;
		}
		return prepareSiblingIgnores(worktree, [...group]);
	});
	pending.set(key, { paths: group, result, requests: 1 });
	return (await result)(paths);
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
