import { prependPreloadGlobal } from "./preloadGlobals";

export const INITIAL_SURFACE_GLOBAL = "__THINKRAIL_INITIAL_SURFACE__";
export const NATIVE_SURFACE_GLOBAL = "__THINKRAIL_NATIVE_SURFACE__";
/** What the shell's messages name as their origin: its page is packaged code at `views://web`. */
export const SHELL_ORIGIN = "views://web";
/** The global a remote surface's RPC answers arrive through (Bun calls it with `executeJavascript`). */
export const SURFACE_RPC_RECEIVER = "__thinkrailRpcReceive";
/** The global the shell's messages arrive through (the shell calls it with `executeJavascript`). */
export const SURFACE_SHELL_RECEIVER = "__thinkrailShellReceive";

/**
 * Which native bridges one host's surface gets: the desktop's own update controls and the clipboard reader
 * only on the local host. A remote host's page could read the clipboard at will, and the main process sees
 * no paste action in a sandboxed view that would tell a real paste from the page's own call.
 */
export interface SurfaceSeed {
	readonly shellOrigin: string;
	readonly updates: boolean;
	readonly clipboard: boolean;
}

export function surfaceBridges(local: boolean): Pick<SurfaceSeed, "updates" | "clipboard"> {
	return { updates: local, clipboard: local };
}

export function injectSurfaceSeed(preloadSource: string, seed: SurfaceSeed): string {
	return prependPreloadGlobal(preloadSource, INITIAL_SURFACE_GLOBAL, seed);
}

export function readSurfaceSeed(value: unknown): SurfaceSeed {
	const shellOrigin =
		typeof value === "object" && value !== null ? Reflect.get(value, "shellOrigin") : null;
	const updates =
		typeof value === "object" && value !== null ? Reflect.get(value, "updates") : null;
	const clipboard =
		typeof value === "object" && value !== null ? Reflect.get(value, "clipboard") : null;
	return {
		shellOrigin: typeof shellOrigin === "string" ? shellOrigin : SHELL_ORIGIN,
		updates: updates === true,
		clipboard: clipboard === true,
	};
}

/** An RPC packet a surface sends Bun over its view's host-message channel. */
export function surfaceRpcPacket(detail: unknown): unknown {
	return typeof detail === "object" && detail !== null && !Array.isArray(detail)
		? Reflect.get(detail, "thinkrailRpc")
		: undefined;
}

/** A script that hands `value` to the receiver named `receiver`; JSON is a JavaScript expression. */
export function deliveryScript(receiver: string, value: unknown): string {
	const json = JSON.stringify(value)
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
	return `globalThis[${JSON.stringify(receiver)}]?.(${json});`;
}
