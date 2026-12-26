import { prependPreloadGlobal } from "./preloadGlobals";

export const INITIAL_EMBEDDED_HOST_GLOBAL = "__THINKRAIL_INITIAL_EMBEDDED_HOST__";
export const EMBEDDED_HOST_GLOBAL = "__THINKRAIL_DESKTOP_EMBEDDED_HOST__";

export function injectEmbeddedHost(preloadSource: string, embeddedHost: boolean): string {
	return prependPreloadGlobal(preloadSource, INITIAL_EMBEDDED_HOST_GLOBAL, embeddedHost);
}
