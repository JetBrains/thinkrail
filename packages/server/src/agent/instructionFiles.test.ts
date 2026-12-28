import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProjectContextFiles } from "@earendil-works/pi-coding-agent";
import { withoutLinksOutside } from "./instructionFiles";

let root: string;
let agentDir: string;
let repo: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "tr-instructions-")));
	agentDir = join(root, "pi");
	repo = join(root, "work", "repo");
	mkdirSync(agentDir);
	mkdirSync(join(repo, ".git"), { recursive: true });
	writeFileSync(join(root, "private.md"), "private");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = (cwd: string) =>
	withoutLinksOutside(loadProjectContextFiles({ cwd, agentDir }), cwd, agentDir).map(
		({ content }) => content,
	);

test("a project's link out of the project is not read", () => {
	symlinkSync(join(root, "private.md"), join(repo, "AGENTS.md"));
	expect(read(repo)).toEqual([]);
	const nested = join(repo, "packages", "app");
	mkdirSync(nested, { recursive: true });
	writeFileSync(join(nested, "AGENTS.md"), "app rules");
	expect(read(nested)).toEqual(["app rules"]);
});

test("a link that stays in the project is read, also through a linked project folder", () => {
	writeFileSync(join(repo, "RULES.md"), "rules");
	symlinkSync("RULES.md", join(repo, "CLAUDE.md"));
	expect(read(repo)).toEqual(["rules"]);
	const alias = join(root, "alias");
	symlinkSync(repo, alias);
	expect(read(alias)).toEqual(["rules"]);
});

test("a worktree reads its main checkout's instructions through a link, but no other file there", () => {
	const gitDir = join(repo, ".git", "worktrees", "feature");
	mkdirSync(gitDir, { recursive: true });
	writeFileSync(join(gitDir, "commondir"), "../..\n");
	const worktree = join(root, "worktrees", "feature");
	mkdirSync(worktree, { recursive: true });
	writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
	writeFileSync(join(repo, "AGENTS.md"), "main rules");
	writeFileSync(join(repo, ".env"), "TOKEN=1");
	symlinkSync(join(repo, "AGENTS.md"), join(worktree, "AGENTS.md"));
	expect(read(worktree)).toEqual(["main rules"]);
	rmSync(join(worktree, "AGENTS.md"));
	symlinkSync(join(repo, ".env"), join(worktree, "AGENTS.md"));
	expect(read(worktree)).toEqual([]);
});

test("checkouts of one repository read each other's Markdown, also when its Git folder is elsewhere", () => {
	const store = join(root, "store.git");
	const main = join(root, "main");
	mkdirSync(main);
	writeFileSync(join(main, ".git"), `gitdir: ${store}\n`);
	writeFileSync(join(main, "AGENTS.md"), "main rules");
	const [one = "", two = ""] = ["one", "two"].map((name) => {
		const gitDir = join(store, "worktrees", name);
		mkdirSync(gitDir, { recursive: true });
		writeFileSync(join(gitDir, "commondir"), "../..\n");
		mkdirSync(join(root, name));
		writeFileSync(join(root, name, ".git"), `gitdir: ${gitDir}\n`);
		return join(root, name);
	});
	symlinkSync(join(main, "AGENTS.md"), join(one, "AGENTS.md"));
	expect(read(one)).toEqual(["main rules"]);
	writeFileSync(join(one, "RULES.md"), "sibling rules");
	symlinkSync(join(one, "RULES.md"), join(two, "AGENTS.md"));
	expect(read(two)).toEqual(["sibling rules"]);
});

test("a project's link to the person's own instructions above it does not hide them", () => {
	writeFileSync(join(root, "work", "AGENTS.md"), "team rules");
	symlinkSync("../AGENTS.md", join(repo, "AGENTS.md"));
	expect(read(repo)).toEqual(["team rules"]);
});

test("the person's own instructions above the project and in pi's folder may be links", () => {
	symlinkSync(join(root, "private.md"), join(agentDir, "AGENTS.md"));
	writeFileSync(join(root, "team.md"), "team rules");
	symlinkSync(join(root, "team.md"), join(root, "work", "AGENTS.md"));
	writeFileSync(join(repo, "AGENTS.md"), "repo rules");
	expect(read(repo)).toEqual(["private", "team rules", "repo rules"]);
});
