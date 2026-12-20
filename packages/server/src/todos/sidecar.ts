import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function retry<T>(operation: () => T): T {
	try {
		return operation();
	} catch {
		return operation();
	}
}

export function readOptional<T>(read: () => T): T | undefined {
	return retry(() => {
		try {
			return read();
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			return undefined;
		}
	});
}

export function strings(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((s) => typeof s === "string");
}

export function readSidecar(path: string): string | undefined {
	return readOptional(() => readFileSync(path, "utf8"));
}

export function writeSidecar(path: string, file?: object): void {
	if (!file) {
		rmSync(path, { force: true });
		return;
	}
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(file)}\n`, "utf8");
	renameSync(tmp, path);
}

// Apply missed item transitions to a fresh snapshot. Forget no-ops now and the
// rest only after a successful atomic write, never on a failed retry.
export class PendingEdits<T> extends Map<string, Map<string, T>> {
	remember(path: string, id: string, edit: T): void {
		const edits = this.get(path);
		if (edits) edits.set(id, edit);
		else this.set(path, new Map([[id, edit]]));
	}

	replay(path: string, apply: (id: string, edit: T) => boolean): boolean {
		const edits = this.get(path);
		if (!edits) return false;
		for (const [id, edit] of edits) if (!apply(id, edit)) edits.delete(id);
		if (!edits.size) this.delete(path);
		return edits.size > 0;
	}
}
