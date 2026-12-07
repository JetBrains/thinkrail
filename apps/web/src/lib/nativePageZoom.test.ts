import { afterEach, expect, test } from "bun:test";
import type { NativePageZoomBridge } from "@thinkrail/contracts";
import { getNativePageZoomBridge, readNativePageZoomBridge } from "./nativePageZoom";

const bridge = (): NativePageZoomBridge =>
	Object.freeze({ request: () => {}, current: () => null, subscribe: () => () => {} });

afterEach(() => {
	Reflect.deleteProperty(globalThis, "__THINKRAIL_NATIVE_PAGE_ZOOM__");
});

test("getNativePageZoomBridge accepts only an object with request, current and subscribe functions", () => {
	expect(getNativePageZoomBridge(undefined)).toBeNull();
	expect(getNativePageZoomBridge({})).toBeNull();
	expect(getNativePageZoomBridge({ request: () => {} })).toBeNull();
	expect(getNativePageZoomBridge({ ...bridge(), subscribe: "on" })).toBeNull();
	const complete = bridge();
	expect(getNativePageZoomBridge(complete)).toBe(complete);
});

test("readNativePageZoomBridge finds the preload's global and nothing in a browser", () => {
	expect(readNativePageZoomBridge()).toBeNull();
	const installed = bridge();
	Reflect.set(globalThis, "__THINKRAIL_NATIVE_PAGE_ZOOM__", installed);
	expect(readNativePageZoomBridge()).toBe(installed);
});
