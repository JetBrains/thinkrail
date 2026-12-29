import { saveProjects, saveWorkspaces } from "../src/persistence";

export function seedRegistry(repo: string, branch = "main"): void {
	saveProjects([{ id: "p1", name: "repo", path: repo, slug: "repo", lastOpened: 1 }]);
	saveWorkspaces([
		{
			id: "w1",
			projectId: "p1",
			name: "w1",
			branch,
			worktreePath: repo,
			baseBranch: "main",
		},
	]);
}
