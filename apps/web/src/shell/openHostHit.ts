import type { SearchHit, Workspace } from "@thinkrail/contracts";
import type { ChatLocationRequest } from "../store";

type WorkspaceTarget = Pick<Workspace, "id" | "projectId">;

export interface HostHitTargets {
	readonly navigateToWorkspace: (
		workspace: WorkspaceTarget,
		sessionId?: string,
	) => Promise<boolean>;
	readonly loadWorkspaceRow: (workspace: WorkspaceTarget) => Promise<boolean>;
	readonly openFile: (workspaceId: string, path: string) => Promise<void>;
	readonly openSpec: (workspaceId: string, path: string, line?: number) => void;
	readonly openChatLocation: (location: ChatLocationRequest) => void;
	readonly openPlan: (workspaceId: string) => void;
}

export async function openHostHit(hit: SearchHit, targets: HostHitTargets): Promise<void> {
	const workspace = { id: hit.workspaceId, projectId: hit.projectId };
	switch (hit.kind) {
		case "file":
			if (await targets.navigateToWorkspace(workspace)) {
				await targets.openFile(workspace.id, hit.path);
			}
			return;
		case "spec":
			if (await targets.navigateToWorkspace(workspace)) targets.openSpec(workspace.id, hit.path);
			return;
		case "section":
			if (await targets.navigateToWorkspace(workspace)) {
				targets.openSpec(workspace.id, hit.path, hit.section.line);
			}
			return;
		case "transcript":
			if (!(await targets.loadWorkspaceRow(workspace))) return;
			targets.openChatLocation({
				workspaceId: workspace.id,
				projectId: workspace.projectId,
				sessionId: hit.sessionId,
				messageIndex: hit.messageIndex,
				anchorText: hit.anchorText,
			});
			return;
		case "plan":
			if (await targets.navigateToWorkspace(workspace, hit.sessionId)) {
				targets.openPlan(workspace.id);
			}
			return;
	}
}
