import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const workflow = readFileSync(
	new URL("../.github/workflows/ci.yml", import.meta.url),
	"utf8",
).replaceAll("\r\n", "\n");
const classification = workflow.split("      - id: classify\n")[1]?.split("\n  lint:")[0] ?? "";
const script = classification.split("        run: |\n")[1]?.replace(/^ {10}/gm, "") ?? "";
const outsideApp = classification.match(/OUTSIDE_APP: (.+)/)?.[1] ?? "";
const artifactPaths = classification.match(/ARTIFACT_PATHS: (.+)/)?.[1] ?? "";
const skillDocs = classification.match(/SKILL_DOCS: (.+)/)?.[1] ?? "";
const bash =
	process.platform === "win32" ? join(dirname(Bun.which("git") ?? ""), "../bin/bash.exe") : "bash";

function classify(files: string[], event = "pull_request", diffFails = false) {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-ci-classification-"));
	try {
		const output = join(root, "output");
		const result = Bun.spawnSync(
			[
				bash,
				"-c",
				`
git() {
  if [ "$DIFF_FAILS" = true ]; then return 1; fi
  if [ "$1" = diff ]; then printf '%s\\n' "$CHANGED_FILES"; fi
}
${script}`,
			],
			{
				env: {
					...process.env,
					BASE: "base",
					OUTSIDE_APP: outsideApp,
					ARTIFACT_PATHS: artifactPaths,
					SKILL_DOCS: skillDocs,
					CHANGED_FILES: files.join("\n"),
					DIFF_FAILS: String(diffFails),
					GITHUB_EVENT_NAME: event,
					GITHUB_OUTPUT: output.replaceAll("\\", "/"),
				},
			},
		);
		expect(result.exitCode).toBe(0);
		return Object.fromEntries(
			readFileSync(output, "utf8")
				.trim()
				.split("\n")
				.map((line) => line.split("=")),
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

describe("CI change classification", () => {
	const skill = "thinkrail-extensions/tomato-issue-workflow/skills/tomato-issue-workflow/";
	test("skips app checks for Tomato skill Markdown changes including the merge queue", () => {
		for (const event of ["pull_request", "merge_group"]) {
			expect(classify([`${skill}SKILL.md`, `${skill}validation.md`], event)).toEqual({
				app: "false",
				artifacts: "false",
				skill_docs_only: "true",
			});
		}
	});

	test.each([
		`${skill}helper.ts`,
		"thinkrail-extensions/tomato-issue-workflow/server/index.ts",
		"thinkrail-extensions/tomato-issue-workflow/package.json",
		"packages/pi-thinkrail-workflow/skills/brainstorming/SKILL.md",
		"packages/server/src/agent/issueTools.ts",
		".github/workflows/ci.yml",
	])("keeps mixed or renamed changes involving %s on normal gates", (file) => {
		const result = classify([`${skill}SKILL.md`, file]);
		expect(result.app).toBe("true");
		expect(result.skill_docs_only).toBe("false");
	});

	test("keeps manual runs and uncertain diffs on every gate", () => {
		for (const result of [
			classify([`${skill}SKILL.md`], "workflow_dispatch"),
			classify([`${skill}SKILL.md`], "pull_request", true),
		]) {
			expect(result).toEqual({ app: "true", artifacts: "true", skill_docs_only: "false" });
		}
	});

	test("retains the existing website-only coverage", () => {
		expect(classify(["apps/website/src/index.ts"])).toEqual({
			app: "false",
			artifacts: "false",
			skill_docs_only: "false",
		});
	});
});
