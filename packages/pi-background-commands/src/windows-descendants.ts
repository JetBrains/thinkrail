import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getShellConfig, SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";

const TAG = "PI_BACKGROUND_COMMAND_TAG";
const WANTED = "PI_BACKGROUND_COMMAND_SWEEP";
const PASSES = 3;
const BUDGET_MS = 3000;

const SCAN = `for p in /proc/[0-9]*; do
	while IFS= read -r -d '' entry; do
		if [ "$entry" = "$${WANTED}" ]; then
			read -r winpid < "$p/winpid" && echo "$winpid"
			break
		fi
	done 2>/dev/null < "$p/environ"
done`;

export interface DescendantSweep {
	env: Record<string, string>;
	run(): Promise<void>;
}

function collect(
	file: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv,
	signal: AbortSignal,
): Promise<string> {
	return new Promise((resolve) => {
		let output = "";
		try {
			const child = spawn(file, args, {
				env,
				signal,
				stdio: ["ignore", "pipe", "ignore"],
				windowsHide: true,
			});
			child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
				output += chunk;
			});
			child.once("error", () => resolve(""));
			child.once("close", () => resolve(output));
		} catch {
			resolve("");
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
			const signal = AbortSignal.timeout(BUDGET_MS);
			const scanEnv = {
				...process.env,
				[SHELL_COMMAND_ENV_VAR]: SCAN,
				[WANTED]: `${TAG}=${value}`,
			};
			for (let pass = 0; pass < PASSES && !signal.aborted; pass++) {
				const listed = await collect(shell.shell, shell.args, scanEnv, signal);
				const pids = listed.split(/\s+/).filter((pid) => /^\d+$/.test(pid));
				if (pids.length === 0) return;
				await collect(
					taskkill,
					["/F", "/T", ...pids.flatMap((pid) => ["/PID", pid])],
					process.env,
					signal,
				);
			}
		},
	};
}
