#!/usr/bin/env bun
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ArtifactRun, artifactRun, runArtifactLanes } from "./artifactLanes";
import { STANDALONE_EXTENSIONS_ENV } from "./fixtures/standaloneExtensions";
import { holdE2eIdleSleep } from "./idleSleep";
import { runE2eProcess } from "./processRunner";
import { shardTestListArgs } from "./shardTestLists";

const bun = process.execPath;
const run = async (command: string[], env: NodeJS.ProcessEnv = process.env) =>
	(await runE2eProcess(command, { env })).exitCode;

const CONFIG_ARGS = ["-c", "e2e/playwright.unbundled.config.ts"];

async function runLane(lane: ArtifactRun): Promise<number> {
	const playwrightArgs = [...CONFIG_ARGS, ...lane.playwrightArgs];
	const listDir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-test-lists-"));
	try {
		const [laneArgs = []] = await shardTestListArgs(
			playwrightArgs,
			[lane.shard],
			process.env,
			listDir,
		);
		return await run([bun, "x", "playwright", "test", ...playwrightArgs, ...laneArgs]);
	} finally {
		rmSync(listDir, { recursive: true, force: true });
	}
}

async function main(): Promise<number> {
	await holdE2eIdleSleep();
	const plan = artifactRun(process.argv.slice(2));
	if (plan.insideLane) return runLane(plan);
	const reused = process.env[STANDALONE_EXTENSIONS_ENV];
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
		process.env[STANDALONE_EXTENSIONS_ENV] = stage;
		return plan.lanes > 1
			? await runArtifactLanes("e2e/run-unbundled.ts", plan)
			: await runLane(plan);
	} finally {
		if (!reused) rmSync(stage, { recursive: true, force: true });
	}
}

process.exitCode = await main();
