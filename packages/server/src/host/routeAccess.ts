import {
	CHAT_ATTACHMENT_WORKSPACE_PARAM,
	CHAT_ATTACHMENTS_ROUTE,
	EXTENSION_ASSETS_ROUTE,
	IMAGES_ROUTE,
	type MethodAccess,
	SPEECH_SOCKET_ROUTE,
	USER_FONTS_ROUTE,
	WORKSPACE_VIEW_ROUTE,
} from "@thinkrail/contracts";
import type { AccessResource } from "../access";
import { BLOB_PREFIX, FILES_PREFIX, viewTokenOf } from "./fileRoutes";

export interface RouteAccess {
	readonly access: MethodAccess;
	readonly resources: readonly AccessResource[];
	/** Named no resource, any live grant at `access` admits it: the route reveals no project, workspace or chat. */
	readonly shared?: true;
}

function firstSegment(
	pathname: string,
	prefix: string,
	kind: AccessResource["kind"],
): AccessResource[] {
	const segment = pathname.slice(prefix.length).split("/", 1)[0] ?? "";
	try {
		const id = decodeURIComponent(segment);
		return id === "" ? [] : [{ kind, id }];
	} catch {
		return [];
	}
}

const workspaceSegment = (pathname: string, prefix: string): AccessResource[] =>
	firstSegment(pathname, prefix, "workspace");

const isRead = (method: string): boolean => method === "GET" || method === "HEAD";

/** What an HTTP request or side socket needs from its principal, or `null` for a public route. */
export function routeAccess(url: URL, method: string): RouteAccess | null {
	const { pathname } = url;
	const read = isRead(method);
	if (pathname === SPEECH_SOCKET_ROUTE) return { access: "write", resources: [] };
	if (pathname.startsWith(FILES_PREFIX)) {
		return { access: "read", resources: workspaceSegment(pathname, FILES_PREFIX) };
	}
	if (pathname.startsWith(BLOB_PREFIX)) {
		return { access: "read", resources: workspaceSegment(pathname, BLOB_PREFIX) };
	}
	if (pathname.startsWith(WORKSPACE_VIEW_ROUTE)) {
		const plain = viewTokenOf(pathname)?.pathname ?? pathname;
		return { access: "read", resources: workspaceSegment(plain, WORKSPACE_VIEW_ROUTE) };
	}
	if (pathname.startsWith(CHAT_ATTACHMENTS_ROUTE)) {
		const workspaceId = url.searchParams.get(CHAT_ATTACHMENT_WORKSPACE_PARAM);
		return {
			access: "write",
			resources: workspaceId ? [{ kind: "workspace", id: workspaceId }] : [],
		};
	}
	if (pathname.startsWith(USER_FONTS_ROUTE)) {
		return read
			? { access: "read", resources: [], shared: true }
			: { access: "admin", resources: [] };
	}
	if (pathname.startsWith(IMAGES_ROUTE)) {
		return { access: "read", resources: firstSegment(pathname, IMAGES_ROUTE, "session") };
	}
	if (pathname.startsWith(EXTENSION_ASSETS_ROUTE))
		return { access: "read", resources: [], shared: true };
	return null;
}
