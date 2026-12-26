import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { WORKSPACE_CONTEXT_DIR } from "@thinkrail/shared/paths";
import { resolvePiPath } from "../piPaths";

export const ARTIFACTS_SECTION = "thinkrail-artifacts";

export const ARTIFACTS_RULE = [
	`By default, keep everything you produce for the user in this workspace's \`${WORKSPACE_CONTEXT_DIR}/\` folder: reports, notes, plans, mockups, screenshots, generated images, exported data and any other output that is not project code. It stays out of git, and the user finds it in the Artifacts tab.`,
	"- If the user explicitly requests another persistent path or directory, use that destination, including outside the workspace. If it is outside the artifacts folder, link its actual path in your final message; do not copy it into the artifacts folder just to publish it to Outputs.",
	"- Never create such output in /tmp or another temporary folder: it disappears there and the user never sees it. Editing an existing file there that the user points you to is fine.",
	`- Never delete or move files out of \`${WORKSPACE_CONTEXT_DIR}/\`; only the user removes artifacts. Update a file in place rather than replacing it.`,
	"- When you hand off, link each result you made for the user (the files they should open) by its path in your final message, so the Artifacts tab can tell your results from your working files.",
	"- Keep scratch work — scripts, intermediate renders, downloaded or generated data — in a `_`-prefixed folder next to the result it serves (for example `_work/`).",
].join("\n");

export function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function realish(path: string): string {
	const missing: string[] = [];
	let cursor = path;
	while (!lstatSync(cursor, { throwIfNoEntry: false })) {
		const parent = dirname(cursor);
		if (parent === cursor) return path;
		missing.unshift(basename(cursor));
		cursor = parent;
	}
	try {
		return join(realpathSync(cursor), ...missing);
	} catch {
		return path;
	}
}

function temporaryRoots(): string[] {
	const roots = new Set<string>(["/tmp", "/var/tmp", tmpdir()]);
	for (const name of ["TMPDIR", "TEMP", "TMP"]) {
		const value = process.env[name];
		if (value && isAbsolute(value)) roots.add(value);
	}
	for (const root of [...roots]) roots.add(realish(root));
	return [...roots];
}

/** Whether a tool's path argument names a place inside the session's folder, the way pi's tools read it. */
export function isInsideWorkspace(path: string, cwd: string): boolean {
	try {
		return inside(realish(cwd), realish(resolvePiPath(path, cwd)));
	} catch {
		return false;
	}
}

const HOST_LOADED_FOLDERS = new Set([".pi", ".agents", ".git", ".husky"]);

/** Whether the path is, or sits in, a folder of the session's workspace that the host or git loads code from. */
export function isHostLoadedPath(path: string, cwd: string): boolean {
	const target = resolvePiPath(path, cwd);
	return [relative(cwd, target), relative(realish(cwd), realish(target))].some((rel) =>
		rel
			.split(/[\\/]/)
			.some((name) => HOST_LOADED_FOLDERS.has(name.toLowerCase().replace(/[. ]+$/, ""))),
	);
}

export function temporaryWriteTarget(path: string, cwd: string): string | null {
	let target: string;
	try {
		target = resolvePiPath(path, cwd);
	} catch {
		return null;
	}
	const real = realish(target);
	if (inside(realish(cwd), real)) return null;
	return temporaryRoots().some((root) => inside(root, target) || inside(root, real))
		? target
		: null;
}

export const artifactsGuard: ExtensionFactory = (pi) => {
	pi.on("before_agent_start", (event) => {
		event.systemPromptOptions.sections[ARTIFACTS_SECTION] = ARTIFACTS_RULE;
	});
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "write") return undefined;
		const path = event.input.path;
		if (typeof path !== "string") return undefined;
		const target = temporaryWriteTarget(path, ctx.cwd);
		if (!target || lstatSync(target, { throwIfNoEntry: false })) return undefined;
		return {
			block: true,
			reason: `${path} is in a temporary folder, where files disappear and the user never sees them. Write it inside the workspace under ${WORKSPACE_CONTEXT_DIR}/ instead (for example ${WORKSPACE_CONTEXT_DIR}/${basename(path)}).`,
		};
	});
};
