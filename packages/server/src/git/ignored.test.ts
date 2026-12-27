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

function repo(): string {
	const dir = join(root, "repo");
	mkdirSync(join(dir, "dist", "sub"), { recursive: true });
	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(join(dir, ".gitignore"), "dist/\n*.log\n");
	writeFileSync(join(dir, "dist", "sub", "a.js"), "");
	writeFileSync(join(dir, "src", "x.log"), "");
	writeFileSync(join(dir, "src", "y.ts"), "");
	const init = Bun.spawnSync(["git", "init", "-q", dir]);
	if (!init.success) throw new Error("git init failed");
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

test("ignoredPaths checks a wide batch in one git process when few paths match a rule", async () => {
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

test("ignoredPaths reads a .gitignore that a sparse checkout keeps only in the index", async () => {
	const run = (cwd: string, ...args: string[]) => {
		const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
		if (!result.success) throw new Error(result.stderr.toString());
	};
	const main = join(root, "sparse");
	const linked = join(root, "sparse-linked");
	mkdirSync(join(main, "packages", "a"), { recursive: true });
	mkdirSync(join(main, "packages", "b", "src"), { recursive: true });
	writeFileSync(join(main, "packages", "a", "x"), "");
	writeFileSync(join(main, "packages", "b", "src", "y"), "");
	writeFileSync(join(main, "packages", "b", ".gitignore"), "dist/\n");
	run(root, "init", "-q", main);
	run(main, "add", "-A");
	run(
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
	run(main, "worktree", "add", "-q", linked);
	writeFileSync(join(linked, ".git"), "gitdir: ../sparse/.git/worktrees/sparse-linked\n");
	for (const tree of [linked, main]) {
		run(tree, "sparse-checkout", "set", "packages/a");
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

test("ignoredPaths reports nothing outside a repository", async () => {
	const plain = join(root, "plain");
	mkdirSync(plain);
	expect(await ignoredPaths(plain, ["a.log"])).toEqual(new Set());
});

test("ignoredPaths does not report a folder that holds a tracked file", async () => {
	const dir = repo();
	writeFileSync(join(dir, "dist", "keep.js"), "");
	const add = Bun.spawnSync(["git", "-C", dir, "add", "-f", "dist/keep.js"]);
	if (!add.success) throw new Error("git add failed");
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
	const link = Bun.spawnSync([
		"git",
		"-C",
		dir,
		"update-index",
		"--add",
		"--cacheinfo",
		`160000,${"1".repeat(40)},sub`,
	]);
	if (!link.success) throw new Error(link.stderr.toString());
	const healthy = Array.from({ length: 31 }, (_, i) => `pkg-${i}/x.log`);
	const spy = spyOn(gitExec, "gitAsync");
	onTestFinished(() => {
		spy.mockRestore();
	});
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
		const spy = spyOn(gitExec, "gitAsync").mockResolvedValueOnce(failure);
		onTestFinished(() => {
			spy.mockRestore();
		});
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
		const spy = spyOn(gitExec, "gitAsync")
			.mockResolvedValueOnce({ ok: true, out: "./src/x.log\0./dist/y.log\0", err: "" })
			.mockImplementationOnce(async () => {
				await new Promise<void>((resolve) => setImmediate(resolve));
				order.push("index");
				return fails
					? { ok: false, out: "", err: "fatal: unknown" }
					: { ok: true, out: "./src/x.log\n./dist/y.log\n", err: "" };
			});
		onTestFinished(() => {
			spy.mockRestore();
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
	const spy = spyOn(gitExec, "gitAsync")
		.mockResolvedValueOnce({
			ok: true,
			out: [refused, ...healthy].map((p) => `./${p}\0`).join(""),
			err: "",
		})
		.mockResolvedValueOnce({ ok: false, out: "", err: `fatal: './${refused}'` });
	onTestFinished(() => {
		spy.mockRestore();
	});
	const lookup = await prepareSiblingIgnores(dir, [...clean, refused, ...healthy]);
	expect(await lookup(clean)).toEqual(new Set());
	expect(await lookup(healthy)).toEqual(new Set(healthy));
	expect(spy.mock.calls).toHaveLength(3);
	expect(spy.mock.calls[2]?.[1].slice(4)).toEqual(healthy.map((path) => `./${path}`));
	expect(await lookup([refused])).toEqual(new Set([refused]));
	expect(spy.mock.calls).toHaveLength(4);
});

test("a failed shared rule pass falls back to the full listing including tracked paths", async () => {
	const dir = repo();
	const add = Bun.spawnSync(["git", "-C", dir, "add", "-f", "src/x.log"]);
	if (!add.success) throw new Error(add.stderr.toString());
	const listing = ["src/x.log", "src/new.log", "src/y.ts"];
	const expected = await ignoredPaths(dir, listing);
	const spy = spyOn(gitExec, "gitAsync").mockResolvedValueOnce({
		ok: false,
		out: "./src/x.log\0",
		err: "fatal: failed",
	});
	onTestFinished(() => {
		spy.mockRestore();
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
	const spy = spyOn(gitExec, "gitAsync")
		.mockResolvedValueOnce({ ok: false, out: "", err: `fatal: './${paths[0]}'` })
		.mockResolvedValueOnce({ ok: false, out: "", err: `fatal: './${paths[1]}'` });
	onTestFinished(() => {
		spy.mockRestore();
	});
	const lookup = await prepareSiblingIgnores(dir, paths);
	const results = await Promise.all(paths.map((path) => lookup([path])));
	for (const [i, path] of paths.entries()) expect(results[i]?.has(path)).toBe(true);
	expect(spy.mock.calls).toHaveLength(2 + paths.length);
});

test("a healthy sibling can finish before another listing's isolated check", async () => {
	const dir = repo();
	const pending = Promise.withResolvers<Awaited<ReturnType<typeof gitExec.gitAsync>>>();
	const spy = spyOn(gitExec, "gitAsync")
		.mockResolvedValueOnce({ ok: false, out: "", err: "fatal: unknown" })
		.mockImplementationOnce(() => pending.promise);
	onTestFinished(() => {
		spy.mockRestore();
	});
	const lookup = await prepareSiblingIgnores(dir, ["blocked/x.log", "src/x.log"]);
	const blocked = lookup(["blocked/x.log"]);
	expect(await lookup(["src/x.log"])).toEqual(new Set(["src/x.log"]));
	pending.resolve({ ok: false, out: "", err: "timeout", failure: "timeout" });
	expect(await blocked).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(3);
});

test("clean shared listings need only one check even with a nonzero no-match exit", async () => {
	const dir = repo();
	const spy = spyOn(gitExec, "gitAsync");
	onTestFinished(() => {
		spy.mockRestore();
	});
	const lookup = await prepareSiblingIgnores(dir, ["src/y.ts", "other/y.ts"]);
	expect(await lookup(["src/y.ts"])).toEqual(new Set());
	expect(await lookup(["other/y.ts"])).toEqual(new Set());
	expect(spy.mock.calls).toHaveLength(1);
});

test("a path git refuses preserves other directories in the same and later index batches", async () => {
	const dir = repo();
	const gitlink = Bun.spawnSync([
		"git",
		"-C",
		dir,
		"update-index",
		"--add",
		"--cacheinfo",
		`160000,${"1".repeat(40)},sub`,
	]);
	if (!gitlink.success) throw new Error("git update-index failed");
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
