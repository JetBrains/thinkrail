import { createHash } from "node:crypto";
import {
	closeSync,
	lstatSync,
	openSync,
	readSync,
	renameSync,
	rmSync,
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

export class EmptyTranscriptError extends Error {}

// The buffer is reused. Consume each chunk before requesting the next one.
function* transcriptChunks(path: string, mode: "r" | "r+"): Generator<Buffer> {
	const buffer = Buffer.allocUnsafe(64 * 1024);
	const fd = openSync(path, mode);
	try {
		let bytes = 0;
		for (;;) {
			const count = readSync(fd, buffer, 0, buffer.length, null);
			if (!count) break;
			bytes += count;
			yield buffer.subarray(0, count);
		}
		if (!bytes) throw new EmptyTranscriptError(`Empty session transcript: ${path}`);
	} finally {
		closeSync(fd);
	}
}

// Pi assigns random IDs when migrating a linear v1 transcript. Persist the complete migration
// once so later cold reads and writable attachments use the same run and completion IDs.
function persistLegacyEntryIds(path: string, original: string, manager: SessionManager): void {
	const file = lstatSync(path);
	if (!file.isFile() || file.nlink !== 1)
		throw new Error(`Cannot migrate linked transcript: ${path}`);
	// Rename only checks the directory. Require permission to update the source without truncating it.
	if ((file.mode & 0o222) === 0) throw new Error(`Cannot migrate read-only transcript: ${path}`);
	const temporary = join(dirname(path), `.${crypto.randomUUID()}.tmp`);
	try {
		const output = openSync(temporary, "wx", file.mode & 0o777);
		try {
			writeFileSync(output, `${JSON.stringify(manager.getHeader())}\n`);
			for (const entry of manager.getEntries()) writeFileSync(output, `${JSON.stringify(entry)}\n`);
		} finally {
			closeSync(output);
		}
		const current = createHash("sha256");
		for (const chunk of transcriptChunks(path, "r+")) current.update(chunk);
		if (current.digest("hex") !== original)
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
	for (const chunk of transcriptChunks(info.path, "r")) {
		if (!entries.length || needsIds) original.update(chunk);
		const text = decoder.write(chunk);
		const end = text.lastIndexOf("\n");
		if (end === -1) {
			pending += text;
			continue;
		}
		parse(pending + text.slice(0, end));
		pending = text.slice(end + 1);
	}
	parse(pending + decoder.end());
	if (!entries.length) throw new Error(`Session transcript is malformed: ${info.path}`);
	const manager = SessionManager.inMemory(info.cwd, undefined, entries);
	if (needsIds) persistLegacyEntryIds(info.path, original.digest("hex"), manager);
	return manager;
}
