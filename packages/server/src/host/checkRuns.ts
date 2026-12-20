import type { CheckRunResult } from "@thinkrail/contracts";
import { runBounded } from "../subprocess";

export const CHECK_TIMEOUT_MS = 10 * 60_000;
export const CHECK_OUTPUT_CHARS = 8 * 1024;

export interface CheckRunRequest {
	/** Runs sharing a key wait for each other (one workspace's checks never overlap). */
	queueKey: string;
	cwd: string;
	commands: readonly string[];
	signal?: AbortSignal;
	timeoutMs?: number;
	onUpdate: (results: CheckRunResult[]) => void;
}

const queues = new Map<string, Promise<void>>();

function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
	const next = (queues.get(key) ?? Promise.resolve()).then(work);
	const tail = next.then(
		() => {},
		() => {},
	);
	queues.set(key, tail);
	void tail.then(() => {
		if (queues.get(key) === tail) queues.delete(key);
	});
	return next;
}

function commandArgv(command: string): string[] {
	if (process.platform === "win32") return ["cmd.exe", "/d", "/s", "/c", command];
	return [process.env.SHELL || "/bin/sh", "-c", `{ ${command}\n} 2>&1`];
}

function tail(text: string): Pick<CheckRunResult, "output" | "truncated"> {
	if (text.length <= CHECK_OUTPUT_CHARS) return text ? { output: text } : {};
	return { output: text.slice(-CHECK_OUTPUT_CHARS), truncated: true };
}

async function runOne(
	command: string,
	cwd: string,
	timeoutMs: number,
	signal: AbortSignal | undefined,
): Promise<CheckRunResult | undefined> {
	const started = Date.now();
	const run = await runBounded(commandArgv(command), {
		cwd,
		timeoutMs,
		...(signal ? { signal } : {}),
	});
	if (run.aborted) return undefined;
	const output = tail([run.out, run.err].filter(Boolean).join("\n"));
	const durationMs = Date.now() - started;
	if (run.ok) return { command, state: "passed", ...output, durationMs };
	const state = run.timedOut ? "timeout" : run.launchFailed ? "error" : "failed";
	return { command, state, ...output, durationMs };
}

export function runChecks(request: CheckRunRequest): Promise<CheckRunResult[]> {
	const results: CheckRunResult[] = request.commands.map((command) => ({
		command,
		state: "queued",
	}));
	const report = () => request.onUpdate(results.map((result) => ({ ...result })));
	report();
	return serialized(request.queueKey, async () => {
		for (const [index, command] of request.commands.entries()) {
			if (request.signal?.aborted) break;
			results[index] = { command, state: "running" };
			report();
			const result = await runOne(
				command,
				request.cwd,
				request.timeoutMs ?? CHECK_TIMEOUT_MS,
				request.signal,
			);
			if (!result) break;
			results[index] = result;
			report();
		}
		return results.map((result) => ({ ...result }));
	});
}
