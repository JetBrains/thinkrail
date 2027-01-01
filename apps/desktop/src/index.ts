import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
	NativeCommand,
	NativeOpenFileRequest,
	NativeQuitHint,
	NativeWindowState,
} from "@thinkrail/contracts";
import { resolveShellEnv } from "@thinkrail/shared/shellEnv";
import { channel, posthogProjectKey, version } from "@thinkrail/shared/version";
import Electrobun, {
	ApplicationMenu,
	BrowserView,
	BrowserWindow,
	PATHS,
	Utils,
} from "electrobun/main";
import {
	installDesktopApplicationMenu,
	isNativeCommand,
	QUIT_SHORTCUT_ACTION,
	readMenuAction,
	readMenuLabels,
} from "./applicationMenu";
import { attributionClaimOnFirstReadiness } from "./attributionReadiness";
import { deliverDeepLinkWhenReady } from "./deepLinkBootstrap";
import { injectEmbeddedHost } from "./embeddedHost";
import { desktopError, setDesktopErrorReporter } from "./errorReporting";
import { installExternalNavigation, windowNavigationRules } from "./externalNavigation";
import { createKeyStateReader } from "./keyState";
import { LOCAL_BACKEND_PROFILE_ID, parseLaunchTarget, profileStatePaths } from "./launchTarget";
import { readNativeClipboard } from "./nativeClipboard";
import {
	type DesktopDialogLabels,
	readDialogLabels,
	readNativeLabels,
	writeNativeLabels,
} from "./nativeLabels";
import { nativeNotificationOptions } from "./nativeNotification";
import { createPageZoomGestureHandler, nextPageZoom, type PageZoomSource } from "./pageZoom";
import { PageZoomStore } from "./pageZoomStore";
import {
	injectInitialDesktopPreferences,
	readDesktopPreferenceRemove,
	readDesktopPreferenceWrite,
} from "./preferenceAdapter";
import { PreferenceStore } from "./preferenceStore";
import { createQuitShortcut } from "./quitShortcut";
import { waitForRemoteHost } from "./remoteConnection";
import { createRepeatGate } from "./repeatGate";
import { RouteStore } from "./routeStore";
import type { DesktopRpc } from "./rpc";
import { ptyLibraryName, runtimeTarget } from "./runtimeTarget";
import type { DesktopHost, DesktopServerRuntime } from "./serverRuntime";
import {
	handOffStartupSplash,
	openStartupSplash,
	type StartupSplash,
	splashMessage,
} from "./splash";
import {
	createElectrobunQuitCoordinator,
	createElectrobunUpdateController,
	readPendingInstallVersion,
} from "./updates";
import { createWindowWithWebviewFocus } from "./webviewFocus";
import {
	desktopWindowChrome,
	injectInitialWindowChrome,
	installWindowChromeGeometry,
	installWindowChromePublisher,
	readNativeWindowState,
	sameNativeWindowState,
	windowChromeGeometry,
	windowChromePreloadSeed,
} from "./windowChrome";
import {
	desktopAppUserModelId,
	loadWindowsShellApi,
	stampTaskbarShortcuts,
	taskbarShortcutCandidates,
} from "./windowsTaskbarIdentity";
import {
	applyWindowsWindowIcon,
	loadWindowsIconApi,
	type WindowsHandle,
} from "./windowsWindowIcon";

type BeforeQuitEvent = ReturnType<typeof Electrobun.events.events.app.beforeQuit>;

const WINDOW_ID = "main";
function linkProbeScript(url: string, target: string): string {
	return `(() => {
	const link = document.createElement("a");
	link.href = ${JSON.stringify(url)};
	link.target = ${JSON.stringify(target)};
	link.rel = "noopener noreferrer";
	document.body.append(link);
	link.click();
	link.remove();
})();`;
}
const NAVIGATION_PROBE_SCRIPTS: Record<string, (url: string) => string> = {
	navigate: (url) => `window.location.assign(${JSON.stringify(url)});`,
	"navigate-link": (url) => linkProbeScript(url, ""),
	"navigate-blank-link": (url) => linkProbeScript(url, "_blank"),
	"navigate-window-open": (url) =>
		`window.open(${JSON.stringify(url)}, "_blank", "noopener,noreferrer");`,
	"navigate-srcdoc": (url) => `(() => {
	const frame = document.createElement("iframe");
	frame.setAttribute("sandbox", "");
	frame.addEventListener("load", () => {
		frame.srcdoc = ${JSON.stringify(`<img src="${url}-2">`)};
	}, { once: true });
	frame.srcdoc = ${JSON.stringify(`<img src="${url}-1">`)};
	document.body.append(frame);
})();`,
};
const WINDOW_CONTROLS_PROBE_TARGETS: Record<string, { testId: string; label: string }> = {
	"window-controls-maximize": { testId: "window-maximize", label: "Maximize" },
	"window-controls-restore": { testId: "window-maximize", label: "Restore" },
};
function windowControlsProbeScript(target: { testId: string; label: string }): string {
	return `(() => {
	const selector = ${JSON.stringify(`[data-testid="${target.testId}"][aria-label="${target.label}"]`)};
	const deadline = Date.now() + 15000;
	const poll = () => {
		const element = document.querySelector(selector);
		if (element) element.click();
		else if (Date.now() < deadline) setTimeout(poll, 50);
	};
	poll();
})();`;
}
let startupQuitCoordinator: ReturnType<typeof createElectrobunQuitCoordinator> | undefined;
let startupSplash: StartupSplash | undefined;

function setWindowsAppUserModelId(): void {
	if (process.platform !== "win32") return;
	try {
		loadWindowsShellApi().setProcessAppUserModelId(desktopAppUserModelId(channel));
	} catch (error) {
		desktopError("windows_app_id", "could not set the Windows AppUserModelID", error);
	}
}

function stampWindowsTaskbarShortcuts(): void {
	if (process.platform !== "win32") return;
	try {
		const appDir = dirname(PATHS.RESOURCES_FOLDER);
		const shell = loadWindowsShellApi();
		const candidates = taskbarShortcutCandidates(appDir, process.env.APPDATA);
		const { failures } = shell.withComApartment(() =>
			stampTaskbarShortcuts(
				candidates.paths,
				join(appDir, "bin", "launcher.exe"),
				desktopAppUserModelId(channel),
				shell.openShortcut,
			),
		);
		const [failure] = [...candidates.failures, ...failures];
		if (failure) {
			desktopError(
				"windows_app_id",
				"could not stamp a Windows shortcut's AppUserModelID",
				failure,
			);
		}
	} catch (error) {
		desktopError("windows_app_id", "could not stamp the Windows shortcuts' AppUserModelID", error);
	}
}

function setWindowsWindowIcon(window: { readonly ptr: WindowsHandle | null }): void {
	if (process.platform !== "win32" || !window.ptr) return;
	try {
		applyWindowsWindowIcon(
			window.ptr,
			join(PATHS.RESOURCES_FOLDER, "app.ico"),
			loadWindowsIconApi(),
		);
	} catch (error) {
		desktopError("windows_icon", "could not set the Windows window icon", error);
	}
}

function desktopUserData(): string {
	return process.env.THINKRAIL_DESKTOP_USER_DATA ?? Utils.paths.userData;
}

let activeNativeLabelsPath: string | undefined;

function nativeLabelsPath(): string {
	return (
		activeNativeLabelsPath ??
		profileStatePaths(desktopUserData(), LOCAL_BACKEND_PROFILE_ID).nativeLabels
	);
}

function writeReady(path: string, payload: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(payload));
}

async function start(): Promise<void> {
	setWindowsAppUserModelId();
	const launchTarget = parseLaunchTarget(process.argv.slice(1));
	const userData = desktopUserData();
	const labelsPath = profileStatePaths(userData, launchTarget.backendProfileId).nativeLabels;
	activeNativeLabelsPath = labelsPath;
	const savedLabels = readNativeLabels(labelsPath);
	let dialogLabels: DesktopDialogLabels = readDialogLabels(savedLabels);
	const applicationMenuInstalled = installDesktopApplicationMenu(
		ApplicationMenu,
		process.platform,
		readMenuLabels(savedLabels),
	);
	let menuTarget: {
		hintVisible(): boolean;
		showHint(hint: NativeQuitHint): void;
		command(command: NativeCommand): void;
	} | null = null;
	const readKeys = createKeyStateReader(process.platform);
	function every(callback: () => void, ms: number) {
		const timer = setInterval(callback, ms);
		return () => clearInterval(timer);
	}
	const quitShortcut = createQuitShortcut({
		readKeys,
		canShowHint: () => menuTarget?.hintVisible() ?? false,
		quit: () => {
			if (startupQuitCoordinator) void startupQuitCoordinator.quit();
			else Utils.quit();
		},
		onHint: (hint) => menuTarget?.showHint(hint),
		now: () => performance.now(),
		every,
	});
	const commandGate = createRepeatGate({
		isKeyDown: () => readKeys()?.keyDown ?? null,
		sinceKeyDown: () => readKeys()?.sinceKeyDown ?? null,
		every,
	});
	ApplicationMenu.on("application-menu-clicked", (event) => {
		const action = readMenuAction(event);
		const target = menuTarget;
		if (action === QUIT_SHORTCUT_ACTION) quitShortcut.press();
		else if (target && isNativeCommand(action)) commandGate(() => target.command(action));
	});
	const runtimeDir = join(PATHS.RESOURCES_FOLDER, "app", "runtime");
	process.env.BUN_PTY_LIB = join(
		runtimeDir,
		ptyLibraryName(runtimeTarget(process.platform, process.arch)),
	);
	const pendingInstallVersion = readPendingInstallVersion(userData);
	const neutral = process.env.THINKRAIL_DESKTOP_E2E_HOST === "1";
	const updateController = await createElectrobunUpdateController({
		isPackaged: Electrobun.app.isPackaged,
		version,
		channel,
		platform: process.platform,
		arch: process.arch,
		userData,
		allowUpdates: launchTarget.kind === "local",
		restartToUpdate: () => quitCoordinator.restartToUpdate(),
	});
	// Electrobun resolves and caches ../Resources from cwd; leave the bundle only after those reads.
	try {
		process.chdir(homedir());
	} catch (error) {
		desktopError("cwd", "could not leave the app bundle working directory", error);
	}
	const shellEnv = launchTarget.kind === "local" ? resolveShellEnv() : undefined;
	if (!neutral && process.env.THINKRAIL_DESKTOP_HIDDEN !== "1") {
		startupSplash = await openStartupSplash(
			(options) => {
				const splash = new BrowserWindow(options);
				setWindowsWindowIcon(splash);
				return splash;
			},
			splashMessage(dialogLabels, pendingInstallVersion, launchTarget.kind === "remote"),
		);
	}
	let host: DesktopHost | undefined;
	let origin: string;
	if (launchTarget.kind === "local") {
		const serverRuntime = (await import(
			pathToFileURL(join(runtimeDir, "server-runtime.ts")).href
		)) as DesktopServerRuntime;
		await shellEnv;
		host = await serverRuntime.startDesktopHost({
			runtimeDir,
			staticDir: join(PATHS.VIEWS_FOLDER, "web"),
			appVersion: version,
			channel,
			posthogProjectKey,
			...(Electrobun.app.isPackaged
				? { openExternal: (url: string) => Utils.openExternal(url) }
				: {}),
		});
		setDesktopErrorReporter(host.reportError);
		origin = `http://127.0.0.1:${host.port}`;
	} else {
		origin = launchTarget.origin;
		const reachable = await waitForRemoteHost(origin, {
			prompt: async (remoteOrigin) => {
				const { response } = await Utils.showMessageBox({
					type: "error",
					title: dialogLabels["desktop.dialog.startFailed"],
					message: dialogLabels["desktop.dialog.connectFailed"],
					detail: remoteOrigin,
					buttons: [dialogLabels["desktop.dialog.retry"], dialogLabels["desktop.dialog.quit"]],
					defaultId: 0,
					cancelId: 1,
				});
				return response === 0;
			},
		});
		if (!reachable) {
			startupSplash?.hide();
			startupSplash = undefined;
			Utils.quit();
			return;
		}
	}
	const backendProfileId = launchTarget.backendProfileId;
	const quitCoordinator = createElectrobunQuitCoordinator(
		() => host?.server.shutdown() ?? Promise.resolve(),
		() => dialogLabels,
	);
	startupQuitCoordinator = quitCoordinator;
	Electrobun.events.on("before-quit", (event: BeforeQuitEvent) => {
		quitCoordinator.handleBeforeQuit(event);
	});
	const statePaths = profileStatePaths(userData, backendProfileId);
	const routes = new RouteStore(statePaths.routes);
	const preferences = new PreferenceStore(statePaths.preferences);
	const pageZoom = new PageZoomStore(statePaths.pageZoom, (error) =>
		desktopError("page_zoom", "could not save the page zoom", error),
	);
	const initialRoute = routes.read(backendProfileId, WINDOW_ID);
	const initialPreferences = preferences.read(backendProfileId, WINDOW_ID);
	const windowControlsProbePath = neutral
		? undefined
		: process.env.THINKRAIL_DESKTOP_WINDOW_CONTROLS_PROBE_FILE;
	const windowControlsProbe: { requests: string[]; state: NativeWindowState | null } = {
		requests: [],
		state: null,
	};
	const recordWindowControlsProbe = (update: { request?: string; state?: NativeWindowState }) => {
		if (!windowControlsProbePath) return;
		if (update.request) windowControlsProbe.requests.push(update.request);
		if (update.state) windowControlsProbe.state = update.state;
		writeReady(windowControlsProbePath, windowControlsProbe);
	};
	const pageZoomProbePath = neutral
		? undefined
		: process.env.THINKRAIL_DESKTOP_PAGE_ZOOM_PROBE_FILE;
	let mainWindow: BrowserWindow;
	const commitPageZoom = (zoom: number, source: PageZoomSource) => {
		pageZoom.write(zoom);
		rpc.send.pageZoomChanged({ zoom, source });
	};
	const applyPageZoom = (zoom: number, source: PageZoomSource) => {
		mainWindow.setPageZoom(zoom);
		commitPageZoom(zoom, source);
	};
	const handlePageZoomGesture = createPageZoomGestureHandler({
		getPageZoom: () => mainWindow.getPageZoom(),
		setPageZoom: (zoom) => mainWindow.setPageZoom(zoom),
		settle: (zoom) => commitPageZoom(zoom, "gesture"),
	});
	const rpc = BrowserView.defineRPC<DesktopRpc>({
		maxRequestTime: 5000,
		handlers: {
			requests: {
				getUpdateState: () => updateController.getState(),
				getWindowState: (): NativeWindowState => readNativeWindowState(mainWindow),
				minimizeWindow: (): undefined => {
					recordWindowControlsProbe({ request: "minimize" });
					mainWindow.minimize();
				},
				toggleMaximizeWindow: (): undefined => {
					recordWindowControlsProbe({ request: "toggleMaximize" });
					if (mainWindow.isMaximized()) mainWindow.unmaximize();
					else mainWindow.maximize();
				},
				closeWindow: (): undefined => {
					recordWindowControlsProbe({ request: "close" });
					mainWindow.requestClose();
				},
				quitApp: (): undefined => {
					void quitCoordinator.quit();
				},
				checkForUpdates: async () => {
					await updateController.checkForUpdates();
					return undefined;
				},
				downloadUpdate: async () => {
					await updateController.downloadUpdate();
					return undefined;
				},
				restartToUpdate: async () => {
					await updateController.restartToUpdate();
					return undefined;
				},
				dismissInstallResult: async () => {
					await updateController.dismissInstallResult();
					return undefined;
				},
				showNotification: (input): undefined => {
					Utils.showNotification(nativeNotificationOptions(input));
				},
				readClipboard: () =>
					readNativeClipboard({
						availableFormats: () => Utils.clipboardAvailableFormats(),
						readImage: () => Utils.clipboardReadImage(),
						readText: () => Utils.clipboardReadText(),
					}),
			},
			messages: {
				pageZoomRequested: ({ action, source }) => {
					applyPageZoom(nextPageZoom(mainWindow.getPageZoom(), action), source);
				},
				pageZoomGestureRequested: handlePageZoomGesture,
				menuLabelsChanged: ({ labels }) => {
					const menuLabels = readMenuLabels(labels);
					dialogLabels = readDialogLabels(labels);
					if (!neutral) writeNativeLabels(labelsPath, { ...menuLabels, ...dialogLabels });
					if (applicationMenuInstalled) {
						installDesktopApplicationMenu(ApplicationMenu, process.platform, menuLabels);
					}
				},
				routeChanged: ({ hash }) => {
					if (!neutral) routes.write(backendProfileId, WINDOW_ID, hash);
				},
				preferenceWrite: (payload) => {
					if (neutral) return;
					const preference = readDesktopPreferenceWrite(payload);
					if (
						preference &&
						!preferences.write(backendProfileId, WINDOW_ID, preference.key, preference.value)
					) {
						console.error("[desktop] could not save a local preference");
					}
				},
				preferenceRemove: (payload) => {
					if (neutral) return;
					const preference = readDesktopPreferenceRemove(payload);
					if (preference && !preferences.remove(backendProfileId, WINDOW_ID, preference.key)) {
						console.error("[desktop] could not remove a local preference");
					}
				},
			},
		},
	});
	const windowChrome = desktopWindowChrome(process.platform);
	const preloadSource = neutral
		? null
		: await Bun.file(join(PATHS.VIEWS_FOLDER, "preload", "index.js")).text();
	const preload =
		preloadSource === null
			? null
			: injectEmbeddedHost(
					injectInitialWindowChrome(
						injectInitialDesktopPreferences(preloadSource, initialPreferences),
						windowChromePreloadSeed(windowChrome),
					),
					launchTarget.kind === "local",
				);
	mainWindow = createWindowWithWebviewFocus(
		(options) => new BrowserWindow(options),
		{
			title: "ThinkRail",
			url: neutral ? "about:blank" : `${origin}/${initialRoute}`,
			preload,
			...(neutral ? {} : { rpc }),
			hidden: process.env.THINKRAIL_DESKTOP_HIDDEN === "1" || neutral,
			frame: { width: 1440, height: 920 },
			...(neutral
				? {}
				: {
						navigationRules: JSON.stringify(windowNavigationRules(origin)),
						titleBarStyle: windowChrome.titleBarStyle,
					}),
		},
		process.platform,
	);
	setWindowsWindowIcon(mainWindow);
	if (!neutral) {
		let pageZoomRestored = false;
		mainWindow.webview.on("dom-ready", () => {
			applyPageZoom(pageZoom.read(), "restore");
			pageZoomRestored = true;
			if (pageZoomProbePath) writeReady(pageZoomProbePath, { zoom: mainWindow.getPageZoom() });
		});
		let mainWindowOpen = true;
		const savePageZoom = () => {
			if (mainWindowOpen && pageZoomRestored) pageZoom.write(mainWindow.getPageZoom());
		};
		mainWindow.on("will-close", savePageZoom);
		mainWindow.on("close", () => {
			mainWindowOpen = false;
		});
		Electrobun.events.on("before-quit", savePageZoom);
		installWindowChromeGeometry(
			mainWindow,
			() => windowChromeGeometry(windowChrome, mainWindow.isFullScreen()),
			(geometry) => rpc.send.windowChromeChanged(geometry),
		);
		if (windowChrome.windowControls) {
			installWindowChromePublisher(
				mainWindow,
				() => readNativeWindowState(mainWindow),
				(state) => {
					recordWindowControlsProbe({ state });
					rpc.send.windowStateChanged(state);
				},
				sameNativeWindowState,
			);
		}
	}
	const navigationProbePath = neutral
		? undefined
		: process.env.THINKRAIL_DESKTOP_NAVIGATION_PROBE_FILE;
	const navigationProbeOrigin = navigationProbePath
		? process.env.THINKRAIL_DESKTOP_NAVIGATION_PROBE_ORIGIN
		: undefined;
	const navigationProbe = {
		opened: [] as string[],
		verdicts: [] as string[],
		commits: [] as string[],
	};
	const removeNavigationListeners = installExternalNavigation(
		Electrobun.events,
		mainWindow.webview.id,
		origin,
		(url) => {
			if (!navigationProbePath) {
				Utils.openExternal(url);
				return;
			}
			navigationProbe.opened.push(url);
			writeReady(navigationProbePath, navigationProbe);
		},
	);
	mainWindow.on("close", removeNavigationListeners);
	if (navigationProbePath) {
		const record = (into: string[]) => (event: { data: { detail: unknown } }) => {
			into.push(String(event.data.detail).slice(0, 2_048));
			writeReady(navigationProbePath, navigationProbe);
		};
		const probes = [
			[`will-navigate-${mainWindow.webview.id}`, record(navigationProbe.verdicts)],
			[`did-commit-navigation-${mainWindow.webview.id}`, record(navigationProbe.commits)],
		] as const;
		for (const [name, listener] of probes) Electrobun.events.on(name, listener);
		mainWindow.on("close", () => {
			for (const [name, listener] of probes) Electrobun.events.off(name, listener);
		});
	}
	const releaseStartupSplash = startupSplash
		? handOffStartupSplash(startupSplash, mainWindow)
		: undefined;
	mainWindow.on("focus", () => rpc.send.windowFocusChanged({ focused: true }));
	mainWindow.on("blur", () => rpc.send.windowFocusChanged({ focused: false }));
	updateController.subscribe((state) => rpc.send.updateStateChanged(state));
	menuTarget = {
		hintVisible: () => !mainWindow.isMinimized(),
		showHint: (hint) => rpc.send.quitHintChanged({ hint }),
		command: (command) => rpc.send.nativeCommand({ command }),
	};

	const revealDeepLink = (request: NativeOpenFileRequest) => {
		if (mainWindow.isMinimized()) mainWindow.unminimize();
		mainWindow.show();
		mainWindow.activate();
		rpc.send.openFile(request);
	};
	let ready = false;
	const startAttributionClaim = attributionClaimOnFirstReadiness(() => {
		if (host) host.server.startAttributionClaim();
	});
	mainWindow.webview.on("dom-ready", () => {
		if (ready) return;
		ready = true;
		releaseStartupSplash?.();
		startupSplash = undefined;
		if (!neutral) deliverDeepLinkWhenReady(revealDeepLink);
		startAttributionClaim();
		updateController.start();
		const readyPath = process.env.THINKRAIL_DESKTOP_READY_FILE;
		if (readyPath) {
			writeReady(readyPath, {
				origin,
				runtimeDir,
				applicationMenuInstalled,
				pid: process.pid,
				launcherPid: Number(process.env.ELECTROBUN_LAUNCHER_PID),
				windowUrl: neutral ? "about:blank" : `${origin}/${initialRoute}`,
				mode: neutral ? "host" : "ui",
			});
		}
		setTimeout(stampWindowsTaskbarShortcuts, 0);
	});

	const controlPath = process.env.THINKRAIL_DESKTOP_CONTROL_FILE;
	if (controlPath) {
		const navigationProbeCommands = new Set<string>();
		const windowControlsProbeCommands = new Set<string>();
		const poll = setInterval(() => {
			if (!existsSync(controlPath)) return;
			if (navigationProbePath || windowControlsProbePath) {
				const command = readFileSync(controlPath, "utf8");
				const navigationProbeScript =
					navigationProbeOrigin && Object.hasOwn(NAVIGATION_PROBE_SCRIPTS, command)
						? NAVIGATION_PROBE_SCRIPTS[command]
						: undefined;
				if (navigationProbeScript && !navigationProbeCommands.has(command)) {
					navigationProbeCommands.add(command);
					mainWindow.webview.executeJavascript(
						navigationProbeScript(`${navigationProbeOrigin}/${command}`),
					);
				}
				const windowControlsTarget =
					windowControlsProbePath && Object.hasOwn(WINDOW_CONTROLS_PROBE_TARGETS, command)
						? WINDOW_CONTROLS_PROBE_TARGETS[command]
						: undefined;
				if (windowControlsTarget && !windowControlsProbeCommands.has(command)) {
					windowControlsProbeCommands.add(command);
					mainWindow.webview.executeJavascript(windowControlsProbeScript(windowControlsTarget));
				}
				if (command !== "stop") return;
			}
			clearInterval(poll);
			Utils.quit();
		}, 50);
	}
	void mainWindow;
}

try {
	await start();
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	desktopError("startup", message, error);
	startupSplash?.hide();
	try {
		const labels = readDialogLabels(readNativeLabels(nativeLabelsPath()));
		await Utils.showMessageBox({
			type: "error",
			title: labels["desktop.dialog.startFailed"],
			message: labels["desktop.dialog.startFailed"],
			detail: message,
			buttons: [labels["desktop.dialog.quit"]],
		});
	} finally {
		if (startupQuitCoordinator) await startupQuitCoordinator.quit();
		else Utils.quit();
	}
}
