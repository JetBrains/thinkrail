import type { NativePageZoomBridge } from "@thinkrail/contracts";

const NATIVE_PAGE_ZOOM_GLOBAL = "__THINKRAIL_NATIVE_PAGE_ZOOM__";
const BRIDGE_MEMBERS = ["request", "current", "subscribe"] as const;

export function getNativePageZoomBridge(value: unknown): NativePageZoomBridge | null {
	if (typeof value !== "object" || value === null) return null;
	return BRIDGE_MEMBERS.every((member) => typeof Reflect.get(value, member) === "function")
		? (value as NativePageZoomBridge)
		: null;
}

export function readNativePageZoomBridge(): NativePageZoomBridge | null {
	return getNativePageZoomBridge(Reflect.get(globalThis, NATIVE_PAGE_ZOOM_GLOBAL));
}
