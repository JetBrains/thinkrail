import { CodedError } from "@thinkrail/shared/codedError";
import { SubagentStartError } from "pi-subagents";
import { withSessionResources } from "./agentSessionManager";

export function startUserSubagent(
	workspaceId: string,
	sessionId: string,
	request: { agent: string; task: string },
	cwd: string,
): Promise<{ childSessionId: string }> {
	return withSessionResources(workspaceId, sessionId, cwd, async (_commands, subagents) => {
		try {
			return await subagents.startForUser(request);
		} catch (error) {
			if (!(error instanceof SubagentStartError)) throw error;
			throw new CodedError(
				error.code === "refused" ? "SUBAGENT_REFUSED" : "SUBAGENT_NOT_READY",
				error.message,
			);
		}
	});
}
