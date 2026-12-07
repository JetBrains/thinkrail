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
import { spawnSyncCaptured } from "@thinkrail/shared/spawn";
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

export interface ModelAliasDeps {
	platform?: NodeJS.Platform;
	shortPath?: (path: string) => string | null;
	aliasBases?: readonly (string | undefined)[];
	restrictToOwner?: (dir: string) => boolean;
}

const NOOP = () => {};
const MODEL_ALIAS_PREFIX = "thinkrail-speech-";
const MODEL_ALIAS_RE = /^thinkrail-speech-(\d+)-[0-9a-f-]+$/;
const MODEL_ALIAS_LINK = "model";
const ACL_TIMEOUT_MS = 5_000;

function isAsciiPath(path: string): boolean {
	for (let i = 0; i < path.length; i += 1) {
		if (path.charCodeAt(i) > 0x7f) return false;
	}
	return true;
}

export function windowsShortPath(path: string): string | null {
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

function asciiAliasBases(deps: Pick<ModelAliasDeps, "aliasBases" | "shortPath">): string[] {
	const shortPath = deps.shortPath ?? windowsShortPath;
	const bases = new Set<string>();
	for (const candidate of deps.aliasBases ?? [
		tmpdir(),
		process.env.ProgramData,
		process.env.PUBLIC,
	]) {
		if (!candidate) continue;
		const base = isAsciiPath(candidate) ? candidate : shortPath(candidate);
		if (base && isAsciiPath(base)) bases.add(base);
	}
	return [...bases];
}

function system32(exe: string): string {
	return join(process.env.SystemRoot ?? "C:\\Windows", "System32", exe);
}

let currentUserSid: string | null | undefined;

function currentUserSidOnce(): string | null {
	if (currentUserSid !== undefined) return currentUserSid;
	const who = spawnSyncCaptured([system32("whoami.exe"), "/user", "/fo", "csv", "/nh"], {
		timeoutMs: ACL_TIMEOUT_MS,
	});
	currentUserSid = (who.exitCode === 0 && /"(S-1-[\d-]+)"/.exec(who.stdout)?.[1]) || null;
	return currentUserSid;
}

function restrictToCurrentUser(dir: string): boolean {
	const sid = currentUserSidOnce();
	if (!sid || lstatSync(dir).isSymbolicLink()) return false;
	const acl = spawnSyncCaptured(
		[system32("icacls.exe"), dir, "/L", "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`],
		{ timeoutMs: ACL_TIMEOUT_MS },
	);
	return acl.exitCode === 0;
}

function removeLink(link: string): void {
	try {
		rmdirSync(link);
	} catch {
		unlinkSync(link);
	}
}

function removeModelAlias(parent: string): void {
	try {
		if (!lstatSync(parent).isDirectory()) return;
		const link = join(parent, MODEL_ALIAS_LINK);
		if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) removeLink(link);
		rmdirSync(parent);
	} catch {}
}

function createModelAlias(
	parent: string,
	target: string,
	restrictToOwner: (dir: string) => boolean,
): string | null {
	try {
		mkdirSync(parent);
	} catch {
		return null;
	}
	const link = join(parent, MODEL_ALIAS_LINK);
	try {
		if (restrictToOwner(parent)) {
			symlinkSync(target, link, "junction");
			if (!lstatSync(parent).isSymbolicLink()) return link;
			removeLink(link);
			return null;
		}
	} catch {}
	removeModelAlias(parent);
	return null;
}

export function prepareWindowsModelPath(
	modelPath: string,
	deps: ModelAliasDeps = {},
): PreparedModelPath {
	if ((deps.platform ?? process.platform) !== "win32" || isAsciiPath(modelPath)) {
		return { path: modelPath, cleanup: NOOP };
	}
	const short = (deps.shortPath ?? windowsShortPath)(modelPath);
	if (short && isAsciiPath(short)) return { path: short, cleanup: NOOP };
	const file = basename(modelPath);
	const restrictToOwner = deps.restrictToOwner ?? restrictToCurrentUser;
	if (isAsciiPath(file) && (deps.restrictToOwner || currentUserSidOnce())) {
		for (const base of asciiAliasBases(deps)) {
			const parent = join(base, `${MODEL_ALIAS_PREFIX}${process.pid}-${randomUUID()}`);
			const link = createModelAlias(parent, dirname(modelPath), restrictToOwner);
			if (link) return { path: join(link, file), cleanup: () => removeModelAlias(parent) };
		}
	}
	log.warn(
		"the speech model path has no ASCII alias",
		new CodedError("SPEECH_MODEL_ALIAS_FAILED", "no ASCII alias could be made for the model path"),
	);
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

	/** Kills synchronously on POSIX (the group signal precedes the first await), then waits for exit. */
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

function isStaleOwner(owner: number): boolean {
	return (
		Number.isSafeInteger(owner) && owner > 0 && (owner === process.pid || !processAlive(owner))
	);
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
		if (!name.endsWith(".pid") || !isStaleOwner(Number(name.slice(0, -4)))) continue;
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

export function reapModelAliases(
	deps: Pick<ModelAliasDeps, "aliasBases" | "shortPath"> = {},
): void {
	for (const base of asciiAliasBases(deps)) {
		let names: string[];
		try {
			names = readdirSync(base);
		} catch {
			continue;
		}
		for (const name of names) {
			const owner = MODEL_ALIAS_RE.exec(name)?.[1];
			if (owner && isStaleOwner(Number(owner))) removeModelAlias(join(base, name));
		}
	}
}

export async function reapOrphanEngine(
	deps: Pick<ModelAliasDeps, "platform" | "aliasBases"> & {
		stop?: (pid: number) => Promise<void>;
	} = {},
): Promise<void> {
	if ((deps.platform ?? process.platform) !== "win32") return;
	reapModelAliases(deps);
	await reapEngineRecords(deps.stop ?? stopWindowsEngine);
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
