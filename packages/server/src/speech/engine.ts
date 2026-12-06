import { dlopen, FFIType, ptr } from "bun:ffi";
import { randomUUID } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CodedError } from "@thinkrail/shared/codedError";
import { findFreePort } from "@thinkrail/shared/freePort";
import { logger } from "../log";
import { runBounded, type Supervised, spawnSupervised } from "../subprocess";
import type { EngineInputs } from "./install";
import { engineRecordsDir } from "./layout";
import { setEngineState } from "./status";

const log = logger("speech");

const HOST = "127.0.0.1";
export const ENGINE_IDLE_MS = 10 * 60_000;
const READY_TIMEOUT_MS = 120_000;
const READY_POLL_MS = 150;

export interface EngineEndpoint {
	realtimeUrl: string;
	apiKey: string;
}

function engineFailed(message: string): CodedError {
	return new CodedError("SPEECH_ENGINE_FAILED", message);
}

async function waitReady(
	child: Supervised,
	port: number,
	apiKey: string,
	signal: AbortSignal,
): Promise<void> {
	let exited = false;
	void child.exited.then(() => {
		exited = true;
	});
	const deadline = Date.now() + READY_TIMEOUT_MS;
	while (Date.now() < deadline && !exited && !signal.aborted) {
		try {
			const response = await fetch(`http://${HOST}:${port}/v1/models`, {
				headers: { Authorization: `Bearer ${apiKey}` },
				signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
			});
			if (response.ok) return;
		} catch {}
		await Bun.sleep(READY_POLL_MS);
	}
	if (signal.aborted) throw engineFailed("the speech engine start was cancelled");
	throw engineFailed(`the speech engine did not become ready: ${child.stderrTail().slice(-500)}`);
}

export interface PreparedModelPath {
	path: string;
	cleanup: () => void;
}

const NOOP = () => {};
const MODEL_ALIAS_PREFIX = "thinkrail-speech-";
const MODEL_ALIAS_RE = /^thinkrail-speech-(\d+)-[0-9a-f-]+$/;

function defaultAliasBases(): readonly (string | undefined)[] {
	return [tmpdir(), process.env.ProgramData, process.env.PUBLIC];
}

function isAsciiPath(path: string): boolean {
	for (let i = 0; i < path.length; i += 1) {
		if (path.charCodeAt(i) > 0x7f) return false;
	}
	return true;
}

function windowsShortPath(path: string): string | null {
	if (process.platform !== "win32") return null;
	try {
		const kernel = dlopen("kernel32.dll", {
			GetShortPathNameW: {
				args: [FFIType.ptr, FFIType.ptr, FFIType.u32],
				returns: FFIType.u32,
			},
		});
		try {
			const input = Buffer.from(`${path}\0`, "utf16le");
			const needed = kernel.symbols.GetShortPathNameW(ptr(input), null, 0);
			if (needed === 0) return null;
			const out = Buffer.alloc(needed * 2);
			const written = kernel.symbols.GetShortPathNameW(ptr(input), ptr(out), needed);
			if (written === 0 || written >= needed) return null;
			return out.subarray(0, written * 2).toString("utf16le");
		} finally {
			kernel.close();
		}
	} catch {
		return null;
	}
}

function removeDirectoryAlias(aliasDir: string, platform: NodeJS.Platform): void {
	try {
		if (platform === "win32") rmdirSync(aliasDir);
		else unlinkSync(aliasDir);
	} catch {}
}

/**
 * Returns an ASCII-only absolute path for `nemo-speech.exe` on Windows when `modelPath` has
 * non-ASCII characters (8.3 short path first, otherwise a per-launch directory junction).
 * Exported with seams so unit tests exercise every branch on all platforms.
 */
export function prepareWindowsModelPath(
	modelPath: string,
	deps: {
		platform?: NodeJS.Platform;
		shortPath?: (path: string) => string | null;
		aliasBases?: readonly (string | undefined)[];
	} = {},
): PreparedModelPath {
	const platform = deps.platform ?? process.platform;
	if (platform !== "win32" || isAsciiPath(modelPath)) {
		return { path: modelPath, cleanup: NOOP };
	}
	const shortPath = deps.shortPath ?? windowsShortPath;
	const short = shortPath(modelPath);
	if (short && isAsciiPath(short)) {
		return { path: short, cleanup: NOOP };
	}
	const file = basename(modelPath);
	if (!isAsciiPath(file)) {
		return { path: modelPath, cleanup: NOOP };
	}
	const rawBases = deps.aliasBases ?? defaultAliasBases();
	const linkType = process.platform === "win32" ? "junction" : "dir";
	for (const candidate of rawBases) {
		if (!candidate) continue;
		const asciiBase = isAsciiPath(candidate) ? candidate : shortPath(candidate);
		if (!asciiBase || !isAsciiPath(asciiBase)) continue;
		const aliasDir = join(asciiBase, `${MODEL_ALIAS_PREFIX}${process.pid}-${randomUUID()}`);
		const aliased = join(aliasDir, file);
		if (!isAsciiPath(aliased)) continue;
		try {
			symlinkSync(dirname(modelPath), aliasDir, linkType);
			let cleaned = false;
			return {
				path: aliased,
				cleanup: () => {
					if (cleaned) return;
					cleaned = true;
					removeDirectoryAlias(aliasDir, process.platform);
				},
			};
		} catch {
			removeDirectoryAlias(aliasDir, process.platform);
		}
	}
	return { path: modelPath, cleanup: NOOP };
}

class EngineRun {
	readonly controller = new AbortController();
	child: Supervised | null = null;
	endpoint: EngineEndpoint | null = null;
	private cleanupModelAlias: () => void = NOOP;
	readonly ready: Promise<EngineEndpoint>;
	readonly key: string;

	constructor(key: string, inputs: EngineInputs, previous: EngineRun | null) {
		this.key = key;
		this.ready = this.start(inputs, previous);
	}

	private async start(inputs: EngineInputs, previous: EngineRun | null): Promise<EngineEndpoint> {
		if (previous) await previous.shutdown();
		const signal = this.controller.signal;
		if (signal.aborted) throw engineFailed("the speech engine start was cancelled");
		setEngineState("starting");
		const port = await findFreePort(0, HOST, 0);
		if (signal.aborted) throw engineFailed("the speech engine start was cancelled");
		const apiKey = randomUUID();
		const prepared = prepareModelPath(inputs.modelPath);
		this.cleanupModelAlias = prepared.cleanup;
		if (signal.aborted) {
			this.cleanupModelAlias();
			throw engineFailed("the speech engine start was cancelled");
		}
		const child = spawnSupervised(
			[
				inputs.bin,
				"serve",
				"--host",
				HOST,
				"--port",
				String(port),
				"--api-key",
				apiKey,
				"--no-ui",
				"--asr-model",
				prepared.path,
			],
			{ exitWithParent: true },
		);
		this.child = child;
		recordWindowsEngine(child.pid);
		try {
			await waitReady(child, port, apiKey, signal);
		} catch (err) {
			const stopping = child.stop();
			this.cleanupModelAlias();
			await stopping;
			throw err;
		}
		this.endpoint = {
			realtimeUrl: `ws://${HOST}:${port}/v1/audio/transcriptions/realtime`,
			apiKey,
		};
		void child.exited.then((code) => {
			this.cleanupModelAlias();
			if (current !== this) return;
			current = null;
			log.warn(
				"speech engine exited unexpectedly",
				engineFailed(`the speech engine exited with ${code ?? "a signal"}`),
			);
			setEngineState("stopped");
		});
		return this.endpoint;
	}

	/**
	 * Kills synchronously on POSIX (the group signal precedes the first await) and removes any
	 * per-launch model directory alias synchronously before waiting for exit, so `void stopEngine()`
	 * right before `process.exit()` still cleans up.
	 */
	async shutdown(): Promise<void> {
		this.controller.abort();
		const stopping = this.child?.stop();
		this.cleanupModelAlias();
		await stopping;
		await this.ready.catch(() => {});
	}
}

function ownRecord(): string {
	return join(engineRecordsDir(), `${process.pid}.pid`);
}

/** Records this host's engine; exported for tests, which run the record logic on every platform. */
export function writeEngineRecord(pid: number): void {
	try {
		mkdirSync(engineRecordsDir(), { recursive: true });
		writeFileSync(ownRecord(), String(pid));
	} catch {}
}

export function forgetEngineRecord(): void {
	rmSync(ownRecord(), { force: true });
}

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/**
 * Stops every recorded engine whose host is gone, removing its record; a live host's record is left
 * alone. This host's own pid counts as gone: a record under it predates this run (pid reuse).
 */
export async function reapEngineRecords(stop: (pid: number) => Promise<void>): Promise<void> {
	let names: string[];
	try {
		names = readdirSync(engineRecordsDir());
	} catch {
		return;
	}
	const orphans: number[] = [];
	for (const name of names) {
		const owner = Number(name.replace(/\.pid$/, ""));
		if (!name.endsWith(".pid") || !Number.isSafeInteger(owner) || owner <= 0) continue;
		if (owner !== process.pid && processAlive(owner)) continue;
		const file = join(engineRecordsDir(), name);
		let pid: number;
		try {
			pid = Number(readFileSync(file, "utf8").trim());
			rmSync(file, { force: true });
		} catch {
			continue;
		}
		if (Number.isSafeInteger(pid) && pid > 0) orphans.push(pid);
	}
	for (const pid of orphans) await stop(pid);
}

function recordWindowsEngine(pid: number): void {
	if (process.platform === "win32" && pid !== 0) writeEngineRecord(pid);
}

function forgetWindowsEngine(): void {
	if (process.platform === "win32") forgetEngineRecord();
}

async function stopWindowsEngine(pid: number): Promise<void> {
	const listed = await runBounded(["tasklist", "/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
		timeoutMs: 5_000,
	});
	if (!listed.ok || !/nemo-speech\.exe/i.test(listed.out)) return;
	await runBounded(["taskkill", "/PID", String(pid), "/T", "/F"], { timeoutMs: 5_000 });
	log.info("stopped a speech engine left by a previous run");
}

/**
 * Removes stale per-launch model directory aliases whose host pid is gone; a live host's alias
 * and any non-symlink entry are left alone. This host's own pid counts as gone at boot (pid reuse).
 */
export function reapModelAliases(
	deps: {
		aliasBases?: readonly (string | undefined)[];
		shortPath?: (path: string) => string | null;
		isAlive?: (pid: number) => boolean;
		currentPid?: number;
	} = {},
): void {
	const shortPath = deps.shortPath ?? windowsShortPath;
	const isAlive = deps.isAlive ?? processAlive;
	const currentPid = deps.currentPid ?? process.pid;
	const seen = new Set<string>();
	for (const candidate of deps.aliasBases ?? defaultAliasBases()) {
		if (!candidate) continue;
		const asciiBase = isAsciiPath(candidate) ? candidate : shortPath(candidate);
		if (!asciiBase || !isAsciiPath(asciiBase) || seen.has(asciiBase)) continue;
		seen.add(asciiBase);
		let names: string[];
		try {
			names = readdirSync(asciiBase);
		} catch {
			continue;
		}
		for (const name of names) {
			const match = MODEL_ALIAS_RE.exec(name);
			if (!match) continue;
			const owner = Number(match[1]);
			if (!Number.isSafeInteger(owner) || owner <= 0) continue;
			if (owner !== currentPid && isAlive(owner)) continue;
			const aliasDir = join(asciiBase, name);
			try {
				if (!lstatSync(aliasDir).isSymbolicLink()) continue;
			} catch {
				continue;
			}
			removeDirectoryAlias(aliasDir, process.platform);
		}
	}
}

export async function reapOrphanEngine(): Promise<void> {
	if (process.platform !== "win32") return;
	await reapEngineRecords(stopWindowsEngine);
	reapModelAliases();
}

let current: EngineRun | null = null;
let holds = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let idleMs = ENGINE_IDLE_MS;
let prepareModelPath: (modelPath: string) => PreparedModelPath = prepareWindowsModelPath;

function clearIdle(): void {
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = null;
}

function armIdle(): void {
	clearIdle();
	if (holds > 0 || !current?.endpoint) return;
	idleTimer = setTimeout(() => {
		idleTimer = null;
		if (holds === 0) void stopEngine();
	}, idleMs);
	idleTimer.unref?.();
}

export async function ensureEngine(inputs: EngineInputs): Promise<EngineEndpoint> {
	const key = `${inputs.bin}\0${inputs.modelPath}`;
	if (current?.key !== key) {
		clearIdle();
		const run = new EngineRun(key, inputs, current);
		current = run;
		run.ready.then(
			() => {
				if (current !== run) return;
				setEngineState("ready");
				armIdle();
			},
			(err: unknown) => {
				if (!run.controller.signal.aborted) {
					log.warn(
						"speech engine failed to start",
						err instanceof CodedError ? err : engineFailed("the speech engine could not start"),
					);
				}
				if (current !== run) return;
				current = null;
				setEngineState(run.controller.signal.aborted ? "stopped" : "failed");
			},
		);
	}
	return current.ready.catch((err: unknown) => {
		throw err instanceof CodedError ? err : engineFailed("the speech engine could not start");
	});
}

/** Whether `endpoint` belongs to the engine still running, i.e. it was not stopped on purpose. */
export function isLiveEngine(endpoint: EngineEndpoint): boolean {
	return current?.endpoint === endpoint;
}

export function holdEngine(): () => void {
	holds += 1;
	clearIdle();
	let released = false;
	return () => {
		if (released) return;
		released = true;
		holds -= 1;
		armIdle();
	};
}

export async function stopEngine(): Promise<void> {
	clearIdle();
	const run = current;
	current = null;
	if (!run) return;
	await run.shutdown();
	if (current !== null) return;
	forgetWindowsEngine();
	setEngineState("stopped");
}

export function setEngineIdleMsForTests(ms: number): void {
	idleMs = ms;
}

export function enginePidForTests(): number | null {
	return current?.child?.pid ?? null;
}

export function setPrepareModelPathForTests(
	fn: ((modelPath: string) => PreparedModelPath) | null,
): void {
	prepareModelPath = fn ?? prepareWindowsModelPath;
}

export function resetEngineForTests(): void {
	holds = 0;
	idleMs = ENGINE_IDLE_MS;
	prepareModelPath = prepareWindowsModelPath;
}
