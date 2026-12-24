import {
	type NativeSurfaceBridge,
	readShellEnvelope,
	type SurfaceMessage,
	surfaceEnvelope,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { useAppStore } from "../store";
import { surfaceOverview, unlistedSelectedProject } from "./overview";

const SURFACE_GLOBAL = "__THINKRAIL_NATIVE_SURFACE__";
const POST_THROTTLE_MS = 250;

/** The bridge the desktop installs in a host's surface, or null in a plain browser tab. */
export function hostSurfaceBridge(): NativeSurfaceBridge | null {
	const value: unknown = Reflect.get(globalThis, SURFACE_GLOBAL);
	if (typeof value !== "object" || value === null) return null;
	return typeof Reflect.get(value, "shellOrigin") === "string" &&
		typeof Reflect.get(value, "post") === "function" &&
		typeof Reflect.get(value, "subscribe") === "function"
		? (value as NativeSurfaceBridge)
		: null;
}

const surface = hostSurfaceBridge() !== null;

/** Whether this page is one host's surface in the desktop's shell, whose tree shows the projects. */
export function isHostSurface(): boolean {
	return surface;
}

/** Sends the shell this host's overview and route, and follows its `navigate` (see the SPEC). */
export function startHostSurface(
	loadWorkspaces: (projectId: string) => Promise<unknown>,
): () => void {
	const bridge = hostSurfaceBridge();
	if (!bridge) return () => {};
	const self = location.origin;
	const sent = { overview: "", route: "" };
	let timer: ReturnType<typeof setTimeout> | undefined;
	const send = (message: SurfaceMessage) => bridge.post(surfaceEnvelope(self, message));
	const flush = () => {
		timer = undefined;
		const overview = surfaceOverview(useAppStore.getState(), t);
		const text = JSON.stringify(overview);
		if (text !== sent.overview) {
			sent.overview = text;
			send({ type: "overview", overview });
		}
		const route = location.hash;
		if (route.startsWith("#/v1") && route !== sent.route) {
			sent.route = route;
			send({ type: "route", route });
		}
	};
	const requested = new Set<string>();
	const loadSelected = () => {
		const projectId = unlistedSelectedProject(useAppStore.getState());
		if (projectId === undefined || requested.has(projectId)) return;
		requested.add(projectId);
		loadWorkspaces(projectId).catch(() => requested.delete(projectId));
	};
	const schedule = () => {
		loadSelected();
		timer ??= setTimeout(flush, POST_THROTTLE_MS);
	};
	const unsubscribeStore = useAppStore.subscribe(schedule);
	const unsubscribeShell = bridge.subscribe((data, senderOrigin) => {
		const message = readShellEnvelope(data, senderOrigin, bridge.shellOrigin, self);
		if (message?.type === "navigate" && location.hash !== message.route) {
			location.hash = message.route;
		}
	});
	window.addEventListener("hashchange", schedule);
	schedule();
	return () => {
		if (timer !== undefined) clearTimeout(timer);
		unsubscribeStore();
		unsubscribeShell();
		window.removeEventListener("hashchange", schedule);
	};
}
