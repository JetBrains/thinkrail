import type { spawn } from "bun-pty";

/** `bun-pty` loads its native library as it is evaluated, so it is evaluated for the first terminal, never by a command that opens none. */
export const spawnPty: typeof spawn = (file, args, options) => {
	const pty: { readonly spawn: typeof spawn } = require("bun-pty");
	return pty.spawn(file, args, options);
};

/** What to tell a person whose terminal failed because the native library did not load; null for any other failure. */
export function ptyLibraryFailure(cause: unknown): string | null {
	if (!(cause instanceof Error) || !cause.message.startsWith("bun-pty could not load")) return null;
	return process.platform === "linux"
		? "Couldn’t load ThinkRail’s terminal library. On this computer both the home folder and the temporary folder may forbid running programs (noexec). Allow it for one of them, restart ThinkRail, then retry."
		: "Couldn’t load ThinkRail’s terminal library. Reinstall ThinkRail, then retry.";
}
