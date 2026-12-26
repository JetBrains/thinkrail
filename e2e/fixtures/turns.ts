import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Workspace } from "@thinkrail/contracts";
import { E2E_DATA_DIR } from "./paths";
import { seedWorkspaceSession } from "./sessions";

/** A finished chat turn that added `feature.ts`, recorded the way the host persists turn snapshots. */
export function seedFinishedTurn(
	workspace: Workspace,
	turn: { name: string; baseTree: string; headTree: string },
): void {
	const promptAt = 1_700_000_000_000;
	const seeded = seedWorkspaceSession(workspace.worktreePath, {
		name: turn.name,
		messages: [
			{ role: "user", text: "add the feature flag", timestamp: promptAt },
			{ role: "assistant", text: "Added feature.ts with the flag.", timestamp: promptAt + 4_000 },
		],
	});
	writeFileSync(
		join(E2E_DATA_DIR, "turns.json"),
		JSON.stringify({
			version: 1,
			byWorkspace: {
				[workspace.id]: [
					{
						id: `${seeded.id}:${promptAt + 500}`,
						workspaceId: workspace.id,
						sessionId: seeded.id,
						startedAt: promptAt + 500,
						settledAt: promptAt + 3_500,
						baseTree: turn.baseTree,
						headTree: turn.headTree,
						changes: [{ path: "feature.ts", status: "added", added: 1, removed: 0 }],
					},
				],
			},
		}),
	);
}
