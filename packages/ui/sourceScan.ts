import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));

export function webSourceRoots(...extraRoots: string[]): string[] {
	const extensions = join(ROOT, "thinkrail-extensions");
	return [
		join(ROOT, "apps/web/src"),
		join(ROOT, "packages/ui"),
		...extraRoots.map((root) => join(ROOT, root)),
		...readdirSync(extensions, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => join(extensions, entry.name, "web"))
			.filter((path) => existsSync(path)),
	];
}

export function sourceFiles(dir: string, pattern: RegExp): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		if (entry === "node_modules") continue;
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) {
			out.push(...sourceFiles(path, pattern));
			continue;
		}
		if (pattern.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(path);
	}
	return out;
}
