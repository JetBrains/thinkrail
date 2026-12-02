import {
	appendFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	type Stats,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { type AuthoringScope, isValidSkillName, type RuleTarget } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";

export const MAX_AUTHORED_BYTES = 256 * 1024;

const CONTEXT_FILES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];
const TAIL_LINES = 6;
const PROJECT_SKILL_ROOT = join(".agents", "skills");

export interface AuthoringRoots {
	home?: string;
	agentDir?: string;
}

export interface SkillRoots {
	personal: string;
	project?: string;
}

function homeDir(roots: AuthoringRoots): string {
	return roots.home ?? (process.env.HOME || homedir());
}

function lstatOrNull(path: string): Stats | null {
	try {
		return lstatSync(path);
	} catch {
		return null;
	}
}

function refuseSymlinks(paths: readonly string[]): void {
	for (const path of paths) {
		if (lstatOrNull(path)?.isSymbolicLink()) {
			throw new Error(`refusing to write through a symlink: ${path}`);
		}
	}
}

export function skillRoots(cwd?: string, roots: AuthoringRoots = {}): SkillRoots {
	return {
		personal: join(homeDir(roots), ".agents", "skills"),
		...(cwd ? { project: join(cwd, PROJECT_SKILL_ROOT) } : {}),
	};
}

function statOrNull(path: string): Stats | null {
	try {
		return statSync(path);
	} catch {
		return null;
	}
}

function contextFileIn(dir: string): { path: string; exists: boolean } {
	for (const name of CONTEXT_FILES) {
		const path = join(dir, name);
		if (statOrNull(path)?.isFile()) return { path, exists: true };
	}
	return { path: join(dir, "AGENTS.md"), exists: false };
}

function tailOf(path: string, exists: boolean): string[] {
	if (!exists) return [];
	try {
		const lines = readFileSync(path, "utf-8").replace(/\s+$/, "").split("\n");
		return lines.slice(-TAIL_LINES);
	} catch {
		return [];
	}
}

export function ruleTarget(
	scope: AuthoringScope,
	cwd?: string,
	roots: AuthoringRoots = {},
): RuleTarget {
	const dir = scope === "personal" ? (roots.agentDir ?? getAgentDir()) : cwd;
	if (!dir) throw new Error('rule scope "project" requires a workspace');
	const file = contextFileIn(dir);
	return { ...file, tail: tailOf(file.path, file.exists) };
}

export function ruleTargets(
	cwd?: string,
	roots: AuthoringRoots = {},
): { personal: RuleTarget; project?: RuleTarget } {
	return {
		personal: ruleTarget("personal", undefined, roots),
		...(cwd ? { project: ruleTarget("project", cwd, roots) } : {}),
	};
}

function assertSize(content: string): void {
	const size = Buffer.byteLength(content, "utf-8");
	if (size > MAX_AUTHORED_BYTES) {
		throw new Error(`too large: ${size} bytes (limit ${MAX_AUTHORED_BYTES})`);
	}
}

export interface CreateSkillInput {
	scope: AuthoringScope;
	name: string;
	content: string;
	cwd?: string;
}

/** Writes `<root>/<name>/SKILL.md`; never overwrites an existing skill. */
export function createSkill(input: CreateSkillInput, roots: AuthoringRoots = {}): string {
	const { scope, name, content, cwd } = input;
	if (!isValidSkillName(name)) throw new Error(`invalid skill name: ${JSON.stringify(name)}`);
	assertSize(content);
	let frontmatter: Record<string, unknown>;
	try {
		frontmatter = parseFrontmatter(content).frontmatter;
	} catch (error) {
		throw new Error(
			`invalid frontmatter: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (frontmatter.name !== name) throw new Error(`the frontmatter name must be "${name}"`);
	if (typeof frontmatter.description !== "string" || !frontmatter.description.trim()) {
		throw new Error("a skill needs a description");
	}
	const all = skillRoots(cwd, roots);
	const root = scope === "personal" ? all.personal : all.project;
	if (!root) throw new Error('skill scope "project" requires a workspace');
	const dir = join(root, name);
	if (scope === "project") refuseSymlinks([dirname(root), root]);
	if (lstatOrNull(dir)) {
		throw new CodedError("SKILL_EXISTS", `a skill named "${name}" already exists: ${dir}`);
	}
	mkdirSync(dir, { recursive: true });
	const path = join(dir, "SKILL.md");
	writeFileSync(path, content.endsWith("\n") ? content : `${content}\n`, {
		encoding: "utf-8",
		flag: "wx",
	});
	return path;
}

export interface AppendRuleInput {
	scope: AuthoringScope;
	text: string;
	cwd?: string;
}

/** Appends `- <rule>` to the context file pi loads from the target directory; returns its path. */
export function appendRule(input: AppendRuleInput, roots: AuthoringRoots = {}): string {
	const rule = input.text.replace(/\s+/g, " ").trim();
	if (!rule) throw new Error("the rule is empty");
	assertSize(rule);
	const target = ruleTarget(input.scope, input.cwd, roots);
	if (input.scope === "project") refuseSymlinks([target.path]);
	const line = `- ${rule}\n`;
	if (!target.exists) {
		mkdirSync(dirname(target.path), { recursive: true });
		writeFileSync(target.path, line, { encoding: "utf-8", flag: "wx" });
		return target.path;
	}
	const current = readFileSync(target.path, "utf-8");
	const separator =
		current.length === 0
			? ""
			: current.endsWith("\n\n")
				? ""
				: current.endsWith("\n")
					? "\n"
					: "\n\n";
	appendFileSync(target.path, `${separator}${line}`, "utf-8");
	return target.path;
}

interface CachedBody {
	mtimeMs: number;
	size: number;
	body: string;
}

const bodyCache = new Map<string, CachedBody>();

function skillBody(path: string): string | null {
	const stats = lstatOrNull(path);
	if (!stats?.isFile() || stats.size > MAX_AUTHORED_BYTES) return null;
	const cached = bodyCache.get(path);
	if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached.body;
	try {
		const body = readFileSync(path, "utf-8");
		bodyCache.set(path, { mtimeMs: stats.mtimeMs, size: stats.size, body });
		return body;
	} catch {
		return null;
	}
}

/** `SKILL.md` bodies one level under the pi-native skill roots, for the repeat hint's covered check. */
export function coveredSkillBodies(cwd?: string, roots: AuthoringRoots = {}): string[] {
	const dirs = [
		join(homeDir(roots), ".agents", "skills"),
		join(roots.agentDir ?? getAgentDir(), "skills"),
	];
	if (cwd) dirs.push(join(cwd, PROJECT_SKILL_ROOT), join(cwd, CONFIG_DIR_NAME, "skills"));
	const bodies: string[] = [];
	for (const dir of dirs) {
		if (!existsSync(dir)) continue;
		let names: string[] = [];
		try {
			names = readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of names) {
			if (name.startsWith(".")) continue;
			const body = skillBody(join(dir, name, "SKILL.md"));
			if (body) bodies.push(body);
		}
	}
	return bodies;
}
