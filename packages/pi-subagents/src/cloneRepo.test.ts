import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { cloneRepoUrlViolation, createCloneRepoTool } from "./cloneRepo";

type ToolContext = Parameters<ToolDefinition["execute"]>[4];

const root = mkdtempSync(join(tmpdir(), "pi-subagents-clone-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test.each([
	"https://gitlab.com/group/project.git",
	"https://codeberg.org/forgejo/forgejo",
	"https://git.sr.ht/~sircmpwn/scdoc",
])("accepts %s", (url) => {
	expect(cloneRepoUrlViolation(url)).toBeUndefined();
});

test.each([
	["http://gitlab.com/a/b", "only https:// URLs can be cloned (no ssh, git, file or local paths)"],
	["git@github.com:a/b.git", "only https:// URLs can be cloned (no ssh, git, file or local paths)"],
	["ssh://git@host/a/b", "only https:// URLs can be cloned (no ssh, git, file or local paths)"],
	["file:///etc", "only https:// URLs can be cloned (no ssh, git, file or local paths)"],
	["/tmp/repo", "only https:// URLs can be cloned (no ssh, git, file or local paths)"],
	["ext::sh -c touch% /tmp/pwned", "whitespace, a backslash or a control character"],
	["ext::sh", "only https:// URLs can be cloned (no ssh, git, file or local paths)"],
	["https://host/a::b", 'a "::" transport form'],
	["--upload-pack=touch /tmp/x", "whitespace, a backslash or a control character"],
	["-c core.sshCommand=x", "whitespace, a backslash or a control character"],
	["--upload-pack=x", "only https:// URLs can be cloned (no ssh, git, file or local paths)"],
	["https://user:pw@host/a/b", "credentials in the URL"],
	["https://host/a/b?x=1", "a query string or fragment"],
	["https://host/", "no repository path"],
	["https://host/a b", "whitespace, a backslash or a control character"],
	["https://host\\a/b", "whitespace, a backslash or a control character"],
	["", "an empty or overlong URL"],
])("rejects %j", (url, reason) => {
	expect(cloneRepoUrlViolation(url)).toBe(reason);
});

function cloneTool(run: (args: readonly string[]) => Promise<void>, toolRoot = root) {
	let tool: ToolDefinition | undefined;
	const handlers = new Map<string, () => void>();
	const pi = {
		registerTool: (definition: ToolDefinition) => {
			tool = definition;
		},
		on: (event: string, handler: () => void) => handlers.set(event, handler),
	} as unknown as ExtensionAPI;
	void createCloneRepoTool({ root: toolRoot, run: async (args) => run(args) })(pi);
	if (!tool) throw new Error("clone_repo not registered");
	const registered = tool;
	return {
		clone: (url: string) =>
			registered.execute("call-1", { url }, undefined, undefined, {} as ToolContext),
		shutdown: () => handlers.get("session_shutdown")?.(),
	};
}

test("a clone is shallow, single-branch, https-only and options end before the URL", async () => {
	const calls: string[][] = [];
	const { clone, shutdown } = cloneTool(async (args) => {
		calls.push([...args]);
		mkdirSync(args.at(-1) ?? "", { recursive: true });
	});
	const result = await clone("https://gitlab.com/group/project.git");
	const [args = []] = calls;
	expect(args.slice(0, 4)).toEqual([
		"-c",
		"protocol.allow=never",
		"-c",
		"protocol.https.allow=always",
	]);
	expect(args).toContain("--depth=1");
	expect(args).toContain("--single-branch");
	expect(args.indexOf("--")).toBe(args.length - 3);
	expect(args.at(-2)).toBe("https://gitlab.com/group/project.git");
	const dest = args.at(-1) ?? "";
	expect(dest.startsWith(root)).toBe(true);
	expect(dest.endsWith("/project")).toBe(true);
	expect(result.details).toEqual({ path: dest, url: "https://gitlab.com/group/project.git" });
	expect(existsSync(dest)).toBe(true);
	shutdown();
	expect(existsSync(dest)).toBe(false);
});

test("a refused URL never reaches git and a failed clone leaves nothing behind", async () => {
	let ran = 0;
	const refusing = cloneTool(async () => {
		ran++;
	});
	await expect(refusing.clone("git@github.com:a/b.git")).rejects.toThrow(
		"Refused: clone_repo does not accept this URL",
	);
	expect(ran).toBe(0);
	const failingRoot = join(root, "failing");
	const failing = cloneTool(async () => {
		throw new Error("fatal: repository not found");
	}, failingRoot);
	await expect(failing.clone("https://host/a/b")).rejects.toThrow(
		"Could not clone https://host/a/b: fatal: repository not found",
	);
	expect(readdirSync(failingRoot)).toEqual([]);
});
