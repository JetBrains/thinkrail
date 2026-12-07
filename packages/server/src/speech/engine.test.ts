import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { observeLoggedErrors } from "../log";
import {
	ensureEngine,
	forgetEngineRecord,
	holdEngine,
	prepareWindowsModelPath,
	reapEngineRecords,
	reapModelAliases,
	reapOrphanEngine,
	resetEngineForTests,
	setEngineIdleMsForTests,
	setPrepareModelPathForTests,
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

test("prepareWindowsModelPath passes ASCII and non-Windows paths through untouched", () => {
	const ascii = join(dir, "models", "multi.gguf");
	const nonAscii = join(dir, "Герман", ".thinkrail", "speech", "models", "multi.gguf");
	expect(prepareWindowsModelPath(ascii, { platform: "win32" }).path).toBe(ascii);
	expect(prepareWindowsModelPath(nonAscii, { platform: "linux" }).path).toBe(nonAscii);
});

test("prepareWindowsModelPath uses an ASCII 8.3 short path when available", () => {
	const nonAscii = join(dir, "Герман", ".thinkrail", "speech", "models", "multi.gguf");
	const short = "C:\\Users\\119F~1\\THINKR~1\\speech\\models\\MULTI~1.GGU";
	const prepared = prepareWindowsModelPath(nonAscii, {
		platform: "win32",
		shortPath: () => short,
		aliasBases: [],
	});
	expect(prepared.path).toBe(short);
	prepared.cleanup();
});

function nonAsciiModel(name: string): string {
	const modelsDir = join(dir, "Герман", ".thinkrail", "speech", name);
	mkdirSync(modelsDir, { recursive: true });
	const modelPath = join(modelsDir, "nemotron-3.5-asr-streaming-0.6b.q8_0.gguf");
	writeFileSync(modelPath, "GGUF-BODY");
	return modelPath;
}

const isAscii = (path: string) => [...path].every((ch) => ch.charCodeAt(0) <= 0x7f);

const ALIAS_NAME = /^thinkrail-speech-\d+-[0-9a-f-]{36}\.gguf$/;

function linkAlias(modelPath: string, aliasBases: readonly string[]) {
	return prepareWindowsModelPath(modelPath, {
		platform: "win32",
		shortPath: () => null,
		aliasBases,
	});
}

test("prepareWindowsModelPath hands the engine an ASCII hard link to the model file", () => {
	const modelPath = nonAsciiModel("models-link");
	const asciiBase = mkdtempSync(join(dir, "ascii-base-"));

	const prepared = linkAlias(modelPath, [join(dir, "Герман", "Temp"), asciiBase]);

	expect(isAscii(prepared.path)).toBe(true);
	expect(dirname(prepared.path)).toBe(asciiBase);
	expect(basename(prepared.path)).toMatch(ALIAS_NAME);
	expect(basename(prepared.path)).toContain(`-${process.pid}-`);
	const alias = lstatSync(prepared.path, { bigint: true });
	const model = lstatSync(modelPath, { bigint: true });
	expect(alias.isFile()).toBe(true);
	expect([alias.dev, alias.ino]).toEqual([model.dev, model.ino]);
	expect(readFileSync(prepared.path, "utf8")).toBe("GGUF-BODY");

	prepared.cleanup();
	prepared.cleanup();
	expect(readdirSync(asciiBase)).toEqual([]);
	expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
});

test("a base where the link can't be made is skipped", () => {
	const modelPath = nonAsciiModel("models-skip");
	const accepted = mkdtempSync(join(dir, "accepted-base-"));

	const prepared = linkAlias(modelPath, [join(dir, "missing-base"), accepted]);

	expect(dirname(prepared.path)).toBe(accepted);
	prepared.cleanup();
	expect(readdirSync(accepted)).toEqual([]);
});

test("with no ASCII alias the raw path is kept and reported once by its own code", () => {
	const seen = reported();
	const modelPath = nonAsciiModel("models-none");

	const prepared = linkAlias(modelPath, [join(dir, "missing-base")]);

	expect(prepared.path).toBe(modelPath);
	expect(seen).toEqual([{ scope: "speech", code: "SPEECH_MODEL_ALIAS_FAILED" }]);
});

test("reapModelAliases unlinks stale hosts' aliases and nothing else", async () => {
	const modelPath = nonAsciiModel("models-reap");
	const base = mkdtempSync(join(dir, "reap-base-"));
	const exited = Bun.spawn([process.execPath, "-e", ""]);
	await exited.exited;
	const aliasOwnedBy = (pid: number) => {
		const alias = linkAlias(modelPath, [base]).path;
		const renamed = alias.replace(`thinkrail-speech-${process.pid}-`, `thinkrail-speech-${pid}-`);
		renameSync(alias, renamed);
		return renamed;
	};
	const named = (pid: number, n: number) =>
		join(base, `thinkrail-speech-${pid}-00000000-0000-0000-0000-00000000000${n}.gguf`);

	const dead = aliasOwnedBy(exited.pid);
	const reusedOwn = aliasOwnedBy(process.pid);
	const live = aliasOwnedBy(process.ppid);
	const deadDirectory = named(exited.pid, 1);
	mkdirSync(join(deadDirectory, "inside"), { recursive: true });
	const deadLink = named(exited.pid, 2);
	symlinkSync(modelPath, deadLink);
	const unrelated = join(base, "notes.gguf");
	writeFileSync(unrelated, "KEEP");

	reapModelAliases({ aliasBases: [base, base] });

	expect(existsSync(dead)).toBe(false);
	expect(existsSync(reusedOwn)).toBe(false);
	expect(readFileSync(live, "utf8")).toBe("GGUF-BODY");
	expect(existsSync(join(deadDirectory, "inside"))).toBe(true);
	expect(lstatSync(deadLink).isSymbolicLink()).toBe(true);
	expect(readFileSync(unrelated, "utf8")).toBe("KEEP");
	expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
});

test("an alias made while the engine records are still being reaped survives the boot sweep", async () => {
	const saved = process.env.THINKRAIL_DATA_DIR;
	process.env.THINKRAIL_DATA_DIR = mkdtempSync(join(dir, "boot-"));
	try {
		const exited = Bun.spawn([process.execPath, "-e", ""]);
		await exited.exited;
		mkdirSync(engineRecordsDir(), { recursive: true });
		writeFileSync(join(engineRecordsDir(), `${exited.pid}.pid`), "111");
		const modelPath = nonAsciiModel("models-boot");
		const base = mkdtempSync(join(dir, "boot-base-"));
		let finishStop = () => {};
		const stopped: number[] = [];

		const reaping = reapOrphanEngine({
			platform: "win32",
			aliasBases: [base],
			stop: (pid) => {
				stopped.push(pid);
				return new Promise((resolve) => {
					finishStop = resolve;
				});
			},
		});
		expect(stopped).toEqual([111]);
		const prepared = linkAlias(modelPath, [base]);
		finishStop();
		await reaping;

		expect(readFileSync(prepared.path, "utf8")).toBe("GGUF-BODY");
		prepared.cleanup();
	} finally {
		if (saved === undefined) delete process.env.THINKRAIL_DATA_DIR;
		else process.env.THINKRAIL_DATA_DIR = saved;
	}
});

test.skipIf(!posix)(
	"stopEngine removes the model alias before awaiting the engine's exit",
	async () => {
		let cleanups = 0;
		setPrepareModelPathForTests((path) => ({ path, cleanup: () => (cleanups += 1) }));
		await ensureEngine(inputs());
		expect(cleanups).toBe(0);

		const stopping = stopEngine();
		expect(cleanups).toBe(1);
		await stopping;
	},
);
