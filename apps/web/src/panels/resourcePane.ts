import { VIEW_TOKEN_PREFIX, WORKSPACE_VIEW_ROUTE } from "@thinkrail/contracts";
import { useEffect, useRef } from "react";
import { useAppStore } from "../store";
import { getTransport } from "../transport";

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

/** The browser view of a file: with this principal's view token, so the opened page needs no cookie. */
export function resourceViewUrl(workspaceId: string, path: string): string {
	const token = useAppStore.getState().accessViewToken;
	const scope = token ? `${VIEW_TOKEN_PREFIX}${token}/` : "";
	return `${getTransport().httpBase()}${WORKSPACE_VIEW_ROUTE}${scope}${encodeURIComponent(workspaceId)}/${encodeResourcePath(path)}`;
}

export function isBrowserPage(path: string): boolean {
	return /\.x?html?$/i.test(path);
}

export function openInBrowser(workspaceId: string, path: string): void {
	window.open(resourceViewUrl(workspaceId, path), "_blank", "noopener,noreferrer");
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
