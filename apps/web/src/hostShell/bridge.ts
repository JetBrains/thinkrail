import type { NativeHostShellBridge, ShellState } from "@thinkrail/contracts";
import { useEffect, useState } from "react";

const HOST_SHELL_GLOBAL = "__THINKRAIL_NATIVE_HOST_SHELL__";
const METHODS = [
	"getState",
	"subscribe",
	"select",
	"addByLink",
	"sshHosts",
	"addBySsh",
	"cancelAdd",
	"update",
	"remove",
	"surfacePreload",
	"surfaceShown",
] as const;

/** The desktop's host-list bridge, or null: a plain browser never runs the shell. */
export function hostShellBridge(): NativeHostShellBridge | null {
	const value: unknown = Reflect.get(globalThis, HOST_SHELL_GLOBAL);
	if (typeof value !== "object" || value === null) return null;
	return METHODS.every((method) => typeof Reflect.get(value, method) === "function")
		? (value as NativeHostShellBridge)
		: null;
}

/** The host list, kept current from the bridge's pushes; null until the first snapshot. */
export function useShellState(bridge: NativeHostShellBridge): ShellState | null {
	const [state, setState] = useState<ShellState | null>(null);
	useEffect(() => {
		let pushed = false;
		const unsubscribe = bridge.subscribe((next) => {
			pushed = true;
			setState(next);
		});
		bridge
			.getState()
			.then((initial) => {
				if (!pushed) setState(initial);
			})
			.catch(() => {});
		return unsubscribe;
	}, [bridge]);
	return state;
}
