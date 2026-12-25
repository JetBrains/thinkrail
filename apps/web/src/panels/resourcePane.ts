import {
	ACCESS_PROTOCOL_VERSION,
	VIEW_TOKEN_PREFIX,
	WORKSPACE_VIEW_ROUTE,
} from "@thinkrail/contracts";
import { useEffect, useRef } from "react";
import { useAppStore } from "../store";
import { getTransport } from "../transport";

const VIEW_TOKEN_MARGIN_MS = 60_000;

export const FILES_ROUTE = "/files";
export const BLOB_ROUTE = "/blob";

function encodeResourcePath(path: string): string {
	return path.split("/").map(encodeURIComponent).join("/");
}

export function resourceBytesUrl(workspaceId: string, path: string, oid?: string | null): string {
	const base = getTransport().httpBase();
	const workspace = encodeURIComponent(workspaceId);
	return oid
		? `${base}${BLOB_ROUTE}/${workspace}/${encodeURIComponent(oid)}/${encodeResourcePath(path)}`
		: `${base}${FILES_ROUTE}/${workspace}/${encodeResourcePath(path)}`;
}

/** The browser view of a file: with a view token, so the opened page needs no cookie. */
function resourceViewUrl(workspaceId: string, path: string, token: string | null): string {
	const scope = token ? `${VIEW_TOKEN_PREFIX}${token}/` : "";
	return `${getTransport().httpBase()}${WORKSPACE_VIEW_ROUTE}${scope}${encodeURIComponent(workspaceId)}/${encodeResourcePath(path)}`;
}

/** A view token reads the folder of the page it was asked for, so one serves every page in that folder. */
function viewTokenKey(workspaceId: string, path: string): string {
	const slash = path.lastIndexOf("/");
	return `${workspaceId}/${slash === -1 ? "" : path.slice(0, slash)}`;
}

const lives = (expiresAt: number): boolean => expiresAt - VIEW_TOKEN_MARGIN_MS > Date.now();

function heldViewToken(workspaceId: string, path: string): string | null {
	const held = useAppStore.getState().viewTokens[viewTokenKey(workspaceId, path)];
	return held && lives(held.expiresAt) ? held.token : null;
}

const viewTokenRequests = new Map<string, Promise<string | null>>();
const viewTokenMintedAt = new Map<string, number>();

/** A live view token for the folder of `path`, asked of the host when none is held; null before v149. */
function viewToken(workspaceId: string, path: string): Promise<string | null> {
	const held = heldViewToken(workspaceId, path);
	if (held) return Promise.resolve(held);
	if ((useAppStore.getState().protocolVersion ?? 0) < ACCESS_PROTOCOL_VERSION) {
		return Promise.resolve(null);
	}
	const key = viewTokenKey(workspaceId, path);
	const pending = viewTokenRequests.get(key);
	if (pending) return pending;
	const request = getTransport()
		.request("access.viewToken", { workspaceId, path })
		.then((minted) => {
			viewTokenMintedAt.set(key, Date.now());
			useAppStore.getState().installViewToken(key, minted);
			return minted.token;
		})
		.finally(() => viewTokenRequests.delete(key));
	viewTokenRequests.set(key, request);
	return request;
}

/** How long until a preview asks for its next token: never at once after one arrived, which a browser clock ahead of the host's may show as expired. */
function viewTokenWait(key: string, expiresAt: number | undefined): number {
	if (expiresAt === undefined) return 0;
	const earliest = (viewTokenMintedAt.get(key) ?? 0) + VIEW_TOKEN_MARGIN_MS;
	return Math.max(0, Math.max(expiresAt - VIEW_TOKEN_MARGIN_MS, earliest) - Date.now());
}

/** Holds a view token for the folder of `path` while its preview is open, asking again as it expires. */
export function useViewToken(workspaceId: string, path: string, enabled: boolean): void {
	const held = useAppStore((s) => s.viewTokens[viewTokenKey(workspaceId, path)]);
	useEffect(() => {
		if (!enabled) return;
		const timer = setTimeout(
			() => void viewToken(workspaceId, path).catch(() => {}),
			viewTokenWait(viewTokenKey(workspaceId, path), held?.expiresAt),
		);
		return () => clearTimeout(timer);
	}, [workspaceId, path, enabled, held]);
}

export function isBrowserPage(path: string): boolean {
	return /\.x?html?$/i.test(path);
}

const openView = (url: string): void => {
	window.open(url, "_blank", "noopener,noreferrer");
};

/** Opens the page in a browser tab, at once with a held view token, else once the host mints one. */
export function openInBrowser(workspaceId: string, path: string): void {
	const held = heldViewToken(workspaceId, path);
	if (held) {
		openView(resourceViewUrl(workspaceId, path, held));
		return;
	}
	void viewToken(workspaceId, path).then(
		(token) => openView(resourceViewUrl(workspaceId, path, token)),
		() => openView(resourceViewUrl(workspaceId, path, null)),
	);
}

export function useResetViewStateOnImplementationChange(
	workspaceId: string,
	tabId: string,
	implementationKey: string,
): void {
	const previousRef = useRef({ workspaceId, tabId, implementationKey });
	useEffect(() => {
		const previous = previousRef.current;
		previousRef.current = { workspaceId, tabId, implementationKey };
		if (
			previous.workspaceId === workspaceId &&
			previous.tabId === tabId &&
			previous.implementationKey !== implementationKey
		) {
			useAppStore.getState().setTabViewState(workspaceId, tabId, undefined);
		}
	}, [workspaceId, tabId, implementationKey]);
}
