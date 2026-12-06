import {
	closeSync,
	constants,
	type Dirent,
	fstatSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	readSync,
	realpathSync,
	statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FileNode, ResourceMeta } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { loadWorkspaces } from "../persistence";
import { decodeText, resourceMeta } from "./content";

function isContained(root: string, candidate: string): boolean {
	const rel = relative(root, candidate);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function posixRelative(root: string, abs: string): string {
	return relative(root, abs).split(sep).join("/");
}

export function workspaceRelativePath(root: string, path: string): string | null {
	const base = resolve(root);
	const abs = resolve(base, path);
	return isContained(base, abs) ? posixRelative(base, abs) : null;
}

function isGitMetadataPath(root: string, candidate: string): boolean {
	return relative(root, candidate).split(sep).includes(".git");
}

// NTFS reaches one directory through other spellings (.GIT, GIT~1). For a path that is already
// symlink-resolved, compare the on-disk spelling too; a link is never judged by its target.
function isGitAliasPath(realRoot: string, real: string): boolean {
	if (typeof realpathSync.native !== "function") return false;
	try {
		return isGitMetadataPath(realpathSync.native(realRoot), realpathSync.native(real));
	} catch {
		return false;
	}
}

// An unfollowed leaf is validated as an entry: only a non-link can be a .git alias.
function isNonLinkGitAlias(root: string, abs: string): boolean {
	try {
		readlinkSync(abs);
		return false;
	} catch {
		return isGitAliasPath(realpathSync(root), abs);
	}
}

export function isWorktreeContent(realRoot: string, real: string): boolean {
	return (
		isContained(realRoot, real) &&
		!isGitMetadataPath(realRoot, real) &&
		!isGitAliasPath(realRoot, real)
	);
}

function containedRealPath(root: string, abs: string): string {
	const realRoot = realpathSync(root);
	const missing: string[] = [];
	let cursor = abs;
	while (true) {
		let real: string;
		try {
			real = realpathSync(cursor);
		} catch (error) {
			const code =
				typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
			if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
			const parent = dirname(cursor);
			if (parent === cursor) throw error;
			missing.unshift(basename(cursor));
			cursor = parent;
			continue;
		}
		if (!isContained(realRoot, real)) throw new Error("Path escapes the worktree");
		if (isGitMetadataPath(realRoot, real) || isGitAliasPath(realRoot, real)) {
			throw new Error("The .git directory is not readable");
		}
		return join(real, ...missing);
	}
}

function resolveUnderRoot(
	root: string,
	path: string,
	followLeaf: boolean,
): { abs: string; real: string } {
	const abs = resolve(root, path);
	if (!isContained(resolve(root), abs)) throw new Error("Path escapes the worktree");
	if (isGitMetadataPath(resolve(root), abs)) throw new Error("The .git directory is not readable");
	const real = containedRealPath(root, followLeaf ? abs : dirname(abs));
	if (!followLeaf && isNonLinkGitAlias(root, abs)) {
		throw new Error("The .git directory is not readable");
	}
	return { abs, real };
}

export function resolveInWorktree(
	workspaceId: string,
	path: string,
	followLeaf: boolean,
): { root: string; abs: string; real: string } {
	const ws = loadWorkspaces().find((workspace) => workspace.id === workspaceId);
	if (!ws) throw new Error(`Unknown workspace: ${workspaceId}`);
	return { root: ws.worktreePath, ...resolveUnderRoot(ws.worktreePath, path, followLeaf) };
}

export function readableFileSize(root: string, path: string): number | "missing" | null {
	try {
		const stats = statSync(resolveUnderRoot(root, path, true).abs);
		return stats.isFile() ? stats.size : "missing";
	} catch (error) {
		const code =
			typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
		return code === undefined || code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP"
			? "missing"
			: null;
	}
}

function entryKind(root: string, dir: string, entry: Dirent): FileNode["kind"] {
	if (entry.isDirectory()) return "dir";
	if (!entry.isSymbolicLink()) return "file";
	try {
		const target = join(dir, entry.name);
		if (!statSync(target).isDirectory()) return "file";
		return isContained(realpathSync(root), realpathSync(target)) ? "dir" : "file";
	} catch {
		return "file";
	}
}

export function worktreeEntryKind(root: string, path: string): FileNode["kind"] | null {
	try {
		const stats = statSync(resolveUnderRoot(root, path, true).real);
		if (stats.isDirectory()) return "dir";
		return stats.isFile() ? "file" : null;
	} catch {
		return null;
	}
}

export function readDir(workspaceId: string, path: string): FileNode[] {
	const { root, abs } = resolveInWorktree(workspaceId, path, true);

	return readdirSync(abs, { withFileTypes: true })
		.filter((entry) => entry.name !== ".git")
		.map(
			(entry): FileNode => ({
				path: posixRelative(root, join(abs, entry.name)),
				name: entry.name,
				kind: entryKind(root, abs, entry),
			}),
		)
		.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
}

const BOUNDED_READ_CHUNK = 64 * 1024;

function readBounded(fd: number, maxBytes: number): Uint8Array {
	if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
		throw new Error("maxBytes must be a non-negative integer");
	}
	const chunks: Buffer[] = [];
	let total = 0;
	while (true) {
		const chunk = Buffer.allocUnsafe(Math.min(BOUNDED_READ_CHUNK, maxBytes + 1 - total));
		const read = readSync(fd, chunk, 0, chunk.length, total);
		if (read === 0) break;
		chunks.push(chunk.subarray(0, read));
		total += read;
		if (total > maxBytes) {
			throw new CodedError("FILE_TOO_LARGE", "The file is larger than the read allows");
		}
	}
	return Buffer.concat(chunks, total);
}

export function readFile(
	workspaceId: string,
	path: string,
	options: { readonly maxBytes?: number } = {},
): { content: string; meta: ResourceMeta } {
	const { abs } = resolveInWorktree(workspaceId, path, true);
	const fd = openSync(
		abs,
		constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK),
	);
	let bytes: Uint8Array;
	try {
		if (!fstatSync(fd).isFile()) {
			throw new CodedError("RESOURCE_UNAVAILABLE", "The path is not a regular file");
		}
		bytes = options.maxBytes === undefined ? readFileSync(fd) : readBounded(fd, options.maxBytes);
	} finally {
		closeSync(fd);
	}
	const meta = resourceMeta(bytes, path);
	return { content: meta.text ? decodeText(bytes) : "", meta };
}

export function resolveWorktreeFile(workspaceId: string, path: string): string {
	return resolveInWorktree(workspaceId, path, true).abs;
}

export function resolveWorktreeEntry(
	workspaceId: string,
	path: string,
): { abs: string; parent: string } {
	const { abs, real } = resolveInWorktree(workspaceId, path, false);
	return { abs, parent: real };
}
