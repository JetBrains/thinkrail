import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { compile, map, obj, str, unknown } from "@earendil-works/pi-schema";
import { parseJson } from "@thinkrail/shared/checkedJson";

export type CompatibilitySkillProvider = "claude" | "codex" | "github-copilot" | "gemini";

const PROJECT_SKILL_DIRS = ["claude", "github", "gemini", "pi", "agents"] as const;
const PROJECT_SKILL_ALIASES = PROJECT_SKILL_DIRS.join("|");
export const PROJECT_SKILL_ROOTS: readonly string[] = PROJECT_SKILL_DIRS.map(
	(dir) => `.${dir}/skills`,
);
const claudePluginsFile = compile(obj({ plugins: map(unknown()) }, { open: true }));
const claudePluginInstall = compile(obj({ installPath: str() }, { open: true }));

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
		parsed = parseJson(readFileSync(manifest, "utf8"));
	} catch {
		return [];
	}
	if (!claudePluginsFile.check(parsed)) return [];
	const dirs: { path: string; plugin: string }[] = [];
	for (const [key, installs] of Object.entries(parsed.plugins)) {
		if (!Array.isArray(installs)) continue;
		const plugin = key.split("@")[0] || key;
		for (const install of installs) {
			if (claudePluginInstall.check(install))
				dirs.push({ path: join(install.installPath, "skills"), plugin });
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
