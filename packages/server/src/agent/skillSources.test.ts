import { afterEach, describe, expect, it } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceSkillChange } from "@thinkrail/contracts";
import {
	discoverCompatibilitySkillSources,
	isProjectSkillPath,
	mayHoldProjectSkills,
	projectSkillBaseline,
} from "./skillSources";

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
	const path = mkdtempSync(join(tmpdir(), "thinkrail-skill-sources-"));
	temporaryRoots.push(path);
	return path;
}

function directory(path: string): string {
	mkdirSync(path, { recursive: true });
	return path;
}

afterEach(() => {
	for (const path of temporaryRoots.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("isProjectSkillPath", () => {
	it("matches exactly the five project-root skill directories", () => {
		for (const path of [
			".claude/skills/foo/SKILL.md",
			".github/skills/x.md",
			".gemini/skills",
			".agents/skills/z",
			".pi/skills/y.md",
			".claude\\skills\\windows\\SKILL.md",
		]) {
			expect(isProjectSkillPath(path)).toBe(true);
		}
		for (const path of [
			"README.md",
			".claude/settings.json",
			".claudeskills/x",
			"src/claude/skills/x",
			"nested/.pi/skills/y.md",
			"skills/x",
		]) {
			expect(isProjectSkillPath(path)).toBe(false);
		}
	});
});

describe("mayHoldProjectSkills", () => {
	it("matches a project skill directory and the folder above it, but not dot-folders inside it", () => {
		for (const path of [
			".claude",
			".pi",
			".agents/skills",
			".github/skills/review",
			".github/skills/review/scripts",
			".gemini\\skills",
		]) {
			expect(mayHoldProjectSkills(path)).toBe(true);
		}
		for (const path of [
			".claude/cache",
			".claudex",
			"src",
			"skills",
			"nested/.pi",
			"nested/.pi/skills",
			".claude/skills/.cache",
			".claude/skills/review/.venv",
			".pi\\skills\\review\\.venv\\lib",
		]) {
			expect(mayHoldProjectSkills(path)).toBe(false);
		}
	});
});

describe("discoverCompatibilitySkillSources", () => {
	it("discovers only the explicit project and personal allowlist in precedence order", () => {
		const root = temporaryRoot();
		const project = directory(join(root, "project"));
		const home = directory(join(root, "home"));
		const claudeConfig = directory(join(root, "claude-config"));
		const codexHome = directory(join(root, "codex-home"));
		const geminiHome = directory(join(root, "gemini-home"));

		for (const path of [
			join(project, ".claude", "skills"),
			join(project, ".github", "skills"),
			join(project, ".gemini", "skills"),
			join(claudeConfig, "skills"),
			join(codexHome, "skills"),
			join(home, ".copilot", "skills"),
			join(geminiHome, ".gemini", "skills"),
			join(project, ".cursor", "skills"),
			join(home, ".random-agent", "skills"),
		]) {
			directory(path);
		}

		const sources = discoverCompatibilitySkillSources(project, {
			env: {
				HOME: home,
				CLAUDE_CONFIG_DIR: claudeConfig,
				CODEX_HOME: codexHome,
				GEMINI_CLI_HOME: geminiHome,
			},
		});

		expect(sources.map(({ scope, provider }) => `${scope}:${provider}`)).toEqual([
			"project:claude",
			"project:github-copilot",
			"project:gemini",
			"user:claude",
			"user:codex",
			"user:github-copilot",
			"user:gemini",
		]);
		expect(sources.map((source) => source.path)).not.toContain(join(project, ".cursor", "skills"));
	});

	it("discovers installed Claude plugins' skills from installed_plugins.json, not a cache sweep", () => {
		const root = temporaryRoot();
		const project = directory(join(root, "project"));
		const home = directory(join(root, "home"));
		const claudeConfig = directory(join(root, "claude-config"));
		const installPath = join(claudeConfig, "plugins", "cache", "market", "superpowers", "6.1.1");
		directory(join(installPath, "skills", "brainstorming"));
		directory(join(installPath, "node_modules", "dep", "skills"));
		writeFileSync(
			join(claudeConfig, "plugins", "installed_plugins.json"),
			JSON.stringify({
				version: 2,
				plugins: { "superpowers@market": [{ scope: "user", installPath, version: "6.1.1" }] },
			}),
		);

		const sources = discoverCompatibilitySkillSources(project, {
			env: { HOME: home, CLAUDE_CONFIG_DIR: claudeConfig },
		});

		expect(
			sources.some(
				(s) =>
					s.path === join(installPath, "skills") &&
					s.scope === "user" &&
					s.provider === "claude" &&
					s.plugin === "superpowers",
			),
		).toBe(true);
		expect(sources.some((s) => s.path.includes("node_modules"))).toBe(false);
	});

	it("uses default homes, ignores missing roots, and deduplicates aliased directories", () => {
		const root = temporaryRoot();
		const project = directory(join(root, "project"));
		const home = directory(join(root, "home"));
		const sharedConfig = directory(join(root, "shared-config"));
		directory(join(home, ".claude", "skills"));
		directory(join(home, ".codex", "skills"));
		directory(join(home, ".gemini", "skills"));
		directory(join(sharedConfig, "skills"));

		const defaults = discoverCompatibilitySkillSources(project, { env: { HOME: home } });
		expect(defaults.map((source) => source.provider)).toEqual(["claude", "codex", "gemini"]);

		const deduplicated = discoverCompatibilitySkillSources(project, {
			env: { HOME: home, CLAUDE_CONFIG_DIR: sharedConfig, CODEX_HOME: sharedConfig },
		});
		expect(
			deduplicated.filter((source) => source.path === join(sharedConfig, "skills")),
		).toHaveLength(1);
		expect(
			deduplicated.find((source) => source.path === join(sharedConfig, "skills"))?.provider,
		).toBe("claude");
	});
});

describe("projectSkillBaseline", () => {
	const skill = (root: string) => join(root, ".claude/skills/review/SKILL.md");
	const file = (path: string) => {
		directory(join(path, ".."));
		writeFileSync(path, "x");
		return path;
	};
	const rm = { recursive: true };
	const moveAndBack = (path: string) => {
		renameSync(path, `${path}.bak`);
		renameSync(`${path}.bak`, path);
	};
	const settled = async (root: string) => {
		await Bun.sleep(2_100);
		return projectSkillBaseline(root);
	};

	it("tells an untouched project from one whose skills changed in any way a chat could have read", async () => {
		const cases: [string, (root: string) => void, WorkspaceSkillChange][] = [
			["nothing", () => {}, "none"],
			["a file beside the skills", (root) => file(join(root, ".claude", "settings.json")), "none"],
			["an edit", (root) => file(skill(root)), "detected"],
			[
				"an edit of a nested file",
				(root) => file(join(root, ".agents/skills/x/ship.md")),
				"detected",
			],
			["a file swapped out and put back", (root) => moveAndBack(skill(root)), "detected"],
			["a new kind of skill folder", (root) => directory(join(root, ".gemini/skills")), "detected"],
			["a removed skills folder", (root) => rmSync(join(root, ".claude"), rm), "unknown"],
			["a removed target of a linked skill", (root) => rmSync(join(root, "v1.md")), "unknown"],
			[
				"a skill linked through a second link that now points elsewhere",
				(root) => {
					rmSync(join(root, "current.md"));
					symlinkSync("v2.md", join(root, "current.md"));
				},
				"unknown",
			],
			[
				"a folder that came and went",
				(root) => rmSync(directory(join(root, ".pi")), rm),
				"unknown",
			],
			["a parent moved out and back", (root) => moveAndBack(join(root, ".claude")), "unknown"],
		];
		const results = await Promise.all(
			cases.map(async ([name, change]) => {
				const root = temporaryRoot();
				const future = new Date(Date.now() + 86_400_000);
				utimesSync(file(skill(root)), future, future);
				file(join(root, ".agents/skills/x/ship.md"));
				for (const target of ["v1.md", "v2.md"]) file(join(root, target));
				symlinkSync("v1.md", join(root, "current.md"));
				symlinkSync("../../current.md", join(root, ".claude/skills/linked.md"));
				symlinkSync("nowhere", join(root, ".claude/skills/dangling"));
				const check = await settled(root);
				change(root);
				return [name, await check()];
			}),
		);
		expect(results).toEqual(cases.map(([name, , expected]) => [name, expected]));
	}, 20_000);

	it("answers unknown instead of reading a very large skill folder", async () => {
		const root = temporaryRoot();
		const skills = directory(join(root, ".pi/skills"));
		for (let index = 0; index <= 5_000; index++) writeFileSync(join(skills, `${index}.md`), "");
		expect(await (await settled(root))()).toBe("unknown");
	}, 20_000);
});
