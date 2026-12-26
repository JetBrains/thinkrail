const EMBEDDED_HOST_GLOBAL = "__THINKRAIL_DESKTOP_EMBEDDED_HOST__";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function sharesHostFonts(): boolean {
	const embeddedHost: unknown = Reflect.get(globalThis, EMBEDDED_HOST_GLOBAL);
	return typeof embeddedHost === "boolean"
		? embeddedHost
		: typeof location !== "undefined" && LOOPBACK_HOSTS.has(location.hostname);
}
