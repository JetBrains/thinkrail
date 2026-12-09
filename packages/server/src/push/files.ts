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
import { dirname, join } from "node:path";
import { dataDir } from "../persistence";

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;

type JsonFileRead = { found: false } | { found: true; value: unknown };

export function pushDir(): string {
	return join(dataDir(), "push");
}

export function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readJsonFile(path: string): JsonFileRead {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { found: false };
		throw error;
	}
	try {
		return { found: true, value: JSON.parse(text) };
	} catch {
		return { found: true, value: undefined };
	}
}

export function setAside(path: string): void {
	try {
		renameSync(path, `${path}.corrupt-${Date.now()}`);
	} catch {}
}

function publishPrivateJson<T>(target: string, value: unknown, publish: (temp: string) => T): T {
	mkdirSync(dirname(target), { recursive: true, mode: PRIVATE_DIR_MODE });
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		const fd = openSync(temporary, "wx", PRIVATE_FILE_MODE);
		try {
			fchmodSync(fd, PRIVATE_FILE_MODE);
			writeFileSync(fd, `${JSON.stringify(value, null, "\t")}\n`);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		return publish(temporary);
	} finally {
		rmSync(temporary, { force: true });
	}
}

export function replacePrivateJson(target: string, value: unknown): void {
	publishPrivateJson(target, value, (temporary) => renameSync(temporary, target));
}

/** `false` when `target` already exists: the file is never overwritten. */
export function createPrivateJson(target: string, value: unknown): boolean {
	return publishPrivateJson(target, value, (temporary) => {
		try {
			linkSync(temporary, target);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
			throw error;
		}
	});
}
