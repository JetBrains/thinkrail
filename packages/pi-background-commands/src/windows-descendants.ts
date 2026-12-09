import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
	type BashOperations,
	getShellConfig,
	SHELL_COMMAND_ENV_VAR,
} from "@earendil-works/pi-coding-agent";

const TAG = "PI_BACKGROUND_COMMAND_TAG";
const WANTED = "PI_BACKGROUND_COMMAND_SWEEP";
const RECORD = "pi-background-command-descendant:";
const SWEEP_MS = 5000;
const SCAN_MS = 1500;
const KILL_MS = 1000;
const RETRY_MS = 1000;
const ROUND_MS = 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const SHELL_INPUT = /^(BASH_ENV|ENV|SHELLOPTS|BASHOPTS|(__)?BASH_FUNC.*)$/i;

export function descendantScan(root = "/proc"): string {
	return `for p in ${root}/[0-9]*; do
	while IFS= read -r -d '' entry || [ -n "$entry" ]; do
		if [ "$entry" = "$${WANTED}" ]; then
			read -r winpid < "$p/winpid" && echo "${RECORD}$winpid"
			break
		fi
	done 2>/dev/null < "$p/environ"
done
echo "${RECORD}scanned"`;
}

export function scanEnvironment(
	env: NodeJS.ProcessEnv,
	tagValue: string,
): Record<string, string | undefined> {
	return {
		...Object.fromEntries(Object.entries(env).filter(([key]) => !SHELL_INPUT.test(key))),
		[WANTED]: `${TAG}=${tagValue}`,
	};
}

export function scannerArgs(shellArgs: readonly string[]): string[] {
	return ["--norc", ...shellArgs];
}

export function scanRecords(onRecord: (record: string) => void): (chunk: string) => void {
	let pending = "";
	return (chunk) => {
		const lines = (pending + chunk).split(/\r?\n/);
		pending = lines.pop() ?? "";
		for (const line of lines) {
			const record = line.startsWith(RECORD) ? line.slice(RECORD.length) : "";
			if (record === "scanned" || /^\d+$/.test(record)) onRecord(record);
		}
	};
}

function runProcess(
	file: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv,
	budgetMs: number,
	onOutput: (chunk: string) => void = () => {},
): Promise<void> {
	return new Promise((resolve) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = () => {
			clearTimeout(timer);
			resolve();
		};
		try {
			const child = spawn(file, args, {
				env,
				stdio: ["ignore", "pipe", "ignore"],
				windowsHide: true,
			});
			child.stdout?.setEncoding("utf8").on("data", onOutput);
			child.once("error", finish);
			child.once("close", finish);
			timer = setTimeout(() => {
				child.kill();
				child.stdout?.destroy();
				finish();
			}, budgetMs);
		} catch {
			finish();
		}
	});
}

export interface DescendantSweep {
	env: Record<string, string>;
	start(running: () => boolean): void;
	finish(): Promise<void>;
}

export function repeatedSweep(
	run: () => Promise<void>,
	retryMs = RETRY_MS,
	roundMs = ROUND_MS,
): Pick<DescendantSweep, "start" | "finish"> {
	const sweep = () => run().catch(() => {});
	let deadline = 0;
	let loop: Promise<void> | undefined;
	return {
		start(running) {
			deadline = Date.now() + roundMs;
			loop ??= (async () => {
				for (;;) {
					await sweep();
					if (!running() || Date.now() >= deadline) return;
					await new Promise((resolve) => setTimeout(resolve, retryMs));
					if (!running()) return;
				}
			})().finally(() => {
				loop = undefined;
			});
		},
		async finish() {
			await loop;
			await sweep();
		},
	};
}

export function sweptOperations(
	operations: BashOperations,
	sweep: DescendantSweep | undefined,
): BashOperations {
	if (!sweep) return operations;
	return {
		async exec(command, cwd, { timeout, signal, env, onData }) {
			let running = true;
			let expired = false;
			const expiry = new AbortController();
			const sweepNow = () => sweep.start(() => running);
			const timer =
				timeout === undefined
					? undefined
					: setTimeout(
							() => {
								expired = true;
								expiry.abort();
								sweepNow();
							},
							Math.min(timeout * 1000, MAX_TIMER_MS),
						);
			signal?.addEventListener("abort", sweepNow, { once: true });
			let outcome: { exitCode: number | null } | undefined;
			let failure: unknown;
			try {
				outcome = await operations.exec(command, cwd, {
					onData,
					env: { ...(env ?? process.env), ...sweep.env },
					signal: signal ? AbortSignal.any([signal, expiry.signal]) : expiry.signal,
				});
			} catch (error) {
				failure = error;
			}
			clearTimeout(timer);
			running = false;
			signal?.removeEventListener("abort", sweepNow);
			const stopped = signal?.aborted === true;
			if (outcome && !expired && !stopped) return outcome;
			await sweep.finish().catch(() => {});
			if (expired && !stopped) throw new Error(`timeout:${timeout}`);
			if (outcome) return outcome;
			throw failure;
		},
	};
}

export function windowsDescendantSweep(options: {
	shellPath?: string;
}): DescendantSweep | undefined {
	if (process.platform !== "win32") return undefined;
	let shell: ReturnType<typeof getShellConfig>;
	try {
		shell = getShellConfig(options.shellPath);
	} catch {
		return undefined;
	}
	if (shell.commandTransport !== "env") return undefined;
	const value = randomUUID();
	const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
	const args = scannerArgs(shell.args);
	const run = async () => {
		const deadline = Date.now() + SWEEP_MS;
		const scanEnv = {
			...scanEnvironment(process.env, value),
			[SHELL_COMMAND_ENV_VAR]: descendantScan(),
		};
		while (Date.now() < deadline) {
			const kills: Promise<void>[] = [];
			let scanned = false;
			await runProcess(
				shell.shell,
				args,
				scanEnv,
				SCAN_MS,
				scanRecords((record) => {
					if (record === "scanned") scanned = true;
					else kills.push(runProcess(taskkill, ["/F", "/T", "/PID", record], process.env, KILL_MS));
				}),
			);
			await Promise.all(kills);
			if (scanned && kills.length === 0) return;
		}
	};
	return { env: { [TAG]: value }, ...repeatedSweep(run) };
}
