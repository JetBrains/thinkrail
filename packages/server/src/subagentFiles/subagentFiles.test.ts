import { afterEach, beforeEach, expect, test } from "bun:test";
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
import { CodedError } from "@thinkrail/shared/codedError";
import {
	type AgentDirs,
	agentDirs,
	agentStarters,
	agentVersion,
	deleteAgentFile,
	listAgents,
	personalAgentPath,
	readAgentFile,
	saveAgentFile,
} from "./index";

let root: string;
let dirs: AgentDirs;

const DRAFT = {
	name: "helper",
	description: "Helps",
	systemPrompt: "You help.",
	access: "read-only" as const,
};

function agentFile(name: string, extra = ""): string {
	return `---\nname: ${name}\ndescription: The ${name}\n${extra}---\n\nBe ${name}.\n`;
}

function codeOf(run: () => unknown): string | undefined {
	try {
		run();
	} catch (err) {
		return err instanceof CodedError ? err.code : "uncoded";
	}
	return undefined;
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "subagent-files-"));
	mkdirSync(join(root, "repo"));
	dirs = agentDirs(join(root, "repo"), join(root, "agent"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the folders are pi's: personal under the agent dir, the project's .pi/agents then .agents/agents", () => {
	expect(dirs).toEqual({
		personal: join(root, "agent", "agents"),
		cwd: join(root, "repo"),
		project: [join(root, "repo", ".pi", "agents"), join(root, "repo", ".agents", "agents")],
	});
	expect(agentDirs(undefined, join(root, "agent")).project).toEqual([]);
});

test("create writes <name>.md exclusively, refuses a taken file, a built-in name and a bad name", () => {
	const saved = saveAgentFile(dirs, { scope: "personal", draft: DRAFT });
	expect(saved.path).toBe(join(dirs.personal, "helper.md"));
	const text = readFileSync(saved.path, "utf8");
	expect(saved.version).toBe(agentVersion(text));
	expect(text).toContain("access: read-only");
	expect(codeOf(() => saveAgentFile(dirs, { scope: "personal", draft: DRAFT }))).toBe(
		"AGENT_EXISTS",
	);
	expect(
		codeOf(() => saveAgentFile(dirs, { scope: "personal", draft: { ...DRAFT, name: "scout" } })),
	).toBe("AGENT_EXISTS");
	expect(
		codeOf(() => saveAgentFile(dirs, { scope: "personal", draft: { ...DRAFT, name: "Bad Name" } })),
	).toBe("AGENT_INVALID");
	expect(codeOf(() => saveAgentFile(dirs, { scope: "project", draft: DRAFT }))).toBe(
		"AGENT_EXISTS",
	);
	const project = saveAgentFile(dirs, { scope: "project", draft: { ...DRAFT, name: "local" } });
	expect(project.path).toBe(join(root, "repo", ".pi", "agents", "local.md"));
});

test("a value the text would not read back is refused before anything is written", () => {
	expect(
		codeOf(() => saveAgentFile(dirs, { scope: "personal", draft: { ...DRAFT, maxTurns: 0 } })),
	).toBe("AGENT_INVALID");
	expect(
		codeOf(() =>
			saveAgentFile(dirs, {
				scope: "personal",
				draft: { ...DRAFT, systemPrompt: "x".repeat(300 * 1024) },
			}),
		),
	).toBe("AGENT_INVALID");
	expect(existsSync(join(dirs.personal, "helper.md"))).toBe(false);
});

test("an edit checks the version it read, keeps unknown keys, and a rename moves the file", () => {
	mkdirSync(dirs.personal, { recursive: true });
	const path = join(dirs.personal, "helper.md");
	writeFileSync(path, agentFile("helper", "color: teal\n"));
	const read = readAgentFile(dirs, path);
	expect(read.scope).toBe("personal");
	const edited = saveAgentFile(dirs, {
		scope: "personal",
		path,
		expectedVersion: read.version ?? "",
		draft: { ...DRAFT, description: "Helps more" },
	});
	expect(edited.path).toBe(path);
	expect(readFileSync(path, "utf8")).toContain("color: teal");
	expect(
		codeOf(() =>
			saveAgentFile(dirs, {
				scope: "personal",
				path,
				expectedVersion: read.version ?? "",
				draft: DRAFT,
			}),
		),
	).toBe("AGENT_CHANGED_ON_DISK");
	const renamed = saveAgentFile(dirs, {
		scope: "personal",
		path,
		expectedVersion: edited.version,
		draft: { ...DRAFT, name: "aide" },
	});
	expect(renamed).toMatchObject({ path: join(dirs.personal, "aide.md"), renamedFrom: "helper" });
	expect(existsSync(path)).toBe(false);
	expect(readFileSync(renamed.path, "utf8")).toContain("color: teal");
	writeFileSync(join(dirs.personal, "taken.md"), agentFile("taken"));
	expect(
		codeOf(() =>
			saveAgentFile(dirs, {
				scope: "personal",
				path: renamed.path,
				draft: { ...DRAFT, name: "taken" },
			}),
		),
	).toBe("AGENT_EXISTS");
	expect(existsSync(renamed.path)).toBe(true);
});

test("delete checks the version and refuses a file that is gone", () => {
	const saved = saveAgentFile(dirs, { scope: "personal", draft: DRAFT });
	expect(codeOf(() => deleteAgentFile(dirs, saved.path, "stale"))).toBe("AGENT_CHANGED_ON_DISK");
	deleteAgentFile(dirs, saved.path, saved.version);
	expect(existsSync(saved.path)).toBe(false);
	expect(codeOf(() => deleteAgentFile(dirs, saved.path))).toBe("AGENT_CHANGED_ON_DISK");
});

test("project paths never follow a link, and only files directly in the agent folders are reachable", () => {
	const outside = join(root, "outside");
	mkdirSync(outside);
	writeFileSync(join(outside, "planted.md"), agentFile("planted"));
	mkdirSync(join(root, "repo", ".pi"));
	symlinkSync(outside, join(root, "repo", ".pi", "agents"));
	expect(listAgents(dirs).some((entry) => entry.name === "planted")).toBe(false);
	expect(codeOf(() => readAgentFile(dirs, join(root, "repo", ".pi", "agents", "planted.md")))).toBe(
		"AGENT_PATH_UNSAFE",
	);
	expect(
		codeOf(() => saveAgentFile(dirs, { scope: "project", draft: { ...DRAFT, name: "x" } })),
	).toBe("AGENT_PATH_UNSAFE");
	expect(readFileSync(join(outside, "planted.md"), "utf8")).toBe(agentFile("planted"));

	const alt = join(root, "repo", ".agents", "agents");
	mkdirSync(alt, { recursive: true });
	symlinkSync(join(outside, "planted.md"), join(alt, "linked.md"));
	expect(listAgents(dirs).some((entry) => entry.filePath === join(alt, "linked.md"))).toBe(false);
	expect(codeOf(() => readAgentFile(dirs, join(alt, "linked.md")))).toBe("AGENT_PATH_UNSAFE");
	for (const path of [
		join(root, "repo", "agent.md"),
		join(alt, "..", "x.md"),
		join(alt, "notes.txt"),
	])
		expect(codeOf(() => readAgentFile(dirs, path))).toBe("AGENT_PATH_UNSAFE");
	expect(codeOf(() => personalAgentPath(dirs, join(alt, "x.md")))).toBe("AGENT_PATH_UNSAFE");
	expect(personalAgentPath(dirs)).toBe(dirs.personal);
});

test("the listing keeps oversized, invalid and shadowed files with their problems", () => {
	mkdirSync(dirs.personal, { recursive: true });
	const project = join(root, "repo", ".pi", "agents");
	mkdirSync(project, { recursive: true });
	writeFileSync(join(dirs.personal, "deploy.md"), agentFile("deploy"));
	writeFileSync(join(project, "deploy.md"), agentFile("deploy"));
	writeFileSync(join(project, "broken.md"), "---\nname: broken\n---\n");
	writeFileSync(join(project, "huge.md"), agentFile("huge", `x: ${"y".repeat(257 * 1024)}\n`));
	const files = listAgents(dirs).filter((entry) => entry.source !== "builtin");
	expect(files.map((entry) => [entry.name, entry.source, entry.shadowedBy ?? null])).toEqual([
		["deploy", "personal", null],
		["broken", "project", null],
		["deploy", "project", "personal"],
		["huge", "project", null],
	]);
	expect(files.find((entry) => entry.name === "huge")?.problems[0]?.code).toBe("too-large");
	expect(readAgentFile(dirs, join(project, "huge.md")).problem?.code).toBe("too-large");
	deleteAgentFile(dirs, join(project, "huge.md"));
	expect(existsSync(join(project, "huge.md"))).toBe(false);
});

test("starters: the templates and Claude Code agents from the project and the user's folder", () => {
	const claude = join(root, "claude");
	mkdirSync(join(claude, "agents"), { recursive: true });
	mkdirSync(join(root, "repo", ".claude", "agents"), { recursive: true });
	writeFileSync(
		join(root, "repo", ".claude", "agents", "reviewer-x.md"),
		"---\nname: reviewer-x\ndescription: Reviews\ntools: Read, Grep\ncolor: red\n---\nReview.",
	);
	writeFileSync(
		join(claude, "agents", "mine.md"),
		"---\nname: mine\ndescription: Mine\n---\nMine.",
	);
	const starters = agentStarters(join(root, "repo"), claude);
	expect(starters.templates.map((template) => template.name)).toEqual([
		"debugger",
		"security-auditor",
		"docs-writer",
		"test-runner",
	]);
	expect(starters.imports.map((candidate) => [candidate.origin, candidate.draft?.name])).toEqual([
		["project", "reviewer-x"],
		["personal", "mine"],
	]);
	expect(starters.imports[0]?.dropped).toEqual([
		{ key: "color: red", reason: "agents have no color" },
	]);
});
