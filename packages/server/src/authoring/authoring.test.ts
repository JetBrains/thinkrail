import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import {
	appendRule,
	coveredSkillBodies,
	createSkill,
	MAX_AUTHORED_BYTES,
	ruleTargets,
	skillRoots,
} from "./authoring";

let root: string;
let home: string;
let agentDir: string;
let cwd: string;
const roots = () => ({ home, agentDir });

const skill = (name: string, description = "Use when reviewing a PR.") =>
	`---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\nReview the PR.\n`;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "trpi-authoring-"));
	home = join(root, "home");
	agentDir = join(home, ".pi", "agent");
	cwd = join(root, "repo");
	mkdirSync(cwd, { recursive: true });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("skillRoots", () => {
	test("personal is ~/.agents/skills, project is <cwd>/.agents/skills", () => {
		expect(skillRoots(cwd, roots())).toEqual({
			personal: join(home, ".agents", "skills"),
			project: join(cwd, ".agents", "skills"),
		});
		expect(skillRoots(undefined, roots()).project).toBeUndefined();
	});
});

describe("createSkill", () => {
	test("writes <root>/<name>/SKILL.md in either scope", () => {
		const personal = createSkill(
			{ scope: "personal", name: "review-pr", content: skill("review-pr") },
			roots(),
		);
		expect(personal).toBe(join(home, ".agents", "skills", "review-pr", "SKILL.md"));
		expect(readFileSync(personal, "utf-8")).toBe(skill("review-pr"));
		const project = createSkill(
			{ scope: "project", name: "review-pr", content: skill("review-pr"), cwd },
			roots(),
		);
		expect(project).toBe(join(cwd, ".agents", "skills", "review-pr", "SKILL.md"));
	});

	test("never overwrites an existing skill", () => {
		createSkill({ scope: "personal", name: "review-pr", content: skill("review-pr") }, roots());
		expect(() =>
			createSkill(
				{ scope: "personal", name: "review-pr", content: skill("review-pr", "Other.") },
				roots(),
			),
		).toThrow(/already exists/);
		let code: unknown;
		try {
			createSkill({ scope: "personal", name: "review-pr", content: skill("review-pr") }, roots());
		} catch (error) {
			code = errorCodeOf(error);
		}
		expect(code).toBe("SKILL_EXISTS");
		expect(
			readFileSync(join(home, ".agents", "skills", "review-pr", "SKILL.md"), "utf-8"),
		).toContain("Use when reviewing a PR.");
	});

	test("rejects names pi would warn about, and a frontmatter name that differs", () => {
		for (const name of ["Review", "review_pr", "-x", "x-", "a--b", "", "a".repeat(65), "../x"])
			expect(() => createSkill({ scope: "personal", name, content: skill(name) }, roots())).toThrow(
				/invalid skill name/,
			);
		expect(() =>
			createSkill({ scope: "personal", name: "review-pr", content: skill("other") }, roots()),
		).toThrow(/frontmatter name/);
	});

	test("needs a description and parseable frontmatter", () => {
		expect(() =>
			createSkill({ scope: "personal", name: "x", content: skill("x", "  ") }, roots()),
		).toThrow(/description/);
		expect(() =>
			createSkill({ scope: "personal", name: "x", content: "---\nname: [x\n---\nbody" }, roots()),
		).toThrow(/frontmatter/);
		expect(existsSync(join(home, ".agents", "skills", "x"))).toBe(false);
	});

	test("caps the size", () => {
		const content = `${skill("big")}${"x".repeat(MAX_AUTHORED_BYTES)}`;
		expect(() => createSkill({ scope: "personal", name: "big", content }, roots())).toThrow(
			/too large/,
		);
	});

	test("refuses a symlinked project .agents or skills directory", () => {
		const elsewhere = join(root, "elsewhere");
		mkdirSync(elsewhere);
		symlinkSync(elsewhere, join(cwd, ".agents"));
		expect(() =>
			createSkill({ scope: "project", name: "x", content: skill("x"), cwd }, roots()),
		).toThrow(/symlink/);
		expect(existsSync(join(elsewhere, "skills"))).toBe(false);
	});

	test("project scope needs a workspace", () => {
		expect(() =>
			createSkill({ scope: "project", name: "x", content: skill("x") }, roots()),
		).toThrow(/requires a workspace/);
	});
});

describe("rules", () => {
	test("the target is the file pi loads: override first, then AGENTS.md, then CLAUDE.md", () => {
		expect(ruleTargets(cwd, roots()).project).toEqual({
			path: join(cwd, "AGENTS.md"),
			exists: false,
			tail: [],
		});
		writeFileSync(join(cwd, "CLAUDE.md"), "# Claude\n- one\n");
		expect(ruleTargets(cwd, roots()).project?.path).toBe(join(cwd, "CLAUDE.md"));
		writeFileSync(join(cwd, "AGENTS.md"), "# Agents\n");
		expect(ruleTargets(cwd, roots()).project?.path).toBe(join(cwd, "AGENTS.md"));
		writeFileSync(join(cwd, "AGENTS.override.md"), "local\n");
		expect(ruleTargets(cwd, roots()).project?.path).toBe(join(cwd, "AGENTS.override.md"));
		expect(ruleTargets(undefined, roots()).personal.path).toBe(join(agentDir, "AGENTS.md"));
	});

	test("the tail is the file's last lines", () => {
		writeFileSync(
			join(cwd, "AGENTS.md"),
			`${Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n")}\n\n`,
		);
		expect(ruleTargets(cwd, roots()).project?.tail).toEqual([
			"line 4",
			"line 5",
			"line 6",
			"line 7",
			"line 8",
			"line 9",
		]);
	});

	test("appends one bullet as its own paragraph and creates a missing file", () => {
		const created = appendRule({ scope: "personal", text: "Always run the tests." }, roots());
		expect(created).toBe(join(agentDir, "AGENTS.md"));
		expect(readFileSync(created, "utf-8")).toBe("- Always run the tests.\n");
		writeFileSync(join(cwd, "AGENTS.md"), "# Rules\n- one");
		appendRule({ scope: "project", text: "Never\nuse   any.", cwd }, roots());
		expect(readFileSync(join(cwd, "AGENTS.md"), "utf-8")).toBe(
			"# Rules\n- one\n\n- Never use any.\n",
		);
		appendRule({ scope: "project", text: "Third.", cwd }, roots());
		expect(readFileSync(join(cwd, "AGENTS.md"), "utf-8")).toBe(
			"# Rules\n- one\n\n- Never use any.\n\n- Third.\n",
		);
	});

	test("refuses an empty rule and a symlinked project context file", () => {
		expect(() => appendRule({ scope: "project", text: "  ", cwd }, roots())).toThrow(/empty/);
		const outside = join(root, "outside.md");
		writeFileSync(outside, "x\n");
		symlinkSync(outside, join(cwd, "CLAUDE.md"));
		expect(() => appendRule({ scope: "project", text: "rule", cwd }, roots())).toThrow(/symlink/);
		expect(readFileSync(outside, "utf-8")).toBe("x\n");
	});
});

describe("coveredSkillBodies", () => {
	test("reads SKILL.md one level under every pi-native root", () => {
		createSkill({ scope: "personal", name: "a", content: skill("a") }, roots());
		createSkill({ scope: "project", name: "b", content: skill("b"), cwd }, roots());
		mkdirSync(join(agentDir, "skills", "c"), { recursive: true });
		writeFileSync(join(agentDir, "skills", "c", "SKILL.md"), skill("c"));
		mkdirSync(join(cwd, ".pi", "skills", "d"), { recursive: true });
		writeFileSync(join(cwd, ".pi", "skills", "d", "SKILL.md"), skill("d"));
		const bodies = coveredSkillBodies(cwd, roots());
		expect(bodies.map((body) => body.match(/name: (\w)/)?.[1]).sort()).toEqual([
			"a",
			"b",
			"c",
			"d",
		]);
		expect(coveredSkillBodies(undefined, roots())).toHaveLength(2);
	});
});

test("a quoted name that YAML would read as a boolean, null or number still saves", () => {
	for (const name of ["true", "null", "123"]) {
		const content = `---\nname: ${JSON.stringify(name)}\ndescription: "d"\n---\n\nbody\n`;
		expect(createSkill({ scope: "personal", name, content }, roots())).toBe(
			join(home, ".agents", "skills", name, "SKILL.md"),
		);
	}
});
