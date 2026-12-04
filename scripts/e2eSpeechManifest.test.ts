import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

const pathsUrl = new URL("../e2e/fixtures/paths.ts", import.meta.url).href;
const probe = `
import { E2E_SPEECH_MANIFEST } from ${JSON.stringify(pathsUrl)};
console.log(JSON.stringify({
  manifest: E2E_SPEECH_MANIFEST,
  runId: process.env.THINKRAIL_E2E_SPEECH_RUN_ID,
}));
`;

function readPaths(env: NodeJS.ProcessEnv): { manifest: string; runId: string } {
	const result = Bun.spawnSync([process.execPath, "-e", probe], {
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(result.exitCode).toBe(0);
	return JSON.parse(result.stdout.toString());
}

test("speech manifests are fresh per run and shared by its workers and lanes", () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-speech-manifest-"));
	const env: NodeJS.ProcessEnv = {
		...process.env,
		TMPDIR: root,
		TEMP: root,
		TMP: root,
		THINKRAIL_E2E_PORT_BASE: "25000",
	};
	delete env.THINKRAIL_E2E_SPEECH_RUN_ID;
	delete env.THINKRAIL_E2E_LANE;
	try {
		const interrupted = readPaths(env);
		expect(interrupted.manifest.startsWith(root + sep)).toBe(true);
		mkdirSync(dirname(interrupted.manifest), { recursive: true });
		writeFileSync(interrupted.manifest, "old manifest");
		const runner = readPaths(env);
		expect(runner.manifest).not.toBe(interrupted.manifest);
		expect(dirname(runner.manifest)).toBe(dirname(interrupted.manifest));
		expect(existsSync(runner.manifest)).toBe(false);

		const inherited = { ...env, THINKRAIL_E2E_SPEECH_RUN_ID: runner.runId };
		expect(readPaths(inherited).manifest).toBe(runner.manifest);
		const lanes = ["0", "1"].map((lane) => readPaths({ ...inherited, THINKRAIL_E2E_LANE: lane }));
		expect(lanes.map(({ manifest }) => basename(manifest))).toEqual([
			basename(runner.manifest),
			basename(runner.manifest),
		]);
		expect(lanes[0]?.manifest).not.toBe(lanes[1]?.manifest);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
