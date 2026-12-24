import { installExternalNavigation, windowNavigationRules } from "./externalNavigation";
import { deliveryScript, SURFACE_RPC_RECEIVER, surfaceRpcPacket } from "./surfaceSeed";

type Listener = (event: { data: { detail: unknown } }) => void;

export type SurfaceEvents = Parameters<typeof installExternalNavigation>[0];

/** The slice of an Electrobun `BrowserView` a surface needs: tag-created views are full views. */
export interface SurfaceView {
	readonly id: number;
	readonly url: string | null;
	readonly hostWebviewId?: number | undefined;
	readonly sandbox: boolean;
	readonly isRemoved: boolean;
	rpc?: unknown;
	createTransport(): RpcTransport;
	executeJavascript(js: string): void;
	setNavigationRules(rules: string[]): void;
	setPageZoom(zoom: number): void;
	getPageZoom(): number;
	on(name: "dom-ready", handler: (event: unknown) => void): void;
	remove(): void;
}

export interface RpcTransport {
	send?: (message: unknown) => void | PromiseLike<void>;
	registerHandler?: (handler: (message: unknown) => void) => void;
}

export interface SurfaceRpcLike {
	setTransport(transport: RpcTransport): void;
}

/** One host's surface: the nested webview the shell made for it and the RPC bound to that view. */
export interface Surface<R extends SurfaceRpcLike> {
	readonly hostId: string;
	readonly origin: string;
	readonly local: boolean;
	readonly view: SurfaceView;
	readonly rpc: R;
}

export interface SurfaceBinding {
	readonly hostId: string;
	readonly local: boolean;
}

export interface SurfacesOptions<R extends SurfaceRpcLike> {
	readonly events: SurfaceEvents;
	/** The shell window's own webview: the only one whose tags may become surfaces. */
	shellViewId(): number;
	/** Which host serves `origin`; null for any origin the desktop did not give a surface. */
	hostFor(origin: string): SurfaceBinding | null;
	createRpc(binding: SurfaceBinding, view: SurfaceView): R;
	activeHostId(): string;
	openExternal(url: string): void;
	onReady(surface: Surface<R>): void;
}

function originOf(url: string | null): string | null {
	if (!url) return null;
	try {
		const parsed = new URL(url);
		return parsed.protocol === "http:" ? parsed.origin : null;
	} catch {
		return null;
	}
}

/** Binds the shell's nested webviews to their hosts, refusing any other (desktop SPEC § Hosts and surfaces). */
export function createSurfaces<R extends SurfaceRpcLike>(options: SurfacesOptions<R>) {
	const surfaces = new Map<string, Surface<R> & { dispose(): void }>();

	const bind = (view: SurfaceView): void => {
		const origin = originOf(view.url);
		const binding = origin ? options.hostFor(origin) : null;
		if (
			!origin ||
			!binding ||
			view.hostWebviewId !== options.shellViewId() ||
			(!binding.local && !view.sandbox)
		) {
			view.remove();
			return;
		}
		view.setNavigationRules(windowNavigationRules(origin));
		const rpc = options.createRpc(binding, view);
		const cleanups: (() => void)[] = [];
		if (view.sandbox) {
			let handler: ((message: unknown) => void) | undefined;
			rpc.setTransport({
				send: (message) => view.executeJavascript(deliveryScript(SURFACE_RPC_RECEIVER, message)),
				registerHandler: (next) => {
					handler = next;
				},
			});
			const name = `host-message-${view.id}`;
			const onMessage: Listener = (event) => {
				const packet = surfaceRpcPacket(event.data.detail);
				if (packet !== undefined) handler?.(packet);
			};
			options.events.on(name, onMessage);
			cleanups.push(() => options.events.off(name, onMessage));
		} else {
			rpc.setTransport(view.createTransport());
			view.rpc = rpc;
		}
		cleanups.push(
			installExternalNavigation(options.events, view.id, origin, (url) => {
				if (options.activeHostId() === binding.hostId) options.openExternal(url);
			}),
		);
		const surface = {
			hostId: binding.hostId,
			origin,
			local: binding.local,
			view,
			rpc,
			dispose: () => {
				for (const cleanup of cleanups.splice(0)) cleanup();
			},
		};
		surfaces.get(binding.hostId)?.dispose();
		surfaces.set(binding.hostId, surface);
		view.on("dom-ready", () => {
			if (surfaces.get(binding.hostId) === surface) options.onReady(surface);
		});
	};

	const live = (): (Surface<R> & { dispose(): void })[] => {
		for (const [hostId, surface] of surfaces) {
			if (surface.view.isRemoved) {
				surface.dispose();
				surfaces.delete(hostId);
			}
		}
		return [...surfaces.values()];
	};

	return {
		bind,
		all: (): Surface<R>[] => live(),
		get: (hostId: string): Surface<R> | undefined => live().find((one) => one.hostId === hostId),
		active: (): Surface<R> | undefined =>
			live().find((one) => one.hostId === options.activeHostId()),
	};
}
