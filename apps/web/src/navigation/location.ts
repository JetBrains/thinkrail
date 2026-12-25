export type NavigationLocation =
	| { kind: "main" }
	| { kind: "project"; projectId: string }
	| { kind: "workspace"; projectId: string; workspaceId: string }
	| { kind: "chat"; projectId: string; workspaceId: string; sessionId: string };

export const MAIN_LOCATION: NavigationLocation = { kind: "main" };

function decodeSegment(segment: string | undefined): string | null {
	if (!segment) return null;
	try {
		return decodeURIComponent(segment);
	} catch {
		return null;
	}
}

export function serializeLocation(location: NavigationLocation): string {
	switch (location.kind) {
		case "main":
			return "#/v1";
		case "project":
			return `#/v1/projects/${encodeURIComponent(location.projectId)}`;
		case "workspace":
			return `#/v1/projects/${encodeURIComponent(location.projectId)}/workspaces/${encodeURIComponent(location.workspaceId)}`;
		case "chat":
			return `#/v1/projects/${encodeURIComponent(location.projectId)}/workspaces/${encodeURIComponent(location.workspaceId)}/chats/${encodeURIComponent(location.sessionId)}`;
	}
}

export function parseFragment(fragment: string): NavigationLocation {
	const raw = fragment.startsWith("#") ? fragment.slice(1) : fragment;
	if (raw === "" || raw === "/v1") return MAIN_LOCATION;
	const segments = raw.split("/");
	if (segments[0] !== "" || segments[1] !== "v1") return MAIN_LOCATION;
	if (segments[2] !== "projects") return MAIN_LOCATION;
	const projectId = decodeSegment(segments[3]);
	if (!projectId) return MAIN_LOCATION;
	if (segments.length === 4) return { kind: "project", projectId };
	if (segments[4] !== "workspaces") return MAIN_LOCATION;
	const workspaceId = decodeSegment(segments[5]);
	if (!workspaceId) return MAIN_LOCATION;
	if (segments.length === 6) return { kind: "workspace", projectId, workspaceId };
	if (segments[6] !== "chats" || segments.length !== 8) return MAIN_LOCATION;
	const sessionId = decodeSegment(segments[7]);
	if (!sessionId) return MAIN_LOCATION;
	return { kind: "chat", projectId, workspaceId, sessionId };
}
