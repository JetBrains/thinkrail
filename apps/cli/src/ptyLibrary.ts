import { dlopen } from "bun:ffi";
import { randomUUID } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const GROUP_OR_OTHERS_WRITE = 0o022;
const GROUP_OR_OTHERS_ENTER = 0o011;
const STICKY = 0o1000;
const ROOT = 0;

const withParents = (path: string): string[] =>
	dirname(path) === path ? [path] : [path, ...withParents(dirname(path))];

/**
 * Whether only `uid` and root can change what this path names. Who is in a group cannot be told from its id, so a
 * folder a group may write to counts only below one that lets nobody else through.
 */
function isPrivateTo(path: string, uid: number): boolean {
	let closedAbove = false;
	return withParents(path)
		.reverse()
		.every((name) => {
			const stats = lstatSync(name);
			const { uid: owner, mode } = stats;
			if (owner !== uid && owner !== ROOT) return false;
			const isFolder = stats.isDirectory();
			const kept = closedAbove || (mode & GROUP_OR_OTHERS_WRITE) === 0;
			closedAbove ||= isFolder && (mode & GROUP_OR_OTHERS_ENTER) === 0;
			return kept || (isFolder && (mode & STICKY) !== 0);
		});
}

function holds(path: string, bytes: Uint8Array): boolean {
	try {
		return readFileSync(path).equals(bytes);
	} catch {
		return false;
	}
}

function loads(path: string): boolean {
	try {
		dlopen(path, { bun_pty_get_pid: { args: ["i32"], returns: "i32" } }).close();
		return true;
	} catch {
		return false;
	}
}

function publish(path: string, bytes: Uint8Array): void {
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
		renameSync(temporary, path);
	} finally {
		rmSync(temporary, { force: true });
	}
}

/**
 * Writes the terminal library under `root` and answers its path, or null when it cannot run from there (a disk mounted
 * noexec) or another user of this machine could replace it, so the caller leaves the choice of a folder to Bun.
 */
export function stagePtyLibrary(
	library: { readonly name: string; readonly version: string; readonly bytes: Uint8Array },
	root: string,
	uid = process.getuid?.() ?? ROOT,
): string | null {
	const dir = join(root, "pty", library.version);
	const path = join(dir, library.name);
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (!holds(path, library.bytes) || !isPrivateTo(realpathSync(path), uid))
			publish(path, library.bytes);
		const real = realpathSync(path);
		return isPrivateTo(real, uid) && loads(real) ? real : null;
	} catch {
		return null;
	}
}
