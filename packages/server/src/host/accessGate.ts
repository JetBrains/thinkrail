import {
	AccessDeniedError,
	authorizeAccess,
	type Principal,
	type ResourceLocator,
} from "../access";
import { extUiSessionId, getSessionWorkspaceId } from "../agent";
import { terminalWorkspaceId } from "../terminal";
import { getWorkspace } from "../workspaces";
import { routeAccess } from "./routeAccess";

/** Places a resource in the host's live state, for grants scoped to a project or workspace. */
export const resourceLocator: ResourceLocator = {
	projectOfWorkspace: (workspaceId) => {
		try {
			return getWorkspace(workspaceId).projectId;
		} catch {
			return undefined;
		}
	},
	workspaceOfSession: getSessionWorkspaceId,
	workspaceOfTerminal: terminalWorkspaceId,
	sessionOfDialog: extUiSessionId,
};

/** Whether the principal's grants let it read the session, as a `read` request naming it is checked. */
export function canReadSession(principal: Principal, sessionId: string): boolean {
	try {
		authorizeAccess(principal, "read", [{ kind: "session", id: sessionId }], resourceLocator);
		return true;
	} catch (error) {
		if (error instanceof AccessDeniedError) return false;
		throw error;
	}
}

/** A 403 for an HTTP request or side socket the principal may not make, or `null` to serve it. */
export function refusedRoute(principal: Principal, url: URL, method: string): Response | null {
	const route = routeAccess(url, method);
	if (!route) return null;
	try {
		authorizeAccess(principal, route.access, route.resources, resourceLocator);
		return null;
	} catch (error) {
		if (!(error instanceof AccessDeniedError)) throw error;
		return new Response("forbidden", {
			status: 403,
			headers: { "Content-Type": "text/plain", "X-Content-Type-Options": "nosniff" },
		});
	}
}
