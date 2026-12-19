import { readFileSync } from "node:fs";

export function readSidecar(path: string): string | undefined {
	for (let attempt = 0; ; attempt++) {
		try {
			return readFileSync(path, "utf8");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			if (attempt > 0) throw err;
		}
	}
}
