import {
	SURFACE_OVERVIEW_LIMITS,
	type SurfaceAttention,
	type SurfaceOverview,
} from "@thinkrail/contracts";
import type { Translator } from "@thinkrail/locales/react";
import {
	selectProjectIsRunning,
	selectProjectNeedsAttention,
	selectRepoProjects,
	selectWorkspaceIsRunning,
	selectWorkspaceNeedsAttention,
	type useAppStore,
	workspaceName,
} from "../store";

type OverviewState = Pick<
	ReturnType<typeof useAppStore.getState>,
	| "status"
	| "projects"
	| "workspaces"
	| "sessionStateByWorkspace"
	| "selectedProjectId"
	| "activeWorkspaceId"
>;

const clip = (text: string) => text.slice(0, SURFACE_OVERVIEW_LIMITS.name) || "-";

function attention(needs: boolean, running: boolean): SurfaceAttention {
	return needs ? "attention" : running ? "running" : "none";
}

/** The selected project whose workspaces the store has not loaded: the surface has no project tree to load them. */
export function unlistedSelectedProject(state: OverviewState): string | undefined {
	const { selectedProjectId } = state;
	if (state.status !== "connected" || !selectedProjectId) return undefined;
	const listed = selectRepoProjects(state).some((project) => project.id === selectedProjectId);
	return listed && !state.workspaces[selectedProjectId] ? selectedProjectId : undefined;
}

/** What the shell's tree shows of this host: its projects, the workspaces it knows of, and their markers. */
export function surfaceOverview(state: OverviewState, t: Translator): SurfaceOverview {
	const projection = { sessionStateByWorkspace: state.sessionStateByWorkspace };
	const projects = selectRepoProjects(state)
		.slice(0, SURFACE_OVERVIEW_LIMITS.projects)
		.map((project) => ({
			id: project.id,
			name: clip(project.name),
			attention: attention(
				selectProjectNeedsAttention(projection, project.id),
				selectProjectIsRunning(projection, project.id),
			),
			workspaces: (state.workspaces[project.id] ?? [])
				.slice(0, SURFACE_OVERVIEW_LIMITS.workspaces)
				.map((workspace) => ({
					id: workspace.id,
					name: clip(workspaceName(t, workspace)),
					attention: attention(
						selectWorkspaceNeedsAttention(projection, workspace.id),
						selectWorkspaceIsRunning(projection, workspace.id),
					),
				})),
		}));
	return {
		connection: state.status,
		projects,
		...(state.selectedProjectId ? { activeProjectId: state.selectedProjectId } : {}),
		...(state.activeWorkspaceId ? { activeWorkspaceId: state.activeWorkspaceId } : {}),
	};
}
