import type { NativePageZoomBridge, NativePageZoomSource } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { readNativePageZoomBridge } from "../lib";
import { useAppStore } from "../store";

const PAGE_ZOOM_TOAST_SLOT = "page-zoom";
const PAGE_ZOOM_TOAST_MS = 2_000;
const TOASTED_SOURCES: ReadonlySet<NativePageZoomSource> = new Set([
	"shortcut",
	"wheel",
	"gesture",
	"palette",
]);

export function toastsPageZoom(source: NativePageZoomSource): boolean {
	return TOASTED_SOURCES.has(source);
}

export function installPageZoomToast(bridge = readNativePageZoomBridge()): () => void {
	if (!bridge) return () => {};
	return bridge.subscribe((zoom, source) => {
		if (toastsPageZoom(source)) showPageZoomToast(bridge, zoom);
	});
}

function showPageZoomToast(bridge: NativePageZoomBridge, zoom: number): void {
	useAppStore.getState().pushToast({
		variant: "info",
		message: t("shell.pageZoom.toast", { percent: Math.round(zoom * 100) }),
		durationMs: PAGE_ZOOM_TOAST_MS,
		slot: PAGE_ZOOM_TOAST_SLOT,
		action: {
			label: t("shell.pageZoom.reset"),
			onClick: () => bridge.request("reset", "settings"),
		},
	});
}
