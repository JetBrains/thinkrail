import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { inside } from "./artifactsGuard";

export interface InstructionFile {
	path: string;
	content: string;
}

function realPath(path: string): string | null {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}

function checkoutOf(cwd: string): string {
	for (let dir = cwd; ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".git"))) return dir;
		if (dirname(dir) === dir) return cwd;
	}
}

/** The Git folder every checkout of the repository shares, or null outside one. */
function repositoryOf(folder: string): string | null {
	const checkout = checkoutOf(folder);
	const git = join(checkout, ".git");
	try {
		if (statSync(git).isDirectory()) return realPath(git);
		const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, "utf8"))?.[1];
		if (!pointer) return null;
		const gitDir = resolve(checkout, pointer.trim());
		const shared = join(gitDir, "commondir");
		return realPath(
			existsSync(shared) ? resolve(gitDir, readFileSync(shared, "utf8").trim()) : gitDir,
		);
	} catch {
		return null;
	}
}

const INSTRUCTION_NAMES = [
	"AGENTS.override.md",
	"AGENTS.md",
	"AGENTS.MD",
	"CLAUDE.md",
	"CLAUDE.MD",
];

/** The instruction files without the project's links out of the project (agent SPEC § Shared chats). */
export function withoutLinksOutside(
	files: readonly InstructionFile[],
	cwd: string,
	agentDir: string,
): InstructionFile[] {
	const folder = realPath(cwd) ?? cwd;
	const repository = repositoryOf(folder);
	const inProject = (dir: string): boolean =>
		inside(folder, dir) || (repository !== null && repositoryOf(dir) === repository);
	const ownFolder = realPath(agentDir);
	const mayRead = (path: string, target: string | null): boolean => {
		const from = realPath(dirname(path));
		if (!from || from === ownFolder || !inProject(from)) return true;
		if (!target) return false;
		return (
			inside(folder, target) ||
			(extname(target).toLowerCase() === ".md" && inProject(dirname(target)))
		);
	};
	/** The person's own file above the project that pi took the link for, so it was not listed itself. */
	const ownAbove = (target: string): string | null => {
		for (let dir = dirname(folder); ; dir = dirname(dir)) {
			const own = INSTRUCTION_NAMES.map((name) => join(dir, name)).find(
				(path) => realPath(path) === target,
			);
			if (own && !inProject(dir)) return own;
			if (dirname(dir) === dir) return null;
		}
	};
	return files.flatMap((file) => {
		const target = realPath(file.path);
		if (mayRead(file.path, target)) return [file];
		const path = target && ownAbove(target);
		return path ? [{ ...file, path }] : [];
	});
}

const SECTION = "project_context";

function rendered(files: readonly InstructionFile[]): string {
	const text = [
		"Project-specific instructions and guidelines:",
		...files.map(
			({ path, content }) =>
				`<project_instructions path="${path}">\n${content}\n</project_instructions>`,
		),
	].join("\n\n");
	return `<${SECTION}>\n${text}\n</${SECTION}>`;
}

/** The request with only these instruction files, also where an earlier prompt in it had others. */
export function withInstructions(
	messages: ContextWithSystemEvent["messages"],
	files: readonly InstructionFile[],
): ContextWithSystemEvent["messages"] {
	let placed = files.length === 0;
	return messages.map((message) => {
		if (message.role !== "system" || message.sections?.[SECTION] === undefined) return message;
		const sections = { ...message.sections };
		if (placed || sections[SECTION] === null) delete sections[SECTION];
		else {
			sections[SECTION] = rendered(files);
			placed = true;
		}
		return { ...message, sections };
	});
}
