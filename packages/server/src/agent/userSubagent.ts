import type { BreakdownEdit, DelegateParallelArgs, ParallelBreakdown } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	SubagentStartError,
	type Subagents,
	type UserRunAdmission,
	type UserRunRequest,
} from "pi-subagents";
import { withSessionResources } from "./agentSessionManager";

function coded(error: unknown): unknown {
	if (!(error instanceof SubagentStartError)) return error;
	return new CodedError(
		error.code === "refused" ? "SUBAGENT_REFUSED" : "SUBAGENT_NOT_READY",
		error.message,
	);
}

export async function startForUserCoded(
	subagents: Subagents,
	request: UserRunRequest,
): Promise<{ childSessionId: string }> {
	try {
		return await subagents.startForUser(request);
	} catch (error) {
		throw coded(error);
	}
}

/** The breakdown card's evaluation of a `delegate_parallel` call, with the user's edits. */
export function checkParallelBreakdown(
	workspaceId: string,
	sessionId: string,
	args: DelegateParallelArgs,
	edits: BreakdownEdit[] | undefined,
	cwd: string,
): Promise<ParallelBreakdown> {
	return withSessionResources(workspaceId, sessionId, cwd, async (_commands, subagents) => {
		try {
			return await subagents.checkBreakdown(args, edits);
		} catch (error) {
			throw coded(error);
		}
	});
}

export function checkUserSubagent(
	workspaceId: string,
	sessionId: string,
	request: UserRunAdmission,
	cwd: string,
): Promise<void> {
	return withSessionResources(workspaceId, sessionId, cwd, async (_commands, subagents) => {
		try {
			await subagents.checkForUser(request);
		} catch (error) {
			throw coded(error);
		}
	});
}

export function startUserSubagent(
	workspaceId: string,
	sessionId: string,
	request: UserRunRequest,
	cwd: string,
): Promise<{ childSessionId: string }> {
	return withSessionResources(workspaceId, sessionId, cwd, (_commands, subagents) =>
		startForUserCoded(subagents, request),
	);
}
