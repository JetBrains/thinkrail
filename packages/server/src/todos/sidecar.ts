import { readFileSync } from "node:fs";

export function readOptional<T>(read: () => T): T | undefined {
	for (let attempt = 0; ; attempt++) {
		try {
			return read();
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			if (attempt > 0) throw err;
		}
	}
}

export function readSidecar(path: string): string | undefined {
	return readOptional(() => readFileSync(path, "utf8"));
}
