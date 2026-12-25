import { fileURLToPath } from "node:url";
import { runE2eProcess } from "./processRunner";
import {
	type LaneShard,
	laneShard,
	parseJobShard,
	parseRunnerArgs,
	resolveShardCount,
} from "./shardPlan";

const LANE_ENV = "THINKRAIL_E2E_LANE";
const LANE_COUNT_ENV = "THINKRAIL_E2E_LANE_COUNT";

export interface ArtifactRun {
	playwrightArgs: string[];
	/** Lanes this process still has to start; 1 means it runs its own slice. */
	lanes: number;
	insideLane: boolean;
	shard: LaneShard | undefined;
}

export function artifactRun(
	args: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
): ArtifactRun {
	const { playwrightArgs, shardOverride } = parseRunnerArgs(args);
	const insideLane = env[LANE_COUNT_ENV] !== undefined;
	return {
		playwrightArgs,
		insideLane,
		lanes:
			insideLane || playwrightArgs.includes("--list")
				? 1
				: resolveShardCount({
						shardOverride,
						envValue: env.THINKRAIL_E2E_SHARDS,
						availableCpuCount: 1,
						hasPlaywrightArgs: playwrightArgs.length > 0,
					}),
		shard: laneShard(
			parseJobShard(env.THINKRAIL_E2E_JOB_SHARD),
			Number(insideLane ? env[LANE_ENV] : 0) + 1,
			Number(env[LANE_COUNT_ENV] ?? 1),
		),
	};
}

/** Playwright writes its transform cache in place, so lanes sharing a cold one read half-written modules. */
export function laneEnvironment(
	lane: number,
	lanes: number,
	env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
	return {
		...env,
		[LANE_ENV]: String(lane),
		[LANE_COUNT_ENV]: String(lanes),
		PWTEST_CACHE_DIR: fileURLToPath(
			new URL(`../node_modules/.cache/playwright-lane-${lane + 1}`, import.meta.url),
		),
	};
}

/** Runs one copy of `script` per lane, each with its own host, ports and state. */
export async function runArtifactLanes(
	script: string,
	{ lanes, playwrightArgs }: ArtifactRun,
	env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
	const startedAt = performance.now();
	const codes = await Promise.all(
		Array.from({ length: lanes }, async (_, lane) => {
			const { exitCode } = await runE2eProcess([process.execPath, script, ...playwrightArgs], {
				env: laneEnvironment(lane, lanes, env),
			});
			const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
			console.log(`E2E: lane ${lane + 1}/${lanes} exited ${exitCode} after ${seconds}s`);
			return exitCode;
		}),
	);
	return codes.find((code) => code !== 0) ?? 0;
}

/** Playwright empties its report and result folders first, so each lane needs its own. */
export function laneFolder(folder: string, env: NodeJS.ProcessEnv = process.env): string {
	return env[LANE_COUNT_ENV] === undefined ? folder : `${folder}/lane-${Number(env[LANE_ENV]) + 1}`;
}
