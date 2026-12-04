import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import {
	listAvailableEditors,
	openEditor,
	openWithDefaultApp,
	pathWhich,
	revealInFileManager,
	revealItemInFileManager,
	type SpawnFn,
	type WhichFn,
} from "./editors";

const spawnCalls: string[][] = [];
const recordingSpawn: SpawnFn = (cmd) => {
	spawnCalls.push(cmd);
};

function whichOnly(...installed: string[]): WhichFn {
	return (bin) => (installed.includes(bin) ? `/usr/bin/${bin}` : null);
}

describe("listAvailableEditors", () => {
	test("nothing installed → empty list", async () => {
		expect(await listAvailableEditors(whichOnly())).toEqual([]);
	});

	test("names only what's actually on PATH, in candidate order", async () => {
		const editors = await listAvailableEditors(whichOnly("code", "vim"));
		expect(editors).toEqual([
			{ id: "vscode", label: "VS Code", kind: "gui" },
			{ id: "vim", label: "Vim", kind: "terminal" },
		]);
	});

	test("JetBrains: no single binary — the first installed launcher in priority order wins, labeled for its product", async () => {
		expect(await listAvailableEditors(whichOnly("pycharm", "goland"))).toEqual([
			{ id: "jetbrains", label: "PyCharm", kind: "gui" },
		]);
	});

	test("JetBrains: idea outranks webstorm when both are installed", async () => {
		expect(await listAvailableEditors(whichOnly("webstorm", "idea"))).toEqual([
			{ id: "jetbrains", label: "IntelliJ IDEA", kind: "gui" },
		]);
	});
});

describe("openEditor", () => {
	test("throws for an unknown id", async () => {
		await expect(
			openEditor("nonexistent", "/tmp/wt", whichOnly(), recordingSpawn),
		).rejects.toThrow();
	});

	test("throws for the terminal-kind Vim — the client must run it in an embedded terminal instead", async () => {
		await expect(openEditor("vim", "/tmp/wt", whichOnly("vim"), recordingSpawn)).rejects.toThrow();
	});

	test("throws when the editor is no longer on PATH (uninstalled after the list was fetched)", async () => {
		await expect(openEditor("vscode", "/tmp/wt", whichOnly(), recordingSpawn)).rejects.toThrow();
	});

	test("resolves jetbrains to whichever product is actually installed, not a fixed binary, and launches it at the worktree path", async () => {
		spawnCalls.length = 0;
		await openEditor("jetbrains", "/tmp/wt", whichOnly("clion"), recordingSpawn);
		expect(spawnCalls).toEqual([["/usr/bin/clion", "/tmp/wt"]]);
	});
});

describe("pathWhich", () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-path-"));

	function dirWith(name: string, files: { name: string; executable?: boolean }[]): string {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		for (const file of files) {
			const fileName = process.platform === "win32" ? `${file.name}.cmd` : file.name;
			writeFileSync(join(dir, fileName), "", { mode: file.executable === false ? 0o644 : 0o755 });
		}
		return dir;
	}

	const empty = dirWith("empty", []);
	const first = dirWith("first", [{ name: "code" }, { name: "emacs", executable: false }]);
	const second = dirWith("second", [{ name: "code" }, { name: "emacs" }, { name: "webstorm" }]);
	const lookalike = dirWith("lookalike", [{ name: "vimdiff" }, { name: "codex" }]);
	const unlistable = dirWith("unlistable", [{ name: "idea" }]);
	chmodSync(unlistable, 0o111);
	afterAll(() => {
		chmodSync(unlistable, 0o755);
		rmSync(root, { recursive: true, force: true });
	});
	const notADir = join(first, process.platform === "win32" ? "code.cmd" : "code");
	const searchPath = [
		empty,
		join(root, "missing"),
		notADir,
		"",
		first,
		lookalike,
		unlistable,
		second,
	].join(delimiter);

	test("resolves every candidate exactly as a full Bun.which PATH search would", async () => {
		const which = await pathWhich(["code", "emacs", "webstorm", "vim", "idea"], searchPath);
		for (const bin of ["code", "emacs", "webstorm", "vim", "idea"]) {
			expect(which(bin)).toBe(Bun.which(bin, { PATH: searchPath }) ?? null);
		}
		expect(which("code")).not.toBeNull();
		expect(which("webstorm")).not.toBeNull();
		expect(which("idea")).not.toBeNull();
	});

	test("waits on async directory reads, at most eight at a time, before settling", async () => {
		const releases: (() => void)[] = [];
		const listDir = (dir: string) =>
			new Promise<string[]>((resolve) => {
				releases.push(() => resolve(dir === second ? ["code"] : []));
			});
		const dirs = [...Array.from({ length: 11 }, (_, i) => join(root, `pending-${i}`)), second];
		const turn = () => new Promise((resolve) => setImmediate(resolve));
		let settled = false;
		const scan = pathWhich(["code"], dirs.join(delimiter), listDir).then((which) => {
			settled = true;
			return which;
		});

		await turn();
		expect(releases).toHaveLength(8);
		expect(settled).toBe(false);

		for (const release of releases.splice(0)) release();
		await turn();
		expect(releases).toHaveLength(4);
		expect(settled).toBe(false);

		for (const release of releases.splice(0)) release();
		await turn();
		expect(settled).toBe(true);
		const which = await scan;
		expect(which("code")).not.toBeNull();
		expect(which("code")).toBe(Bun.which("code", { PATH: second }) ?? null);
	});

	test("concurrent editor.list callers share one PATH scan of the live PATH", async () => {
		const savedPath = process.env.PATH;
		process.env.PATH = searchPath;
		try {
			const pending = listAvailableEditors();
			expect(listAvailableEditors()).toBe(pending);
			expect(await pending).toEqual([
				{ id: "vscode", label: "VS Code", kind: "gui" },
				{ id: "emacs", label: "Emacs", kind: "gui" },
				{ id: "jetbrains", label: "IntelliJ IDEA", kind: "gui" },
			]);
			const next = listAvailableEditors();
			expect(next).not.toBe(pending);
			await next;
		} finally {
			process.env.PATH = savedPath;
		}
	});
});

describe("revealInFileManager", () => {
	const dir = mkdtempSync(join(tmpdir(), "thinkrail-reveal-"));
	const revealCalls: { cmd: string[]; options: Parameters<SpawnFn>[1] }[] = [];
	const recordingReveal: SpawnFn = (cmd, options) => {
		revealCalls.push({ cmd, options });
	};
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	test("macOS: open", () => {
		revealCalls.length = 0;
		revealInFileManager(dir, recordingReveal, "darwin");
		expect(revealCalls.map((call) => call.cmd)).toEqual([["open", dir]]);
	});

	test("Windows: explorer gets a quoted backslash path verbatim, so a comma stays in it", () => {
		const comma = join(dir, "client,2026");
		mkdirSync(comma);
		revealCalls.length = 0;
		revealInFileManager(comma.replaceAll("\\", "/"), recordingReveal, "win32");
		expect(revealCalls).toEqual([
			{
				cmd: ["explorer", `"${win32.normalize(comma)}"`],
				options: { windowsHide: false, windowsVerbatimArguments: true },
			},
		]);
		expect(revealCalls[0]?.cmd[1]).not.toContain("/");
	});

	test("Linux (and every other platform): xdg-open, the desktop's default handler", () => {
		revealCalls.length = 0;
		revealInFileManager(dir, recordingReveal, "linux");
		expect(revealCalls.map((call) => call.cmd)).toEqual([["xdg-open", dir]]);
	});

	test("launches the file manager with a visible window on every platform", () => {
		for (const platform of ["darwin", "win32", "linux"] as const) {
			revealCalls.length = 0;
			revealInFileManager(dir, recordingReveal, platform);
			expect(revealCalls[0]?.options).toEqual({
				windowsHide: false,
				...(platform === "win32" ? { windowsVerbatimArguments: true } : {}),
			});
		}
	});

	test("rejects a missing folder before launching anything", () => {
		revealCalls.length = 0;
		const missing = join(dir, "gone");
		expect(() => revealInFileManager(missing, recordingReveal, "win32")).toThrow(
			/Folder not found/,
		);
		expect(revealCalls).toEqual([]);
	});

	test("names the platform when no file manager launcher is available", () => {
		const throwingSpawn: SpawnFn = () => {
			throw new Error("ENOENT");
		};
		expect(() => revealInFileManager(dir, throwingSpawn, "linux")).toThrow(/linux/);
	});
});

describe("revealItemInFileManager", () => {
	const dir = mkdtempSync(join(tmpdir(), "thinkrail reveal, item-"));
	const file = join(dir, "report.md");
	const commaFile = join(dir, "reveal,report.txt");
	const unicodeFile = join(dir, "notlar,özet 2026.txt");
	const folder = join(dir, "catalog,2026");
	writeFileSync(file, "report");
	writeFileSync(commaFile, "report");
	writeFileSync(unicodeFile, "report");
	mkdirSync(folder);
	const calls: { cmd: string[]; options: Parameters<SpawnFn>[1] }[] = [];
	const recording: SpawnFn = (cmd, options) => {
		calls.push({ cmd, options });
	};
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	test("macOS: open -R selects the entry in Finder", () => {
		calls.length = 0;
		revealItemInFileManager(file, recording, "darwin");
		expect(calls.map((call) => call.cmd)).toEqual([["open", "-R", file]]);
	});

	test("Windows: Explorer receives quoted selection paths verbatim, including commas and Unicode", () => {
		calls.length = 0;
		for (const path of [file, commaFile, unicodeFile, folder]) {
			revealItemInFileManager(path.replaceAll("\\", "/"), recording, "win32");
		}
		expect(calls).toEqual(
			[file, commaFile, unicodeFile, folder].map((path) => ({
				cmd: ["explorer", `/select,"${win32.normalize(path)}"`],
				options: { windowsHide: false, windowsVerbatimArguments: true },
			})),
		);
	});

	test.skipIf(process.platform === "win32")(
		"a dangling link the Files tree lists is revealed, not reported missing",
		() => {
			const link = join(dir, "dangling-link");
			symlinkSync(join(dir, "gone-target"), link);
			calls.length = 0;
			revealItemInFileManager(link, recording, "darwin");
			expect(calls.map((call) => call.cmd)).toEqual([["open", "-R", link]]);
		},
	);

	test("Linux: asks the FileManager1 service to select it, falling back to opening the parent", () => {
		calls.length = 0;
		revealItemInFileManager(file, recording, "linux");
		const [sh, flag, script, name, uri, parent] = calls[0]?.cmd ?? [];
		expect([sh, flag, name]).toEqual(["sh", "-c", "sh"]);
		expect(script).toContain("org.freedesktop.FileManager1.ShowItems");
		expect(script).toContain('|| exec xdg-open "$2"');
		expect(uri).toBe(pathToFileURL(file).href.replaceAll(",", "%2C"));
		expect(uri).not.toContain(",");
		expect(parent).toBe(dirname(file));
	});

	test("launches with a visible window and rejects a missing entry before launching", () => {
		for (const platform of ["darwin", "win32", "linux"] as const) {
			calls.length = 0;
			revealItemInFileManager(dir, recording, platform);
			expect(calls[0]?.options).toEqual({
				windowsHide: false,
				...(platform === "win32" ? { windowsVerbatimArguments: true } : {}),
			});
		}
		calls.length = 0;
		expect(() => revealItemInFileManager(join(dir, "gone.md"), recording, "darwin")).toThrow(
			/Not found/,
		);
		expect(calls).toEqual([]);
	});
});

describe("openWithDefaultApp", () => {
	const dir = mkdtempSync(join(tmpdir(), "thinkrail-open-"));
	const file = join(dir, "sheet.xlsx");
	writeFileSync(file, "x");
	const calls: { cmd: string[]; options: Parameters<SpawnFn>[1] }[] = [];
	const recording: SpawnFn = (cmd, options) => {
		calls.push({ cmd, options });
	};
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	test("macOS: open hands the file to its default application", () => {
		calls.length = 0;
		openWithDefaultApp(file, recording, "darwin");
		expect(calls).toEqual([{ cmd: ["open", file], options: { windowsHide: false } }]);
	});

	test("Windows: explorer opens the file with its association, quoted verbatim", () => {
		calls.length = 0;
		openWithDefaultApp(file.replaceAll("\\", "/"), recording, "win32");
		expect(calls).toEqual([
			{
				cmd: ["explorer", `"${win32.normalize(file)}"`],
				options: { windowsHide: false, windowsVerbatimArguments: true },
			},
		]);
	});

	test("Linux: xdg-open honors the desktop default", () => {
		calls.length = 0;
		openWithDefaultApp(file, recording, "linux");
		expect(calls.map((call) => call.cmd)).toEqual([["xdg-open", file]]);
	});

	test("rejects a missing file before launching, and names the platform when nothing can launch", () => {
		calls.length = 0;
		expect(() => openWithDefaultApp(join(dir, "missing.bin"), recording, "darwin")).toThrow(
			/Not found/,
		);
		expect(calls).toEqual([]);
		const throwingSpawn: SpawnFn = () => {
			throw new Error("ENOENT");
		};
		expect(() => openWithDefaultApp(file, throwingSpawn, "linux")).toThrow(
			/default application launcher.*linux/,
		);
	});
});
