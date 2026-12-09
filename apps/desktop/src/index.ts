import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
	AccessWhoami,
	NativeCommand,
	NativeOpenFileRequest,
	NativeQuitHint,
	NativeWindowState,
} from "@thinkrail/contracts";
import { OWNER_TOKEN_PARAM, PROTOCOL_VERSION } from "@thinkrail/contracts";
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
import { desktopError, setDesktopErrorReporter } from "./errorReporting";
import { installExternalNavigation } from "./externalNavigation";
import { HostManager, LOCAL_HOST_ID } from "./hosts";
import { createKeyStateReader } from "./keyState";
import { readNativeClipboard } from "./nativeClipboard";
import {
	type DesktopDialogLabels,
	readDialogLabels,
	readNativeLabels,
	writeNativeLabels,
} from "./nativeLabels";
import { createPageZoomGestureHandler, nextPageZoom, type PageZoomSource } from "./pageZoom";
import { PageZoomStore } from "./pageZoomStore";
import {
	injectInitialDesktopPreferences,
	readDesktopPreferenceRemove,
	readDesktopPreferenceWrite,
} from "./preferenceAdapter";
import { PreferenceStore } from "./preferenceStore";
import { createQuitShortcut } from "./quitShortcut";
import { createRepeatGate } from "./repeatGate";
import { RouteStore } from "./routeStore";
import type { DesktopRpc } from "./rpc";
import { ptyLibraryName, runtimeTarget } from "./runtimeTarget";
import type { DesktopServerRuntime } from "./serverRuntime";
import type { ShellRpc } from "./shellRpc";
import {
	handOffStartupSplash,
	openStartupSplash,
	type StartupSplash,
	splashMessage,
} from "./splash";
import { injectSurfaceSeed, SHELL_ORIGIN } from "./surfaceSeed";
import { createSurfaces, type SurfaceView } from "./surfaces";
import {
	createTitleBarDoubleClickHandler,
	type TitleBarDoubleClickResult,
} from "./titleBarDoubleClick";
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
	shellChromeGeometry,
	surfaceChromeGeometry,
	windowChromeGeometry,
	windowChromePreloadSeed,
} from "./windowChrome";
import { loadWindowsFrameApi, restoreWindowsFrameControls } from "./windowsFrame";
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

const BACKEND_PROFILE_ID = "local";
const WINDOW_ID = "main";
const SHELL_URL = `${SHELL_ORIGIN}/shell.html`;
const SHELL_NAVIGATION_RULES = ["^*", `${SHELL_ORIGIN}/*`];
const TITLE_BAR_PROBE_TARGETS: Record<string, string[]> = {
	"title-bar-double-click": ["topbar"],
	"title-bar-double-click-no-drag": ["topbar-actions", "topbar"],
};
function titleBarProbeScript(testIds: string[]): string {
	return `(() => {
	const ids = ${JSON.stringify(testIds)};
	const deadline = Date.now() + 15000;
	const fire = (element) =>
		element.dispatchEvent(
			new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0, detail: 2 }),
		);
	const poll = () => {
		const header = document.querySelector('[data-testid="topbar"]');
		const elements = ids.map((id) => document.querySelector('[data-testid="' + id + '"]'));
		if (
			header &&
			elements.every((element) => element) &&
			getComputedStyle(header).getPropertyValue("--electrobun-app-region").trim() === "drag"
		) {
			elements.forEach((element) => fire(element));
		} else if (Date.now() < deadline) {
			setTimeout(poll, 50);
		}
	};
	poll();
})();`;
}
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

function nativeLabelsPath(): string {
	return join(desktopUserData(), "native-labels.json");
}

function writeReady(path: string, payload: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(payload));
}

async function start(): Promise<void> {
	setWindowsAppUserModelId();
	const savedLabels = readNativeLabels(nativeLabelsPath());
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
	const userData = desktopUserData();
	const pendingInstallVersion = readPendingInstallVersion(userData);
	const neutral = process.env.THINKRAIL_DESKTOP_E2E_HOST === "1";
	const updateController = await createElectrobunUpdateController({
		isPackaged: Electrobun.app.isPackaged,
		version,
		channel,
		platform: process.platform,
		arch: process.arch,
		userData,
		restartToUpdate: () => quitCoordinator.restartToUpdate(),
	});
	// Electrobun resolves and caches ../Resources from cwd; leave the bundle only after those reads.
	try {
		process.chdir(homedir());
	} catch (error) {
		desktopError("cwd", "could not leave the app bundle working directory", error);
	}
	const shellEnv = resolveShellEnv();
	if (!neutral && process.env.THINKRAIL_DESKTOP_HIDDEN !== "1") {
		startupSplash = await openStartupSplash(
			(options) => {
				const splash = new BrowserWindow(options);
				setWindowsWindowIcon(splash);
				return splash;
			},
			splashMessage(dialogLabels, pendingInstallVersion),
		);
	}
	const serverRuntime = (await import(
		pathToFileURL(join(runtimeDir, "server-runtime.ts")).href
	)) as DesktopServerRuntime;
	await shellEnv;
	const host = await serverRuntime.startDesktopHost({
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
	const quitCoordinator = createElectrobunQuitCoordinator(
		() => host.server.shutdown(),
		() => dialogLabels,
	);
	startupQuitCoordinator = quitCoordinator;
	Electrobun.events.on("before-quit", (event: BeforeQuitEvent) => {
		quitCoordinator.handleBeforeQuit(event);
	});
	const origin = `http://127.0.0.1:${host.port}`;
	const routes = new RouteStore(join(userData, "routes.json"));
	const preferences = new PreferenceStore(join(userData, "preferences.json"));
	const pageZoom = new PageZoomStore(join(userData, "page-zoom.json"), (error) =>
		desktopError("page_zoom", "could not save the page zoom", error),
	);
	const initialRoute = routes.read(BACKEND_PROFILE_ID, WINDOW_ID);
	const localSurfaceUrl = `${origin}/?${OWNER_TOKEN_PARAM}=${encodeURIComponent(host.ownerToken)}${initialRoute}`;
	const profileOf = (hostId: string) => (hostId === LOCAL_HOST_ID ? BACKEND_PROFILE_ID : hostId);
	const titleBarProbePath = neutral
		? undefined
		: process.env.THINKRAIL_DESKTOP_TITLE_BAR_PROBE_FILE;
	const titleBarProbe: {
		received: number;
		handled: number;
		result: TitleBarDoubleClickResult | null;
	} = { received: 0, handled: 0, result: null };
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
	const windowChrome = desktopWindowChrome(process.platform);
	let mainWindow: BrowserWindow;
	const shellGeometry = () =>
		shellChromeGeometry(windowChromeGeometry(windowChrome, mainWindow.isFullScreen()));
	const surfaceGeometry = () =>
		surfaceChromeGeometry(windowChromeGeometry(windowChrome, mainWindow.isFullScreen()));
	let handleTitleBarDoubleClick: () => Promise<void> = async () => {};
	let windowFocused = true;
	const localHost = await fetch(`${origin}/access/whoami`)
		.then((response) => response.json() as Promise<AccessWhoami>)
		.catch(() => null);
	const hosts = new HostManager({
		dir: join(userData, "hosts"),
		release: { version, protocolVersion: PROTOCOL_VERSION },
		local: {
			hostId: localHost?.hostId ?? "",
			name: localHost?.hostName ?? hostname(),
			surfaceUrl: localSurfaceUrl,
			surfaceOrigin: origin,
		},
		homeDir: homedir(),
		deviceName: `ThinkRail on ${hostname()}`,
		routeFor: (hostId) => routes.read(profileOf(hostId), WINDOW_ID),
		updateClient: () => void updateController.checkForUpdates().catch(() => {}),
		onError: (scope, error) => desktopError(scope, "a saved host could not be opened", error),
	});
	if (!neutral) await hosts.start();

	const isActive = (hostId: string) => hosts.activeHostId === hostId;
	const refuse = (): never => {
		throw new Error("this host's surface may not use that native bridge");
	};
	const applyPageZoom = (zoom: number, source: PageZoomSource) => {
		pageZoom.write(zoom);
		for (const surface of surfaces.all()) {
			surface.view.setPageZoom(zoom);
			surface.rpc.send.pageZoomChanged({ zoom, source });
		}
	};
	let gestureView: SurfaceView | undefined;
	const handlePageZoomGesture = createPageZoomGestureHandler({
		getPageZoom: () => gestureView?.getPageZoom() ?? pageZoom.read(),
		setPageZoom: (zoom) => gestureView?.setPageZoom(zoom),
		settle: (zoom) => applyPageZoom(zoom, "gesture"),
	});
	function createSurfaceRpc(hostId: string, view: SurfaceView) {
		const local = hostId === LOCAL_HOST_ID;
		const profile = profileOf(hostId);
		const activeOnly = <T>(run: () => T): T => (isActive(hostId) ? run() : refuse());
		const localOnly = <T>(run: () => T): T => (local ? run() : refuse());
		return BrowserView.defineRPC<DesktopRpc>({
			maxRequestTime: 5000,
			handlers: {
				requests: {
					getUpdateState: () => localOnly(() => updateController.getState()),
					getWindowState: (): NativeWindowState => readNativeWindowState(mainWindow),
					minimizeWindow: () =>
						activeOnly(() => {
							recordWindowControlsProbe({ request: "minimize" });
							mainWindow.minimize();
							return undefined;
						}),
					toggleMaximizeWindow: () =>
						activeOnly(() => {
							recordWindowControlsProbe({ request: "toggleMaximize" });
							if (mainWindow.isMaximized()) mainWindow.unmaximize();
							else mainWindow.maximize();
							return undefined;
						}),
					closeWindow: () =>
						activeOnly(() => {
							recordWindowControlsProbe({ request: "close" });
							mainWindow.requestClose();
							return undefined;
						}),
					quitApp: () =>
						activeOnly(() => {
							void quitCoordinator.quit();
							return undefined;
						}),
					checkForUpdates: () =>
						localOnly(async () => {
							await updateController.checkForUpdates();
							return undefined;
						}),
					downloadUpdate: () =>
						localOnly(async () => {
							await updateController.downloadUpdate();
							return undefined;
						}),
					restartToUpdate: () =>
						localOnly(async () => {
							await updateController.restartToUpdate();
							return undefined;
						}),
					dismissInstallResult: () =>
						localOnly(async () => {
							await updateController.dismissInstallResult();
							return undefined;
						}),
					showNotification: (input): undefined => {
						Utils.showNotification({
							title: input.title,
							body: input.body,
							...(input.subtitle === undefined ? {} : { subtitle: input.subtitle }),
							...(input.silent === undefined ? {} : { silent: input.silent }),
						});
					},
					readClipboard: () =>
						activeOnly(() =>
							readNativeClipboard({
								availableFormats: () => Utils.clipboardAvailableFormats(),
								readImage: () => Utils.clipboardReadImage(),
								readText: () => Utils.clipboardReadText(),
							}),
						),
				},
				messages: {
					titleBarDoubleClick: () => {
						if (!isActive(hostId)) return;
						if (titleBarProbePath) {
							titleBarProbe.received += 1;
							writeReady(titleBarProbePath, titleBarProbe);
						}
						void handleTitleBarDoubleClick();
					},
					pageZoomRequested: ({ action, source }) => {
						if (isActive(hostId)) applyPageZoom(nextPageZoom(view.getPageZoom(), action), source);
					},
					pageZoomGestureRequested: (gesture) => {
						if (!isActive(hostId)) return;
						gestureView = view;
						handlePageZoomGesture(gesture);
					},
					menuLabelsChanged: ({ labels }) => {
						if (!local) return;
						const menuLabels = readMenuLabels(labels);
						dialogLabels = readDialogLabels(labels);
						if (!neutral) writeNativeLabels(nativeLabelsPath(), { ...menuLabels, ...dialogLabels });
						if (applicationMenuInstalled) {
							installDesktopApplicationMenu(ApplicationMenu, process.platform, menuLabels);
						}
					},
					routeChanged: ({ hash }) => {
						if (!neutral) routes.write(profile, WINDOW_ID, hash);
					},
					preferenceWrite: (payload) => {
						if (neutral) return;
						const preference = readDesktopPreferenceWrite(payload);
						if (
							preference &&
							!preferences.write(profile, WINDOW_ID, preference.key, preference.value)
						) {
							console.error("[desktop] could not save a local preference");
						}
					},
					preferenceRemove: (payload) => {
						if (neutral) return;
						const preference = readDesktopPreferenceRemove(payload);
						if (preference && !preferences.remove(profile, WINDOW_ID, preference.key)) {
							console.error("[desktop] could not remove a local preference");
						}
					},
				},
			},
		});
	}
	type SurfaceRpc = ReturnType<typeof createSurfaceRpc>;

	let localView: SurfaceView | undefined;
	const surfaces = createSurfaces<SurfaceRpc>({
		events: Electrobun.events,
		shellViewId: () => mainWindow.webview.id,
		hostFor: (surfaceOrigin) => {
			const hostId = hosts.hostForOrigin(surfaceOrigin);
			return hostId === undefined ? null : { hostId, local: hostId === LOCAL_HOST_ID };
		},
		createRpc: (binding, view) => createSurfaceRpc(binding.hostId, view),
		activeHostId: () => hosts.activeHostId,
		openExternal: (url) => {
			if (!navigationProbePath) {
				Utils.openExternal(url);
				return;
			}
			navigationProbe.opened.push(url);
			writeReady(navigationProbePath, navigationProbe);
		},
		onReady: (surface) => {
			const zoom = pageZoom.read();
			surface.view.setPageZoom(zoom);
			surface.rpc.send.pageZoomChanged({ zoom, source: "restore" });
			surface.rpc.send.windowChromeChanged(surfaceGeometry());
			surface.rpc.send.windowFocusChanged({ focused: windowFocused });
			if (windowChrome.windowControls) {
				surface.rpc.send.windowStateChanged(readNativeWindowState(mainWindow));
			}
			if (surface.local) onLocalSurfaceReady(surface.view);
		},
	});
	const activeSurface = () => surfaces.active();

	const surfacePreloadSource = neutral
		? null
		: await Bun.file(join(PATHS.VIEWS_FOLDER, "preload", "index.js")).text();
	const surfacePreload = (hostId: string): string | null => {
		if (surfacePreloadSource === null) return null;
		return injectSurfaceSeed(
			injectInitialWindowChrome(
				injectInitialDesktopPreferences(
					surfacePreloadSource,
					preferences.read(profileOf(hostId), WINDOW_ID),
				),
				{
					...windowChromePreloadSeed(windowChrome),
					...surfaceChromeGeometry(windowChrome.geometry),
				},
			),
			{ shellOrigin: SHELL_ORIGIN, updates: hostId === LOCAL_HOST_ID },
		);
	};
	const text = (value: unknown): value is string => typeof value === "string";
	const shellRpc = BrowserView.defineRPC<ShellRpc>({
		maxRequestTime: 15 * 60_000,
		handlers: {
			requests: {
				shellState: () => hosts.state(),
				selectHost: ({ hostId }): undefined => {
					if (text(hostId)) hosts.select(hostId);
				},
				addHostByLink: (input) =>
					text(input.link) && text(input.deviceName)
						? hosts.addByLink({
								link: input.link,
								deviceName: input.deviceName,
								...(text(input.personName) ? { personName: input.personName } : {}),
							})
						: Promise.resolve({ ok: false, error: "invalid-link" }),
				sshHosts: () => hosts.sshHosts(),
				addHostBySsh: ({ alias }) =>
					text(alias) ? hosts.addBySsh(alias) : Promise.resolve({ ok: false, error: "ssh-failed" }),
				cancelAddHost: (): undefined => {
					hosts.cancelAdd();
				},
				updateHost: ({ hostId }): undefined => {
					if (text(hostId)) void hosts.update(hostId);
				},
				removeHost: ({ hostId }): undefined => {
					if (text(hostId)) hosts.remove(hostId);
				},
				surfacePreload: ({ hostId }) => (text(hostId) ? surfacePreload(hostId) : null),
			},
			messages: {
				titleBarDoubleClick: () => {
					if (titleBarProbePath) {
						titleBarProbe.received += 1;
						writeReady(titleBarProbePath, titleBarProbe);
					}
					void handleTitleBarDoubleClick();
				},
			},
		},
	});
	const shellPreloadSource = neutral
		? null
		: await Bun.file(join(PATHS.VIEWS_FOLDER, "shellPreload", "index.js")).text();
	const shellPreload =
		shellPreloadSource === null
			? null
			: injectInitialWindowChrome(
					injectInitialDesktopPreferences(
						shellPreloadSource,
						preferences.read(BACKEND_PROFILE_ID, WINDOW_ID),
					),
					{
						...windowChromePreloadSeed(windowChrome),
						...shellChromeGeometry(windowChrome.geometry),
						windowControls: false,
					},
				);
	mainWindow = createWindowWithWebviewFocus(
		(options) => new BrowserWindow(options),
		{
			title: "ThinkRail",
			url: neutral ? "about:blank" : SHELL_URL,
			...(neutral ? {} : { viewsRoot: PATHS.VIEWS_FOLDER }),
			preload: shellPreload,
			...(neutral ? {} : { rpc: shellRpc }),
			hidden: process.env.THINKRAIL_DESKTOP_HIDDEN === "1" || neutral,
			frame: { width: 1440, height: 920 },
			...(neutral
				? {}
				: {
						titleBarStyle: windowChrome.titleBarStyle,
						...(windowChrome.trafficLightOffset
							? { trafficLightOffset: windowChrome.trafficLightOffset }
							: {}),
					}),
		},
		process.platform,
	);
	setWindowsWindowIcon(mainWindow);
	if (!neutral) {
		BrowserView.on("created", (view) => surfaces.bind(view));
		hosts.subscribe((state) => shellRpc.send.shellStateChanged(state));
		mainWindow.webview.setNavigationRules(SHELL_NAVIGATION_RULES);
		handleTitleBarDoubleClick = createTitleBarDoubleClickHandler({
			enabled: windowChrome.titleBarDoubleClick,
			window: mainWindow,
			...(titleBarProbePath
				? {
						onHandled: (result) => {
							titleBarProbe.handled += 1;
							titleBarProbe.result = result;
							writeReady(titleBarProbePath, titleBarProbe);
						},
					}
				: {}),
		});
		if (windowChrome.restoreFrameControls) {
			const handle = mainWindow.ptr;
			if (handle) {
				try {
					restoreWindowsFrameControls(handle, loadWindowsFrameApi());
				} catch (error) {
					desktopError("windows_frame", "could not restore the Windows frame controls", error);
				}
			}
		}
		let mainWindowOpen = true;
		const savePageZoom = () => {
			const surface = activeSurface();
			if (mainWindowOpen && surface) pageZoom.write(surface.view.getPageZoom());
		};
		mainWindow.on("will-close", savePageZoom);
		mainWindow.on("close", () => {
			mainWindowOpen = false;
			hosts.stop();
		});
		Electrobun.events.on("before-quit", savePageZoom);
		installWindowChromeGeometry(mainWindow, shellGeometry, (geometry) => {
			shellRpc.send.windowChromeChanged(geometry);
			const forSurfaces = surfaceGeometry();
			for (const surface of surfaces.all()) surface.rpc.send.windowChromeChanged(forSurfaces);
		});
		if (windowChrome.windowControls) {
			installWindowChromePublisher(
				mainWindow,
				() => readNativeWindowState(mainWindow),
				(state) => {
					recordWindowControlsProbe({ state });
					for (const surface of surfaces.all()) surface.rpc.send.windowStateChanged(state);
				},
				sameNativeWindowState,
			);
		}
		const removeShellNavigation = installExternalNavigation(
			Electrobun.events,
			mainWindow.webview.id,
			SHELL_ORIGIN,
			(url) => Utils.openExternal(url),
		);
		mainWindow.on("close", removeShellNavigation);
	}
	const recordNavigation = (viewId: number) => {
		if (!navigationProbePath) return;
		const record = (into: string[]) => (event: { data: { detail: unknown } }) => {
			into.push(String(event.data.detail).slice(0, 2_048));
			writeReady(navigationProbePath, navigationProbe);
		};
		const probes = [
			[`will-navigate-${viewId}`, record(navigationProbe.verdicts)],
			[`did-commit-navigation-${viewId}`, record(navigationProbe.commits)],
		] as const;
		for (const [name, listener] of probes) Electrobun.events.on(name, listener);
		mainWindow.on("close", () => {
			for (const [name, listener] of probes) Electrobun.events.off(name, listener);
		});
	};
	const releaseStartupSplash = startupSplash
		? handOffStartupSplash(startupSplash, mainWindow)
		: undefined;
	const sendFocus = (focused: boolean) => {
		windowFocused = focused;
		for (const surface of surfaces.all()) surface.rpc.send.windowFocusChanged({ focused });
	};
	mainWindow.on("focus", () => sendFocus(true));
	mainWindow.on("blur", () => sendFocus(false));
	updateController.subscribe((state) =>
		surfaces.get(LOCAL_HOST_ID)?.rpc.send.updateStateChanged(state),
	);
	menuTarget = {
		hintVisible: () => !mainWindow.isMinimized() && activeSurface() !== undefined,
		showHint: (hint) => activeSurface()?.rpc.send.quitHintChanged({ hint }),
		command: (command) => activeSurface()?.rpc.send.nativeCommand({ command }),
	};

	const revealDeepLink = (request: NativeOpenFileRequest) => {
		if (mainWindow.isMinimized()) mainWindow.unminimize();
		mainWindow.show();
		mainWindow.activate();
		hosts.select(LOCAL_HOST_ID);
		surfaces.get(LOCAL_HOST_ID)?.rpc.send.openFile(request);
	};
	let ready = false;
	const startAttributionClaim = attributionClaimOnFirstReadiness(() =>
		host.server.startAttributionClaim(),
	);
	const becomeReady = () => {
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
	};
	function onLocalSurfaceReady(view: SurfaceView) {
		if (!localView) recordNavigation(view.id);
		localView = view;
		if (pageZoomProbePath) writeReady(pageZoomProbePath, { zoom: view.getPageZoom() });
		becomeReady();
	}
	if (neutral) mainWindow.webview.on("dom-ready", becomeReady);

	const controlPath = process.env.THINKRAIL_DESKTOP_CONTROL_FILE;
	if (controlPath) {
		const navigationProbeCommands = new Set<string>();
		const titleBarProbeCommands = new Set<string>();
		const windowControlsProbeCommands = new Set<string>();
		const poll = setInterval(() => {
			if (!existsSync(controlPath)) return;
			if (navigationProbePath || titleBarProbePath || windowControlsProbePath) {
				const command = readFileSync(controlPath, "utf8");
				const target = localView;
				if (!target && command !== "stop") return;
				const navigationProbeScript =
					navigationProbeOrigin && Object.hasOwn(NAVIGATION_PROBE_SCRIPTS, command)
						? NAVIGATION_PROBE_SCRIPTS[command]
						: undefined;
				if (navigationProbeScript && !navigationProbeCommands.has(command)) {
					navigationProbeCommands.add(command);
					target?.executeJavascript(navigationProbeScript(`${navigationProbeOrigin}/${command}`));
				}
				const titleBarTargets =
					titleBarProbePath && Object.hasOwn(TITLE_BAR_PROBE_TARGETS, command)
						? TITLE_BAR_PROBE_TARGETS[command]
						: undefined;
				if (titleBarTargets && !titleBarProbeCommands.has(command)) {
					titleBarProbeCommands.add(command);
					target?.executeJavascript(titleBarProbeScript(titleBarTargets));
				}
				const windowControlsTarget =
					windowControlsProbePath && Object.hasOwn(WINDOW_CONTROLS_PROBE_TARGETS, command)
						? WINDOW_CONTROLS_PROBE_TARGETS[command]
						: undefined;
				if (windowControlsTarget && !windowControlsProbeCommands.has(command)) {
					windowControlsProbeCommands.add(command);
					target?.executeJavascript(windowControlsProbeScript(windowControlsTarget));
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
