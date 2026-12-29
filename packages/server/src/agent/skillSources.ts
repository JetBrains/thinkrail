import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { lstat, readdir, readlink, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { WorkspaceSkillChange } from "@thinkrail/contracts";

export type CompatibilitySkillProvider = "claude" | "codex" | "github-copilot" | "gemini";

const PROJECT_SKILL_DIRS = ["claude", "github", "gemini", "pi", "agents"] as const;
const PROJECT_SKILL_ALIASES = PROJECT_SKILL_DIRS.join("|");
export const PROJECT_SKILL_ROOTS: readonly string[] = PROJECT_SKILL_DIRS.map(
	(dir) => `.${dir}/skills`,
);
const PROJECT_SKILL_PATH = new RegExp(`^\\.(${PROJECT_SKILL_ALIASES})/skills(?:/|$)`);
const PROJECT_SKILL_FOLDER = new RegExp(
	`^\\.(${PROJECT_SKILL_ALIASES})(?:/skills(?:/[^./][^/]*)*)?$`,
);

export function isProjectSkillPath(relativePath: string): boolean {
	return PROJECT_SKILL_PATH.test(relativePath.replaceAll("\\", "/"));
}

export function mayHoldProjectSkills(relativePath: string): boolean {
	return PROJECT_SKILL_FOLDER.test(relativePath.replaceAll("\\", "/"));
}

// Some file systems keep times to the second or two; an edit just before the baseline costs one needless reload.
const TIME_SLACK_MS = 2_000;
const MAX_SCANNED_ENTRIES = 5_000;
// A listing arrives whole, so a folder's own size has to bound it beforehand; this is room for several thousand names.
const MAX_FOLDER_BYTES = 256n * 1024n;
const MAX_SCAN_MS = 1_000;
const SCAN_BATCH = 32;
const IGNORE_FILES = [".gitignore", ".ignore", ".fdignore"];
const MAX_LINKS_ON_ROUTE = 40;
type IsRecent = (time: bigint) => boolean;

function nullIfMissing(error: NodeJS.ErrnoException): null {
	if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
	throw error;
}

/** Whether anything on the way to a path was moved, relinked, or came and went, which leaves no trace in the path itself. */
async function routeDisturbed(path: string, isRecent: IsRecent, spent: () => boolean) {
	let folder = parse(path).root;
	let links = 0;
	const steps = path.slice(folder.length).split(sep);
	// Step by step, as the system resolves it: `..` after a link leaves the link's target, not the link.
	for (let step = steps.shift(); step !== undefined; step = steps.shift()) {
		if (spent()) return true;
		const next = join(folder, step);
		const stats = await lstat(next, { bigint: true }).catch(nullIfMissing);
		if (!stats) return isRecent((await lstat(folder, { bigint: true })).ctimeMs);
		if (stats.isSymbolicLink()) {
			if (isRecent(stats.ctimeMs) || ++links > MAX_LINKS_ON_ROUTE) return true;
			const target = await readlink(next);
			folder = parse(target).root || folder;
			steps.unshift(...target.slice(parse(target).root.length).split(sep));
			continue;
		}
		// A moved folder gets a new change time only; one that gained or lost an entry gets both.
		if (stats.ctimeNs !== stats.mtimeNs && isRecent(stats.ctimeMs)) return true;
		folder = next;
	}
	return false;
}

async function changedSince(
	roots: readonly string[],
	expected: readonly string[],
	since: number,
): Promise<WorkspaceSkillChange> {
	const deadline = Date.now() + MAX_SCAN_MS;
	// A file dated in the future is not a fresh edit: its change time would be current.
	const isRecent = (time: bigint) => time >= since && time <= Date.now() + TIME_SLACK_MS;
	const seen = new Set<string>();
	const known = new Set(expected);
	const spent = () => known.size > MAX_SCANNED_ENTRIES || Date.now() > deadline;
	for (const root of roots) if (await stat(root).catch(nullIfMissing)) known.add(root);
	const pending = [...known];
	const routes = [...pending];
	const queue = (path: string) => {
		if (!known.has(path)) pending.push(path);
		known.add(path);
	};
	while (pending.length > 0) {
		if (spent()) return "unknown";
		const batch = pending.splice(0, SCAN_BATCH);
		const looks = await Promise.all(
			batch.map(async (path) => {
				const link = await lstat(path, { bigint: true }).catch(nullIfMissing);
				if (!link) return null;
				// A link without a target is judged by its route below.
				const stats = (await stat(path, { bigint: true }).catch(nullIfMissing)) ?? link;
				// Loaders stop at a SKILL.md; what they read beside one they ignore is among the loaded files.
				const skill = stats.isDirectory() ? join(path, "SKILL.md") : null;
				const declared = skill && (await stat(skill).catch(nullIfMissing))?.isFile();
				if (!declared) return { path, link, stats, read: [] };
				const read = [skill];
				for (const name of IGNORE_FILES) {
					const file = join(path, name);
					if (await lstat(file).catch(nullIfMissing)) read.push(file);
				}
				return { path, link, stats, read };
			}),
		);
		for (const look of looks) {
			if (!look) return "detected";
			const { path, link, stats, read } = look;
			if ([link, stats].some(({ ctimeMs, mtimeMs }) => isRecent(ctimeMs) || isRecent(mtimeMs)))
				return "detected";
			if (link.isSymbolicLink()) routes.push(path);
			const id = `${stats.dev}:${stats.ino}`;
			if (!stats.isDirectory() || seen.has(id)) continue;
			seen.add(id);
			if (read.length > 0) read.forEach(queue);
			else if (stats.size > MAX_FOLDER_BYTES || spent()) return "unknown";
			else {
				for (const entry of await readdir(path, { withFileTypes: true })) {
					const hidden = entry.isDirectory() && entry.name.startsWith(".");
					if (!hidden && entry.name !== "node_modules") queue(join(path, entry.name));
				}
			}
		}
	}
	while (routes.length > 0) {
		const batch = routes.splice(0, SCAN_BATCH);
		const disturbed = await Promise.all(batch.map((path) => routeDisturbed(path, isRecent, spent)));
		if (disturbed.includes(true)) return "unknown";
	}
	return "none";
}

/**
 * Marks the present state of a project's skills; the returned check tells what happened to them since.
 * It goes by file and folder times, takes a second at most, and throws when something can't be read.
 */
export function projectSkillBaseline(
	worktreePath: string,
): (loaded: readonly string[]) => Promise<WorkspaceSkillChange> {
	const roots = PROJECT_SKILL_ROOTS.map((root) => join(worktreePath, root));
	const since = Date.now() - TIME_SLACK_MS;
	const present = roots.filter((root) => existsSync(root));
	return (loaded) =>
		Promise.race([
			changedSince(roots, [...present, ...loaded], since),
			setTimeout<WorkspaceSkillChange>(MAX_SCAN_MS, "unknown", { ref: false }),
		]);
}

export interface CompatibilitySkillSource {
	path: string;
	scope: "project" | "user";
	provider: CompatibilitySkillProvider;
	plugin?: string;
}

interface DiscoverCompatibilitySkillSourcesOptions {
	homeDir?: string;
	env?: Readonly<Record<string, string | undefined>>;
}

function resolveConfiguredPath(value: string, homeDir: string): string {
	const trimmed = value.trim();
	if (trimmed === "~") return homeDir;
	if (/^~[\\/]/.test(trimmed)) return resolve(homeDir, trimmed.slice(2));
	return resolve(trimmed);
}

function existingDirectory(path: string): string | null {
	if (!existsSync(path)) return null;
	try {
		return statSync(path).isDirectory() ? resolve(path) : null;
	} catch {
		return null;
	}
}

function readClaudePluginSkillDirs(claudeConfigDir: string): { path: string; plugin: string }[] {
	const manifest = join(claudeConfigDir, "plugins", "installed_plugins.json");
	if (!existsSync(manifest)) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(manifest, "utf8"));
	} catch {
		return [];
	}
	const plugins = (parsed as { plugins?: Record<string, unknown> } | null)?.plugins;
	if (!plugins || typeof plugins !== "object") return [];
	const dirs: { path: string; plugin: string }[] = [];
	for (const [key, installs] of Object.entries(plugins)) {
		if (!Array.isArray(installs)) continue;
		const plugin = key.split("@")[0] || key;
		for (const install of installs) {
			const installPath = (install as { installPath?: unknown } | null)?.installPath;
			if (typeof installPath === "string") dirs.push({ path: join(installPath, "skills"), plugin });
		}
	}
	return dirs;
}

export function candidateCompatibilitySkillRoots(
	cwd: string,
	options: DiscoverCompatibilitySkillSourcesOptions = {},
): CompatibilitySkillSource[] {
	const env = options.env ?? process.env;
	const configuredHome = options.homeDir?.trim() || env.HOME?.trim() || homedir();
	const homeDir = resolveConfiguredPath(configuredHome, homedir());
	const projectRoot = resolve(cwd);
	const claudeConfigDir = resolveConfiguredPath(
		env.CLAUDE_CONFIG_DIR?.trim() || join(homeDir, ".claude"),
		homeDir,
	);
	const codexHome = resolveConfiguredPath(
		env.CODEX_HOME?.trim() || join(homeDir, ".codex"),
		homeDir,
	);
	const geminiHome = resolveConfiguredPath(env.GEMINI_CLI_HOME?.trim() || homeDir, homeDir);

	const candidates: CompatibilitySkillSource[] = [
		{ path: join(projectRoot, ".claude", "skills"), scope: "project", provider: "claude" },
		{
			path: join(projectRoot, ".github", "skills"),
			scope: "project",
			provider: "github-copilot",
		},
		{ path: join(projectRoot, ".gemini", "skills"), scope: "project", provider: "gemini" },
		{ path: join(claudeConfigDir, "skills"), scope: "user", provider: "claude" },
		{ path: join(codexHome, "skills"), scope: "user", provider: "codex" },
		{
			path: join(homeDir, ".copilot", "skills"),
			scope: "user",
			provider: "github-copilot",
		},
		{ path: join(geminiHome, ".gemini", "skills"), scope: "user", provider: "gemini" },
	];

	for (const { path, plugin } of readClaudePluginSkillDirs(claudeConfigDir)) {
		candidates.push({ path, scope: "user", provider: "claude", plugin });
	}

	return candidates;
}

export function discoverCompatibilitySkillSources(
	cwd: string,
	options: DiscoverCompatibilitySkillSourcesOptions = {},
): CompatibilitySkillSource[] {
	const sources: CompatibilitySkillSource[] = [];
	const seen = new Set<string>();
	for (const candidate of candidateCompatibilitySkillRoots(cwd, options)) {
		const path = existingDirectory(candidate.path);
		if (!path) continue;
		let canonical = path;
		try {
			canonical = realpathSync(path);
		} catch {}
		if (seen.has(canonical)) continue;
		seen.add(canonical);
		sources.push({ ...candidate, path });
	}
	return sources;
}
