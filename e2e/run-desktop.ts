#!/usr/bin/env bun

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { locateDesktopLauncher, waitForDocument, within } from "@thinkrail/artifact-tests";
import { artifactRun, runArtifactLanes } from "./artifactLanes";
import { artifactHostEnvironment } from "./artifactPlaywright";
import { buildExtensionFixtures } from "./extensionFixtures";
import {
	E2E_DESKTOP_CACHE,
	E2E_DESKTOP_CONTROL_FILE,
	E2E_DESKTOP_READY_FILE,
	E2E_DESKTOP_USER_DATA,
} from "./fixtures/paths";
import globalSetup from "./global-setup";
import globalTeardown from "./global-teardown";
import { holdE2eIdleSleep } from "./idleSleep";
import { shardTestListArgs } from "./shardTestLists";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const desktopDir = fileURLToPath(new URL("../apps/desktop", import.meta.url));
const launcher = locateDesktopLauncher(desktopDir, process.env.THINKRAIL_E2E_DESKTOP);

function hostOrigin(document: unknown): string | undefined {
	if (typeof document !== "object" || document === null) return undefined;
	const { origin, mode } = document as { origin?: unknown; mode?: unknown };
	return typeof origin === "string" && mode === "host" ? origin : undefined;
}

function waitForReady(exited: Promise<number>): Promise<string> {
	return waitForDocument(E2E_DESKTOP_READY_FILE, hostOrigin, {
		timeoutMs: 30_000,
		what: "desktop host ready",
		exited,
		exitError: (code) => new Error(`desktop host exited before ready with ${code}`),
	});
}

function launchDesktop() {
	return Bun.spawn([launcher], {
		cwd: repoRoot,
		env: {
			...process.env,
			...artifactHostEnvironment(E2E_DESKTOP_CACHE),
			THINKRAIL_DESKTOP_READY_FILE: E2E_DESKTOP_READY_FILE,
			THINKRAIL_DESKTOP_CONTROL_FILE: E2E_DESKTOP_CONTROL_FILE,
			THINKRAIL_DESKTOP_USER_DATA: E2E_DESKTOP_USER_DATA,
			THINKRAIL_DESKTOP_E2E_HOST: "1",
			THINKRAIL_DESKTOP_HIDDEN: "1",
		},
		stdout: "inherit",
		stderr: "inherit",
	});
}

function displayAnswers(): string {
	if (process.platform !== "linux") return "no X display in use";
	try {
		const probe = Bun.spawnSync(["xdpyinfo"], {
			timeout: 5_000,
			stdout: "ignore",
			stderr: "ignore",
		});
		return probe.exitCode === 0
			? "the X display answers"
			: `the X display does not answer (${probe.exitCode ?? probe.signalCode})`;
	} catch {
		return "xdpyinfo is unavailable";
	}
}

function processTree(root: number): number[] {
	const children = new Map<number, number[]>();
	const listing = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="]).stdout.toString();
	for (const line of listing.split("\n")) {
		const [pid, ppid] = line.trim().split(/\s+/).map(Number);
		if (!pid || ppid === undefined) continue;
		children.set(ppid, [...(children.get(ppid) ?? []), pid]);
	}
	const tree = [root];
	for (let index = 0; index < tree.length; index++) {
		tree.push(...(children.get(tree[index] ?? -1) ?? []));
	}
	return tree;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function killDesktop(desktop: ReturnType<typeof launchDesktop>): Promise<void> {
	if (process.platform === "win32") {
		Bun.spawnSync(["taskkill.exe", "/PID", String(desktop.pid), "/T", "/F"]);
		desktop.kill("SIGKILL");
		await desktop.exited;
		return;
	}
	const tree = processTree(desktop.pid);
	for (const pid of tree) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
	await desktop.exited;
	const deadline = performance.now() + 10_000;
	while (tree.some(alive)) {
		if (performance.now() > deadline) throw new Error("desktop process tree outlived SIGKILL");
		await Bun.sleep(50);
	}
}

async function startDesktop() {
	const first = launchDesktop();
	try {
		return { desktop: first, origin: await waitForReady(first.exited) };
	} catch (error) {
		if (first.exitCode !== null) throw error;
		console.log(
			`::warning::desktop host started but never became ready (${displayAnswers()}); relaunching once`,
		);
		await killDesktop(first);
		rmSync(E2E_DESKTOP_READY_FILE, { force: true });
		const second = launchDesktop();
		try {
			return { desktop: second, origin: await waitForReady(second.exited) };
		} catch (retryError) {
			await killDesktop(second);
			throw retryError;
		}
	}
}

await holdE2eIdleSleep();
const run = artifactRun(process.argv.slice(2));
const playwrightArgs = ["-c", "e2e/playwright.desktop.config.ts", ...run.playwrightArgs];
const fixturesBuilt = run.insideLane ? 0 : await buildExtensionFixtures(playwrightArgs);
if (fixturesBuilt !== 0) process.exit(fixturesBuilt);
if (run.lanes > 1) process.exit(await runArtifactLanes("e2e/run-desktop.ts", run));
const listDir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-test-lists-"));
const testListArgs = shardTestListArgs(
	playwrightArgs,
	[run.shard],
	{ ...process.env, THINKRAIL_E2E_DESKTOP_ORIGIN: "http://localhost" },
	listDir,
);
testListArgs.catch(() => {});
await globalSetup();
let desktop: ReturnType<typeof launchDesktop> | undefined;

try {
	const started = await startDesktop();
	desktop = started.desktop;
	const { origin } = started;
	const [laneArgs = []] = await testListArgs;
	const playwright = Bun.spawn(
		[process.execPath, "x", "playwright", "test", ...playwrightArgs, ...laneArgs],
		{
			cwd: repoRoot,
			env: { ...process.env, THINKRAIL_E2E_DESKTOP_ORIGIN: origin },
			stdout: "inherit",
			stderr: "inherit",
		},
	);
	const testExit = await playwright.exited;
	writeFileSync(E2E_DESKTOP_CONTROL_FILE, "stop");
	const desktopExit = await within(desktop.exited, 20_000, "desktop graceful shutdown");
	if (desktopExit !== 0) throw new Error(`desktop shutdown exited ${desktopExit}`);
	if (testExit !== 0) process.exitCode = testExit;
} catch (error) {
	desktop?.kill("SIGKILL");
	throw error;
} finally {
	globalTeardown();
	await testListArgs.catch(() => {});
	rmSync(listDir, { recursive: true, force: true });
}
