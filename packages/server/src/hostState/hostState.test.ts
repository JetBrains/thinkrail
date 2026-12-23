import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertOutsideHostState, holdsHostState, isHostState } from "./hostState";

const saved = {
	THINKRAIL_DATA_DIR: process.env.THINKRAIL_DATA_DIR,
	PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
};
let root: string;
let data: string;
let agent: string;

beforeEach(() => {
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-host-state-")));
	data = join(root, "Data");
	agent = join(root, ".pi", "agent");
	for (const dir of [join(data, "access"), join(data, "worktrees", "app", "one"), agent])
		mkdirSync(dir, { recursive: true });
	process.env.THINKRAIL_DATA_DIR = data;
	process.env.PI_CODING_AGENT_DIR = agent;
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

test("the data dir, the agent dir and what is in them are host state, existing or not", () => {
	for (const path of [
		data,
		join(data, "access", "owner-token"),
		join(data, "not-yet", "made"),
		join(data, "worktrees"),
		join(data, "chats"),
		agent,
		join(agent, "auth.json"),
	])
		expect([path, isHostState(path)]).toEqual([path, true]);
	expect(isHostState(join(root, "Data-sibling"))).toBe(false);
	expect(isHostState(root)).toBe(false);
});

test("a chat's folder and a managed worktree inside the data dir are served", () => {
	expect(isHostState(join(data, "worktrees", "app", "one", "a.ts"))).toBe(false);
	expect(isHostState(join(data, "chats", "c1", "note.md"))).toBe(false);

	const managed = join(data, "elsewhere", "app", "two");
	const attached = join(data, "attached");
	writeFileSync(
		join(data, "workspaces.json"),
		JSON.stringify([
			{ id: "w1", projectId: "p1", worktreePath: managed },
			{ id: "w2", projectId: "p1", worktreePath: attached, kind: "external" },
			{ id: "w3", projectId: "p2", worktreePath: join(data, "access"), kind: "default" },
		]),
	);
	expect(isHostState(join(managed, "a.ts"))).toBe(false);
	expect(isHostState(join(attached, "a.ts"))).toBe(true);
	expect(isHostState(join(data, "access", "owner-token"))).toBe(true);
});

test("a data dir nested in a managed worktree stays host state", () => {
	const worktree = join(data, "worktrees", "app", "one");
	process.env.PI_CODING_AGENT_DIR = join(worktree, "agent");
	expect(isHostState(join(worktree, "agent", "auth.json"))).toBe(true);
	expect(isHostState(join(worktree, "a.ts"))).toBe(false);
	expect(holdsHostState(worktree)).toBe(true);
});

test("symlinks do not hide host state, on either side", () => {
	const alias = join(root, "alias");
	symlinkSync(data, alias, "junction");
	expect(isHostState(join(alias, "access"))).toBe(true);
	expect(isHostState(join(alias, "worktrees", "app", "one"))).toBe(false);
	process.env.THINKRAIL_DATA_DIR = alias;
	expect(isHostState(join(data, "access"))).toBe(true);
});

test("a folder above host state holds it", () => {
	for (const path of [root, join(root, ".pi"), data]) expect(holdsHostState(path)).toBe(true);
	expect(holdsHostState(join(data, "access"))).toBe(false);
	expect(() => assertOutsideHostState(root)).toThrow("cannot be opened as a project");
	expect(() => assertOutsideHostState(join(root, "project"))).not.toThrow();
});

test("another spelling of the same folder is the same folder on a case-insensitive volume", () => {
	const spelled = join(root, "dATA");
	expect(isHostState(join(spelled, "access"))).toBe(existsSync(spelled));
});
