import type { CommandRunner } from "../spawner";

/** Runs one argv as this process (the gateway runs as root), reporting the real exit code, or null when it could not start. */
export const runCommand: CommandRunner = async (argv) => {
	try {
		const child = Bun.spawn([...argv], {
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		return { exitCode, stdout, stderr };
	} catch {
		return { exitCode: null, stdout: "", stderr: "" };
	}
};
