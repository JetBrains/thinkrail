import type { NativeHostShellBridge, ShellState } from "@thinkrail/contracts";
import Electrobun, { Electroview } from "electrobun/view";
import {
	INITIAL_DESKTOP_PREFERENCES_GLOBAL,
	isDesktopPreferenceKey,
	isDesktopPreferenceValue,
	STABLE_PREFERENCES_GLOBAL,
} from "./preferenceAdapter";
import { takePreloadGlobal } from "./preloadGlobals";
import type { ShellRpc } from "./shellRpc";
import { installTitleBarDoubleClick } from "./titleBarDoubleClick";
import { createWindowChromeStyleWriter, INITIAL_WINDOW_CHROME_GLOBAL } from "./windowChrome";

const windowChromeStyle = createWindowChromeStyleWriter(() => document.documentElement ?? null);
document.addEventListener("DOMContentLoaded", windowChromeStyle.flush, { once: true });
windowChromeStyle.update(takePreloadGlobal(INITIAL_WINDOW_CHROME_GLOBAL));

const stateListeners = new Set<(state: ShellState) => void>();
const rpc = Electroview.defineRPC<ShellRpc>({
	maxRequestTime: 10 * 60_000,
	handlers: {
		requests: {},
		messages: {
			shellStateChanged: (state) => {
				for (const listener of stateListeners) listener(state);
			},
			windowChromeChanged: windowChromeStyle.update,
		},
	},
});
const electroview = new Electrobun.Electroview({ rpc });
installTitleBarDoubleClick(window, () => electroview.rpc?.send.titleBarDoubleClick());

const define = (name: string, value: unknown) =>
	Object.defineProperty(globalThis, name, {
		value,
		writable: false,
		configurable: false,
		enumerable: false,
	});

const bridge: NativeHostShellBridge = Object.freeze({
	getState: () => rpc.request.shellState(),
	subscribe: (listener: (state: ShellState) => void) => {
		stateListeners.add(listener);
		return () => stateListeners.delete(listener);
	},
	select: (hostId: string) => rpc.request.selectHost({ hostId }),
	addByLink: (input: Parameters<NativeHostShellBridge["addByLink"]>[0]) =>
		rpc.request.addHostByLink(input),
	sshHosts: () => rpc.request.sshHosts(),
	addBySsh: (alias: string) => rpc.request.addHostBySsh({ alias }),
	cancelAdd: () => rpc.request.cancelAddHost(),
	update: (hostId: string) => rpc.request.updateHost({ hostId }),
	remove: (hostId: string) => rpc.request.removeHost({ hostId }),
	surfacePreload: (hostId: string) => rpc.request.surfacePreload({ hostId }),
});
define("__THINKRAIL_NATIVE_HOST_SHELL__", bridge);

const injected = takePreloadGlobal(INITIAL_DESKTOP_PREFERENCES_GLOBAL);
const preferences = new Map<string, string>();
if (typeof injected === "object" && injected !== null) {
	for (const key of Object.keys(injected)) {
		const value = Reflect.get(injected, key);
		if (isDesktopPreferenceKey(key) && isDesktopPreferenceValue(value)) preferences.set(key, value);
	}
}
define(
	STABLE_PREFERENCES_GLOBAL,
	Object.freeze({
		getItem: (key: string) => preferences.get(key) ?? null,
		setItem: () => {},
		removeItem: () => {},
	}),
);
