import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getShellConfig, SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";

const TAG = "PI_BACKGROUND_COMMAND_TAG";
const WANTED = "PI_BACKGROUND_COMMAND_SWEEP";
const RECORD = "pi-background-command-descendant:";
const SCANNED = `${RECORD}scanned`;
const PASSES = 3;
const BUDGET_MS = 4000;
const SCAN_MS = 1500;
const KILL_MS = 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const RETRIES = 4;
const RETRY_MS = 500;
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
echo "${SCANNED}"`;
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

export function parseScan(output: string): { pids: string[]; complete: boolean } {
	const lines = output.split(/\r?\n/).slice(0, -1);
	return {
		pids: lines.flatMap((line) =>
			line.startsWith(RECORD) && /^\d+$/.test(line.slice(RECORD.length))
				? [line.slice(RECORD.length)]
				: [],
		),
		complete: lines.includes(SCANNED),
	};
}

export interface RepeatedSweep {
	start(running: () => boolean): void;
	finish(): Promise<void>;
}

export interface DescendantSweep extends RepeatedSweep {
	env: Record<string, string>;
}

export function repeatedSweep(
	run: () => Promise<void>,
	retryMs = RETRY_MS,
	retries = RETRIES,
): RepeatedSweep {
	let loop: Promise<void> | undefined;
	return {
		start(running) {
			loop ??= (async () => {
				for (let attempt = 0; attempt <= retries && running(); attempt++) {
					if (attempt > 0) {
						await new Promise((resolve) => setTimeout(resolve, retryMs));
						if (!running()) return;
					}
					await run();
				}
			})();
		},
		async finish() {
			await loop;
			await run();
		},
	};
}

export function afterDelay(delayMs: number, extraMs: number, run: () => void): () => void {
	let timer = setTimeout(
		() => {
			timer = setTimeout(run, extraMs);
		},
		Math.min(delayMs, MAX_TIMER_MS),
	);
	return () => clearTimeout(timer);
}

function collect(
	file: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv,
	budgetMs: number,
): Promise<string> {
	return new Promise((resolve) => {
		let output = "";
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = () => {
			clearTimeout(timer);
			resolve(output);
		};
		try {
			const child = spawn(file, args, {
				env,
				stdio: ["ignore", "pipe", "ignore"],
				windowsHide: true,
			});
			child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
				output += chunk;
			});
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

export function windowsDescendantSweep(shellPath: string | undefined): DescendantSweep | undefined {
	if (process.platform !== "win32") return undefined;
	let shell: ReturnType<typeof getShellConfig>;
	try {
		shell = getShellConfig(shellPath);
	} catch {
		return undefined;
	}
	if (shell.commandTransport !== "env") return undefined;
	const value = randomUUID();
	const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
	const run = async () => {
		const deadline = Date.now() + BUDGET_MS;
		const scanEnv = {
			...scanEnvironment(process.env, value),
			[SHELL_COMMAND_ENV_VAR]: descendantScan(),
		};
		for (let pass = 0; pass < PASSES; pass++) {
			const scanMs = Math.min(SCAN_MS, deadline - Date.now() - KILL_MS);
			if (scanMs <= 0) return;
			const scan = parseScan(await collect(shell.shell, shell.args, scanEnv, scanMs));
			if (scan.pids.length === 0) {
				if (scan.complete) return;
				continue;
			}
			await collect(
				taskkill,
				["/F", "/T", ...scan.pids.flatMap((pid) => ["/PID", pid])],
				process.env,
				KILL_MS,
			);
		}
	};
	return { env: { [TAG]: value }, ...repeatedSweep(run) };
}
