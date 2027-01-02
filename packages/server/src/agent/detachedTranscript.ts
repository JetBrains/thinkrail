import { createHash } from "node:crypto";
import {
	type BigIntStats,
	closeSync,
	fstatSync,
	lstatSync,
	openSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
	type FileEntry,
	parseSessionEntries,
	type SessionInfo,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { sameFile } from "./diskSessionCache";

export class EmptyTranscriptError extends Error {}

// Reuse a single buffer and validate the open file before accepting even a parsed prefix.
function readTranscript(
	path: string,
	mode: "r" | "r+",
	consume: (chunk: Buffer) => void,
): BigIntStats {
	const buffer = Buffer.allocUnsafe(64 * 1024);
	const fd = openSync(path, mode);
	try {
		const before = fstatSync(fd, { bigint: true });
		if (before.size === 0n) throw new EmptyTranscriptError(`Empty session transcript: ${path}`);
		let bytes = 0;
		for (;;) {
			const count = readSync(fd, buffer, 0, buffer.length, null);
			if (!count) break;
			bytes += count;
			consume(buffer.subarray(0, count));
		}
		const after = fstatSync(fd, { bigint: true });
		if (after.size === 0n) throw new EmptyTranscriptError(`Empty session transcript: ${path}`);
		if (BigInt(bytes) !== before.size || !sameFile(before, after))
			throw new Error(`Session transcript changed during read: ${path}`);
		return after;
	} finally {
		closeSync(fd);
	}
}

// Pi assigns random IDs when migrating a linear v1 transcript. Persist the complete migration
// once so later cold reads and writable attachments use the same run and completion IDs.
function persistLegacyEntryIds(
	path: string,
	stamp: BigIntStats,
	original: string,
	manager: SessionManager,
): void {
	const file = lstatSync(path, { bigint: true });
	if (!file.isFile() || file.nlink !== 1n)
		throw new Error(`Cannot migrate linked transcript: ${path}`);
	if (!sameFile(stamp, file))
		throw new Error(`Session transcript changed during migration: ${path}`);
	// Rename checks the directory. The r+ pass below also requires write access to the source.
	if ((file.mode & 0o222n) === 0n) throw new Error(`Cannot migrate read-only transcript: ${path}`);
	const temporary = join(dirname(path), `.${crypto.randomUUID()}.tmp`);
	try {
		const output = openSync(temporary, "wx", Number(file.mode & 0o777n));
		try {
			writeFileSync(output, `${JSON.stringify(manager.getHeader())}\n`);
			for (const entry of manager.getEntries()) writeFileSync(output, `${JSON.stringify(entry)}\n`);
		} finally {
			closeSync(output);
		}
		const current = createHash("sha256");
		const verified = readTranscript(path, "r+", (chunk) => current.update(chunk));
		const matches = current.digest("hex") === original && sameFile(stamp, verified);
		// The descriptor can still point to the old inode after a repair replaces the path.
		const target = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		if (!matches || !target?.isFile() || target.nlink !== 1n || !sameFile(verified, target))
			throw new Error(`Session transcript changed during migration: ${path}`);
		renameSync(temporary, path);
	} finally {
		rmSync(temporary, { force: true });
	}
}

/** Only for disk state projection. Pi's open() would initialize a concurrently emptied file. */
export function readSessionForState(info: SessionInfo): SessionManager {
	const entries: FileEntry[] = [];
	const decoder = new StringDecoder("utf8");
	const original = createHash("sha256");
	let needsIds = false;
	const parse = (text: string) => {
		for (const entry of parseSessionEntries(text)) {
			// The Pi file loader skips falsy values that the string parser retains.
			if (!entry) continue;
			if (!entries.length) {
				if (
					entry.type !== "session" ||
					typeof entry.id !== "string" ||
					entry.id !== info.id ||
					(entry.cwd ?? "") !== info.cwd
				) {
					throw new Error(`Session transcript changed or is malformed: ${info.path}`);
				}
				needsIds = (entry.version ?? 1) < 2;
			}
			// State needs tool IDs and response metadata, never the result body. Keep legacy
			// entries intact because their one-time migration writes the full transcript.
			if (!needsIds && entry.type === "message" && entry.message?.role === "toolResult") {
				entry.message.content = [];
			}
			entries.push(entry);
		}
	};
	let pending = "";
	const stamp = readTranscript(info.path, "r", (chunk) => {
		if (!entries.length || needsIds) original.update(chunk);
		const text = decoder.write(chunk);
		const end = text.lastIndexOf("\n");
		if (end === -1) {
			pending += text;
			return;
		}
		parse(pending + text.slice(0, end));
		pending = text.slice(end + 1);
	});
	parse(pending + decoder.end());
	if (!entries.length) throw new Error(`Session transcript is malformed: ${info.path}`);
	const manager = SessionManager.inMemory(info.cwd, undefined, entries);
	if (needsIds) persistLegacyEntryIds(info.path, stamp, original.digest("hex"), manager);
	else {
		const target = statSync(info.path, { bigint: true });
		if (target.size === 0n)
			throw new EmptyTranscriptError(`Empty session transcript: ${info.path}`);
		if (!sameFile(stamp, target))
			throw new Error(`Session transcript changed during read: ${info.path}`);
	}
	return manager;
}
