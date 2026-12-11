import type { TurnChangeSet } from "@thinkrail/contracts";
import { useMemo } from "react";
import { specPathMatcher, useAppStore } from "@/store";

const NO_AGENT_TURNS: readonly TurnChangeSet[] = [];

export function useDividerSources(workspaceId: string, sessionId: string) {
	const specNodes = useAppStore((state) => state.specsByWorkspace[workspaceId]);
	const isSpec = useMemo(() => specPathMatcher(specNodes ?? []), [specNodes]);
	const workspaceTurns = useAppStore((state) => state.turnsByWorkspace[workspaceId]);
	const agentTurns = useMemo(
		() => workspaceTurns?.filter((turn) => turn.sessionId === sessionId) ?? NO_AGENT_TURNS,
		[sessionId, workspaceTurns],
	);
	return { isSpec, agentTurns };
}
