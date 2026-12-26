import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let open: { dir: string; outer: string | undefined } | undefined;

export function openDataDir(
	prefix: string,
	resolve: (path: string) => string = (path) => path,
): string {
	const outer = open ? open.outer : process.env.THINKRAIL_DATA_DIR;
	const dir = resolve(mkdtempSync(join(tmpdir(), prefix)));
	open = { dir, outer };
	process.env.THINKRAIL_DATA_DIR = dir;
	return dir;
}

export function closeDataDir(): void {
	if (!open) return;
	rmSync(open.dir, { recursive: true, force: true });
	if (open.outer === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = open.outer;
	open = undefined;
}
