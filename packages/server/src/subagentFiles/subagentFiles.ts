import { createHash } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	type Stats,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	type AgentDraft,
	type AgentFile,
	type AgentFileSource,
	type AgentListing,
	type AgentProblem,
	agentDefinitionDirs,
	agentNameProblem,
	authorAgentDefinition,
	BUILTIN_AGENTS,
	inspectAgentDefinition,
	listAgentDefinitions,
	MAX_AGENT_FILE_BYTES,
	TOO_LARGE_PROBLEM,
} from "pi-subagents";

export interface AgentDirs {
	personal: string;
	cwd?: string;
	/** `<cwd>/.pi/agents`, where new project agents go, then `<cwd>/.agents/agents`. */
	project: string[];
}

export function agentDirs(cwd?: string, agentDir: string = getAgentDir()): AgentDirs {
	const dirs = agentDefinitionDirs({
		cwd: cwd ?? agentDir,
		agentDir,
		includeProject: cwd !== undefined,
	});
	return {
		personal: dirs.find((dir) => dir.source === "personal")?.dir ?? join(agentDir, "agents"),
		...(cwd !== undefined ? { cwd } : {}),
		project: dirs.filter((dir) => dir.source === "project").map((dir) => dir.dir),
	};
}

export function agentVersion(markdown: string): string {
	return createHash("sha256").update(markdown).digest("hex");
}

function lstat(path: string): Stats | undefined {
	return lstatSync(path, { throwIfNoEntry: false });
}

function linkFree(cwd: string, dir: string): boolean {
	let current = cwd;
	for (const part of relative(cwd, dir).split(sep).filter(Boolean)) {
		current = join(current, part);
		const stats = lstat(current);
		if (stats === undefined) return true;
		if (!stats.isDirectory()) return false;
	}
	return true;
}

function unsafe(path: string): CodedError {
	return new CodedError(
		"AGENT_PATH_UNSAFE",
		`${path} is a link or outside the agent folders, so it is never read or written here`,
	);
}

interface Located {
	scope: AgentFileSource;
	path: string;
	dir: string;
}

function locate(dirs: AgentDirs, path: string): Located {
	const resolved = resolve(path);
	const dir = dirname(resolved);
	const name = basename(resolved);
	if (!name.endsWith(".md") || name.startsWith(".")) throw unsafe(path);
	if (dir === resolve(dirs.personal)) return { scope: "personal", path: resolved, dir };
	const project = dirs.project.find((candidate) => resolve(candidate) === dir);
	if (project === undefined || dirs.cwd === undefined || !linkFree(dirs.cwd, dir))
		throw unsafe(path);
	return { scope: "project", path: resolved, dir };
}

function readRegular(located: Located): { markdown?: string; problem?: AgentProblem } | undefined {
	const stats = located.scope === "project" ? lstat(located.path) : statOf(located.path);
	if (stats === undefined) return undefined;
	if (!stats.isFile()) throw unsafe(located.path);
	if (stats.size > MAX_AGENT_FILE_BYTES) return { problem: TOO_LARGE_PROBLEM };
	return { markdown: readFileSync(located.path, "utf8") };
}

function statOf(path: string): Stats | undefined {
	try {
		return statSync(path);
	} catch {
		return undefined;
	}
}

function readDir(dirs: AgentDirs, source: AgentFileSource, dir: string): AgentFile[] {
	if (source === "project" && (dirs.cwd === undefined || !linkFree(dirs.cwd, dir))) return [];
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names
		.filter((name) => name.endsWith(".md") && !name.startsWith("."))
		.sort()
		.flatMap((name): AgentFile[] => {
			const filePath = join(dir, name);
			try {
				const read = readRegular({ scope: source, path: filePath, dir });
				if (read === undefined) return [];
				return [
					{
						source,
						filePath,
						...(read.markdown !== undefined ? { markdown: read.markdown } : {}),
						...(read.problem ? { problem: read.problem } : {}),
					},
				];
			} catch {
				return [];
			}
		});
}

export function listAgents(dirs: AgentDirs): AgentListing[] {
	return listAgentDefinitions([
		...readDir(dirs, "personal", dirs.personal),
		...dirs.project.flatMap((dir) => readDir(dirs, "project", dir)),
	]);
}

export interface AgentFileRead {
	scope: AgentFileSource;
	path: string;
	markdown?: string;
	version?: string;
	problem?: AgentProblem;
}

export function readAgentFile(dirs: AgentDirs, path: string): AgentFileRead {
	const located = locate(dirs, path);
	const read = readRegular(located);
	if (read === undefined) throw changed(located.path, "no longer exists");
	return {
		scope: located.scope,
		path: located.path,
		...(read.markdown !== undefined
			? { markdown: read.markdown, version: agentVersion(read.markdown) }
			: {}),
		...(read.problem ? { problem: read.problem } : {}),
	};
}

function changed(path: string, reason: string): CodedError {
	return new CodedError("AGENT_CHANGED_ON_DISK", `${path} ${reason}`);
}

function readExpected(located: Located, expectedVersion: string | undefined) {
	const read = readRegular(located);
	if (read === undefined) throw changed(located.path, "no longer exists");
	if (
		expectedVersion !== undefined &&
		(read.markdown === undefined || agentVersion(read.markdown) !== expectedVersion)
	)
		throw changed(located.path, "changed on disk since it was opened");
	return read;
}

function problemText(problems: readonly AgentProblem[]): string {
	return problems.map((problem) => problem.message).join(" ");
}

export interface AgentSave {
	scope: AgentFileSource;
	draft: AgentDraft;
	/** The file being edited; absent creates `<name>.md` and refuses an existing one. */
	path?: string;
	expectedVersion?: string;
}

export interface AgentSaved {
	path: string;
	version: string;
	/** The name the file had before a rename. */
	renamedFrom?: string;
}

function takenName(dirs: AgentDirs, scope: AgentFileSource, name: string): string | undefined {
	if (BUILTIN_AGENTS.some((builtin) => builtin.name === name))
		return `a built-in agent is called "${name}"; duplicate it under another name instead`;
	if (scope !== "project") return undefined;
	const personal = listAgents({ ...dirs, project: [] }).find(
		(entry) => entry.source === "personal" && entry.name === name && entry.definition,
	);
	return personal
		? `a personal agent is called "${name}", so a project agent of that name would never load`
		: undefined;
}

function ensureDir(dirs: AgentDirs, scope: AgentFileSource, dir: string): void {
	const safe = () => scope !== "project" || (dirs.cwd !== undefined && linkFree(dirs.cwd, dir));
	if (!safe()) throw unsafe(dir);
	mkdirSync(dir, { recursive: true });
	if (!safe()) throw unsafe(dir);
}

function writeNew(path: string, markdown: string, name: string): void {
	try {
		writeFileSync(path, markdown, { flag: "wx" });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST")
			throw new CodedError("AGENT_EXISTS", `an agent file named "${name}.md" already exists`);
		throw err;
	}
}

export function saveAgentFile(dirs: AgentDirs, save: AgentSave): AgentSaved {
	const name = save.draft.name.trim();
	const existing = save.path === undefined ? undefined : locate(dirs, save.path);
	if (existing && existing.scope !== save.scope) throw unsafe(existing.path);
	const read = existing ? readExpected(existing, save.expectedVersion) : undefined;
	if (read?.problem) throw new CodedError("AGENT_INVALID", read.problem.message);
	const current = read?.markdown;
	const previousName =
		current === undefined ? undefined : inspectAgentDefinition(current).definition?.name;
	if (previousName !== name) {
		const format = agentNameProblem(name);
		if (format) throw new CodedError("AGENT_INVALID", format.message);
		const taken = takenName(dirs, save.scope, name);
		if (taken) throw new CodedError("AGENT_EXISTS", taken);
	}
	const authored = authorAgentDefinition({ ...save.draft, name }, current);
	if (!authored.definition || authored.problems.length > 0)
		throw new CodedError("AGENT_INVALID", problemText(authored.problems));
	if (Buffer.byteLength(authored.markdown) > MAX_AGENT_FILE_BYTES)
		throw new CodedError("AGENT_INVALID", TOO_LARGE_PROBLEM.message);
	const dir = existing?.dir ?? (save.scope === "personal" ? dirs.personal : dirs.project[0]);
	if (dir === undefined)
		throw new CodedError("AGENT_PATH_UNSAFE", "a project agent needs an open workspace");
	const renamed = previousName !== undefined && previousName !== name;
	const path = existing && !renamed ? existing.path : join(dir, `${name}.md`);
	ensureDir(dirs, save.scope, dir);
	if (existing && path === existing.path) writeFileSync(path, authored.markdown);
	else {
		writeNew(path, authored.markdown, name);
		if (existing) rmSync(existing.path, { force: true });
	}
	return {
		path,
		version: agentVersion(authored.markdown),
		...(renamed ? { renamedFrom: previousName } : {}),
	};
}

export function deleteAgentFile(dirs: AgentDirs, path: string, expectedVersion?: string): void {
	const located = locate(dirs, path);
	readExpected(located, expectedVersion);
	rmSync(located.path);
}

export function personalAgentPath(dirs: AgentDirs, path?: string): string {
	if (path === undefined) {
		mkdirSync(dirs.personal, { recursive: true });
		return dirs.personal;
	}
	const located = locate(dirs, path);
	if (located.scope !== "personal") throw unsafe(path);
	return located.path;
}

export interface ClaudeAgentFile {
	origin: AgentFileSource;
	path: string;
	markdown: string;
}

export function readClaudeAgentFiles(
	cwd: string | undefined,
	claudeDir: string,
): ClaudeAgentFile[] {
	const read = (origin: AgentFileSource, dir: string, root?: string): ClaudeAgentFile[] => {
		if (root !== undefined && !linkFree(root, dir)) return [];
		let names: string[];
		try {
			names = readdirSync(dir);
		} catch {
			return [];
		}
		return names
			.filter((name) => name.endsWith(".md") && !name.startsWith("."))
			.sort()
			.flatMap((name) => {
				const path = join(dir, name);
				const stats = origin === "project" ? lstat(path) : statOf(path);
				if (!stats?.isFile() || stats.size > MAX_AGENT_FILE_BYTES) return [];
				try {
					return [{ origin, path, markdown: readFileSync(path, "utf8") }];
				} catch {
					return [];
				}
			});
	};
	return [
		...(cwd !== undefined ? read("project", join(cwd, ".claude", "agents"), cwd) : []),
		...read("personal", join(claudeDir, "agents")),
	];
}
