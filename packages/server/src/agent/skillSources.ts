import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { lstat, opendir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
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
const MAX_SCAN_MS = 1_000;
const SCAN_BATCH = 32;

function skillRootIds(roots: readonly string[]): string {
	return roots
		.map((root) => {
			const stats = statSync(root, { bigint: true, throwIfNoEntry: false });
			return stats ? `${stats.dev}:${stats.ino}` : "none";
		})
		.join();
}

async function changedSince(
	roots: readonly string[],
	since: number,
): Promise<WorkspaceSkillChange> {
	const deadline = Date.now() + MAX_SCAN_MS;
	const seen = new Set<string>();
	const pending = roots.filter((root) => existsSync(root));
	let scanned = 0;
	let changed = false;
	const scan = async (path: string): Promise<void> => {
		const link = await lstat(path, { bigint: true });
		const stats = link.isSymbolicLink()
			? await stat(path, { bigint: true }).catch(() => link)
			: link;
		// A file dated in the future is not a fresh edit: its change time would be current.
		const latest = Date.now() + TIME_SLACK_MS;
		changed ||= [link.ctimeMs, link.mtimeMs, stats.ctimeMs, stats.mtimeMs].some(
			(time) => time >= since && time <= latest,
		);
		const id = `${stats.dev}:${stats.ino}`;
		if (!stats.isDirectory() || seen.has(id)) return;
		seen.add(id);
		for await (const entry of await opendir(path)) {
			if (++scanned > MAX_SCANNED_ENTRIES) return;
			const skipped =
				entry.name === "node_modules" || (entry.isDirectory() && entry.name.startsWith("."));
			if (!skipped) pending.push(join(path, entry.name));
		}
	};
	while (pending.length > 0) {
		await Promise.all(pending.splice(0, SCAN_BATCH).map(scan));
		if (changed) return "detected";
		if (scanned > MAX_SCANNED_ENTRIES || Date.now() > deadline) return "unknown";
	}
	return "none";
}

/**
 * Marks the present state of a project's skills; the returned check tells what happened to them since.
 * It goes by file and folder times inside the skill roots, so it needs no loader's discovery rules.
 */
export function projectSkillBaseline(worktreePath: string): () => Promise<WorkspaceSkillChange> {
	const roots = PROJECT_SKILL_ROOTS.map((root) => join(worktreePath, root));
	const since = Date.now() - TIME_SLACK_MS;
	const before = skillRootIds(roots);
	return async () => {
		try {
			if (skillRootIds(roots) !== before) return "detected";
			return await Promise.race([
				changedSince(roots, since),
				setTimeout<WorkspaceSkillChange>(MAX_SCAN_MS, "unknown", { ref: false }),
			]);
		} catch {
			return "unknown";
		}
	};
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
