import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckRunResult } from "@thinkrail/contracts";
import { CHECK_OUTPUT_CHARS, runChecks } from "./checkRuns";

const dir = mkdtempSync(join(tmpdir(), "check-runs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const posix = test.skipIf(process.platform === "win32");

posix(
	"checks run in order in the worktree, reporting queued → running → passed / failed with their output",
	async () => {
		writeFileSync(join(dir, "marker.txt"), "here\n");
		const updates: CheckRunResult[][] = [];
		const results = await runChecks({
			queueKey: "ws-order",
			cwd: dir,
			commands: ["cat marker.txt", "echo oops >&2; exit 3"],
			onUpdate: (current) => updates.push(current),
		});
		expect(results).toMatchObject([
			{ command: "cat marker.txt", state: "passed", output: "here\n" },
			{ command: "echo oops >&2; exit 3", state: "failed", output: "oops\n" },
		]);
		expect(results.every((result) => typeof result.durationMs === "number")).toBe(true);
		expect(updates[0]?.map((result) => result.state)).toEqual(["queued", "queued"]);
		expect(updates[1]?.map((result) => result.state)).toEqual(["running", "queued"]);
		expect(updates.at(-1)?.map((result) => result.state)).toEqual(["passed", "failed"]);
	},
);

posix("a check past its time limit is a timeout; a long output keeps its last 8 KB", async () => {
	const results = await runChecks({
		queueKey: "ws-limits",
		cwd: dir,
		commands: ["sleep 5", `head -c ${CHECK_OUTPUT_CHARS + 100} /dev/zero | tr '\\0' x; echo END`],
		timeoutMs: 300,
		onUpdate: () => {},
	});
	expect(results[0]?.state).toBe("timeout");
	expect(results[1]?.state).toBe("passed");
	expect(results[1]?.truncated).toBe(true);
	expect(results[1]?.output?.length).toBe(CHECK_OUTPUT_CHARS);
	expect(results[1]?.output?.endsWith("END\n")).toBe(true);
});

posix("runs sharing a queue key never overlap; an abort leaves the rest unrun", async () => {
	const order: string[] = [];
	const track = (name: string) => (results: CheckRunResult[]) => {
		const state = results[0]?.state;
		if (state === "running" || state === "passed") order.push(`${name}:${state}`);
	};
	await Promise.all([
		runChecks({ queueKey: "ws-serial", cwd: dir, commands: ["sleep 0.2"], onUpdate: track("a") }),
		runChecks({ queueKey: "ws-serial", cwd: dir, commands: ["true"], onUpdate: track("b") }),
	]);
	expect(order).toEqual(["a:running", "a:passed", "b:running", "b:passed"]);
	const controller = new AbortController();
	const pending = runChecks({
		queueKey: "ws-abort",
		cwd: dir,
		commands: ["sleep 5", "true"],
		signal: controller.signal,
		onUpdate: () => {},
	});
	setTimeout(() => controller.abort(), 100);
	expect((await pending).map((result) => result.state)).toEqual(["running", "queued"]);
});
