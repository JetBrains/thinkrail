import { randomUUID } from "node:crypto";
import {
	closeSync,
	fchmodSync,
	fsyncSync,
	linkSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

function publish<T>(path: string, text: string, mode: number, place: (temporary: string) => T): T {
	mkdirSync(dirname(path), { recursive: true, mode: DIR_MODE });
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		const fd = openSync(temporary, "wx", mode);
		try {
			fchmodSync(fd, mode);
			writeFileSync(fd, text);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		return place(temporary);
	} finally {
		rmSync(temporary, { force: true });
	}
}

export function writeSecretFile(path: string, text: string, mode = FILE_MODE): void {
	publish(path, text, mode, (temporary) => renameSync(temporary, path));
}

export function createSecretFile(path: string, text: string): boolean {
	return publish(path, text, FILE_MODE, (temporary) => {
		try {
			linkSync(temporary, path);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
			throw error;
		}
	});
}

/** The file's text, or null when it does not exist. */
export function readSecretFile(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}
