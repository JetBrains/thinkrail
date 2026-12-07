import type {
	NativePageZoomAction,
	NativePageZoomBridge,
	NativePageZoomRequestSource,
	NativePageZoomSource,
} from "@thinkrail/contracts";

export type PageZoomAction = NativePageZoomAction;
export type PageZoomRequestSource = NativePageZoomRequestSource;
export type PageZoomSource = NativePageZoomSource;

export type PageZoomGesture =
	| { phase: "start" }
	| { phase: "change"; scale: number }
	| { phase: "end" };

type PageZoomShortcutEvent = Readonly<
	Pick<KeyboardEvent, "altKey" | "ctrlKey" | "defaultPrevented" | "key" | "metaKey">
> &
	Pick<KeyboardEvent, "preventDefault">;

const APPLE_PLATFORM = /Mac|iPhone|iPad|iPod/;
const PAGE_ZOOM_MIN = 0.5;
const PAGE_ZOOM_MAX = 2;
const PAGE_ZOOM_FACTORS = [
	PAGE_ZOOM_MIN,
	0.67,
	0.8,
	0.9,
	1,
	1.1,
	1.25,
	1.5,
	1.75,
	PAGE_ZOOM_MAX,
] as const;
const PAGE_ZOOM_TOLERANCE = 0.001;

export function clampPageZoom(zoom: number): number {
	return Math.min(PAGE_ZOOM_MAX, Math.max(PAGE_ZOOM_MIN, zoom));
}

function pageZoomActionForShortcut(
	event: PageZoomShortcutEvent,
	platform: string,
): PageZoomAction | null {
	const hasPlatformModifier = APPLE_PLATFORM.test(platform)
		? event.metaKey && !event.ctrlKey
		: event.ctrlKey && !event.metaKey;
	if (!hasPlatformModifier || event.altKey) return null;
	if (event.key === "+" || event.key === "=") return "in";
	if (event.key === "-") return "out";
	return event.key === "0" ? "reset" : null;
}

const WHEEL_NOTCH_PX = 50;
const WHEEL_STEP_PX = 100;
const WHEEL_LINE_PX = 16;

type PageZoomWheelEvent = Readonly<
	Pick<WheelEvent, "altKey" | "ctrlKey" | "defaultPrevented" | "deltaMode" | "deltaY" | "metaKey">
> &
	Pick<WheelEvent, "preventDefault">;

export function createPageZoomWheel(
	platform: string,
	request: (action: "in" | "out") => void,
): (event: PageZoomWheelEvent) => void {
	if (APPLE_PLATFORM.test(platform)) return () => {};
	let pending = 0;
	return (event) => {
		if (event.defaultPrevented || !event.ctrlKey || event.metaKey || event.altKey) return;
		event.preventDefault();
		const delta =
			event.deltaMode === 1
				? event.deltaY * WHEEL_LINE_PX
				: event.deltaMode === 2
					? event.deltaY * WHEEL_STEP_PX
					: event.deltaY;
		if (delta === 0) return;
		if (Math.abs(delta) >= WHEEL_NOTCH_PX) {
			pending = 0;
			request(delta < 0 ? "in" : "out");
			return;
		}
		if (Math.sign(delta) !== Math.sign(pending)) pending = 0;
		pending += delta;
		if (Math.abs(pending) < WHEEL_STEP_PX) return;
		request(pending < 0 ? "in" : "out");
		pending = 0;
	};
}

export function handlePageZoomShortcut(
	event: PageZoomShortcutEvent,
	platform: string,
	request: (action: PageZoomAction) => void,
): void {
	if (event.defaultPrevented) return;
	const action = pageZoomActionForShortcut(event, platform);
	if (!action) return;
	event.preventDefault();
	request(action);
}

export function createPageZoomBridge(
	request: (action: PageZoomAction, source: PageZoomRequestSource) => void,
): { bridge: NativePageZoomBridge; publish(zoom: number, source: PageZoomSource): void } {
	let current: number | null = null;
	const listeners = new Set<(zoom: number, source: PageZoomSource) => void>();
	return {
		bridge: Object.freeze({
			request: (action: PageZoomAction, source: PageZoomRequestSource = "palette") =>
				request(action, source),
			current: () => current,
			subscribe: (listener: (zoom: number, source: PageZoomSource) => void) => {
				listeners.add(listener);
				return () => {
					listeners.delete(listener);
				};
			},
		}),
		publish: (zoom, source) => {
			current = zoom;
			for (const listener of listeners) listener(zoom, source);
		},
	};
}

export function installPageZoomGestures(
	target: EventTarget,
	platform: string,
	request: (gesture: PageZoomGesture) => void,
): void {
	if (!APPLE_PLATFORM.test(platform)) return;
	let active = false;
	target.addEventListener(
		"gesturestart",
		(event) => {
			if (event.defaultPrevented) return;
			active = true;
			event.preventDefault();
			request({ phase: "start" });
		},
		{ passive: false },
	);
	target.addEventListener(
		"gesturechange",
		(event) => {
			if (!active || event.defaultPrevented) return;
			const scale: unknown = Reflect.get(event, "scale");
			if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) return;
			event.preventDefault();
			request({ phase: "change", scale });
		},
		{ passive: false },
	);
	target.addEventListener(
		"gestureend",
		(event) => {
			if (!active) return;
			active = false;
			event.preventDefault();
			request({ phase: "end" });
		},
		{ passive: false },
	);
}

export function createPageZoomGestureHandler(port: {
	getPageZoom(): number;
	setPageZoom(zoom: number): void;
	settle(zoom: number): void;
}): (gesture: PageZoomGesture) => void {
	let start: number | null = null;
	let last: number | null = null;
	return (gesture) => {
		if (gesture.phase === "start") {
			start = port.getPageZoom();
			last = null;
			return;
		}
		if (gesture.phase === "end") {
			if (last !== null) port.settle(last);
			start = null;
			last = null;
			return;
		}
		if (start === null) return;
		last = pageZoomForGesture(start, gesture.scale);
		port.setPageZoom(last);
	};
}

export function pageZoomForGesture(start: number, scale: number): number {
	if (!Number.isFinite(scale) || scale <= 0) return start;
	return clampPageZoom(start * scale);
}

export function nextPageZoom(current: number, action: PageZoomAction): number {
	if (action === "reset") return 1;
	const next =
		action === "in"
			? PAGE_ZOOM_FACTORS.find((factor) => factor > current + PAGE_ZOOM_TOLERANCE)
			: PAGE_ZOOM_FACTORS.findLast((factor) => factor < current - PAGE_ZOOM_TOLERANCE);
	return next ?? current;
}
