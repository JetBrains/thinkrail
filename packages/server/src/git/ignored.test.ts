import { afterEach, beforeEach, expect, onTestFinished, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as gitExec from "./gitExec";
import { ignoredPaths, prepareSiblingIgnores } from "./ignored";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "trpi-ignored-test-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
	const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
	if (!result.success) throw new Error(result.stderr.toString());
	return result.stdout.toString().trim();
}

function addSubmodule(dir: string) {
	git(dir, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
}

function watchGit() {
	const spy = spyOn(gitExec, "gitAsync");
	onTestFinished(() => {
		spy.mockRestore();
	});
	return spy;
}

function repo(): string {
	const dir = join(root, "repo");
	mkdirSync(join(dir, "dist", "sub"), { recursive: true });
	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(join(dir, ".gitignore"), "dist/\n*.log\n");
	writeFileSync(join(dir, "dist", "sub", "a.js"), "");
	writeFileSync(join(dir, "src", "x.log"), "");
	writeFileSync(join(dir, "src", "y.ts"), "");
	git(dir, "init", "-q");
	return dir;
}

test("ignoredPaths reports ignored folders, files and everything inside an ignored folder", async () => {
	const dir = repo();
	const ignored = await ignoredPaths(dir, [
		"dist",
		"src",
		"src/x.log",
		"src/y.ts",
		"dist/sub/a.js",
	]);
	expect([...ignored].sort()).toEqual(["dist", "dist/sub/a.js", "src/x.log"]);
	expect(await ignoredPaths(dir, ["src", "src/y.ts"])).toEqual(new Set());
});

test("ignoredPaths uses a single index check after the rule pass for a wide batch with few matches", async () => {
	const dir = repo();
	const spawn = Bun.spawn;
	let runs = 0;
	let running = 0;
	let peak = 0;
	const spy = spyOn(Bun, "spawn").mockImplementation(((...args: Parameters<typeof Bun.spawn>) => {
		const proc = spawn(...args);
		runs += 1;
		running += 1;
		peak = Math.max(peak, running);
		void proc.exited.then(() => {
			running -= 1;
		});
		return proc;
	}) as typeof Bun.spawn);
	try {
		const many = Array.from(
			{ length: 3000 },
			(_, index) => `src/${"n".repeat(50)}-${index}.${index % 300 === 0 ? "log" : "ts"}`,
		);
		expect((await ignoredPaths(dir, many)).size).toBe(10);
	} finally {
		spy.mockRestore();
	}
	expect(runs).toBe(2);
	expect(peak).toBe(1);
});

test("ignoredPaths reports every match when the matches need several git runs", async () => {
	const dir = repo();
	const many = Array.from({ length: 1500 }, (_, index) => `src/${"n".repeat(20)}-${index}.log`);
	expect((await ignoredPaths(dir, many)).size).toBe(1500);
});

test("a wide v4 listing checks for index-only rules once and confirms only matches", async () => {
	const dir = repo();
	git(dir, "add", "-f", ".gitignore", "src/x.log");
	git(dir, "update-index", "--index-version=4");
	const spy = watchGit();
	const clean = Array.from({ length: 4096 }, (_, i) => `pkg-${i}`);
	expect(await ignoredPaths(dir, [...clean, "dist", "src/x.log"])).toEqual(new Set(["dist"]));
	expect(spy.mock.calls).toHaveLength(3);
	expect(spy.mock.calls[0]?.[1]).toContain("ls-files");
	expect(spy.mock.calls[1]?.[1]).toContain("--no-index");
	expect(spy.mock.calls[2]?.[1].slice(4)).toEqual(["./dist", "./src/x.log"]);
});

test("dense v4 listings balance indexed checks and respect tracked files and exceptions", async () => {
	const dir = repo();
	writeFileSync(join(dir, ".gitignore"), "*.log\n!keep.log\n");
	git(dir, "add", "-f", ".gitignore", "src/x.log");
	git(dir, "update-index", "--index-version=4");
	const spy = watchGit();
	const logs = Array.from({ length: 1023 }, (_, i) => `src/${i}.log`);
	const paths = [...logs, "src/keep.log", "src/x.log"];
	expect(await ignoredPaths(dir, paths)).toEqual(new Set(logs));
	const commands = spy.mock.calls.map(([, args]) => args);
	expect(commands.map((args) => args.length - 4)).toEqual([513, 512]);
	expect(commands.flatMap((args) => args.slice(4))).toEqual(paths.map((path) => `./${path}`));
});

test("a single likely match in a wide v4 directory keeps the rule filter", async () => {
	const dir = repo();
	git(dir, "add", ".gitignore");
	git(dir, "update-index", "--index-version=4");
	const spy = watchGit();
	const clean = Array.from({ length: 1024 }, (_, i) => `src/${i}.ts`);
	expect(await ignoredPaths(dir, ["src/x.log", ...clean])).toEqual(new Set(["src/x.log"]));
	expect(spy.mock.calls).toHaveLength(3);
	expect(spy.mock.calls[0]?.[1]).toContain("ls-files");
	expect(spy.mock.calls[1]?.[1]).toContain("--no-index");
	expect(spy.mock.calls[2]?.[1].slice(4)).toEqual(["./src/x.log"]);
});

test.each(["GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS"])(
	"v4 discovery still finds nested index-only rules with %s",
	async (flag) => {
		const dir = repo();
		const rule = "dist/sub/.gitignore";
		writeFileSync(join(dir, rule), "*.tmp\n");
		git(dir, "add", "-f", rule);
		git(dir, "update-index", "--skip-worktree", rule);
		git(dir, "update-index", "--index-version=4");
		rmSync(join(dir, rule));
		const spy = watchGit();
		const paths = Array.from({ length: 1025 }, (_, i) => `src/${i}.ts`);
		const previous = process.env[flag];
		try {
			process.env[flag] = "1";
			await ignoredPaths(dir, paths);
		} finally {
			if (previous === undefined) delete process.env[flag];
			else process.env[flag] = previous;
		}
		expect(spy.mock.calls[0]?.[1]).toContain("ls-files");
		expect(spy.mock.calls.every(([, args]) => !args.includes("--no-index"))).toBe(true);
	},
);

test("dense v4 siblings keep their indexed results independent", async () => {
	const dir = repo();
	git(dir, "add", "-f", ".gitignore", "src/x.log");
	git(dir, "update-index", "--index-version=4");
	const spy = watchGit();
	const logs = Array.from({ length: 1024 }, (_, i) => `other/${i}.log`);
	const lookup = await prepareSiblingIgnores(dir, ["src/x.log", ...logs]);
	expect(await lookup(["src/x.log"])).toEqual(new Set());
	expect(await lookup(logs)).toEqual(new Set(logs));
	expect(spy.mock.calls).toHaveLength(2);
	expect(spy.mock.calls.every(([, args]) => args.includes("--"))).toBe(true);
});

test("a wide v4 sibling can take several commands within one group", async () => {
	const dir = repo();
	writeFileSync(join(dir, ".gitignore"), "*.log\n!*.log\n");
	git(dir, "add", ".gitignore");
	git(dir, "update-index", "--index-version=4");
	const spy = watchGit();
	const siblings = ["a", "b", "c"].map((dir) =>
		Array.from({ length: 1025 }, (_, i) => `${dir}/${i}.log`),
	);
	const lookup = await prepareSiblingIgnores(dir, siblings.flat());
	for (const paths of siblings) expect(await lookup(paths)).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(2);
	expect(spy.mock.calls[1]?.[1]).toContain("--no-index");
});

test.each([
	{ count: 4097, width: 1 },
	{ count: 1025, width: 100 },
])(
	"dense v4 hints cannot bypass filtering beyond one parallel wave (%o)",
	async ({ count, width }) => {
		const dir = repo();
		writeFileSync(join(dir, ".gitignore"), "*.log\n!*.log\n");
		git(dir, "add", ".gitignore");
		git(dir, "update-index", "--index-version=4");
		const spy = watchGit();
		const paths = Array.from({ length: count }, (_, i) => `src/${"x".repeat(width)}${i}.log`);
		expect(await ignoredPaths(dir, paths)).toEqual(new Set());
		expect(spy.mock.calls).toHaveLength(2);
		expect(spy.mock.calls[0]?.[1]).toContain("ls-files");
		expect(spy.mock.calls[1]?.[1]).toContain("--no-index");
	},
);

test("a wide v4 listing falls back to indexed checks when rule discovery fails", async () => {
	const dir = repo();
	git(dir, "add", ".gitignore");
	git(dir, "update-index", "--index-version=4");
	const spy = watchGit().mockResolvedValueOnce({
		ok: false,
		out: "",
		err: "timeout",
		failure: "timeout",
	});
	const paths = Array.from({ length: 1024 }, (_, i) => `src/${i}.log`);
	expect(await ignoredPaths(dir, [...paths, "src/y.ts"])).toEqual(new Set(paths));
	expect(spy.mock.calls).toHaveLength(3);
	expect(spy.mock.calls[0]?.[1]).toContain("ls-files");
	expect(spy.mock.calls.every(([, args]) => !args.includes("--no-index"))).toBe(true);
});

test("short paths use fewer processes without exceeding either argument budget", async () => {
	const dir = repo();
	const spy = watchGit();
	const paths = Array.from({ length: 3000 }, (_, i) => `src/${i}.log`);
	expect(await ignoredPaths(dir, paths)).toEqual(new Set(paths));
	const batches = spy.mock.calls.slice(1).map(([, args]) => args.slice(4));
	expect(batches.map((args) => args.length)).toEqual([1024, 1024, 952]);
	const long = Array.from({ length: 450 }, (_, i) => `src/${"n".repeat(65)}-${i}.log`);
	expect(await ignoredPaths(dir, long)).toEqual(new Set(long));
	expect(spy.mock.calls).toHaveLength(7);
	for (const [, args] of spy.mock.calls) expect(args.slice(4).join(" ").length).toBeLessThan(24000);
});

test("ignoredPaths reads a .gitignore that a sparse checkout keeps only in the index", async () => {
	const main = join(root, "sparse");
	const linked = join(root, "sparse-linked");
	mkdirSync(join(main, "packages", "a"), { recursive: true });
	mkdirSync(join(main, "packages", "b", "src"), { recursive: true });
	writeFileSync(join(main, "packages", "a", "x"), "");
	writeFileSync(join(main, "packages", "b", "src", "y"), "");
	writeFileSync(join(main, "packages", "b", ".gitignore"), "dist/\n");
	git(root, "init", "-q", main);
	git(main, "add", "-A");
	git(
		main,
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"-c",
		"commit.gpgsign=false",
		"commit",
		"-qm",
		"i",
	);
	git(main, "worktree", "add", "-q", linked);
	writeFileSync(join(linked, ".git"), "gitdir: ../sparse/.git/worktrees/sparse-linked\n");
	for (const tree of [linked, main]) {
		git(tree, "sparse-checkout", "set", "packages/a");
		mkdirSync(join(tree, "packages", "b", "dist"), { recursive: true });
		expect([...(await ignoredPaths(tree, ["packages/b/dist", "packages/a"]))]).toEqual([
			"packages/b/dist",
		]);
		const lookup = await prepareSiblingIgnores(tree, [
			...Array.from({ length: 128 }, (_, i) => `packages/a/${i}`),
			"packages/b/dist",
		]);
		expect((await lookup(["packages/b/dist"])).has("packages/b/dist")).toBe(true);
	}
});

test.each([
	{ prefix: "", options: [] },
	{ prefix: "packages/app/", options: [] },
	{ prefix: "", options: ["--split-index"] },
	{ prefix: "", options: ["--index-version=4"] },
	{ prefix: "packages/app/", options: ["--index-version=4"] },
])(
	"manual skip-worktree rules apply regardless of sibling group size (%o)",
	async ({ prefix, options }) => {
		const dir = repo();
		const rule = `${prefix}.gitignore`;
		const hidden = `${prefix}src/x.tr-skip`;
		const exempt = `${prefix}docs/keep.tr-skip`;
		for (const folder of ["src", "docs"]) mkdirSync(join(dir, prefix, folder), { recursive: true });
		writeFileSync(join(dir, hidden), "");
		writeFileSync(join(dir, exempt), "");
		writeFileSync(join(dir, rule), "*.tr-skip\n!keep.tr-skip\n");
		git(dir, "add", rule);
		git(dir, "update-index", "--skip-worktree", rule);
		if (options.length) git(dir, "update-index", ...options);
		rmSync(join(dir, rule));

		expect(await ignoredPaths(dir, [hidden])).toEqual(new Set([hidden]));
		const nested = join(dir, prefix, "src");
		expect(await ignoredPaths(nested, ["x.tr-skip"])).toEqual(new Set(["x.tr-skip"]));
		const wide = Array.from({ length: 1024 }, (_, i) => `${i}.md`);
		expect(await ignoredPaths(nested, ["x.tr-skip", ...wide])).toEqual(new Set(["x.tr-skip"]));
		for (const size of [2, 128, 129, 1025]) {
			const docs = [exempt, ...Array.from({ length: size - 2 }, (_, i) => `${prefix}docs/${i}.md`)];
			const lookup = await prepareSiblingIgnores(dir, [hidden, ...docs]);
			expect((await lookup([hidden])).has(hidden)).toBe(true);
			expect((await lookup(docs)).has(exempt)).toBe(false);
		}
	},
);

test("rule checks, index checks and retries share eight slots across worktrees", async () => {
	const dir = repo();
	const gate = Promise.withResolvers<void>();
	let active = 0;
	let peak = 0;
	const spy = watchGit().mockImplementation(async (_, args) => {
		active++;
		peak = Math.max(peak, active);
		await gate.promise;
		active--;
		if (args.includes("--stdin")) return { ok: true, err: "", out: "./src/a.log\0" };
		if (args.includes("./bad/x") && args.includes("./ok/y"))
			return { ok: false, out: "", err: "timeout", failure: "timeout" };
		return { ok: true, out: args.at(-1) === "./src/a.log" ? "./src/a.log\n" : "", err: "" };
	});
	const tasks = Array.from({ length: 12 }, async (_, i) => {
		if (i % 2 === 0) return ignoredPaths(dir, ["src/a.log"]);
		const lookup = await prepareSiblingIgnores(root, ["bad/x", "ok/y"]);
		await lookup(["bad/x"]);
		return lookup(["ok/y"]);
	});
	await new Promise<void>((resolve) => setImmediate(resolve));
	const started = spy.mock.calls.length;
	gate.resolve();
	const results = await Promise.all(tasks);
	expect(started).toBe(8);
	expect(peak).toBe(8);
	expect(active).toBe(0);
	expect(spy).toHaveBeenCalledTimes(30);
	for (const [i, result] of results.entries())
		expect(result).toEqual(new Set(i % 2 ? [] : ["src/a.log"]));
});

function largeIndexRepo() {
	const dir = repo();
	const blob = git(dir, "hash-object", "-w", ".gitignore");
	const entries = join(root, "entries");
	writeFileSync(
		entries,
		Array.from(
			{ length: 65_536 },
			(_, i) => `100644 ${blob}\ttracked/${String(i).padStart(5, "0")}.ts\n`,
		).join(""),
	);
	const add = Bun.spawnSync(
		["git", "-C", dir, "update-index", "--index-version=2", "--index-info"],
		{ stdin: Bun.file(entries) },
	);
	if (!add.success) throw new Error(add.stderr.toString());
	return dir;
}

test("two clean sibling listings avoid reading a large v2 index", async () => {
	const dir = largeIndexRepo();
	const spy = watchGit();
	const lookup = await prepareSiblingIgnores(dir, ["src/y.ts", "other/y.ts"]);
	expect(await lookup(["src/y.ts"])).toEqual(new Set());
	expect(await lookup(["other/y.ts"])).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(1);
	expect(spy.mock.calls[0]?.[1]).toContain("--no-index");
	writeFileSync(join(dir, ".gitignore"), "*.log\n!keep.log\n");
	const mixed = await prepareSiblingIgnores(dir, ["src/x.log", "other/keep.log"]);
	expect((await mixed(["src/x.log"])).has("src/x.log")).toBe(true);
	expect((await mixed(["other/keep.log"])).has("other/keep.log")).toBe(false);
	expect(spy.mock.calls).toHaveLength(2);
	expect(spy.mock.calls[1]?.[1]).not.toContain("--no-index");
	const nested = join(dir, "src", "child");
	mkdirSync(nested);
	const clean = Array.from({ length: 1024 }, (_, i) => `src/${i}.ts`);
	expect(await ignoredPaths(nested, clean)).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(3);
	expect(spy.mock.calls[2]?.[1]).toContain("--no-index");
	writeFileSync(join(dir, ".gitignore"), "**/x.l?g\n!other/x.log\n");
	const wildcard = await prepareSiblingIgnores(dir, ["src/x.log", "other/x.log"]);
	expect((await wildcard(["src/x.log"])).has("src/x.log")).toBe(true);
	expect((await wildcard(["other/x.log"])).has("other/x.log")).toBe(false);
	expect(spy.mock.calls).toHaveLength(4);
	expect(spy.mock.calls[3]?.[1]).not.toContain("--no-index");
});

test.each([false, true])(
	"a clean sibling finishes before a mixed large index check (reversed: %o)",
	async (reversed) => {
		const dir = largeIndexRepo();
		const clean = ["docs/intro.md"];
		const logs = ["src/x.log", "src/y.ts"];
		const order: string[] = [];
		const spy = watchGit().mockImplementation(async (_, args) => {
			if (args.includes("--no-index"))
				return { ok: false, out: "\0\0\0./docs/intro.md\0", err: "" };
			await new Promise<void>((resolve) => setImmediate(resolve));
			order.push("index");
			return { ok: true, out: "./src/x.log\n", err: "" };
		});
		const paths = reversed ? [...logs, ...clean] : [...clean, ...logs];
		const lookup = await prepareSiblingIgnores(dir, paths);
		const ignored = lookup(logs);
		expect(await lookup(clean)).toEqual(new Set());
		order.push("clean");
		expect(await ignored).toEqual(new Set(["src/x.log"]));
		expect(order).toEqual(["clean", "index"]);
		expect(spy).toHaveBeenCalledTimes(2);
		expect(spy.mock.calls[0]?.[1]).not.toContain("--no-index");
		expect(await spy.mock.calls[1]?.[2]?.stdin?.text()).toBe("./docs/intro.md\0");
	},
);

test("a nested rule and a forced tracked file override large index hints", async () => {
	const dir = largeIndexRepo();
	mkdirSync(join(dir, "docs"));
	writeFileSync(join(dir, "docs", ".gitignore"), "*.md\n");
	git(dir, "add", "-f", "src/x.log");
	const lookup = await prepareSiblingIgnores(dir, ["docs/note.md", "src/x.log"]);
	expect((await lookup(["docs/note.md"])).has("docs/note.md")).toBe(true);
	expect((await lookup(["src/x.log"])).has("src/x.log")).toBe(false);
});

test.each([
	{ ok: false, out: "", err: "timeout", failure: "timeout" as const },
	{ ok: false, out: "\0\0\0./docs/clean.md\0", err: "" },
])("an incomplete early check defers to the full index without retries (%o)", async (failure) => {
	const dir = largeIndexRepo();
	const spy = watchGit().mockImplementation(async (_, args) => {
		if (args.includes("--no-index")) return failure;
		await new Promise<void>((resolve) => setImmediate(resolve));
		return { ok: true, out: "./docs/note.md\n", err: "" };
	});
	const docs = ["docs/clean.md", "docs/note.md"];
	const lookup = await prepareSiblingIgnores(dir, [...docs, "src/x.log"]);
	expect(await lookup(docs)).toEqual(new Set(["docs/note.md"]));
	expect(spy).toHaveBeenCalledTimes(2);
});

test("a slow rule probe cannot delay the index or trigger another probe while busy", async () => {
	const dir = largeIndexRepo();
	const gate = Promise.withResolvers<void>();
	const spy = watchGit().mockImplementation(async (_, args) => {
		if (args.includes("--no-index")) await gate.promise;
		return { ok: true, out: "./src/x.log\n", err: "" };
	});
	try {
		for (let i = 0; i < 2; i++) {
			const lookup = await prepareSiblingIgnores(dir, ["docs/note.md", "src/x.log"]);
			expect((await lookup(["docs/note.md"])).has("docs/note.md")).toBe(false);
			expect((await lookup(["src/x.log"])).has("src/x.log")).toBe(true);
		}
		expect(spy).toHaveBeenCalledTimes(3);
	} finally {
		gate.resolve();
	}
});

test("concurrent mixed groups reserve the ignore slots for indexed checks", async () => {
	const dir = largeIndexRepo();
	const gate = Promise.withResolvers<void>();
	let started = 0;
	const spy = watchGit().mockImplementation(async (_, args) => {
		if (++started === 8) gate.resolve();
		await gate.promise;
		return { ok: true, out: args.filter((arg) => arg.endsWith(".log")).join("\n"), err: "" };
	});
	await Promise.all(
		Array.from({ length: 8 }, async (_, i) => {
			const clean = `p${i}/docs/a.md`;
			const log = `p${i}/src/x.log`;
			const lookup = await prepareSiblingIgnores(dir, [clean, log]);
			expect((await lookup([clean])).has(clean)).toBe(false);
			expect((await lookup([log])).has(log)).toBe(true);
		}),
	);
	expect(spy).toHaveBeenCalledTimes(8);
	expect(spy.mock.calls.every(([, args]) => !args.includes("--no-index"))).toBe(true);
});

test("ignoredPaths reports nothing outside a repository", async () => {
	const plain = join(root, "plain");
	mkdirSync(plain);
	expect(await ignoredPaths(plain, ["a.log"])).toEqual(new Set());
});

test("an absent repository fails once without retrying every listing", async () => {
	const plain = join(root, "empty");
	mkdirSync(plain);
	const spy = watchGit();
	const paths = Array.from({ length: 32 }, (_, i) => `d${i}/x.log`);
	const lookup = await prepareSiblingIgnores(plain, paths);
	for (const path of paths) expect(await lookup([path])).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(1);
	const wide = Array.from({ length: 3000 }, (_, i) => `a/${i}.log`);
	expect(await ignoredPaths(plain, wide)).toEqual(new Set());
	const shared = await prepareSiblingIgnores(plain, [...wide, "b/y"]);
	expect(await shared(wide)).toEqual(new Set());
	expect(await shared(["b/y"])).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(3);
});

test("a nested worktree path still consults the enclosing repository", async () => {
	const dir = join(repo(), "src");
	expect(await ignoredPaths(dir, ["x.log", "y.ts"])).toEqual(new Set(["x.log"]));
	const many = Array.from({ length: 513 }, (_, i) => `a/${i}.ts`);
	const lookup = await prepareSiblingIgnores(dir, [...many, "b/x.log"]);
	expect((await lookup(["b/x.log"])).has("b/x.log")).toBe(true);
});

test("an indexed gitlink does not delay a clean sibling with a failed shared attempt", async () => {
	const dir = repo();
	addSubmodule(dir);
	const spy = watchGit();
	const lookup = await prepareSiblingIgnores(dir, ["sub/inside.ts", "src/y.ts"]);
	expect(await Promise.all([lookup(["sub/inside.ts"]), lookup(["src/y.ts"])])).toEqual([
		new Set(),
		new Set(),
	]);
	expect(spy.mock.calls).toHaveLength(2);
	const siblings = Array.from({ length: 12 }, (_, i) => `s${i}/x.log`);
	const group = await prepareSiblingIgnores(dir, ["sub/inside.ts", ...siblings]);
	expect(await group(["sub/inside.ts"])).toEqual(new Set());
	for (const path of siblings) expect((await group([path])).has(path)).toBe(true);
	expect(spy.mock.calls).toHaveLength(4);
});

test("ignoredPaths does not report a folder that holds a tracked file", async () => {
	const dir = repo();
	writeFileSync(join(dir, "dist", "keep.js"), "");
	git(dir, "add", "-f", "dist/keep.js");
	const ignored = await ignoredPaths(dir, ["dist", "dist/keep.js", "dist/sub"]);
	expect([...ignored]).toEqual(["dist/sub"]);
});

test.skipIf(process.platform === "win32")(
	"ignoredPaths reads a name like pathspec magic as a plain path",
	async () => {
		const dir = repo();
		for (const name of [":!x", ":(glob)y"]) mkdirSync(join(dir, name));
		writeFileSync(join(dir, ".gitignore"), "dist/\n:!x/\n");
		const ignored = await ignoredPaths(dir, [":!x", ":(glob)y", "dist", "src"]);
		expect([...ignored].sort()).toEqual([":!x", "dist"]);
	},
);

test("a symlink in the rule check does not hide matches in later directories", async () => {
	const dir = repo();
	symlinkSync(
		join(dir, "src"),
		join(dir, "link"),
		process.platform === "win32" ? "junction" : "dir",
	);
	const src = [...Array.from({ length: 128 }, (_, i) => `src/${i}.log`), "src/x.log"];
	const link = ["link/x.log"];
	const lookup = await prepareSiblingIgnores(dir, [...link, ...src]);
	const ignored = await lookup(src);
	expect(src.filter((path) => ignored.has(path))).toEqual(src);
	expect((await lookup(link)).has("link/x.log")).toBe(
		(await ignoredPaths(dir, link)).has("link/x.log"),
	);
});

test("one refused directory separates from healthy siblings without dropping the refused listing", async () => {
	const dir = repo();
	addSubmodule(dir);
	const healthy = Array.from({ length: 31 }, (_, i) => `pkg-${i}/x.log`);
	const spy = watchGit();
	const lookup = await prepareSiblingIgnores(dir, ["sub/x.log", ...healthy]);
	const sub = lookup(["sub/x.log"]);
	for (const path of healthy) expect((await lookup([path])).has(path)).toBe(true);
	expect(await sub).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(3);
});

test.each([
	{ ok: false, out: "", err: "fatal: './missing/path'" },
	{ ok: false, out: "./other/partial.log\n", err: "fatal: truncated" },
	{ ok: false, out: "", err: "timeout './a/log'", failure: "timeout" as const },
	{ ok: false, out: "", err: "failed to start", failure: "launch" as const },
])(
	"incomplete shared index results leave each listing an independent check (%o)",
	async (failure) => {
		const dir = repo();
		const paths = ["a/log", ...Array.from({ length: 15 }, (_, i) => `pkg-${i}/log`), "src/x.log"];
		const spy = watchGit().mockResolvedValueOnce(failure);
		const lookup = await prepareSiblingIgnores(dir, paths);
		expect(await lookup(["src/x.log"])).toEqual(new Set(["src/x.log"]));
		expect(spy.mock.calls).toHaveLength(2);
		expect(spy.mock.calls[1]?.[1].slice(-2)).toEqual(["--", "./src/x.log"]);
	},
);

test.each([false, true])(
	"a clean listing finishes before the shared index result and never retries (index failure: %o)",
	async (fails) => {
		const dir = repo();
		const clean = Array.from({ length: 127 }, (_, i) => `docs/${i}.md`);
		const order: string[] = [];
		const spy = watchGit()
			.mockResolvedValueOnce({ ok: true, out: "./src/x.log\0./dist/y.log\0", err: "" })
			.mockImplementationOnce(async () => {
				await new Promise<void>((resolve) => setImmediate(resolve));
				order.push("index");
				return fails
					? { ok: false, out: "", err: "fatal: unknown" }
					: { ok: true, out: "./src/x.log\n./dist/y.log\n", err: "" };
			});
		const lookup = await prepareSiblingIgnores(dir, [...clean, "src/x.log", "dist/y.log"]);
		const src = lookup(["src/x.log"]);
		const dist = lookup(["dist/y.log"]);
		const docs = await lookup(clean);
		order.push("clean");
		expect((await src).has("src/x.log")).toBe(true);
		expect((await dist).has("dist/y.log")).toBe(true);
		expect(order).toEqual(["clean", "index"]);
		expect(docs).toEqual(new Set());
		expect(await lookup(clean)).toEqual(new Set());
		expect(spy.mock.calls[0]?.[1]).toContain("--no-index");
		expect(spy.mock.calls[1]?.[1].slice(-3)).toEqual(["--", "./src/x.log", "./dist/y.log"]);
		expect(spy.mock.calls).toHaveLength(fails ? 4 : 2);
	},
);

test("an index retry only resubmits the remaining candidates after a successful rule check", async () => {
	const dir = repo();
	const clean = Array.from({ length: 128 }, (_, i) => `docs/${i}.md`);
	const healthy = Array.from({ length: 16 }, (_, i) => `src/${i}.log`);
	const refused = "sub/x.log";
	const spy = watchGit()
		.mockResolvedValueOnce({
			ok: true,
			out: [refused, ...healthy].map((p) => `./${p}\0`).join(""),
			err: "",
		})
		.mockResolvedValueOnce({ ok: false, out: "", err: `fatal: './${refused}'` });
	const lookup = await prepareSiblingIgnores(dir, [...clean, refused, ...healthy]);
	expect(await lookup(clean)).toEqual(new Set());
	expect(await lookup(healthy)).toEqual(new Set(healthy));
	expect(spy.mock.calls).toHaveLength(3);
	expect(spy.mock.calls[2]?.[1].slice(4)).toEqual(healthy.map((path) => `./${path}`));
	expect(await lookup([refused])).toEqual(new Set([refused]));
	expect(spy.mock.calls).toHaveLength(4);
});

test.each([false, true])(
	"a wide listing finishes without waiting for a wider directory (reversed: %o)",
	async (reversed) => {
		const dir = repo();
		const wide = Array.from({ length: 513 }, (_, i) => `wide/${i}.log`);
		const wider = Array.from({ length: 3000 }, (_, i) => `wider/${i}.log`);
		const paths = reversed ? [...wider, ...wide] : [...wide, ...wider];
		const release = Promise.withResolvers<void>();
		const order: string[] = [];
		watchGit().mockImplementation(async (_, args) => {
			if (args.includes("--no-index"))
				return { ok: true, out: paths.map((p) => `./${p}\0`).join(""), err: "" };
			if (args.some((arg) => arg.startsWith("./wider/"))) await release.promise;
			return { ok: true, out: args.slice(4).join("\n"), err: "" };
		});
		const lookup = await prepareSiblingIgnores(dir, paths);
		const a = Promise.resolve(lookup(wide)).then((found) => {
			order.push("wide");
			return found;
		});
		const b = lookup(wider);
		await new Promise<void>((resolve) => setImmediate(resolve));
		order.push("release");
		release.resolve();
		const [small, large] = await Promise.all([a, b]);
		expect(order).toEqual(["wide", "release"]);
		expect(small).toEqual(new Set(wide));
		expect(large).toEqual(new Set(wider));
	},
);

test("a failed shared rule pass falls back to the full listing including tracked paths", async () => {
	const dir = repo();
	git(dir, "add", "-f", "src/x.log");
	const listing = ["src/x.log", "src/new.log", "src/y.ts"];
	const expected = await ignoredPaths(dir, listing);
	const spy = watchGit().mockResolvedValueOnce({
		ok: false,
		out: "./src/x.log\0",
		err: "fatal: failed",
	});
	const lookup = await prepareSiblingIgnores(dir, [
		...Array.from({ length: 128 }, (_, i) => `large/${i}`),
		...listing,
	]);
	expect(await lookup(listing)).toEqual(expected);
	expect(expected).toEqual(new Set(["src/new.log"]));
	expect(spy.mock.calls[0]?.[1]).toContain("--no-index");
	expect(spy.mock.calls).toHaveLength(3);
});

test("a second refusal ends shared retries and no diagnostic drops an input", async () => {
	const dir = repo();
	const paths = Array.from({ length: 16 }, (_, i) => `pkg-${i}/file.log`);
	const spy = watchGit()
		.mockResolvedValueOnce({ ok: false, out: "", err: `fatal: './${paths[0]}'` })
		.mockResolvedValueOnce({ ok: false, out: "", err: `fatal: './${paths[1]}'` });
	const lookup = await prepareSiblingIgnores(dir, paths);
	const results = await Promise.all(paths.map((path) => lookup([path])));
	for (const [i, path] of paths.entries()) expect(results[i]?.has(path)).toBe(true);
	expect(spy.mock.calls).toHaveLength(2 + paths.length);
});

test("a healthy sibling can finish before another listing's isolated check", async () => {
	const dir = repo();
	const pending = Promise.withResolvers<Awaited<ReturnType<typeof gitExec.gitAsync>>>();
	const spy = watchGit()
		.mockResolvedValueOnce({ ok: false, out: "", err: "fatal: unknown" })
		.mockImplementationOnce(() => pending.promise);
	const lookup = await prepareSiblingIgnores(dir, ["blocked/x.log", "src/x.log"]);
	const blocked = lookup(["blocked/x.log"]);
	expect(await lookup(["src/x.log"])).toEqual(new Set(["src/x.log"]));
	pending.resolve({ ok: false, out: "", err: "timeout", failure: "timeout" });
	expect(await blocked).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(3);
});

test("clean shared listings need only one check even with a nonzero no-match exit", async () => {
	const dir = repo();
	const spy = watchGit();
	const lookup = await prepareSiblingIgnores(dir, ["src/y.ts", "other/y.ts"]);
	expect(await lookup(["src/y.ts"])).toEqual(new Set());
	expect(await lookup(["other/y.ts"])).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(1);
});

test("a path git refuses preserves other directories in the same and later index batches", async () => {
	const dir = repo();
	addSubmodule(dir);
	const paths = [
		"sub/inside.log",
		...Array.from({ length: 1_500 }, (_, index) => `src/file-${index}.log`),
		"src/last.log",
	];
	const lookup = await prepareSiblingIgnores(dir, paths);
	const ignored = await lookup(paths.slice(1));
	expect((await lookup(["sub/inside.log"])).has("sub/inside.log")).toBe(false);
	expect(ignored.has("src/file-0.log")).toBe(true);
	expect(ignored.has("src/last.log")).toBe(true);
});

test("a gitlink without a checkout does not hide ignored watcher directories on v4", async () => {
	const dir = repo();
	addSubmodule(dir);
	git(dir, "update-index", "--index-version=4");
	mkdirSync(join(dir, "sub", "scratch"), { recursive: true });
	mkdirSync(join(dir, "app", "dist"), { recursive: true });
	expect(await ignoredPaths(dir, ["sub/scratch", "app/dist"])).toEqual(new Set(["app/dist"]));
});

test("a refused path retries only the failed standalone batch once", async () => {
	const dir = repo();
	addSubmodule(dir);
	const paths = Array.from({ length: 1200 }, (_, i) => `src/${i}.log`);
	const spy = watchGit();
	expect(await ignoredPaths(dir, ["sub/x.log", ...paths])).toEqual(new Set(paths));
	const batches = spy.mock.calls.slice(1).map(([, args]) => args.slice(4));
	expect(batches.map((args) => args.length)).toEqual([1024, 177, 1023]);
	expect(batches[2]).toEqual(batches[0]?.slice(1));
});

test("standalone recovery keeps partial matches and stops at a second refusal", async () => {
	const dir = repo();
	const spy = watchGit()
		.mockResolvedValueOnce({ ok: false, out: "./a.log\0", err: "fatal: pathspec './bad/x'" })
		.mockResolvedValueOnce({ ok: false, out: "./b.log\0", err: "fatal: pathspec './bad/y'" });
	const paths = ["a.log", "bad/x", "b.log", "bad/y", "c.log"];
	expect(await ignoredPaths(dir, paths)).toEqual(new Set(["a.log", "b.log"]));
	expect(spy.mock.calls).toHaveLength(3);
	expect(await spy.mock.calls[1]?.[2]?.stdin?.text()).toBe("./b.log\0./bad/y\0./c.log\0");
	expect(spy.mock.calls[2]?.[1].slice(4)).toEqual(["./a.log", "./b.log"]);
});

for (const [label, path] of [
	["quote", 'src/a"b.log'],
	["tab", "src/a\tb.log"],
	["newline", "src/a\nb.log"],
	["backslash", "src/a\\b.log"],
	["control character", "src/a\u0001b.log"],
	["non-ASCII", "src/ä·日本.log"],
	["pathspec magic", ":(glob)literal.log"],
] as const) {
	test(`ignoredPaths preserves a literal filename containing ${label}`, async () => {
		const dir = repo();
		expect(await ignoredPaths(dir, [path, "src/y.ts"])).toEqual(new Set([path]));
	});
}
