import { createHash, hash as hashBytes } from "node:crypto";
import * as fs from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { CodedError } from "@thinkrail/shared/codedError";
import type { Todo } from "pi-todos/core";

const MAX_PATHS = 512;
const MAX_MIB = 32;
const digests = new Map<string, { stamp: string; digest: string }>();

// Digest reads are synchronous; reuse one bounded buffer across the whole plan.
const chunk = Buffer.allocUnsafe(64 * 1024);

function stamp(stat: fs.BigIntStats): string {
	return `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function fileDigest(path: string, stat: fs.BigIntStats): string {
	const version = stamp(stat);
	const cached = digests.get(path);
	if (cached?.stamp === version) return cached.digest;
	const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
	const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
	try {
		if (stamp(fs.fstatSync(fd, { bigint: true })) !== version) throw new Error("File changed");
		const hash = createHash("sha256");
		let remaining = Number(stat.size);
		while (remaining) {
			const count = fs.readSync(fd, chunk, 0, Math.min(remaining, chunk.length), null);
			if (!count) throw new Error("File truncated");
			hash.update(chunk.subarray(0, count));
			remaining -= count;
		}
		if (stamp(fs.fstatSync(fd, { bigint: true })) !== version) throw new Error("File changed");
		const digest = hash.digest("hex");
		if (digests.size >= 2 * MAX_PATHS) digests.clear();
		digests.set(path, { stamp: version, digest });
		return digest;
	} finally {
		fs.closeSync(fd);
	}
}

function liveEntry(base: string, abs: string): fs.BigIntStats | undefined {
	// ENOENT can also mean a dangling ancestor link. Check each prefix before
	// treating a missing entry or a directory replaced by a file as a deletion.
	let parent = base;
	for (const part of relative(base, abs).split(sep).slice(0, -1)) {
		parent = join(parent, part);
		const stat = fs.lstatSync(parent, { throwIfNoEntry: false });
		if (!stat || stat.isFile()) return undefined;
		if (!stat.isDirectory() || fs.lstatSync(join(parent, ".git"), { throwIfNoEntry: false }))
			throw new Error("Unsafe review path");
	}
	return fs.lstatSync(abs, { bigint: true, throwIfNoEntry: false });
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
		const base = fs.realpathSync(root);
		const hash = createHash("sha256");
		let remaining = MAX_MIB * 1024 * 1024;
		for (const path of [...paths].sort()) {
			if (isAbsolute(path) || path.split(/[\\/]/).includes("..")) return null;
			const abs = join(base, path);
			const stat = liveEntry(base, abs);
			hash.update(JSON.stringify(path));
			if (stat && fs.realpathSync(dirname(abs)) !== dirname(abs)) return null;
			if (
				!stat ||
				(stat.isDirectory() && !fs.lstatSync(join(abs, ".git"), { throwIfNoEntry: false }))
			) {
				hash.update("missing");
				continue;
			}
			remaining -= Number(stat.size);
			if (remaining < 0) return null;
			if (stat.isSymbolicLink()) {
				const target = fs.readlinkSync(abs, { encoding: "buffer" });
				hash.update("120000").update(hashBytes("sha256", target, "buffer"));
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
