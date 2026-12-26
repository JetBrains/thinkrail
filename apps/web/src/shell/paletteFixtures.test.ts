import type { Project, Workspace } from "@thinkrail/contracts";

export const project = (id: string): Project => ({
	id,
	name: id,
	path: `/repos/${id}`,
	slug: id,
	lastOpened: 0,
});

export const workspace = (id: string, projectId: string, name = id): Workspace => ({
	id,
	projectId,
	name,
	branch: name,
	baseBranch: "main",
	worktreePath: `/worktrees/${id}`,
});
