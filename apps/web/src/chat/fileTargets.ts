import { confirmedEditPath, type GitDiffScope } from "@thinkrail/contracts";
import { strArg, type ToolStatus } from "@thinkrail/extension-api/web";
import { isAbsolutePath, normalizePath, projectRelativePath } from "@/lib";

const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_ABSOLUTE_PATH = /^[A-Za-z]:[\\/]/;

export type OpenChatFile = (path: string, line?: number) => void;
export type OpenChanges = (scope: GitDiffScope | null, path: string | null) => void;

export type RevealRoute = "changes-screen" | "changes-panel" | "tool-panel" | "none";

/** Where a turn chip goes. A host with a Changes screen and no side panels (the phone) opens only changes. */
export function revealRoute(
	tool: "specs" | "changes" | "artifacts",
	hasChangesScreen: boolean,
): RevealRoute {
	if (tool === "changes") return hasChangesScreen ? "changes-screen" : "changes-panel";
	return hasChangesScreen ? "none" : "tool-panel";
}

export function hasUriScheme(value: string): boolean {
	return URI_SCHEME.test(value);
}

export function mentionLookup(query: string): { dir: string; prefix: string } {
	const path = normalizePath(query);
	const slash = path.lastIndexOf("/");
	return slash >= 0
		? { dir: path.slice(0, slash), prefix: path.slice(slash + 1).toLowerCase() }
		: { dir: "", prefix: path.toLowerCase() };
}

export function editFilePath(
	args: Record<string, unknown>,
	result: unknown,
	status: ToolStatus | undefined,
): string {
	const confirmed =
		status === "done" && result && typeof result === "object" && "details" in result
			? confirmedEditPath(result.details)
			: undefined;
	return confirmed ?? strArg(args, "path");
}

export function isWindowsAbsolutePath(value: string): boolean {
	return WINDOWS_ABSOLUTE_PATH.test(value);
}

export function workspaceFileTarget(
	path: string,
	workspaceRoot?: string | undefined,
): string | null {
	if (!path.trim()) return null;
	if (!isAbsolutePath(path) && hasUriScheme(path)) return null;
	const relative = projectRelativePath(path, workspaceRoot);
	if (!relative || isAbsolutePath(relative) || relative === ".." || relative.startsWith("../")) {
		return null;
	}
	return relative;
}
