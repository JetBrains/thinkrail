import { expect, test } from "bun:test";
import { sharesHostFonts } from "./local";

const EMBEDDED_HOST_GLOBAL = "__THINKRAIL_DESKTOP_EMBEDDED_HOST__";

function withGlobals(embeddedHost: unknown, hostname: string | undefined, run: () => void): void {
	const previousEmbeddedHost = Object.getOwnPropertyDescriptor(globalThis, EMBEDDED_HOST_GLOBAL);
	const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
	if (embeddedHost === undefined) Reflect.deleteProperty(globalThis, EMBEDDED_HOST_GLOBAL);
	else Reflect.set(globalThis, EMBEDDED_HOST_GLOBAL, embeddedHost);
	if (hostname === undefined) Reflect.deleteProperty(globalThis, "location");
	else Object.defineProperty(globalThis, "location", { value: { hostname }, configurable: true });
	try {
		run();
	} finally {
		if (previousEmbeddedHost) {
			Object.defineProperty(globalThis, EMBEDDED_HOST_GLOBAL, previousEmbeddedHost);
		} else {
			Reflect.deleteProperty(globalThis, EMBEDDED_HOST_GLOBAL);
		}
		if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
		else Reflect.deleteProperty(globalThis, "location");
	}
}

test("a native window uses the launcher's embedded-host signal", () => {
	withGlobals(true, "remote.example", () => expect(sharesHostFonts()).toBe(true));
	withGlobals(false, "localhost", () => expect(sharesHostFonts()).toBe(false));
});

test("a browser falls back to the loopback heuristic without a signal", () => {
	withGlobals(undefined, "localhost", () => expect(sharesHostFonts()).toBe(true));
	withGlobals(undefined, "127.0.0.1", () => expect(sharesHostFonts()).toBe(true));
	withGlobals(undefined, "remote.example", () => expect(sharesHostFonts()).toBe(false));
	withGlobals(undefined, undefined, () => expect(sharesHostFonts()).toBe(false));
});
