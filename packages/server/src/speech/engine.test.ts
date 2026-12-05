import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { observeLoggedErrors } from "../log";
import {
	engineLaunch,
	ensureEngine,
	forgetEngineRecord,
	holdEngine,
	reapEngineRecords,
	resetEngineForTests,
	setEngineIdleMsForTests,
	stopEngine,
	writeEngineRecord,
} from "./engine";
import { engineRecordsDir } from "./layout";
import { resetSpeechStatusForTests, speechStatus } from "./status";

const posix = process.platform !== "win32";
let dir: string;
let bin: string;

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "speech-engine-"));
	bin = join(dir, "nemo-speech");
	writeFileSync(
		bin,
		`#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fakeNemoSpeech.ts")}" "$@"\n`,
	);
	chmodSync(bin, 0o755);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function reported(): Array<{ scope: string; code: unknown }> {
	const seen: Array<{ scope: string; code: unknown }> = [];
	observeLoggedErrors((scope, error) =>
		seen.push({ scope, code: error instanceof Error ? Reflect.get(error, "code") : undefined }),
	);
	return seen;
}

afterEach(async () => {
	observeLoggedErrors(null);
	await stopEngine();
	delete process.env.FAKE_SPEECH_FAIL_START;
	delete process.env.FAKE_SPEECH_START_DELAY_MS;
	resetEngineForTests();
	resetSpeechStatusForTests();
});

const inputs = (modelPath = join(dir, "multi.gguf")) => ({
	bin,
	modelPath,
	language: "auto",
	model: "multilingual" as const,
});

function httpBase(realtimeUrl: string): string {
	const url = new URL(realtimeUrl);
	return `http://${url.host}`;
}

test.skipIf(!posix)("the engine starts on loopback behind a per-launch api key", async () => {
	const endpoint = await ensureEngine(inputs());
	expect(speechStatus().engine).toBe("ready");
	expect(endpoint.realtimeUrl).toStartWith("ws://127.0.0.1:");
	expect(endpoint.realtimeUrl).toEndWith("/v1/audio/transcriptions/realtime");
	const base = httpBase(endpoint.realtimeUrl);
	expect((await fetch(`${base}/v1/models`)).status).toBe(401);
	const authed = await fetch(`${base}/v1/models`, {
		headers: { Authorization: `Bearer ${endpoint.apiKey}` },
	});
	expect(authed.status).toBe(200);
});

test.skipIf(!posix)("the same inputs reuse the engine and a new model replaces it", async () => {
	const first = await ensureEngine(inputs());
	expect(await ensureEngine(inputs())).toEqual(first);
	const second = await ensureEngine(inputs(join(dir, "english.gguf")));
	expect(second.apiKey).not.toBe(first.apiKey);
	await expect(fetch(`${httpBase(first.realtimeUrl)}/health`)).rejects.toThrow();
});

test.skipIf(!posix)("an idle engine stops, but never while a dictation holds it", async () => {
	setEngineIdleMsForTests(60);
	await ensureEngine(inputs());
	const release = holdEngine();
	await Bun.sleep(200);
	expect(speechStatus().engine).toBe("ready");
	release();
	await Bun.sleep(400);
	expect(speechStatus().engine).toBe("stopped");
});

test.skipIf(!posix)("an engine that exits during start-up fails with its code", async () => {
	process.env.FAKE_SPEECH_FAIL_START = "1";
	await expect(ensureEngine(inputs())).rejects.toMatchObject({ code: "SPEECH_ENGINE_FAILED" });
	expect(speechStatus().engine).toBe("failed");
	delete process.env.FAKE_SPEECH_FAIL_START;
	await ensureEngine(inputs());
	expect(speechStatus().engine).toBe("ready");
});

test.skipIf(!posix)("a failed start reaches error tracking once, by its code", async () => {
	const seen = reported();
	process.env.FAKE_SPEECH_FAIL_START = "1";
	await Promise.allSettled([ensureEngine(inputs()), ensureEngine(inputs())]);
	expect(seen).toEqual([{ scope: "speech", code: "SPEECH_ENGINE_FAILED" }]);
});

test.skipIf(!posix)("stopping an engine on purpose reports nothing", async () => {
	const seen = reported();
	await ensureEngine(inputs());
	await stopEngine();
	process.env.FAKE_SPEECH_START_DELAY_MS = "30000";
	const start = ensureEngine(inputs());
	await Bun.sleep(300);
	await stopEngine();
	await start.catch(() => {});
	expect(seen).toEqual([]);
});

test.skipIf(!posix)("stopping waits for the engine to exit", async () => {
	const endpoint = await ensureEngine(inputs());
	await stopEngine();
	expect(speechStatus().engine).toBe("stopped");
	await expect(fetch(`${httpBase(endpoint.realtimeUrl)}/health`)).rejects.toThrow();
});

test.skipIf(!posix)("concurrent starts share one engine", async () => {
	const [a, b] = await Promise.all([ensureEngine(inputs()), ensureEngine(inputs())]);
	expect(a).toEqual(b);
});

test.skipIf(!posix)("stopping during start-up kills the loading engine at once", async () => {
	process.env.FAKE_SPEECH_START_DELAY_MS = "30000";
	const start = ensureEngine(inputs());
	await Bun.sleep(300);
	expect(speechStatus().engine).toBe("starting");
	const began = Date.now();
	await stopEngine();
	expect(Date.now() - began).toBeLessThan(5_000);
	await expect(start).rejects.toMatchObject({ code: "SPEECH_ENGINE_FAILED" });
	expect(speechStatus().engine).toBe("stopped");
});

test("each host keeps its own engine record and reaps only those whose host is gone", async () => {
	const saved = process.env.THINKRAIL_DATA_DIR;
	process.env.THINKRAIL_DATA_DIR = mkdtempSync(join(dir, "records-"));
	try {
		const exited = Bun.spawn([process.execPath, "-e", ""]);
		await exited.exited;
		const records = engineRecordsDir();
		mkdirSync(records, { recursive: true });
		writeFileSync(join(records, `${exited.pid}.pid`), "111");
		writeFileSync(join(records, `${process.ppid}.pid`), "222");
		writeFileSync(join(records, "notes.txt"), "keep");

		writeEngineRecord(333);
		expect(readFileSync(join(records, `${process.pid}.pid`), "utf8")).toBe("333");

		const stopped: number[] = [];
		await reapEngineRecords(async (pid) => {
			stopped.push(pid);
		});
		expect(stopped.sort()).toEqual([111, 333]);
		expect(readdirSync(records).sort()).toEqual([`${process.ppid}.pid`, "notes.txt"].sort());

		writeEngineRecord(444);
		forgetEngineRecord();
		expect(existsSync(join(records, `${process.pid}.pid`))).toBe(false);
		expect(existsSync(join(records, `${process.ppid}.pid`))).toBe(true);
	} finally {
		if (saved === undefined) delete process.env.THINKRAIL_DATA_DIR;
		else process.env.THINKRAIL_DATA_DIR = saved;
	}
});

test("engineLaunch runs in the model directory with a relative filename for non-ASCII paths", () => {
	const nonAsciiDir = join(dir, "Герман", ".thinkrail", "speech", "models");
	const modelPath = join(nonAsciiDir, "nemotron-3.5-asr-streaming-0.6b.q8_0.gguf");
	const launch = engineLaunch({ bin, modelPath }, 18080, "test-key");
	expect(launch.cwd).toBe(resolve(nonAsciiDir));
	expect(launch.argv).toEqual([
		resolve(bin),
		"serve",
		"--host",
		"127.0.0.1",
		"--port",
		"18080",
		"--api-key",
		"test-key",
		"--no-ui",
		"--asr-model",
		"nemotron-3.5-asr-streaming-0.6b.q8_0.gguf",
	]);

	const relativeBin = join(".", "runtime", "nemo-speech");
	expect(engineLaunch({ bin: relativeBin, modelPath }, 18080, "test-key").argv[0]).toBe(
		resolve(relativeBin),
	);
	expect(engineLaunch({ bin: "nemo-speech", modelPath }, 18080, "test-key").argv[0]).toBe(
		"nemo-speech",
	);
});

test.skipIf(!posix)(
	"ensureEngine spawns from a non-ASCII model directory with only the model filename",
	async () => {
		const nonAsciiModels = join(dir, "Герман", "models");
		mkdirSync(nonAsciiModels, { recursive: true });
		const modelPath = join(nonAsciiModels, "multi.gguf");
		const recordPath = join(dir, "launch-record.json");
		const probeBin = join(dir, "nemo-speech-probe");
		writeFileSync(
			probeBin,
			`#!/bin/sh\n"${process.execPath}" -e 'require("node:fs").writeFileSync(process.argv[1], JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }))' -- "${recordPath}" "$@"\nexec "${process.execPath}" "${join(import.meta.dir, "fakeNemoSpeech.ts")}" "$@"\n`,
		);
		chmodSync(probeBin, 0o755);

		await ensureEngine({
			bin: probeBin,
			modelPath,
			language: "auto",
			model: "multilingual",
		});

		const recorded = JSON.parse(readFileSync(recordPath, "utf8")) as {
			cwd: string;
			args: string[];
		};
		expect(realpathSync(recorded.cwd)).toBe(realpathSync(nonAsciiModels));
		const flagIndex = recorded.args.indexOf("--asr-model");
		expect(flagIndex).toBeGreaterThan(-1);
		expect(recorded.args[flagIndex + 1]).toBe("multi.gguf");
	},
);
