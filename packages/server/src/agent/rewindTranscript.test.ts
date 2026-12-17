import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishRewindTranscript } from "./rewindTranscript";

test("publishing a rewind never replaces an existing transcript and clears staging", () => {
	const dir = mkdtempSync(join(tmpdir(), "tr-rewind-publish-"));
	try {
		const file = join(dir, "fork.jsonl");
		writeFileSync(file, "existing\n");
		expect(() => publishRewindTranscript(file, "new\n")).toThrow(
			expect.objectContaining({ code: "EEXIST" }),
		);
		expect(readFileSync(file, "utf8")).toBe("existing\n");
		expect(readdirSync(dir)).toEqual(["fork.jsonl"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test.skipIf(process.platform === "win32")(
	"a partial rewind write leaves no discoverable file or staging data",
	() => {
		const dir = mkdtempSync(join(tmpdir(), "tr-rewind-write-limit-"));
		try {
			const file = join(dir, "fork.jsonl");
			const script = `import { publishRewindTranscript } from ${JSON.stringify(join(import.meta.dir, "rewindTranscript.ts"))};
try { publishRewindTranscript(${JSON.stringify(file)}, "x".repeat(64 * 1024)); }
catch (error) { if (error.code === "EFBIG") process.exit(42); throw error; }`;
			const result = spawnSync(
				"sh",
				["-c", 'trap \'\' XFSZ; ulimit -f 1 && exec "$1" -e "$2"', "sh", process.execPath, script],
				{ encoding: "utf8" },
			);
			expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 42, stderr: "" });
			expect(readdirSync(dir)).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	},
);
