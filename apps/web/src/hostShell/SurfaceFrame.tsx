import {
	readSurfaceEnvelope,
	type ShellHost,
	type ShellMessage,
	type SurfaceMessage,
	shellEnvelope,
} from "@thinkrail/contracts";
import { cn } from "@thinkrail/ui/utils";
import { useEffect, useInsertionEffect, useRef, useState } from "react";
import { hostView } from "./views";

/** How the shell reaches one mounted surface. */
export interface SurfaceHandle {
	send(message: ShellMessage): void;
}

interface WebviewTag extends HTMLElement {
	webviewId: number | null;
	on(event: string, listener: (event: CustomEvent) => void): void;
	executeJavascript(js: string): void;
	toggleHidden(hidden?: boolean): void;
}

const WEBVIEW_TAG = "electrobun-webview";
const FILLS_AREA = "block size-full!";
const ONE_PIXEL_SHORT = "block h-[calc(100%-1px)]! w-full!";
const NATIVE_RESIZE_MS = 100;

/** Electrobun's nested native webview: present in the desktop's shell window only. */
export function hasNativeWebviews(): boolean {
	return typeof customElements !== "undefined" && customElements.get(WEBVIEW_TAG) !== undefined;
}

function originOf(url: unknown): string | null {
	if (typeof url !== "string") return null;
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
}

/** A script that hands one envelope to the surface's bridge; JSON is a JavaScript expression. */
function deliveryScript(envelope: unknown): string {
	const json = JSON.stringify(envelope)
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
	return `globalThis.__thinkrailShellReceive?.(${json});`;
}

interface SurfaceTarget {
	readonly kind: ShellHost["kind"];
	readonly name: string;
	readonly surfaceOrigin: string;
}

interface Mounted {
	readonly handle: SurfaceHandle;
	setVisible(visible: boolean): void;
	dispose(): void;
}

function mountWebview(
	container: HTMLElement,
	host: SurfaceTarget,
	url: string,
	preload: string | null,
	accept: (data: unknown, senderOrigin: string) => void,
): Mounted {
	const tag = document.createElement(WEBVIEW_TAG) as WebviewTag;
	tag.setAttribute("src", url);
	if (preload) tag.setAttribute("preload", preload);
	if (host.kind !== "local") tag.setAttribute("sandbox", "");
	tag.className = FILLS_AREA;
	let current = host.surfaceOrigin;
	const follow = (event: CustomEvent) => {
		current = originOf(event.detail) ?? current;
	};
	tag.on("did-navigate", follow);
	tag.on("dom-ready", follow);
	tag.on("host-message", (event) => accept(event.detail, current));
	let visible = true;
	let hiddenAt: string | null = null;
	let refit: ReturnType<typeof setTimeout> | undefined;
	const area = () => `${container.clientWidth}x${container.clientHeight}`;
	const settle = () => {
		tag.className = FILLS_AREA;
		hiddenAt = null;
	};
	const apply = () => {
		if (tag.webviewId === null) return;
		clearTimeout(refit);
		tag.toggleHidden(!visible);
		if (!visible) hiddenAt ??= area();
		else if (hiddenAt === null || hiddenAt === area()) settle();
		else {
			tag.className = ONE_PIXEL_SHORT;
			refit = setTimeout(settle, NATIVE_RESIZE_MS);
		}
	};
	const initialized = new MutationObserver(apply);
	initialized.observe(tag, { attributes: true, attributeFilter: ["id"] });
	container.append(tag);
	return {
		handle: {
			send: (message) =>
				tag.executeJavascript(deliveryScript(shellEnvelope(host.surfaceOrigin, message))),
		},
		setVisible: (next) => {
			visible = next;
			apply();
		},
		dispose: () => {
			initialized.disconnect();
			clearTimeout(refit);
			tag.remove();
		},
	};
}

function mountFrame(
	container: HTMLElement,
	host: SurfaceTarget,
	url: string,
	accept: (data: unknown, senderOrigin: string) => void,
): Mounted {
	const frame = document.createElement("iframe");
	frame.src = url;
	frame.title = host.name;
	frame.className = "block size-full border-0";
	const onMessage = (event: MessageEvent) => {
		if (event.source === frame.contentWindow) accept(event.data, event.origin);
	};
	window.addEventListener("message", onMessage);
	container.append(frame);
	return {
		handle: {
			send: (message) =>
				frame.contentWindow?.postMessage(
					shellEnvelope(host.surfaceOrigin, message),
					host.surfaceOrigin,
				),
		},
		setVisible: () => {},
		dispose: () => {
			window.removeEventListener("message", onMessage);
			frame.remove();
		},
	};
}

/** One host's surface, kept alive while hidden; its messages count only from its own origin (see the SPEC). */
export function SurfaceFrame({
	host,
	url,
	preload,
	visible,
	onMessage,
	onHandle,
}: {
	host: ShellHost & { surfaceOrigin: string };
	url: string;
	preload: string | null;
	visible: boolean;
	onMessage: (hostId: string, message: SurfaceMessage) => void;
	onHandle: (hostId: string, handle: SurfaceHandle | null) => void;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const mountedRef = useRef<Mounted | null>(null);
	const onMessageRef = useRef(onMessage);
	const visibleRef = useRef(visible);
	useInsertionEffect(() => {
		onMessageRef.current = onMessage;
		visibleRef.current = visible;
	});
	const { hostId, kind, name, surfaceOrigin } = host;
	const loadedRef = useRef(false);
	const [attempt, setAttempt] = useState(0);
	const connected = host.status === "connected";
	useEffect(() => {
		if (connected) return;
		return () => {
			if (!loadedRef.current) setAttempt((current) => current + 1);
		};
	}, [connected]);
	useEffect(() => {
		const container = containerRef.current;
		loadedRef.current = false;
		if (!container) return;
		const target: SurfaceTarget = { kind, name, surfaceOrigin };
		const accept = (data: unknown, senderOrigin: string) => {
			const message = readSurfaceEnvelope(data, senderOrigin, surfaceOrigin);
			if (!message) return;
			loadedRef.current = true;
			onMessageRef.current(hostId, message);
		};
		const route = hostView(hostId)?.route;
		const page = route && !url.includes("#") ? `${url}${route}` : url;
		const mounted = hasNativeWebviews()
			? mountWebview(container, target, page, preload, accept)
			: mountFrame(container, target, page, accept);
		mountedRef.current = mounted;
		mounted.setVisible(visibleRef.current);
		onHandle(hostId, mounted.handle);
		return () => {
			mountedRef.current = null;
			onHandle(hostId, null);
			mounted.dispose();
		};
	}, [hostId, kind, name, surfaceOrigin, url, preload, attempt, onHandle]);
	useEffect(() => {
		mountedRef.current?.setVisible(visible);
	}, [visible]);
	return (
		<div
			ref={containerRef}
			data-testid="host-surface"
			data-host-id={hostId}
			data-visible={visible}
			aria-hidden={!visible || undefined}
			className={cn("absolute inset-0", visible ? "" : "pointer-events-none invisible")}
		/>
	);
}
