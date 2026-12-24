import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { CodedError } from "@thinkrail/shared/codedError";

const OTHERS_EXECUTE = 0o001;

const withParents = (path: string): string[] =>
	dirname(path) === path ? [path] : [...withParents(dirname(path)), path];

function closedToOthers(binary: string): string | undefined {
	return [...withParents(binary), ...withParents(realpathSync(binary))].find(
		(path) => (statSync(path).mode & OTHERS_EXECUTE) === 0,
	);
}

/** Refuses a thinkrail executable that people's own Linux users cannot run, naming the file or folder that stops them. */
export function requireSharedBinary(binary: string): void {
	let closed: string | undefined;
	try {
		closed = closedToOthers(binary);
	} catch {
		throw new CodedError("SPAWNER_INVALID_SPEC", `There is no thinkrail executable at ${binary}.`);
	}
	if (!closed) return;
	throw new CodedError(
		"SPAWNER_INVALID_SPEC",
		`People's hosts cannot run ${binary}: ${closed} is closed to other users of this machine. Each person's host runs under a Linux user of their own. Install ThinkRail in a folder open to everyone (the installer's --prefix /opt/thinkrail) and start the gateway from there.`,
	);
}
