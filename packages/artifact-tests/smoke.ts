#!/usr/bin/env bun

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { removeTree } from "@thinkrail/shared/removeTree";
import { channel, version } from "@thinkrail/shared/version";
import { windowsFileIdentity } from "@thinkrail/shared/windowsIdentity";
import { runDesktopAnalyticsProbe } from "./src/analyticsProbe";
import { locateDesktopLauncher, repoRoot } from "./src/artifact";
import {
	type ArtifactHostAdapter,
	hostEnvironment,
	type RunningArtifactHost,
	runArtifactHostProbes,
} from "./src/artifactProbes";
import { readSettledJson } from "./src/documents";
import { pollUntil, terminateProcess, within } from "./src/lifecycle";
import { windowsIdentityMismatches } from "./src/windowsIdentity";

const root = mkdtempSync(join(tmpdir(), "thinkrail-desktop-smoke-"));
const DESKTOP_READY_TIMEOUT_MS = 120_000;
let sequence = 0;

const EXTERNAL_NAVIGATION_PROBES = [
	"navigate",
	"navigate-link",
	"navigate-blank-link",
	"navigate-window-open",
] as const;

type NavigationProbeServer = { origin: string; requests: string[]; stop(): void };

function startNavigationProbeServer(): NavigationProbeServer {
	const requests: string[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			requests.push(new URL(request.url).pathname);
			return new Response("external probe");
		},
	});
	server.unref();
	return {
		origin: `http://127.0.0.1:${server.port}`,
		requests,
		stop: () => void server.stop(true),
	};
}

async function verifyExternalNavigation(
	controlPath: string,
	probePath: string,
	server: NavigationProbeServer,
	exited: Promise<number>,
	exitError: (code: number) => Error,
): Promise<void> {
	const probe = () =>
		readSettledJson(probePath) as
			| { opened?: string[]; verdicts?: string[]; commits?: string[] }
			| undefined;
	const opened = () => probe()?.opened ?? [];
	for (const command of EXTERNAL_NAVIGATION_PROBES) {
		const url = `${server.origin}/${command}`;
		writeFileSync(controlPath, command);
		await pollUntil(() => opened().includes(url), {
			timeoutMs: 15_000,
			what: `native external navigation (${command})`,
			exited,
			exitError,
		});
		await Bun.sleep(1000);
		const count = opened().filter((entry) => entry === url).length;
		if (count !== 1) {
			throw new Error(`native external navigation (${command}) opened ${url} ${count} times`);
		}
		const naming = (details: string[] | undefined) =>
			(details ?? []).filter((detail) => detail.includes(`/${command}`));
		if (naming(probe()?.commits).length > 0) {
			const verdicts = naming(probe()?.verdicts).join(", ") || "none";
			throw new Error(`native window left its origin for ${command} (will-navigate: ${verdicts})`);
		}
	}
	writeFileSync(controlPath, "navigate-srcdoc");
	await pollUntil(
		() =>
			server.requests.includes("/navigate-srcdoc-1") &&
			server.requests.includes("/navigate-srcdoc-2"),
		{ timeoutMs: 15_000, what: "srcdoc preview load and in-place update", exited, exitError },
	);
	if (opened().length !== EXTERNAL_NAVIGATION_PROBES.length) {
		throw new Error(`unexpected native external opens: ${JSON.stringify(opened())}`);
	}
}

type WindowControlsProbe = {
	requests?: string[];
	state?: { maximized?: boolean; fullScreen?: boolean } | null;
};

async function verifyWindowControls(
	controlPath: string,
	probePath: string,
	exited: Promise<number>,
	exitError: (code: number) => Error,
): Promise<void> {
	const probe = () => readSettledJson(probePath) as WindowControlsProbe | undefined;
	const fail = (reason: string) =>
		new Error(`native window controls ${reason}: ${JSON.stringify(probe())}`);
	await pollUntil(() => typeof probe()?.state?.maximized === "boolean", {
		timeoutMs: 20_000,
		what: "native window-state publication",
		exited,
		exitError,
	});
	if (probe()?.state?.maximized !== false) throw fail("did not start restored");
	const runPhase = async (command: string, requests: string[], maximized: boolean) => {
		writeFileSync(controlPath, command);
		await pollUntil(
			() => {
				const document = probe();
				return (
					(document?.requests?.length ?? 0) >= requests.length &&
					document?.state?.maximized === maximized
				);
			},
			{ timeoutMs: 20_000, what: `native window controls (${command})`, exited, exitError },
		);
		await Bun.sleep(500);
		const document = probe();
		if (
			JSON.stringify(document?.requests) !== JSON.stringify(requests) ||
			document?.state?.maximized !== maximized
		) {
			throw fail(`expected requests ${JSON.stringify(requests)} after ${command}`);
		}
	};
	await runPhase("window-controls-maximize", ["toggleMaximize"], true);
	await runPhase("window-controls-restore", ["toggleMaximize", "toggleMaximize"], false);
}

const RESTORED_PAGE_ZOOM = 0.8;

async function verifyPageZoomRestore(
	probePath: string,
	exited: Promise<number>,
	exitError: (code: number) => Error,
): Promise<void> {
	const probe = () => readSettledJson(probePath) as { zoom?: unknown } | undefined;
	await pollUntil(() => typeof probe()?.zoom === "number", {
		timeoutMs: 15_000,
		what: "native page zoom restore",
		exited,
		exitError,
	});
	const zoom = probe()?.zoom;
	if (typeof zoom !== "number" || Math.abs(zoom - RESTORED_PAGE_ZOOM) > 0.001) {
		throw new Error(`native page zoom restored ${JSON.stringify(zoom)}, not ${RESTORED_PAGE_ZOOM}`);
	}
}

function copyApplication(launcher: string): string {
	const bundleRoot =
		process.platform === "darwin"
			? dirname(dirname(dirname(launcher)))
			: dirname(dirname(launcher));
	const resourcesDir = join(
		bundleRoot,
		process.platform === "darwin" ? "Contents" : "",
		"Resources",
	);
	if (!existsSync(join(resourcesDir, "app", "runtime", "server-runtime.ts"))) {
		throw new Error("desktop smoke requires an expanded app bundle, not a first-install wrapper");
	}
	const copiedRoot = join(root, basename(bundleRoot));
	cpSync(bundleRoot, copiedRoot, { recursive: true });
	return join(copiedRoot, relative(bundleRoot, launcher));
}

const analyticsOnly = process.argv.includes("--analytics");
const launcher = copyApplication(
	locateDesktopLauncher(
		undefined,
		process.argv.slice(2).find((arg) => arg !== "--analytics"),
	),
);

async function launchDesktop(
	env: Record<string, string>,
	label: string,
	mode: "host" | "ui",
): Promise<
	RunningArtifactHost & { windowUrl: string; mode: string; applicationMenuInstalled: boolean }
> {
	const id = sequence++;
	const readyPath = join(root, `${id}-${label}.ready.json`);
	const controlPath = join(root, `${id}-${label}.control`);
	const navigationProbePath = join(root, `${id}-${label}.navigation.json`);
	const windowControlsProbePath = join(root, `${id}-${label}.window-controls.json`);
	const pageZoomProbePath = join(root, `${id}-${label}.page-zoom.json`);
	const userDataPath = join(root, `${id}-${label}-user-data`);
	const restoredRoute = mode === "ui" ? "#/v1/projects/desktop-smoke" : undefined;
	const navigationProbeServer = mode === "ui" ? startNavigationProbeServer() : undefined;
	if (restoredRoute) {
		mkdirSync(userDataPath, { recursive: true });
		writeFileSync(
			join(userDataPath, "routes.json"),
			JSON.stringify({ version: 1, routes: { "local:main": restoredRoute } }),
		);
		writeFileSync(
			join(userDataPath, "page-zoom.json"),
			JSON.stringify({ version: 1, zoom: RESTORED_PAGE_ZOOM }),
		);
	}
	const appEnv = hostEnvironment(
		{
			THINKRAIL_DESKTOP_READY_FILE: readyPath,
			THINKRAIL_DESKTOP_CONTROL_FILE: controlPath,
			THINKRAIL_DESKTOP_USER_DATA: userDataPath,
			THINKRAIL_DESKTOP_HIDDEN: "1",
			...(mode === "host"
				? { THINKRAIL_DESKTOP_E2E_HOST: "1" }
				: {
						THINKRAIL_DESKTOP_NAVIGATION_PROBE_FILE: navigationProbePath,
						THINKRAIL_DESKTOP_PAGE_ZOOM_PROBE_FILE: pageZoomProbePath,
						...(navigationProbeServer
							? { THINKRAIL_DESKTOP_NAVIGATION_PROBE_ORIGIN: navigationProbeServer.origin }
							: {}),
						...(process.platform === "win32"
							? { THINKRAIL_DESKTOP_WINDOW_CONTROLS_PROBE_FILE: windowControlsProbePath }
							: {}),
					}),
		},
		[
			"THINKRAIL_DESKTOP_E2E_HOST",
			"THINKRAIL_DESKTOP_NAVIGATION_PROBE_FILE",
			"THINKRAIL_DESKTOP_NAVIGATION_PROBE_ORIGIN",
			"THINKRAIL_DESKTOP_PAGE_ZOOM_PROBE_FILE",
			"THINKRAIL_DESKTOP_WINDOW_CONTROLS_PROBE_FILE",
		],
		env,
	);
	const command =
		process.platform === "darwin"
			? [
					"/usr/bin/sandbox-exec",
					"-p",
					`(version 1)(allow default)(deny file-read* (subpath ${JSON.stringify(repoRoot)}))`,
					launcher,
				]
			: [launcher];
	const spawnedAt = performance.now();
	const proc = Bun.spawn(command, {
		env: appEnv,
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	});
	try {
		const exitedEarly = (code: number) =>
			new Error(`${label} desktop host exited early with ${code}`);
		let readyDocument: unknown;
		await pollUntil(
			() => {
				readyDocument = readSettledJson(readyPath);
				return readyDocument !== undefined;
			},
			{
				timeoutMs: DESKTOP_READY_TIMEOUT_MS,
				what: `${label} desktop ready`,
				exited: proc.exited,
				exitError: exitedEarly,
			},
		);
		console.log(`${label} desktop ready in ${Math.round(performance.now() - spawnedAt)} ms`);
		const ready = readyDocument as {
			origin: string;
			runtimeDir: string;
			windowUrl: string;
			mode: string;
			applicationMenuInstalled: boolean;
		};
		if (mode === "ui") {
			await pollUntil(
				() => {
					const routes = readSettledJson(join(userDataPath, "routes.json")) as
						| { routes?: Record<string, string> }
						| undefined;
					return routes?.routes?.["local:main"] === "#/v1";
				},
				{
					timeoutMs: 15_000,
					what: "native route preload/RPC round-trip",
					exited: proc.exited,
					exitError: exitedEarly,
				},
			);
			await verifyPageZoomRestore(pageZoomProbePath, proc.exited, exitedEarly);
			if (process.platform === "win32") {
				await verifyWindowControls(controlPath, windowControlsProbePath, proc.exited, exitedEarly);
			}
			if (navigationProbeServer) {
				await verifyExternalNavigation(
					controlPath,
					navigationProbePath,
					navigationProbeServer,
					proc.exited,
					exitedEarly,
				);
			}
		}
		let stopPromise: Promise<void> | undefined;
		return {
			origin: ready.origin,
			windowUrl: ready.windowUrl,
			mode: ready.mode,
			applicationMenuInstalled: ready.applicationMenuInstalled,
			resources: {
				skillsDir: join(ready.runtimeDir, "skills"),
				trashHelpers: {
					macos: join(ready.runtimeDir, "macos-trash"),
					windows: join(ready.runtimeDir, "windows-trash.exe"),
				},
			},
			stop() {
				stopPromise ??= (async () => {
					try {
						writeFileSync(controlPath, "stop");
						const code = await within(proc.exited, 15_000, `${label} desktop shutdown`);
						if (code !== 0) throw new Error(`${label} desktop shutdown exited ${code}`);
					} catch (error) {
						await terminateProcess(proc, error);
					} finally {
						navigationProbeServer?.stop();
					}
				})();
				return stopPromise;
			},
		};
	} catch (error) {
		navigationProbeServer?.stop();
		await terminateProcess(proc, error);
		throw error;
	}
}

async function verifyRemoteDesktopLaunch(origin: string): Promise<void> {
	const id = sequence++;
	const readyPath = join(root, `${id}-remote.ready.json`);
	const controlPath = join(root, `${id}-remote.control`);
	const userDataPath = join(root, `${id}-remote-user-data`);
	const homePath = join(root, `${id}-remote-home`);
	mkdirSync(homePath, { recursive: true });
	const appEnv = hostEnvironment(
		{
			HOME: homePath,
			USERPROFILE: homePath,
			THINKRAIL_DESKTOP_READY_FILE: readyPath,
			THINKRAIL_DESKTOP_CONTROL_FILE: controlPath,
			THINKRAIL_DESKTOP_USER_DATA: userDataPath,
			THINKRAIL_DESKTOP_HIDDEN: "1",
			THINKRAIL_NO_ANALYTICS: "1",
			CI: "1",
			PI_OFFLINE: "1",
		},
		["THINKRAIL_DESKTOP_E2E_HOST"],
	);
	const command =
		process.platform === "darwin"
			? [
					"/usr/bin/sandbox-exec",
					"-p",
					`(version 1)(allow default)(deny file-read* (subpath ${JSON.stringify(repoRoot)}))`,
					launcher,
					"--url",
					origin,
				]
			: [launcher, "--url", origin];
	const proc = Bun.spawn(command, {
		env: appEnv,
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	});
	try {
		const exitedEarly = (code: number) =>
			new Error(`remote desktop target exited early with ${code}`);
		let readyDocument: unknown;
		await pollUntil(
			() => {
				readyDocument = readSettledJson(readyPath);
				return readyDocument !== undefined;
			},
			{
				timeoutMs: DESKTOP_READY_TIMEOUT_MS,
				what: "remote desktop target ready",
				exited: proc.exited,
				exitError: exitedEarly,
			},
		);
		const ready = readyDocument as {
			origin?: unknown;
			windowUrl?: unknown;
			mode?: unknown;
		};
		if (ready.origin !== origin) {
			throw new Error(
				`remote target launched a local host at ${String(ready.origin)} instead of ${origin}`,
			);
		}
		if (ready.windowUrl !== `${origin}/#/v1` || ready.mode !== "ui") {
			throw new Error(
				`remote target window reported an unexpected URL or mode: ${String(ready.windowUrl)} ${String(ready.mode)}`,
			);
		}
		writeFileSync(controlPath, "stop");
		const code = await within(proc.exited, 15_000, "remote desktop target shutdown");
		if (code !== 0) throw new Error(`remote desktop target shutdown exited ${code}`);
	} catch (error) {
		await terminateProcess(proc, error);
		throw error;
	}
}

const adapter: ArtifactHostAdapter = {
	name: "electrobun-desktop",
	launch: (env, label) => launchDesktop(env, label, "host"),
};

function verifyWindowsExecutables(): void {
	const bundleRoot = dirname(dirname(launcher));
	const icon = new Uint8Array(readFileSync(join(bundleRoot, "Resources", "app.ico")));
	const expected = windowsFileIdentity({ version, channel });
	for (const path of [
		join(bundleRoot, "bin", "bun.exe"),
		join(bundleRoot, "bin", "launcher.exe"),
		join(bundleRoot, "Resources", "uninstall"),
	]) {
		const mismatches = windowsIdentityMismatches(
			new Uint8Array(readFileSync(path)),
			expected,
			icon,
		);
		if (mismatches.length) {
			throw new Error(`${basename(path)} Windows identity: ${mismatches.join("; ")}`);
		}
	}
}

async function runMutedSmoke(): Promise<void> {
	if (process.platform === "win32") verifyWindowsExecutables();
	const isolated = join(root, "ui");
	mkdirSync(join(isolated, "home"), { recursive: true });
	let ui: Awaited<ReturnType<typeof launchDesktop>> | undefined;
	try {
		ui = await launchDesktop(
			hostEnvironment({
				HOME: join(isolated, "home"),
				USERPROFILE: join(isolated, "home"),
				THINKRAIL_DATA_DIR: join(isolated, "data"),
				PI_CODING_AGENT_DIR: join(isolated, "agent"),
				XDG_CACHE_HOME: join(isolated, "cache"),
				THINKRAIL_NO_ANALYTICS: "1",
				CI: "1",
				PI_OFFLINE: "1",
			}),
			"native-ui",
			"ui",
		);
		const health = await within(fetch(`${ui.origin}/health`), 10_000, "desktop UI health");
		if (!health.ok || (await health.text()) !== "ok") throw new Error("desktop UI health failed");
		if (ui.mode !== "ui" || ui.windowUrl !== `${ui.origin}/#/v1/projects/desktop-smoke`) {
			throw new Error(`desktop native window reported an unexpected URL: ${ui.windowUrl}`);
		}
		const applicationMenuExpected = process.platform === "darwin" || process.platform === "win32";
		if (ui.applicationMenuInstalled !== applicationMenuExpected) {
			throw new Error("desktop native application menu registration did not match this platform");
		}
		await verifyRemoteDesktopLaunch(ui.origin);
	} finally {
		if (ui) await ui.stop();
	}
	await runArtifactHostProbes(adapter);
	console.log(`smoke OK: ${launcher} passed native-window and shared artifact probes.`);
}

try {
	if (analyticsOnly) await runDesktopAnalyticsProbe(adapter);
	else await runMutedSmoke();
} catch (error) {
	console.error(`desktop smoke FAILED: ${error instanceof Error ? error.message : error}`);
	process.exitCode = 1;
} finally {
	removeTree(root);
}
