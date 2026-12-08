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
const STARTUP_HOOKS = new Set(["BASH_ENV", "ENV"]);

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
		...Object.fromEntries(
			Object.entries(env).filter(([key]) => !STARTUP_HOOKS.has(key.toUpperCase())),
		),
		[WANTED]: `${TAG}=${tagValue}`,
	};
}

export function parseScan(output: string): { pids: string[]; complete: boolean } {
	const lines = output.split(/\r?\n/);
	return {
		pids: lines.flatMap((line) =>
			line.startsWith(RECORD) && /^\d+$/.test(line.slice(RECORD.length))
				? [line.slice(RECORD.length)]
				: [],
		),
		complete: lines.includes(SCANNED),
	};
}

export interface DescendantSweep {
	env: Record<string, string>;
	run(): Promise<void>;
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
	return {
		env: { [TAG]: value },
		async run() {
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
		},
	};
}
