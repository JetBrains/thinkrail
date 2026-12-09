import type {
	NativeDeepLinkBridge,
	NativeMenuBridge,
	NativeNotificationBridge,
	NativeNotificationInput,
	NativeOpenFileRequest,
	NativeSurfaceBridge,
	NativeUpdateBridge,
	NativeUpdateState,
	NativeWindowControlsBridge,
	NativeWindowState,
} from "@thinkrail/contracts";
import Electrobun, { Electroview } from "electrobun/view";
import {
	createClipboardBridge,
	NATIVE_CLIPBOARD_GLOBAL,
	needsNativeClipboard,
} from "./clipboardBridge";
import { installExternalLinkRouting } from "./externalNavigation";
import {
	createPageZoomBridge,
	createPageZoomWheel,
	handlePageZoomShortcut,
	installPageZoomGestures,
} from "./pageZoom";
import {
	INITIAL_DESKTOP_PREFERENCES_GLOBAL,
	isDesktopPreferenceKey,
	isDesktopPreferenceValue,
	STABLE_PREFERENCES_GLOBAL,
} from "./preferenceAdapter";
import { takePreloadGlobal } from "./preloadGlobals";
import type { DesktopRpc } from "./rpc";
import { createShortcutsBridge } from "./shortcutsBridge";
import {
	INITIAL_SURFACE_GLOBAL,
	NATIVE_SURFACE_GLOBAL,
	readSurfaceSeed,
	SURFACE_RPC_RECEIVER,
	SURFACE_SHELL_RECEIVER,
} from "./surfaceSeed";
import { installTitleBarDoubleClick } from "./titleBarDoubleClick";
import {
	createWindowChromeStyleWriter,
	INITIAL_WINDOW_CHROME_GLOBAL,
	NATIVE_WINDOW_CONTROLS_GLOBAL,
	readWindowChromeFlag,
} from "./windowChrome";

interface DesktopPreferenceAdapter {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

const initialWindowChrome = takePreloadGlobal(INITIAL_WINDOW_CHROME_GLOBAL);
const surfaceSeed = readSurfaceSeed(takePreloadGlobal(INITIAL_SURFACE_GLOBAL));
const windowChromeStyle = createWindowChromeStyleWriter(() => document.documentElement ?? null);
document.addEventListener("DOMContentLoaded", windowChromeStyle.flush, { once: true });
windowChromeStyle.update(initialWindowChrome);

const updateListeners = new Set<(state: NativeUpdateState) => void>();
const windowStateListeners = new Set<(state: NativeWindowState) => void>();
const deepLinkListeners = new Set<(request: NativeOpenFileRequest) => void>();
const pendingDeepLinks: NativeOpenFileRequest[] = [];
let nativeWindowFocused = document.hasFocus();
window.addEventListener("focus", () => {
	nativeWindowFocused = true;
});
const shortcuts = createShortcutsBridge(() => rpc.request.quitApp());
const pageZoom = createPageZoomBridge((action, source) => {
	rpc.send.pageZoomRequested({ action, source });
});
const rpc = Electroview.defineRPC<DesktopRpc>({
	maxRequestTime: 5000,
	handlers: {
		requests: {},
		messages: {
			openFile: (request) => {
				if (deepLinkListeners.size === 0) {
					pendingDeepLinks.push(request);
					return;
				}
				for (const listener of deepLinkListeners) listener(request);
			},
			updateStateChanged: (state) => {
				for (const listener of updateListeners) listener(state);
			},
			windowChromeChanged: windowChromeStyle.update,
			windowStateChanged: (state) => {
				for (const listener of windowStateListeners) listener(state);
			},
			windowFocusChanged: ({ focused }) => {
				nativeWindowFocused = focused;
			},
			quitHintChanged: ({ hint }) => shortcuts.emitQuitHint(hint),
			nativeCommand: ({ command }) => shortcuts.emitCommand(command),
			pageZoomChanged: ({ zoom, source }) => pageZoom.publish(zoom, source),
		},
	},
});
const globals = globalThis as typeof globalThis & Record<string, unknown>;
const sendToHost = (message: unknown) => {
	const send = Reflect.get(globals, "__electrobunSendToHost");
	if (typeof send === "function") send(message);
};
const hidden = (name: string, value: unknown) =>
	Object.defineProperty(globals, name, {
		value,
		writable: false,
		configurable: false,
		enumerable: false,
	});
if (typeof Reflect.get(globals, "__electrobun") === "object") {
	new Electrobun.Electroview({ rpc });
} else {
	let receive: ((message: unknown) => void) | undefined;
	hidden(SURFACE_RPC_RECEIVER, (message: unknown) => receive?.(message));
	rpc.setTransport({
		send: (message: unknown) => sendToHost({ thinkrailRpc: message }),
		registerHandler: (handler: (message: unknown) => void) => {
			receive = handler;
		},
	});
}
const shellListeners = new Set<(data: unknown, senderOrigin: string) => void>();
hidden(SURFACE_SHELL_RECEIVER, (data: unknown) => {
	for (const listener of shellListeners) listener(data, surfaceSeed.shellOrigin);
});
const surfaceBridge: NativeSurfaceBridge = Object.freeze({
	shellOrigin: surfaceSeed.shellOrigin,
	post: (envelope: Parameters<NativeSurfaceBridge["post"]>[0]) => sendToHost(envelope),
	subscribe: (listener: (data: unknown, senderOrigin: string) => void) => {
		shellListeners.add(listener);
		return () => shellListeners.delete(listener);
	},
});
hidden(NATIVE_SURFACE_GLOBAL, surfaceBridge);
installTitleBarDoubleClick(window, () => rpc.send.titleBarDoubleClick());
installExternalLinkRouting(window);
window.addEventListener("keydown", (event) =>
	handlePageZoomShortcut(event, navigator.platform, (action) =>
		pageZoom.bridge.request(action, "shortcut"),
	),
);
window.addEventListener(
	"wheel",
	createPageZoomWheel(navigator.platform, (action) => pageZoom.bridge.request(action, "wheel")),
	{ passive: false },
);
installPageZoomGestures(window, navigator.platform, (gesture) => {
	rpc.send.pageZoomGestureRequested(gesture);
});
const updateBridge: NativeUpdateBridge = Object.freeze({
	getState: () => rpc.request.getUpdateState(),
	checkForUpdates: () => rpc.request.checkForUpdates(),
	downloadUpdate: () => rpc.request.downloadUpdate(),
	restartToUpdate: () => rpc.request.restartToUpdate(),
	dismissInstallResult: () => rpc.request.dismissInstallResult(),
	subscribe: (listener: (state: NativeUpdateState) => void) => {
		updateListeners.add(listener);
		return () => updateListeners.delete(listener);
	},
});
if (surfaceSeed.updates) hidden("__THINKRAIL_NATIVE_UPDATES__", updateBridge);
Object.defineProperty(globals, "__THINKRAIL_NATIVE_SHORTCUTS__", {
	value: shortcuts.bridge,
	writable: false,
	configurable: false,
	enumerable: false,
});
const notificationBridge: NativeNotificationBridge = Object.freeze({
	show: (input: NativeNotificationInput) => {
		rpc.request.showNotification(input).catch(() => undefined);
	},
	isWindowFocused: () => nativeWindowFocused,
});
const deepLinkBridge: NativeDeepLinkBridge = Object.freeze({
	subscribe: (listener: (request: NativeOpenFileRequest) => void) => {
		deepLinkListeners.add(listener);
		const queued = pendingDeepLinks.splice(0);
		for (const request of queued) listener(request);
		return () => deepLinkListeners.delete(listener);
	},
});
Object.defineProperty(globals, "__THINKRAIL_NATIVE_DEEP_LINKS__", {
	value: deepLinkBridge,
	writable: false,
	configurable: false,
	enumerable: false,
});
Object.defineProperty(globals, "__THINKRAIL_NATIVE_NOTIFICATIONS__", {
	value: notificationBridge,
	writable: false,
	configurable: false,
	enumerable: false,
});
Object.defineProperty(globals, "__THINKRAIL_NATIVE_PAGE_ZOOM__", {
	value: pageZoom.bridge,
	writable: false,
	configurable: false,
	enumerable: false,
});
if (readWindowChromeFlag(initialWindowChrome, "windowControls") === true) {
	const windowControlsBridge: NativeWindowControlsBridge = Object.freeze({
		getState: () => rpc.request.getWindowState(),
		minimize: () => rpc.request.minimizeWindow(),
		toggleMaximize: () => rpc.request.toggleMaximizeWindow(),
		close: () => rpc.request.closeWindow(),
		subscribe: (listener: (state: NativeWindowState) => void) => {
			windowStateListeners.add(listener);
			return () => windowStateListeners.delete(listener);
		},
	});
	Object.defineProperty(globals, NATIVE_WINDOW_CONTROLS_GLOBAL, {
		value: windowControlsBridge,
		writable: false,
		configurable: false,
		enumerable: false,
	});
}
if (needsNativeClipboard(navigator.platform)) {
	Object.defineProperty(globals, NATIVE_CLIPBOARD_GLOBAL, {
		value: createClipboardBridge(() => rpc.request.readClipboard()),
		writable: false,
		configurable: false,
		enumerable: false,
	});
}
const menuBridge: NativeMenuBridge = Object.freeze({
	setLabels: (labels: Readonly<Record<string, string>>) => {
		rpc.send.menuLabelsChanged({ labels: { ...labels } });
	},
});
Object.defineProperty(globals, "__THINKRAIL_NATIVE_MENU__", {
	value: menuBridge,
	writable: false,
	configurable: false,
	enumerable: false,
});
const injectedPreferences = takePreloadGlobal(INITIAL_DESKTOP_PREFERENCES_GLOBAL);
const preferences = new Map<string, string>();
if (typeof injectedPreferences === "object" && injectedPreferences !== null) {
	for (const key of Object.keys(injectedPreferences)) {
		const value = Reflect.get(injectedPreferences, key);
		if (isDesktopPreferenceKey(key) && isDesktopPreferenceValue(value)) {
			preferences.set(key, value);
		}
	}
}
const preferenceAdapter: DesktopPreferenceAdapter = Object.freeze({
	getItem: (key: string) => (isDesktopPreferenceKey(key) ? (preferences.get(key) ?? null) : null),
	setItem: (key: string, value: string) => {
		if (!isDesktopPreferenceKey(key) || !isDesktopPreferenceValue(value)) return;
		preferences.set(key, value);
		rpc.send.preferenceWrite({ key, value });
	},
	removeItem: (key: string) => {
		if (!isDesktopPreferenceKey(key)) return;
		preferences.delete(key);
		rpc.send.preferenceRemove({ key });
	},
});
Object.defineProperty(globals, STABLE_PREFERENCES_GLOBAL, {
	value: preferenceAdapter,
	writable: false,
	configurable: false,
	enumerable: false,
});

const sendRoute = () => rpc.send.routeChanged({ hash: window.location.hash });
const replaceState = history.replaceState.bind(history);
history.replaceState = (...args: Parameters<History["replaceState"]>) => {
	replaceState(...args);
	sendRoute();
};
const pushState = history.pushState.bind(history);
history.pushState = (...args: Parameters<History["pushState"]>) => {
	pushState(...args);
	sendRoute();
};
window.addEventListener("hashchange", sendRoute);
window.addEventListener("popstate", sendRoute);
window.addEventListener("DOMContentLoaded", sendRoute);
queueMicrotask(sendRoute);
