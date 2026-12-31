#!/usr/bin/env bun
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STANDALONE_EXTENSIONS_ENV } from "./fixtures/standaloneExtensions";
import { holdE2eIdleSleep } from "./idleSleep";
import { runE2eProcess } from "./processRunner";
import { laneShard, parseJobShard } from "./shardPlan";
import { shardTestListArgs } from "./shardTestLists";

const bun = process.execPath;
const run = async (command: string[], env: NodeJS.ProcessEnv = process.env) =>
	(await runE2eProcess(command, { env })).exitCode;

async function main(): Promise<number> {
	await holdE2eIdleSleep();
	const reused = process.env[STANDALONE_EXTENSIONS_ENV];
	const listDir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-test-lists-"));
	const stage = reused ?? mkdtempSync(join(tmpdir(), "thinkrail-e2e-standalone-"));
	try {
		if (!reused) {
			const staged = await run([bun, "scripts/check-extension-packages.ts", "--stage", stage]);
			if (staged !== 0) return staged;
		}
		// The reference for styles; turbo answers from its cache when nothing changed.
		const reference = await run([bun, "run", "build:web"]);
		if (reference !== 0) return reference;
		const built = await run([bun, "run", "--cwd", "apps/web", "build:unbundled"]);
		if (built !== 0) return built;
		const playwrightArgs = ["-c", "e2e/playwright.unbundled.config.ts", ...process.argv.slice(2)];
		const env = { ...process.env, [STANDALONE_EXTENSIONS_ENV]: stage };
		const [testListArgs = []] = await shardTestListArgs(
			playwrightArgs,
			[laneShard(parseJobShard(process.env.THINKRAIL_E2E_JOB_SHARD), 1, 1)],
			env,
			listDir,
		);
		return await run([bun, "x", "playwright", "test", ...playwrightArgs, ...testListArgs], env);
	} finally {
		rmSync(listDir, { recursive: true, force: true });
		if (!reused) rmSync(stage, { recursive: true, force: true });
	}
}

process.exitCode = await main();
