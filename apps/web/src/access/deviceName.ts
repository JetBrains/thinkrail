import type { Translator } from "@thinkrail/locales/react";

function browserName(agent: string): string | null {
	if (/Edg\//.test(agent)) return "Edge";
	if (/Firefox\//.test(agent)) return "Firefox";
	if (/Chrome\//.test(agent)) return "Chrome";
	if (/Safari\//.test(agent)) return "Safari";
	return null;
}

function systemName(agent: string): string | null {
	if (/iPhone/.test(agent)) return "iPhone";
	if (/iPad/.test(agent)) return "iPad";
	if (/Android/.test(agent)) return "Android";
	if (/Mac OS X|Macintosh/.test(agent)) return "macOS";
	if (/Windows/.test(agent)) return "Windows";
	if (/Linux|X11/.test(agent)) return "Linux";
	return null;
}

/** A first guess at what to call this device, from the browser's user agent; the person may change it. */
export function deviceNameGuess(t: Translator, agent: string): string {
	const browser = browserName(agent);
	const system = systemName(agent);
	if (browser && system) return t("access.deviceGuess", { browser, system });
	return browser ?? system ?? "";
}

/** The same guess in no language, for a request sent while the page starts, before its language is known. */
export function plainDeviceName(agent: string): string {
	return [browserName(agent), systemName(agent)].filter(Boolean).join(" · ") || "Browser";
}
