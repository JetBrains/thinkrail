import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function normalizePiPath(input: string, home = homedir()): string {
	const windows = process.platform === "win32";
	if (windows && !input.includes("\\")) {
		const drive = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(input);
		if (drive?.[1]) return `${drive[1].toUpperCase()}:\\${(drive[2] ?? "").replaceAll("/", "\\")}`;
	}
	if (input === "~") return home;
	if (input.startsWith("~/") || (windows && input.startsWith("~\\")))
		return join(home, input.slice(2));
	return input.startsWith("file://") ? fileURLToPath(input) : input;
}

export function resolvePiPath(input: string, cwd: string, home?: string): string {
	const path = normalizePiPath(input, home);
	return isAbsolute(path) ? resolve(path) : resolve(normalizePiPath(cwd), path);
}

function variants(path: string): string[] {
	const nfd = path.normalize("NFD");
	return [
		path,
		path.replace(/ (AM|PM)\./gi, "\u202f$1."),
		nfd,
		path.replaceAll("'", "’"),
		nfd.replaceAll("'", "’"),
	];
}

export function resolvePiReadPath(input: string, cwd: string): string {
	const path = input.startsWith("file://") ? fileURLToPath(input) : input;
	const plain = path.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
	const spellings = new Set(variants(path));
	if (plain !== path) for (const variant of variants(plain)) spellings.add(variant);
	if (spellings.size === 1) return resolvePiPath(path, cwd);
	for (const spelling of spellings) {
		const candidate = resolvePiPath(spelling, cwd);
		try {
			lstatSync(candidate);
			return candidate;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return candidate;
		}
	}
	return resolvePiPath(path, cwd);
}
