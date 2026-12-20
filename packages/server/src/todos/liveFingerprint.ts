import { createHash } from "node:crypto";
import {
	type BigIntStats,
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readlinkSync,
	readSync,
	realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { CodedError } from "@thinkrail/shared/codedError";
import type { Todo } from "pi-todos/core";

const MAX_PATHS = 512;
const MAX_MIB = 32;
const digests = new Map<string, { stamp: string; digest: string }>();

function stamp(stat: BigIntStats): string {
	return `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function fileDigest(path: string, stat: BigIntStats): string {
	const version = stamp(stat);
	const cached = digests.get(path);
	if (cached?.stamp === version) return cached.digest;
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		if (stamp(fstatSync(fd, { bigint: true })) !== version) throw new Error("File changed");
		const hash = createHash("sha256");
		let remaining = Number(stat.size);
		const chunk = Buffer.allocUnsafe(Math.min(remaining, 64 * 1024));
		while (remaining) {
			const count = readSync(fd, chunk, 0, Math.min(remaining, chunk.length), null);
			if (!count) throw new Error("File truncated");
			hash.update(chunk.subarray(0, count));
			remaining -= count;
		}
		if (stamp(fstatSync(fd, { bigint: true })) !== version) throw new Error("File changed");
		const digest = hash.digest("hex");
		if (digests.size >= 2 * MAX_PATHS) digests.clear();
		digests.set(path, { stamp: version, digest });
		return digest;
	} finally {
		closeSync(fd);
	}
}

function liveEntry(base: string, abs: string): BigIntStats | undefined {
	try {
		return lstatSync(abs, { bigint: true, throwIfNoEntry: false });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOTDIR") throw err;
		// A regular file replacing a directory deletes its descendants. Don't infer that
		// from ENOTDIR alone: a symlink to a file or a special entry can cause it too.
		let parent = base;
		for (const part of relative(base, dirname(abs)).split(sep)) {
			parent = join(parent, part);
			const stat = lstatSync(parent);
			if (stat.isFile()) return undefined;
			if (!stat.isDirectory()) break;
		}
		throw err;
	}
}

export const NO_LIVE_PATHS = "none";

export function liveIdentity(
	previous: string | undefined,
	current: string | null,
	required = false,
) {
	if (current === null || (previous === undefined && current !== NO_LIVE_PATHS)) {
		if (required) throw snapshotUnavailable();
		return "unknown";
	}
	return (previous ?? NO_LIVE_PATHS) === current ? "unchanged" : "changed";
}

export function liveFingerprint(root: string, item: Todo, retry = true): string | null {
	const paths = new Set<string>();
	for (const a of item.artifacts ?? []) {
		if (a.kind === "change" && a.path) paths.add(a.path);
		if (paths.size > MAX_PATHS) return null;
	}
	if (!paths.size) return NO_LIVE_PATHS;
	try {
		const base = realpathSync(root);
		const hash = createHash("sha256");
		let remaining = MAX_MIB * 1024 * 1024;
		for (const path of [...paths].sort()) {
			if (isAbsolute(path) || path.split(/[\\/]/).includes("..")) return null;
			const abs = join(base, path);
			const stat = liveEntry(base, abs);
			hash.update(JSON.stringify(path));
			if (stat && realpathSync(dirname(abs)) !== dirname(abs)) return null;
			if (
				!stat ||
				(stat.isDirectory() && !lstatSync(join(abs, ".git"), { throwIfNoEntry: false }))
			) {
				hash.update("missing");
				continue;
			}
			remaining -= Number(stat.size);
			if (remaining < 0) return null;
			if (stat.isSymbolicLink()) {
				hash.update("120000").update(
					createHash("sha256")
						.update(readlinkSync(abs, { encoding: "buffer" }))
						.digest(),
				);
			} else if (stat.isFile()) {
				hash.update(stat.mode & 0o100n ? "100755" : "100644").update(fileDigest(abs, stat));
			} else return null;
		}
		return hash.digest("hex");
	} catch {
		return retry ? liveFingerprint(root, item, false) : null;
	}
}

export function snapshotFingerprint(root: string, item: Todo): string {
	const fingerprint = liveFingerprint(root, item);
	if (fingerprint === null) throw snapshotUnavailable();
	return fingerprint;
}

function snapshotUnavailable() {
	return new CodedError(
		"RESOURCE_UNAVAILABLE",
		`Cannot snapshot this step’s changes for review. Check that the files are readable and that the step covers at most ${MAX_PATHS} paths and ${MAX_MIB} MiB.`,
		{ reason: "review-snapshot", params: { paths: MAX_PATHS, mib: MAX_MIB } },
	);
}
