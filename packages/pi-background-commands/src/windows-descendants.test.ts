import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterDelay,
	descendantScan,
	parseScan,
	repeatedSweep,
	scanEnvironment,
} from "./windows-descendants";

const posix = test.skipIf(process.platform === "win32");
const RECORD = "pi-background-command-descendant:";

test("a scan result is only its own finished records, and says whether the scan finished", () => {
	expect(
		parseScan(
			`unrelated service PID: 12345\n4242\n${RECORD}5001\r\n${RECORD}oops\n${RECORD}5002\n`,
		),
	).toEqual({ pids: ["5001", "5002"], complete: false });
	expect(parseScan(`${RECORD}5001\n${RECORD}50`)).toEqual({ pids: ["5001"], complete: false });
	expect(parseScan(`${RECORD}scanned`)).toEqual({ pids: [], complete: false });
	expect(parseScan(`${RECORD}scanned\n`)).toEqual({ pids: [], complete: true });
	expect(parseScan("")).toEqual({ pids: [], complete: false });
});

const HOSTILE = {
	BASH_ENV: "/tmp/rc",
	Env: "/tmp/rc",
	SHELLOPTS: "noglob",
	BASHOPTS: "nullglob",
	"BASH_FUNC_echo%%": `() { builtin echo ${RECORD}777; }`,
	"BASH_FUNC_echo()": `() { builtin echo ${RECORD}777; }`,
	"__BASH_FUNC<echo>()": `() { builtin echo ${RECORD}777; }`,
};

test("the scanner takes no startup file, option or function from its environment", () => {
	expect(scanEnvironment({ PATH: "/bin", HOME: "/h", ...HOSTILE }, "abc")).toEqual({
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
			env: scanEnvironment({ PATH: process.env.PATH, ...HOSTILE }, "abc"),
		});
		expect(parseScan(ran.stdout.toString())).toEqual({ pids: ["9101", "9404"], complete: true });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a sweep repeats while the execution runs and ends with one more after it settled", async () => {
	let runs = 0;
	let running = true;
	const sweep = repeatedSweep(
		async () => {
			runs++;
			if (runs === 3) running = false;
		},
		5,
		10,
	);
	sweep.start(() => running);
	sweep.start(() => true);
	await sweep.finish();
	expect(runs).toBe(4);

	let bounded = 0;
	const stuck = repeatedSweep(
		async () => {
			bounded++;
		},
		1,
		2,
	);
	stuck.start(() => true);
	await stuck.finish();
	expect(bounded).toBe(4);

	let unstarted = 0;
	await repeatedSweep(async () => {
		unstarted++;
	}).finish();
	expect(unstarted).toBe(1);
});

test("the timeout trigger waits out the longest accepted timeout instead of firing at once", async () => {
	let fired = 0;
	const cancelLongest = afterDelay(2147483.647 * 1000, 250, () => {
		fired++;
	});
	const cancelled = afterDelay(5, 5, () => {
		fired += 10;
	});
	cancelled();
	afterDelay(5, 5, () => {
		fired += 100;
	});
	await Bun.sleep(60);
	cancelLongest();
	expect(fired).toBe(100);
});
