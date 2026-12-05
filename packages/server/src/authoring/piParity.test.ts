import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	DefaultPackageManager,
	loadProjectContextFiles,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { holdsPiArgumentSyntax } from "../history";
import { coveredSkillBodies, createSkill, ruleTargets, skillRoots } from "./authoring";

const piDist = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
const piTemplates = (await import(join(piDist, "core", "prompt-templates.js"))) as {
	substituteArgs: (content: string, args: string[]) => string;
};

let root: string;
let home: string;
let agentDir: string;
let cwd: string;
const savedHome = process.env.HOME;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "trpi-authoring-parity-"));
	home = join(root, "home");
	agentDir = join(home, ".pi", "agent");
	cwd = join(root, "repo");
	mkdirSync(join(cwd, ".git"), { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	process.env.HOME = home;
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
});

test("the rule target is the context file pi loads from that directory, for every candidate mix", () => {
	const mixes = [
		["CLAUDE.md"],
		["CLAUDE.md", "AGENTS.md"],
		["AGENTS.MD", "CLAUDE.MD"],
		["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"],
	];
	for (const mix of mixes) {
		for (const dir of [cwd, agentDir]) {
			for (const name of ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"])
				rmSync(join(dir, name), { force: true });
			for (const name of mix) writeFileSync(join(dir, name), `# ${name}\n`);
		}
		const loaded = loadProjectContextFiles({ cwd, agentDir }).map((file) => file.path);
		const targets = ruleTargets(cwd, { home, agentDir });
		const inDir = (dir: string) => loaded.find((path) => dirname(path) === dir);
		expect(targets.project?.path).toBe(inDir(cwd) ?? "missing");
		expect(targets.personal.path).toBe(inDir(agentDir) ?? "missing");
	}
});

test("the skill roots ThinkRail writes and reads are the ones pi's package manager discovers", async () => {
	const roots = { home, agentDir };
	const content = (name: string) => `---\nname: "${name}"\ndescription: "d"\n---\n\nbody\n`;
	const personal = createSkill({ scope: "personal", name: "a", content: content("a") }, roots);
	const project = createSkill({ scope: "project", name: "b", content: content("b"), cwd }, roots);
	for (const [dir, name] of [
		[join(agentDir, "skills"), "c"],
		[join(cwd, ".pi", "skills"), "d"],
	] as const) {
		mkdirSync(join(dir, name), { recursive: true });
		writeFileSync(join(dir, name, "SKILL.md"), content(name));
	}
	const manager = new DefaultPackageManager({
		cwd,
		agentDir,
		settingsManager: SettingsManager.inMemory({}, { projectTrusted: true }),
	});
	const discovered = (await manager.resolve()).skills.map((skill) => skill.path).sort();
	expect(discovered).toEqual(
		[
			personal,
			project,
			join(agentDir, "skills", "c", "SKILL.md"),
			join(cwd, ".pi", "skills", "d", "SKILL.md"),
		].sort(),
	);
	expect(skillRoots(cwd, roots)).toEqual({
		personal: dirname(dirname(personal)),
		project: dirname(dirname(project)),
	});
	expect(coveredSkillBodies(cwd, roots)).toHaveLength(4);
});

test("the template-syntax check flags every text pi's argument substitution would change", () => {
	const samples = [
		"plain words",
		"costs $ 5",
		"use $1 here",
		"all $@ args",
		"all $ARGUMENTS args",
		"default \u0024{1:-x}",
		"slice \u0024{@:2}",
		"slice \u0024{@:2:1}",
		'printf "%s\\n" "$1"',
		"email me at a$b.c",
		"shell \u0024{HOME}",
	];
	for (const sample of samples) {
		const changed =
			piTemplates.substituteArgs(sample, ["X"]) !== sample ||
			piTemplates.substituteArgs(sample, []) !== sample;
		if (changed) expect(holdsPiArgumentSyntax(sample)).toBe(true);
	}
	expect(holdsPiArgumentSyntax("plain words")).toBe(false);
});
