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
import { join, sep } from "node:path";
import {
	readableFileSize,
	readDir,
	readFile,
	resolveInWorktree,
	workspaceRelativePath,
	worktreeEntryKind,
} from "./files";

let dataDir: string;
let root: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-fs-test-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	root = join(dataDir, "worktree");
	mkdirSync(join(root, "src", "auth"), { recursive: true });
	writeFileSync(join(root, "src", "auth", "login.ts"), "export {};\n");
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([{ id: "w1", projectId: "p1", name: "w1", worktreePath: root, createdAt: 1 }]),
	);
});

afterEach(() => {
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
});

test("readDir reports worktree-relative paths with forward slashes on every platform", () => {
	expect(readDir("w1", ".").map((node) => node.path)).toEqual(["src"]);
	expect(readDir("w1", "src").map((node) => node.path)).toEqual(["src/auth"]);
	expect(readDir("w1", "src/auth").map((node) => node.path)).toEqual(["src/auth/login.ts"]);
});

test("workspaceRelativePath names a contained path worktree-relative with / separators", () => {
	expect(workspaceRelativePath(root, join(root, "src", "auth", "login.ts"))).toBe(
		"src/auth/login.ts",
	);
	expect(workspaceRelativePath(root, join("src", "auth", "login.ts"))).toBe("src/auth/login.ts");
	expect(workspaceRelativePath(root, "./src/../src/auth")).toBe("src/auth");
	expect(workspaceRelativePath(`${root}${sep}.`, "src")).toBe("src");
	expect(workspaceRelativePath(root, "..env")).toBe("..env");
	expect(workspaceRelativePath(root, ".")).toBe("");
});

test("workspaceRelativePath rejects a path outside the worktree", () => {
	expect(workspaceRelativePath(root, "../worktree-sibling/a.ts")).toBeNull();
	expect(workspaceRelativePath(root, join(dataDir, "elsewhere"))).toBeNull();
});

const symlinkTest = process.platform === "win32" ? test.skip : test;

symlinkTest("readDir classifies symlinks by target and refuses escaping ones", () => {
	mkdirSync(join(root, "real"));
	writeFileSync(join(root, "real", "a.ts"), "");
	mkdirSync(join(dataDir, "outside"));
	symlinkSync(join(root, "real"), join(root, "dirlink"));
	symlinkSync(join(root, "real", "a.ts"), join(root, "filelink"));
	symlinkSync(join(root, "missing"), join(root, "dangling"));
	symlinkSync(join(dataDir, "outside"), join(root, "escape"));
	const kinds = Object.fromEntries(readDir("w1", ".").map((n) => [n.name, n.kind]));
	expect(kinds).toMatchObject({
		real: "dir",
		dirlink: "dir",
		filelink: "file",
		dangling: "file",
		escape: "file",
	});
	expect(readDir("w1", "dirlink").map((n) => n.path)).toEqual(["dirlink/a.ts"]);
	expect(() => readDir("w1", "escape")).toThrow("escapes");
});

test("readableFileSize answers a regular file's size and missing for what readFile would not serve", () => {
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
	writeFileSync(join(dataDir, "outside.txt"), "secret");
	expect(readableFileSize(root, "src/auth/login.ts")).toBe(11);
	expect(readableFileSize(root, "src/auth")).toBe("missing");
	expect(readableFileSize(root, "src/auth/gone.ts")).toBe("missing");
	expect(readableFileSize(root, "src/auth/login.ts/below")).toBe("missing");
	expect(readableFileSize(root, ".git/HEAD")).toBe("missing");
	expect(readableFileSize(root, "../outside.txt")).toBe("missing");
});

test.skipIf(process.platform === "win32")(
	"readableFileSize follows a symlink only as far as readFile does: inside the worktree it is the target's size, out of it or into .git it is missing",
	() => {
		mkdirSync(join(root, ".git"));
		writeFileSync(join(root, ".git", "config"), "[core]\n");
		writeFileSync(join(dataDir, "outside.txt"), "secret");
		symlinkSync(join(root, "src", "auth", "login.ts"), join(root, "inside-link.ts"));
		symlinkSync(join(dataDir, "outside.txt"), join(root, "outside-link.txt"));
		symlinkSync(join(root, ".git", "config"), join(root, "metadata-link"));
		symlinkSync(join(root, "src"), join(root, "dir-link"));
		symlinkSync(join(root, "nowhere.ts"), join(root, "dangling-link.ts"));
		symlinkSync(join(root, "loop-b"), join(root, "loop-a"));
		symlinkSync(join(root, "loop-a"), join(root, "loop-b"));

		expect(readableFileSize(root, "inside-link.ts")).toBe(11);
		expect(readFile("w1", "inside-link.ts").content).toBe("export {};\n");
		for (const path of ["outside-link.txt", "metadata-link", "dangling-link.ts", "loop-a"]) {
			expect(readableFileSize(root, path)).toBe("missing");
			expect(() => readFile("w1", path)).toThrow();
		}
		expect(readableFileSize(root, "dir-link")).toBe("missing");
	},
);

test("readFile with maxBytes reads at most the cap and refuses a larger file, contained as before", () => {
	writeFileSync(join(root, "exact.txt"), "12345");
	expect(readFile("w1", "exact.txt", { maxBytes: 5 }).content).toBe("12345");
	expect(readFile("w1", "exact.txt", { maxBytes: 6 }).meta.byteLength).toBe(5);
	expect(() => readFile("w1", "exact.txt", { maxBytes: 4 })).toThrow(
		expect.objectContaining({ code: "FILE_TOO_LARGE" }),
	);
	writeFileSync(join(root, "empty.txt"), "");
	expect(readFile("w1", "empty.txt", { maxBytes: 0 }).content).toBe("");
	expect(() => readFile("w1", "exact.txt", { maxBytes: 0 })).toThrow(
		expect.objectContaining({ code: "FILE_TOO_LARGE" }),
	);
	expect(() => readFile("w1", "exact.txt", { maxBytes: -1 })).toThrow("non-negative integer");
	expect(() => readFile("w1", "exact.txt", { maxBytes: 1.5 })).toThrow("non-negative integer");
	writeFileSync(join(dataDir, "outside.txt"), "secret");
	expect(() => readFile("w1", "../outside.txt", { maxBytes: 100 })).toThrow();
	const big = 200 * 1024;
	writeFileSync(join(root, "big.txt"), "y".repeat(big));
	expect(readFile("w1", "big.txt", { maxBytes: big }).meta.byteLength).toBe(big);
	expect(() => readFile("w1", "big.txt", { maxBytes: big - 1 })).toThrow(
		expect.objectContaining({ code: "FILE_TOO_LARGE" }),
	);
	writeFileSync(
		join(root, "picture.png"),
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	);
	expect(readFile("w1", "picture.png", { maxBytes: 100 })).toMatchObject({
		content: "",
		meta: { text: false },
	});
});

for (const maxBytes of [undefined, 64]) {
	for (const linked of [false, true]) {
		test.skipIf(process.platform === "win32")(
			`readFile refuses a ${linked ? "linked " : ""}FIFO without waiting for a writer, maxBytes=${maxBytes}`,
			() => {
				const fifo = join(root, "events.pipe");
				expect(Bun.spawnSync(["mkfifo", fifo]).success).toBe(true);
				const path = linked ? "events-link" : "events.pipe";
				if (linked) symlinkSync(fifo, join(root, path));
				const source = new URL("./files.ts", import.meta.url).href;
				const child = Bun.spawnSync(
					[
						process.execPath,
						"--eval",
						`import { readFile } from ${JSON.stringify(source)};
try {
  readFile("w1", ${JSON.stringify(path)}, ${JSON.stringify({ maxBytes })});
  console.log("unexpected success");
} catch (error) {
  console.log(error.code);
}`,
					],
					{ env: { ...process.env, THINKRAIL_DATA_DIR: dataDir }, timeout: 3_000 },
				);
				expect(child.success, child.stderr.toString()).toBe(true);
				expect(child.stdout.toString().trim()).toBe("RESOURCE_UNAVAILABLE");
			},
			10_000,
		);
	}
}

test("readFile refuses a directory in bounded and unbounded modes", () => {
	for (const options of [{}, { maxBytes: 64 }]) {
		expect(() => readFile("w1", "src", options)).toThrow();
		expect(readFile("w1", "src/auth/login.ts", options).content).toBe("export {};\n");
	}
});

symlinkTest("readFile reads contained regular-file symlinks in bounded and unbounded modes", () => {
	symlinkSync(join(root, "src", "auth", "login.ts"), join(root, "link.ts"));
	for (const options of [{}, { maxBytes: 11 }]) {
		expect(readFile("w1", "link.ts", options)).toEqual(
			readFile("w1", "src/auth/login.ts", options),
		);
	}
	expect(() => readFile("w1", "link.ts", { maxBytes: 10 })).toThrow(
		expect.objectContaining({ code: "FILE_TOO_LARGE" }),
	);
});

test("worktreeEntryKind names an existing file or folder and nothing readFile would refuse", () => {
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, ".git", "config"), "[core]\n");
	writeFileSync(join(dataDir, "secret.txt"), "secret\n");
	expect(worktreeEntryKind(root, "src/auth/login.ts")).toBe("file");
	expect(worktreeEntryKind(root, "src/auth")).toBe("dir");
	expect(worktreeEntryKind(root, "src/missing.ts")).toBeNull();
	expect(worktreeEntryKind(root, "../secret.txt")).toBeNull();
	expect(worktreeEntryKind(root, ".git/config")).toBeNull();
	expect(worktreeEntryKind(root, ".git")).toBeNull();
});

symlinkTest("worktreeEntryKind follows a symlink only while its target stays inside", () => {
	mkdirSync(join(dataDir, "outside"));
	writeFileSync(join(dataDir, "outside", "secret.txt"), "secret\n");
	symlinkSync(join(root, "src"), join(root, "srclink"));
	symlinkSync(join(dataDir, "outside"), join(root, "escape"));
	symlinkSync(join(dataDir, "outside", "secret.txt"), join(root, "leak.txt"));
	expect(worktreeEntryKind(root, "srclink/auth/login.ts")).toBe("file");
	expect(worktreeEntryKind(root, "srclink")).toBe("dir");
	expect(worktreeEntryKind(root, "escape")).toBeNull();
	expect(worktreeEntryKind(root, "escape/secret.txt")).toBeNull();
	expect(worktreeEntryKind(root, "leak.txt")).toBeNull();
});

const refused = (run: () => unknown) =>
	expect(Promise.resolve().then(run)).rejects.toThrow("The .git directory is not readable");

const caseInsensitiveTmp = (() => {
	const probe = mkdtempSync(join(tmpdir(), "trpi-fs-case-"));
	try {
		mkdirSync(join(probe, "a"));
		return existsSync(join(probe, "A"));
	} finally {
		rmSync(probe, { recursive: true, force: true });
	}
})();

const notReadable = "The .git directory is not readable";

test.skipIf(!caseInsensitiveTmp)(
	"aliases of a .git folder are refused like .git itself, followed or as the entry acted on",
	async () => {
		mkdirSync(join(root, ".git"));
		writeFileSync(join(root, ".git", "config"), "[core]\n");
		const aliases = [".GIT", ".Git", "GIT~1"].filter((name) => existsSync(join(root, name)));
		expect(aliases).toContain(".GIT");
		for (const name of aliases) {
			await refused(() => readFile("w1", `${name}/config`));
			expect(() => resolveInWorktree("w1", name, true)).toThrow(notReadable);
			expect(() => resolveInWorktree("w1", name, false)).toThrow(notReadable);
		}
		expect(() => resolveInWorktree("w1", "git~2", false)).not.toThrow();
	},
);

test.skipIf(!caseInsensitiveTmp)(
	"an alias of a worktree's .git file is refused as the entry acted on",
	() => {
		writeFileSync(join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/w1\n");
		for (const name of [".GIT", ".Git"]) {
			expect(() => resolveInWorktree("w1", name, false)).toThrow(notReadable);
		}
	},
);

symlinkTest("a .git symlink is refused by name, wherever it points", async () => {
	mkdirSync(join(root, ".repo", "x.git"), { recursive: true });
	writeFileSync(join(root, ".repo", "x.git", "config"), "[core]\n");
	symlinkSync(join(root, ".repo", "x.git"), join(root, ".git"));
	await refused(() => readFile("w1", ".git/config"));
	await refused(() => readDir("w1", ".git"));
});

symlinkTest(
	"a link whose target sits under .git is validated as an entry, not by its target",
	() => {
		mkdirSync(join(root, ".git", "annex"), { recursive: true });
		writeFileSync(join(root, ".git", "annex", "obj"), "data");
		symlinkSync(join(root, ".git", "annex", "obj"), join(root, "pointer"));
		expect(() => resolveInWorktree("w1", "pointer", false)).not.toThrow();
	},
);

test.skipIf(!caseInsensitiveTmp || process.platform === "win32")(
	"an alias of a .git symlink is refused as the entry acted on",
	() => {
		mkdirSync(join(root, ".repo", "x.git"), { recursive: true });
		symlinkSync(join(root, ".repo", "x.git"), join(root, ".git"));
		expect(() => resolveInWorktree("w1", ".GIT", false)).toThrow(notReadable);
		symlinkSync(join(root, "src"), join(root, "srcalias"));
		expect(() => resolveInWorktree("w1", "srcalias", false)).not.toThrow();
	},
);

test("the host's own state is refused by reads, probes and entry operations of a workspace that holds it", () => {
	const home = join(dataDir, "worktree");
	const state = join(home, ".thinkrail-state");
	mkdirSync(join(state, "access"), { recursive: true });
	writeFileSync(join(state, "access", "owner-token"), "secret");
	writeFileSync(join(state, "workspaces.json"), readFileSync(join(dataDir, "workspaces.json")));
	process.env.THINKRAIL_DATA_DIR = state;

	expect(readFile("w1", "src/auth/login.ts").content).toBe("export {};\n");
	expect(() => readFile("w1", ".thinkrail-state/access/owner-token")).toThrow("is not served");
	expect(() => readDir("w1", ".thinkrail-state")).toThrow("is not served");
	expect(() => resolveInWorktree("w1", ".thinkrail-state", false)).toThrow("is not served");
	expect(readableFileSize(home, ".thinkrail-state/access/owner-token")).toBe("missing");
	expect(worktreeEntryKind(home, ".thinkrail-state/access")).toBeNull();
});
