#!/usr/bin/env bun

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactRun, runArtifactLanes } from "./artifactLanes";
import { buildExtensionFixtures } from "./extensionFixtures";
import { holdE2eIdleSleep } from "./idleSleep";
import { shardTestListArgs } from "./shardTestLists";

async function main(): Promise<number> {
	await holdE2eIdleSleep();
	const run = artifactRun(process.argv.slice(2));
	const playwrightArgs = ["-c", "e2e/playwright.binary.config.ts", ...run.playwrightArgs];
	const built = run.insideLane ? 0 : await buildExtensionFixtures(playwrightArgs);
	if (built !== 0) return built;
	if (run.lanes > 1) return runArtifactLanes("e2e/run-binary.ts", run);
	const listDir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-test-lists-"));
	try {
		const [testListArgs = []] = await shardTestListArgs(
			playwrightArgs,
			[run.shard],
			process.env,
			listDir,
		);
		const playwright = Bun.spawn(
			[process.execPath, "x", "playwright", "test", ...playwrightArgs, ...testListArgs],
			{
				stdin: "inherit",
				stdout: "inherit",
				stderr: "inherit",
			},
		);
		return await playwright.exited;
	} finally {
		rmSync(listDir, { recursive: true, force: true });
	}
}

try {
	process.exitCode = await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
