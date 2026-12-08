import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { descendantScan, parseScan, scanEnvironment } from "./windows-descendants";

const posix = test.skipIf(process.platform === "win32");

test("a scan result is only its own records, and says whether the scan finished", () => {
	const record = "pi-background-command-descendant:";
	expect(
		parseScan(
			`unrelated service PID: 12345\n4242\n${record}5001\r\n${record}oops\n${record}5002\n`,
		),
	).toEqual({ pids: ["5001", "5002"], complete: false });
	expect(parseScan(`${record}scanned\n`)).toEqual({ pids: [], complete: true });
	expect(parseScan("")).toEqual({ pids: [], complete: false });
});

test("the scanner runs without shell startup hooks and carries the tag it looks for", () => {
	const env = scanEnvironment(
		{ PATH: "/bin", BASH_ENV: "/tmp/rc", Env: "/tmp/rc", HOME: "/h" },
		"abc",
	);
	expect(env).toEqual({
		PATH: "/bin",
		HOME: "/h",
		PI_BACKGROUND_COMMAND_SWEEP: "PI_BACKGROUND_COMMAND_TAG=abc",
	});
});

posix("the scan lists exactly the processes whose environment holds the tag", () => {
	const root = mkdtempSync(join(tmpdir(), "descendant-scan-"));
	try {
		const proc = (pid: string, environ?: string) => {
			mkdirSync(join(root, pid));
			writeFileSync(join(root, pid, "winpid"), `9${pid}\n`);
			if (environ !== undefined) writeFileSync(join(root, pid, "environ"), environ);
		};
		proc("101", "A=1\0PI_BACKGROUND_COMMAND_TAG=abc\0B=2\0");
		proc("202", "A=1\0PI_BACKGROUND_COMMAND_TAG=other\0");
		proc("303");
		proc("404", "X=PI_BACKGROUND_COMMAND_TAG=abc\0PI_BACKGROUND_COMMAND_TAG=abc");
		mkdirSync(join(root, "self"));
		const ran = Bun.spawnSync(["bash", "-c", descendantScan(root)], {
			env: { ...scanEnvironment({ PATH: process.env.PATH }, "abc") },
		});
		expect(parseScan(ran.stdout.toString())).toEqual({ pids: ["9101", "9404"], complete: true });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
