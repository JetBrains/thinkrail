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
	rmdirSync,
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

test("prepareWindowsModelPath links the model directory inside a parent restricted before it holds anything", () => {
	const modelPath = nonAsciiModel("models-link");
	const asciiBase = mkdtempSync(join(dir, "ascii-base-"));
	const restricted: Array<{ dir: string; entries: string[] }> = [];

	const prepared = prepareWindowsModelPath(modelPath, {
		platform: "win32",
		shortPath: () => null,
		aliasBases: [join(dir, "Герман", "Temp"), asciiBase],
		restrictToOwner: (parent) => {
			restricted.push({ dir: parent, entries: readdirSync(parent) });
			return true;
		},
	});

	expect(isAscii(prepared.path)).toBe(true);
	expect(readFileSync(prepared.path, "utf8")).toBe("GGUF-BODY");
	const link = dirname(prepared.path);
	const parent = dirname(link);
	expect(dirname(parent)).toBe(asciiBase);
	expect(lstatSync(link).isSymbolicLink()).toBe(true);
	expect(lstatSync(parent).isDirectory()).toBe(true);
	expect(restricted).toEqual([{ dir: parent, entries: [] }]);

	prepared.cleanup();
	prepared.cleanup();
	expect(existsSync(link)).toBe(false);
	expect(existsSync(parent)).toBe(false);
	expect(readdirSync(asciiBase)).toEqual([]);
	expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
});

test("a base whose parent can't be restricted is skipped and left clean", () => {
	const modelPath = nonAsciiModel("models-acl");
	const refused = mkdtempSync(join(dir, "refused-base-"));
	const accepted = mkdtempSync(join(dir, "accepted-base-"));

	const prepared = prepareWindowsModelPath(modelPath, {
		platform: "win32",
		shortPath: () => null,
		aliasBases: [refused, accepted],
		restrictToOwner: (parent) => dirname(parent) === accepted,
	});

	expect(dirname(dirname(dirname(prepared.path)))).toBe(accepted);
	expect(readdirSync(refused)).toEqual([]);
	prepared.cleanup();
	expect(readdirSync(accepted)).toEqual([]);
});

test("a parent turned into a link before the junction exists is abandoned, the foreign folder kept", () => {
	const modelPath = nonAsciiModel("models-swap");
	const base = mkdtempSync(join(dir, "swap-base-"));
	const foreign = mkdtempSync(join(dir, "foreign-"));
	writeFileSync(join(foreign, "keep.txt"), "theirs");
	const fallback = mkdtempSync(join(dir, "fallback-base-"));

	const prepared = prepareWindowsModelPath(modelPath, {
		platform: "win32",
		shortPath: () => null,
		aliasBases: [base, fallback],
		restrictToOwner: (parent) => {
			if (dirname(parent) !== base) return true;
			rmdirSync(parent);
			symlinkSync(foreign, parent, "dir");
			return true;
		},
	});

	expect(dirname(dirname(dirname(prepared.path)))).toBe(fallback);
	expect(readdirSync(foreign)).toEqual(["keep.txt"]);
	prepared.cleanup();
	expect(readdirSync(fallback)).toEqual([]);
});

test("with no ASCII alias the raw path is kept and reported once by its own code", () => {
	const seen = reported();
	const modelPath = nonAsciiModel("models-none");
	const refused = mkdtempSync(join(dir, "refused-only-"));

	const prepared = prepareWindowsModelPath(modelPath, {
		platform: "win32",
		shortPath: () => null,
		aliasBases: [refused, join(dir, "missing-base")],
		restrictToOwner: () => false,
	});

	expect(prepared.path).toBe(modelPath);
	expect(readdirSync(refused)).toEqual([]);
	expect(seen).toEqual([{ scope: "speech", code: "SPEECH_MODEL_ALIAS_FAILED" }]);
});

test("reapModelAliases removes stale hosts' aliases without following a link or emptying a real directory", async () => {
	const modelPath = nonAsciiModel("models-reap");
	const modelsDir = dirname(modelPath);
	const base = mkdtempSync(join(dir, "reap-base-"));
	const exited = Bun.spawn([process.execPath, "-e", ""]);
	await exited.exited;
	const name = (pid: number, n: number) =>
		join(base, `thinkrail-speech-${pid}-00000000-0000-0000-0000-00000000000${n}`);
	const aliasOwnedBy = (pid: number) => {
		const prepared = prepareWindowsModelPath(modelPath, {
			platform: "win32",
			shortPath: () => null,
			aliasBases: [base],
			restrictToOwner: () => true,
		});
		const parent = dirname(dirname(prepared.path));
		const renamed = parent.replace(`thinkrail-speech-${process.pid}-`, `thinkrail-speech-${pid}-`);
		renameSync(parent, renamed);
		return renamed;
	};

	const dead = aliasOwnedBy(exited.pid);
	const reusedOwn = aliasOwnedBy(process.pid);
	const live = aliasOwnedBy(process.ppid);
	const emptyDead = name(exited.pid, 1);
	mkdirSync(emptyDead);
	const decoy = mkdtempSync(join(dir, "decoy-"));
	symlinkSync(modelsDir, join(decoy, "model"));
	const linkedParent = name(exited.pid, 2);
	symlinkSync(decoy, linkedParent);
	const realContent = name(exited.pid, 3);
	mkdirSync(join(realContent, "model"), { recursive: true });
	writeFileSync(join(realContent, "model", "keep.txt"), "KEEP");
	const unrelated = join(base, "other-link");
	symlinkSync(modelsDir, unrelated);

	reapModelAliases({ aliasBases: [base, base] });

	expect(existsSync(dead)).toBe(false);
	expect(existsSync(reusedOwn)).toBe(false);
	expect(existsSync(emptyDead)).toBe(false);
	expect(readFileSync(join(live, "model", basename(modelPath)), "utf8")).toBe("GGUF-BODY");
	expect(lstatSync(linkedParent).isSymbolicLink()).toBe(true);
	expect(lstatSync(join(decoy, "model")).isSymbolicLink()).toBe(true);
	expect(readFileSync(join(realContent, "model", "keep.txt"), "utf8")).toBe("KEEP");
	expect(lstatSync(unrelated).isSymbolicLink()).toBe(true);
	expect(readdirSync(modelsDir)).toEqual([basename(modelPath)]);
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
		const prepared = prepareWindowsModelPath(modelPath, {
			platform: "win32",
			shortPath: () => null,
			aliasBases: [base],
			restrictToOwner: () => true,
		});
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
