import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { controlledOperations, waitFor } from "./test-support";
import {
	descendantScan,
	parseScan,
	repeatedSweep,
	scanEnvironment,
	scannerArgs,
	sweptOperations,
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

posix("the scanner reads no startup file, even where bash sources one for SSH sessions", () => {
	const root = mkdtempSync(join(tmpdir(), "descendant-scan-ssh-"));
	try {
		mkdirSync(join(root, "proc"));
		writeFileSync(join(root, ".bashrc"), `echo ${RECORD}777\nexit 0\n`);
		const script = descendantScan(join(root, "proc"));
		expect(scannerArgs(["-c", script])).toEqual(["--norc", "-c", script]);
		const ran = Bun.spawnSync(["bash", ...scannerArgs(["-c", script])], {
			env: scanEnvironment(
				{ PATH: process.env.PATH, HOME: root, SSH_CLIENT: "192.0.2.1 50000 22" },
				"abc",
			),
		});
		expect(parseScan(ran.stdout.toString())).toEqual({ pids: [], complete: true });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a sweep repeats while the execution runs, ends with one more after it settled, and can start again once its retries ran out", async () => {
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
	stuck.start(() => true);
	await stuck.finish();
	expect(bounded).toBe(8);
});

test("a launch delayed past the first sweeps is still swept once it exists", async () => {
	let launched = false;
	let running = true;
	const seen: boolean[] = [];
	const sweep = repeatedSweep(
		async () => {
			seen.push(launched);
			if (launched) running = false;
		},
		5,
		20,
	);
	sweep.start(() => running);
	await Bun.sleep(30);
	launched = true;
	await Bun.sleep(30);
	expect(seen.slice(0, 3)).toEqual([false, false, false]);
	expect(seen.at(-1)).toBe(true);
	expect(running).toBe(false);
});

function swept() {
	const executor = controlledOperations();
	const sweep = {
		starts: 0,
		finishes: 0,
		running: undefined as (() => boolean) | undefined,
		finish: async () => {},
	};
	const operations = sweptOperations(executor.createOperations(), {
		env: { PI_BACKGROUND_COMMAND_TAG: "tag" },
		start(running) {
			sweep.starts++;
			sweep.running = running;
		},
		finish() {
			sweep.finishes++;
			return sweep.finish();
		},
	});
	const run = (options: { timeout?: number; signal?: AbortSignal } = {}) => {
		const settled = operations
			.exec("serve", "/work", { onData: () => {}, env: { PATH: "/bin" }, ...options })
			.then(
				(result) => result,
				(error: Error) => error.message,
			);
		return settled;
	};
	return { executor, sweep, run };
}

test("without a sweep the operations are pi's own", () => {
	const operations = controlledOperations().createOperations();
	expect(sweptOperations(operations, undefined)).toBe(operations);
});

test("a command that ends on its own is tagged but never swept", async () => {
	const { executor, sweep, run } = swept();
	const settled = run({ timeout: 0.05 });
	expect(executor.call().options.env).toEqual({ PATH: "/bin", PI_BACKGROUND_COMMAND_TAG: "tag" });
	expect(executor.call().options.timeout).toBeUndefined();
	executor.call().resolve({ exitCode: 3 });
	expect(await settled).toEqual({ exitCode: 3 });
	await Bun.sleep(100);
	expect(sweep.starts + sweep.finishes).toBe(0);
});

test("a stop sweeps at once, keeps sweeping until the executor settles, and waits for the last sweep", async () => {
	const { executor, sweep, run } = swept();
	const stop = new AbortController();
	let release = () => {};
	sweep.finish = () =>
		new Promise((resolve) => {
			release = resolve;
		});
	let outcome: unknown = "pending";
	void run({ signal: stop.signal }).then((value) => {
		outcome = value;
	});
	stop.abort();
	expect(sweep.starts).toBe(1);
	expect(executor.call().options.signal?.aborted).toBe(true);
	expect(sweep.running?.()).toBe(true);
	executor.call().reject(new Error("aborted"));
	await waitFor(() => sweep.finishes === 1);
	expect(sweep.running?.()).toBe(false);
	expect(outcome).toBe("pending");
	release();
	await waitFor(() => outcome === "aborted");
});

test("the timeout is kept here: it aborts the executor, sweeps, and reports pi's timeout wording", async () => {
	const { executor, sweep, run } = swept();
	const settled = run({ timeout: 0.05 });
	expect(executor.call().options.signal?.aborted).toBe(false);
	await waitFor(() => sweep.starts === 1, 2000);
	expect(executor.call().options.signal?.aborted).toBe(true);
	executor.call().resolve({ exitCode: 1 });
	expect(await settled).toBe("timeout:0.05");
	expect(sweep.finishes).toBe(1);

	const longest = run({ timeout: 2147483.647 });
	await Bun.sleep(30);
	expect(executor.call(1).options.signal?.aborted).toBe(false);
	executor.call(1).resolve({ exitCode: 0 });
	expect(await longest).toEqual({ exitCode: 0 });
	expect(sweep.starts).toBe(1);
});

test("a failure before the deadline keeps its own error even when the last sweep outlasts the deadline", async () => {
	const { executor, sweep, run } = swept();
	sweep.finish = () => Bun.sleep(120);
	const settled = run({ timeout: 0.05 });
	executor.call().reject(new Error("Working directory does not exist"));
	expect(await settled).toBe("Working directory does not exist");
	expect(sweep.starts).toBe(0);
	expect(sweep.finishes).toBe(1);
});

test("a stop after the timeout sweeps again, and a sweep that throws still lets the command settle", async () => {
	const { executor, sweep, run } = swept();
	const stop = new AbortController();
	sweep.finish = () => Promise.reject(new Error("scanner failed"));
	const settled = run({ timeout: 0.05, signal: stop.signal });
	await waitFor(() => sweep.starts === 1, 2000);
	stop.abort();
	expect(sweep.starts).toBe(2);
	executor.call().reject(new Error("aborted"));
	expect(await settled).toBe("aborted");
	expect(sweep.finishes).toBe(1);
});
