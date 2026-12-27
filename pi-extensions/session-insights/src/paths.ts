import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

/** A drive letter (`C:`, `C:\`) or a UNC share (`\\server\share`): a path written on Windows. */
const WINDOWS_PATH = /^(?:[A-Za-z]:(?:[\\/]|$)|\\\\[^\\/])/;
const DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/;
const ROOT_RELATIVE = /^[\\/](?![\\/])/;

export function isWindowsPath(path: string): boolean {
	return WINDOWS_PATH.test(path);
}

/**
 * How one session's paths resolve: against its folder, in that folder's own flavor (`path.win32` for a
 * Windows folder, else `path.posix`; never the host's), case-insensitively on Windows.
 */
export interface WorkspacePaths {
	/** The session's folder, normalized, without a trailing separator; `null` when the header has none. */
	root: string | null;
	windows: boolean;
	/** Windows: the first spelling of each case-folded key, so one file keeps one key in a session. */
	spellings: Map<string, string>;
}

export function workspacePaths(cwd: string | null): WorkspacePaths {
	const windows = cwd !== null && isWindowsPath(cwd);
	const root = cwd
		? windows
			? win32.normalize(cwd).replace(/\\+$/, "")
			: posix.normalize(cwd).replace(/\/+$/, "")
		: null;
	return { root, windows, spellings: new Map() };
}

/** A file path as a session's matrix keys it: `relative` (POSIX) inside the session's folder, else `null`. */
export interface ResolvedPath {
	relative: string | null;
	/** The path as written, normalized in the session's flavor (Windows keys keep their first spelling). */
	written: string;
}

function canonical(paths: WorkspacePaths, key: string): string {
	if (!paths.windows) return key;
	const folded = key.toLowerCase();
	const first = paths.spellings.get(folded);
	if (first !== undefined) return first;
	paths.spellings.set(folded, key);
	return key;
}

function windowsAbsolute(path: string, root: string | null): string | null {
	const base = root === null ? null : `${root}\\`;
	if (DRIVE_RELATIVE.test(path)) {
		const drive = path.slice(0, 2);
		return base?.toLowerCase().startsWith(drive.toLowerCase())
			? win32.join(base, path.slice(2))
			: win32.normalize(`${drive}\\${path.slice(2)}`);
	}
	if (ROOT_RELATIVE.test(path))
		return base ? win32.normalize(`${win32.parse(base).root}${path.slice(1)}`) : null;
	if (win32.isAbsolute(path)) return win32.normalize(path);
	return base ? win32.join(base, path) : null;
}

function insideOf(relative: string, separator: string): string | null {
	const normal = relative.startsWith(`.${separator}`) ? relative.slice(2) : relative;
	if (!normal || normal === ".") return null;
	return normal === ".." || normal.startsWith(`..${separator}`) ? null : normal;
}

export function toolPath(raw: string, paths: WorkspacePaths): string | null {
	if (raw.startsWith("file://")) {
		try {
			return fileURLToPath(raw, { windows: paths.windows });
		} catch {
			return null;
		}
	}
	if (paths.windows && !raw.includes("\\")) {
		const drive = raw.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
		if (drive?.[1]) return `${drive[1].toUpperCase()}:\\${drive[2]?.replaceAll("/", "\\") ?? ""}`;
	}
	return raw;
}

export function resolvePath(raw: string, paths: WorkspacePaths): ResolvedPath {
	const { root } = paths;
	const path = toolPath(raw, paths);
	if (
		path === null ||
		path === "~" ||
		path.startsWith("~/") ||
		(paths.windows && path.startsWith("~\\"))
	)
		return { relative: null, written: canonical(paths, raw) };
	if (!paths.windows) {
		if (root !== null && (root === "" || posix.isAbsolute(root))) {
			const absolute = posix.resolve(root || "/", path);
			const relative = absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : "";
			return { relative: insideOf(relative, "/"), written: path };
		}
		return {
			relative: posix.isAbsolute(path) ? null : insideOf(posix.normalize(path), "/"),
			written: path,
		};
	}
	const absolute = windowsAbsolute(path, root);
	if (absolute === null) {
		const relative = insideOf(win32.normalize(path), "\\");
		return relative
			? { relative: canonical(paths, relative.replaceAll("\\", "/")), written: path }
			: { relative: null, written: canonical(paths, win32.normalize(path)) };
	}
	const prefix = root === null ? null : `${root}\\`;
	if (
		prefix &&
		absolute.length > prefix.length &&
		absolute.toLowerCase().startsWith(prefix.toLowerCase())
	)
		return {
			relative: canonical(paths, absolute.slice(prefix.length).replaceAll("\\", "/")),
			written: absolute,
		};
	return { relative: null, written: canonical(paths, absolute) };
}

/** `path` with Windows separators as `/` in a Windows session, for matching a file name pattern. */
export function slashed(path: string, paths: WorkspacePaths): string {
	return paths.windows ? path.replaceAll("\\", "/") : path;
}

export function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PATH_CHAR = String.raw`[^\\/\s"'<>|:*?]`;

/**
 * Rewrites `folder` (a session's cwd) as `to` in a text: as written on POSIX; on Windows in any case and
 * with either separator, the path after it turned to `/` separators.
 */
export function folderRewriter(folder: string, to: string): (text: string) => string {
	if (!folder) return (text) => text;
	if (!isWindowsPath(folder)) return (text) => text.split(folder).join(to);
	const segments = folder
		.split(/[\\/]+/)
		.filter(Boolean)
		.map(escapeRegExp);
	const prefix = folder.startsWith("\\\\") ? String.raw`[\\/]{2}` : "";
	const pattern = new RegExp(
		`${prefix}${segments.join(String.raw`[\\/]+`)}(?!${PATH_CHAR})((?:[\\\\/]+${PATH_CHAR}*)*)`,
		"gi",
	);
	return (text) =>
		text.replace(pattern, (_, tail: string) => `${to}${tail.replace(/[\\/]+/g, "/")}`);
}
