import type { SurfaceMessage, SurfaceOverview } from "@thinkrail/contracts";
import { useSyncExternalStore } from "react";

/** What a host's surface last told the shell. */
export interface HostView {
	readonly overview?: SurfaceOverview;
	readonly route?: string;
}

const views = new Map<string, HostView>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, HostView> = new Map();

export function recordSurfaceMessage(
	hostId: string,
	message: Extract<SurfaceMessage, { type: "overview" | "route" }>,
): void {
	const view = views.get(hostId) ?? {};
	views.set(
		hostId,
		message.type === "overview"
			? { ...view, overview: message.overview }
			: { ...view, route: message.route },
	);
	snapshot = new Map(views);
	for (const listener of listeners) listener();
}

export function hostView(hostId: string): HostView | undefined {
	return views.get(hostId);
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useHostViews(): ReadonlyMap<string, HostView> {
	return useSyncExternalStore(subscribe, () => snapshot);
}
