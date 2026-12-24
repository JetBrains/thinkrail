import type { HistoryScope, Project, Workspace } from "@thinkrail/contracts";

const SCOPE_ID: Readonly<Record<string, string | null>> = {
	chat: "sessionId",
	workspace: "workspaceId",
	project: "projectId",
	all: null,
} satisfies Record<HistoryScope["kind"], string | null>;

/** Refuses a scope that names anything but its own kind's id: access is checked on every id a request names. */
export function assertHistoryScope(scope: unknown): asserts scope is HistoryScope {
	if (typeof scope === "object" && scope !== null) {
		const { kind, ...ids } = scope as Record<string, unknown>;
		const id =
			typeof kind === "string" && Object.hasOwn(SCOPE_ID, kind) ? SCOPE_ID[kind] : undefined;
		const named = Object.keys(ids);
		if (id === null && named.length === 0) return;
		if (id && named.length === 1 && typeof ids[id] === "string") return;
	}
	throw new Error("Invalid history search scope.");
}

/** `hidden` names cwds the asking client may not learn of: they are out of every scope, whatever it names. */
export function buildHistoryScope(
	scope: HistoryScope,
	projects: Project[],
	workspacesByProject: (
		projectId: string,
	) => Array<Pick<Workspace, "id" | "projectId" | "worktreePath">>,
	hidden?: (cwd: string) => boolean,
): {
	filter: (cwd: string, sessionId: string) => boolean;
	labels: (cwd: string) => { workspaceId?: string; projectId?: string };
} {
	const pathMap = new Map<string, { workspaceId: string; projectId: string }>();
	const workspaceIdMap = new Map<string, string>();
	const projectIdMap = new Map<string, Set<string>>();

	for (const project of projects) {
		const workspaces = workspacesByProject(project.id);
		const pathSet = new Set<string>();
		for (const ws of workspaces) {
			pathMap.set(ws.worktreePath, {
				workspaceId: ws.id,
				projectId: ws.projectId,
			});
			workspaceIdMap.set(ws.id, ws.worktreePath);
			pathSet.add(ws.worktreePath);
		}
		projectIdMap.set(project.id, pathSet);
	}

	let filter: (cwd: string, sessionId: string) => boolean;

	if (scope.kind === "all") {
		filter = () => true;
	} else if (scope.kind === "chat") {
		filter = (_cwd: string, sessionId: string) => sessionId === scope.sessionId;
	} else if (scope.kind === "workspace") {
		const targetPath = workspaceIdMap.get(scope.workspaceId);
		if (targetPath === undefined) {
			filter = () => false;
		} else {
			filter = (cwd: string) => cwd === targetPath;
		}
	} else if (scope.kind === "project") {
		const pathSet = projectIdMap.get(scope.projectId);
		if (pathSet === undefined) {
			filter = () => false;
		} else {
			filter = (cwd: string) => pathSet.has(cwd);
		}
	} else {
		void (scope satisfies never);
		filter = () => false;
	}

	const labels = (cwd: string) => {
		const entry = pathMap.get(cwd);
		return entry ? { workspaceId: entry.workspaceId, projectId: entry.projectId } : {};
	};

	if (!hidden) return { filter, labels };
	const scoped = filter;
	return { filter: (cwd, sessionId) => !hidden(cwd) && scoped(cwd, sessionId), labels };
}
