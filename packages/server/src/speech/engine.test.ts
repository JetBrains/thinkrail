import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { observeLoggedErrors } from "../log";
import {
	ensureEngine,
	forgetEngineRecord,
	holdEngine,
	prepareWindowsModelPath,
	reapEngineRecords,
	reapModelAliases,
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

test("prepareWindowsModelPath falls back to an ASCII directory junction and cleans only the link", () => {
	const modelsDir = join(dir, "Герман", ".thinkrail", "speech", "models");
	mkdirSync(modelsDir, { recursive: true });
	const modelPath = join(modelsDir, "nemotron-3.5-asr-streaming-0.6b.q8_0.gguf");
	writeFileSync(modelPath, "GGUF-BODY");
	const asciiBase = mkdtempSync(join(dir, "ascii-base-"));
	const nonAsciiBase = join(dir, "Герман", "Temp");

	const prepared = prepareWindowsModelPath(modelPath, {
		platform: "win32",
		shortPath: (p) => p,
		aliasBases: [nonAsciiBase, asciiBase],
	});

	expect(prepared.path).not.toBe(modelPath);
	expect([...prepared.path].every((ch) => ch.charCodeAt(0) <= 0x7f)).toBe(true);
	expect(readFileSync(prepared.path, "utf8")).toBe("GGUF-BODY");

	const aliasDir = dirname(prepared.path);
	prepared.cleanup();
	prepared.cleanup();
	expect(existsSync(aliasDir)).toBe(false);
	expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
});

test("reapModelAliases removes dead-host and reused-pid aliases without touching live aliases or real dirs", async () => {
	const modelsDir = join(dir, "Герман", ".thinkrail", "speech", "models-reap");
	mkdirSync(modelsDir, { recursive: true });
	const modelPath = join(modelsDir, "multi.gguf");
	writeFileSync(modelPath, "KEEP-ME");
	const asciiBase = mkdtempSync(join(dir, "reap-base-"));
	const linkType = process.platform === "win32" ? "junction" : "dir";

	const exited = Bun.spawn([process.execPath, "-e", ""]);
	await exited.exited;

	const deadAlias = join(
		asciiBase,
		`thinkrail-speech-${exited.pid}-00000000-0000-0000-0000-000000000001`,
	);
	const reusedOwnAlias = join(
		asciiBase,
		`thinkrail-speech-${process.pid}-00000000-0000-0000-0000-000000000002`,
	);
	const liveAlias = join(
		asciiBase,
		`thinkrail-speech-${process.ppid}-00000000-0000-0000-0000-000000000003`,
	);
	const realDir = join(
		asciiBase,
		`thinkrail-speech-${exited.pid}-00000000-0000-0000-0000-000000000004`,
	);
	const unrelatedLink = join(asciiBase, "other-link");

	symlinkSync(modelsDir, deadAlias, linkType);
	symlinkSync(modelsDir, reusedOwnAlias, linkType);
	symlinkSync(modelsDir, liveAlias, linkType);
	mkdirSync(realDir);
	symlinkSync(modelsDir, unrelatedLink, linkType);

	reapModelAliases({
		aliasBases: [asciiBase, asciiBase],
		shortPath: (p) => p,
	});

	expect(existsSync(deadAlias)).toBe(false);
	expect(existsSync(reusedOwnAlias)).toBe(false);
	expect(existsSync(liveAlias)).toBe(true);
	expect(existsSync(realDir)).toBe(true);
	expect(existsSync(unrelatedLink)).toBe(true);
	expect(readFileSync(modelPath, "utf8")).toBe("KEEP-ME");
});

test("stopEngine removes the model directory alias synchronously before awaiting child exit", async () => {
	const modelsDir = join(dir, "Герман", ".thinkrail", "speech", "models-sync-stop");
	mkdirSync(modelsDir, { recursive: true });
	const modelPath = join(modelsDir, "multi.gguf");
	writeFileSync(modelPath, "GGUF-BODY");
	const asciiBase = mkdtempSync(join(dir, "sync-stop-base-"));
	let aliasDir = "";

	setPrepareModelPathForTests((p) => {
		const prepared = prepareWindowsModelPath(p, {
			platform: "win32",
			shortPath: (x) => x,
			aliasBases: [asciiBase],
		});
		aliasDir = dirname(prepared.path);
		return prepared;
	});

	let launcher = bin;
	if (!posix) {
		const fakeCopy = join(dir, "fakeNemoSpeech.ts");
		copyFileSync(join(import.meta.dir, "fakeNemoSpeech.ts"), fakeCopy);
		launcher = join(dir, "nemo-speech.cmd");
		writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${fakeCopy}" %*\r\n`);
	}

	await ensureEngine({ ...inputs(modelPath), bin: launcher });
	expect(aliasDir).not.toBe("");
	expect(existsSync(aliasDir)).toBe(true);

	const stopping = stopEngine();
	expect(existsSync(aliasDir)).toBe(false);
	await stopping;
	expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
});
