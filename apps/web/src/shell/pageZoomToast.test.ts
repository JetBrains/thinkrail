import { afterEach, expect, test } from "bun:test";
import type {
	NativePageZoomAction,
	NativePageZoomBridge,
	NativePageZoomRequestSource,
	NativePageZoomSource,
} from "@thinkrail/contracts";
import { useAppStore } from "../store";
import { installPageZoomToast, toastsPageZoom } from "./pageZoomToast";

type Listener = (zoom: number, source: NativePageZoomSource) => void;

afterEach(() => {
	useAppStore.setState({ toasts: [] });
});

function fakeBridge() {
	const listeners = new Set<Listener>();
	const requests: [NativePageZoomAction, NativePageZoomRequestSource | undefined][] = [];
	const bridge: NativePageZoomBridge = {
		request: (action, source) => {
			requests.push([action, source]);
		},
		current: () => null,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
	const emit = (zoom: number, source: NativePageZoomSource) => {
		for (const listener of listeners) listener(zoom, source);
	};
	return { bridge, emit, requests, listeners };
}

test("only keyboard, pinch and palette zooms are toasted", () => {
	expect(toastsPageZoom("shortcut")).toBe(true);
	expect(toastsPageZoom("wheel")).toBe(true);
	expect(toastsPageZoom("gesture")).toBe(true);
	expect(toastsPageZoom("palette")).toBe(true);
	expect(toastsPageZoom("settings")).toBe(false);
	expect(toastsPageZoom("restore")).toBe(false);
});

test("a zoom step shows one short toast that the next step replaces, with a Reset that leaves no toast", () => {
	const { bridge, emit, requests, listeners } = fakeBridge();
	const uninstall = installPageZoomToast(bridge);

	emit(0.9, "shortcut");
	const [first] = useAppStore.getState().toasts;
	expect(first).toMatchObject({
		variant: "info",
		message: "Zoom 90%",
		durationMs: 2000,
		action: { label: "Reset" },
	});

	emit(0.873, "gesture");
	emit(1.1, "settings");
	emit(1, "restore");
	const toasts = useAppStore.getState().toasts;
	expect(toasts).toHaveLength(1);
	expect(toasts[0]?.message).toBe("Zoom 87%");
	expect(toasts[0]?.id).not.toBe(first?.id);

	toasts[0]?.action?.onClick();
	expect(requests).toEqual([["reset", "settings"]]);

	uninstall();
	expect(listeners.size).toBe(0);
});

test("a browser without the bridge installs nothing", () => {
	const uninstall = installPageZoomToast(null);
	uninstall();
	expect(useAppStore.getState().toasts).toEqual([]);
});
