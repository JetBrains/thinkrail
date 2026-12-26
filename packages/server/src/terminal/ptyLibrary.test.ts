import { expect, test } from "bun:test";
import { join } from "node:path";

/** Runs `script` in a process whose terminal library is a file that is no library. */
async function withBrokenLibrary(script: string): Promise<{ stdout: string; stderr: string }> {
	const child = Bun.spawn([process.execPath, "-e", script], {
		cwd: join(import.meta.dir, "..", ".."),
		env: { ...process.env, BUN_PTY_LIB: import.meta.path },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	expect(await child.exited).toBe(0);
	return { stdout, stderr };
}

test("a server that opens no terminal does not load the native library", async () => {
	const { stdout, stderr } = await withBrokenLibrary(
		`await import(${JSON.stringify(join(import.meta.dir, "index.ts"))}); console.log("ready");`,
	);
	expect([stdout, stderr]).toEqual(["ready\n", ""]);
}, 30_000);

test("a terminal whose native library does not load says so, not that the shell is wrong", async () => {
	const { stdout } = await withBrokenLibrary(`
		const { spawnPty, ptyLibraryFailure } = await import(${JSON.stringify(join(import.meta.dir, "ptyLibrary.ts"))});
		try {
			spawnPty("/bin/sh", [], { name: "xterm" });
		} catch (error) {
			console.log(ptyLibraryFailure(error));
			console.log(ptyLibraryFailure(new Error("PTY spawn failed")));
		}
	`);
	expect(stdout).toStartWith("Couldn’t load ThinkRail’s terminal library.");
	expect(stdout).toEndWith("\nnull\n");
}, 30_000);
