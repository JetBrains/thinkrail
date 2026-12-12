import { linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function publishRewindTranscript(file: string, bytes: string): void {
	const stagingDir = mkdtempSync(join(dirname(file), ".rewind-"));
	try {
		const staged = join(stagingDir, "transcript");
		writeFileSync(staged, bytes, { flag: "wx", mode: 0o600 });
		linkSync(staged, file);
	} finally {
		rmSync(stagingDir, { recursive: true, force: true });
	}
}
