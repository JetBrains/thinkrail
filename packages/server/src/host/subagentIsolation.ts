import type { SubagentIsolatedSummary, WorkspaceRemovalCheck } from "@thinkrail/contracts";
import { isUnappliedIsolated } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { publishSessionResourcesChanged, type SubagentIsolation } from "../agent";
import { projectSetupCommand } from "../projects";
import { getConfig } from "../settings";
import {
	abandonSubagentWorktree,
	applySubagentWorktree,
	bindSubagentWorktree,
	discardSubagentWorktree,
	getWorkspace,
	type IsolatedApplyMode,
	isChatWorkspace,
	prepareSubagentWorktree,
	removeSubagentWorktrees,
	resumeSubagentWorktree,
	settleSubagentWorktree,
	subagentWorktreeNote,
	subagentWorktreeOf,
	subagentWorktreeRecords,
	subagentWorktreeSummary,
	sweepSubagentWorktrees,
} from "../workspaces";
import { noteBatchMemberSettled } from "./subagentBatches";

const NO_PROJECT =
	'Refused: access "isolated" needs a project, and this chat has none. Do not retry with it; use "edit" or do the step yourself.';

const AGENT_APPLY_HINT =
	"Check its report, then apply them with apply_subagent_changes, or leave them for the user.";

type Record = NonNullable<ReturnType<typeof subagentWorktreeOf>>;

function publish(record: Pick<Record, "workspaceId" | "rootSessionId"> | undefined): void {
	if (record) publishSessionResourcesChanged(record.workspaceId, record.rootSessionId);
}

function settledNote(record: Record | undefined, workspaceId: string): string {
	const note = subagentWorktreeNote(record);
	return record?.state === "ready" &&
		(record.files ?? 0) > 0 &&
		getConfig().subagentIsolatedAgentApply === true &&
		record.spawnerSessionId === record.rootSessionId &&
		!isChatWorkspace(getWorkspace(workspaceId))
		? `${note} ${AGENT_APPLY_HINT}`
		: note;
}

function resumeRefusal(record: Record | undefined): string | undefined {
	if (!record || record.state === "lost" || record.state === "discarded")
		return "Refused: this subagent's worktree is gone. Do not retry the resume; start a new isolated subagent.";
	if (record.state === "applied" || record.worktreeRemoved)
		return "Refused: this subagent's changes were applied and its worktree removed. Do not retry the resume; start a new isolated subagent.";
	return undefined;
}

export const subagentIsolation: SubagentIsolation = {
	async prepare(request) {
		const workspace = getWorkspace(request.workspaceId);
		if (isChatWorkspace(workspace)) throw new Error(NO_PROJECT);
		const record = await prepareSubagentWorktree({
			workspaceId: workspace.id,
			targetPath: request.parentCwd,
			rootSessionId: request.rootSessionId,
			spawnerSessionId: request.parentSessionId,
			roleName: request.roleName,
			limit: getConfig().subagentIsolatedMax,
			setupCommand: projectSetupCommand(workspace.projectId),
			...(request.baseKey !== undefined ? { baseKey: request.baseKey } : {}),
			...(request.signal ? { signal: request.signal } : {}),
		});
		publish(record);
		return {
			cwd: record.worktreePath,
			bind: (childSessionId) => {
				bindSubagentWorktree(record.id, childSessionId);
				publish(record);
			},
			settle: async (outcome) => {
				const settled = await settleSubagentWorktree(record.id);
				publish(settled);
				await noteBatchMemberSettled(settled, outcome);
				return settledNote(settled, workspace.id);
			},
			abandon: () => abandonSubagentWorktree(record.id),
			resume: () => {
				const current = subagentWorktreeRecords({ workspaceId: workspace.id }).find(
					(candidate) => candidate.id === record.id,
				);
				const refusal = resumeRefusal(current);
				if (refusal) return refusal;
				publish(resumeSubagentWorktree(record.id));
				return undefined;
			},
		};
	},
	agentMayApply: (workspaceId) =>
		getConfig().subagentIsolatedAgentApply === true && !isChatWorkspace(getWorkspace(workspaceId)),
	async applyForAgent(workspaceId, { spawnerSessionId, childSessionId }) {
		const record = subagentWorktreeOf(childSessionId);
		if (
			!record ||
			record.workspaceId !== workspaceId ||
			record.spawnerSessionId !== spawnerSessionId
		)
			throw new Error(
				`Unknown isolated subagent ${childSessionId}: only your own subagents that ran with access "isolated" can be applied.`,
			);
		if (getConfig().subagentIsolatedAgentApply !== true)
			throw new Error(
				"Refused: the user applies isolated subagents' changes (their settings). Tell the user the changes are ready to review; do not retry.",
			);
		const applied = await applySubagentWorktree(record.id, "apply", "agent");
		publish(applied);
		if (applied.state === "conflict")
			return `Nothing was written: its changes conflict with your workspace in ${(applied.conflicts ?? []).join(", ")}. The user resolves conflicts; tell them, and do not retry.`;
		const files = applied.files ?? 0;
		return `Applied its changes to your workspace (${files} file${files === 1 ? "" : "s"}, +${applied.added ?? 0} −${applied.removed ?? 0}). The user sees that you applied them and can undo it.`;
	},
	summaries(workspaceId, rootSessionId) {
		return new Map(
			subagentWorktreeRecords({ workspaceId, rootSessionId }).flatMap(
				(record): [string, SubagentIsolatedSummary][] =>
					record.childSessionId ? [[record.childSessionId, subagentWorktreeSummary(record)]] : [],
			),
		);
	},
};

function ownRecord(workspaceId: string, parentSessionId: string, childSessionId: string): Record {
	const record = subagentWorktreeOf(childSessionId);
	if (!record || record.workspaceId !== workspaceId || record.rootSessionId !== parentSessionId)
		throw new CodedError("ISOLATED_UNAVAILABLE", "This chat has no such isolated subagent.");
	return record;
}

export async function applyIsolatedChanges(
	workspaceId: string,
	parentSessionId: string,
	childSessionId: string,
	mode: IsolatedApplyMode,
): Promise<SubagentIsolatedSummary> {
	const record = ownRecord(workspaceId, parentSessionId, childSessionId);
	const applied = await applySubagentWorktree(record.id, mode, "user");
	publish(applied);
	return subagentWorktreeSummary(applied);
}

export async function discardIsolatedChanges(
	workspaceId: string,
	parentSessionId: string,
	childSessionId: string,
): Promise<void> {
	const record = ownRecord(workspaceId, parentSessionId, childSessionId);
	await discardSubagentWorktree(record.id);
	publish(record);
}

export function removeIsolatedWorktrees(filter: {
	workspaceId: string;
	rootSessionId?: string;
}): Promise<number> {
	return removeSubagentWorktrees(filter);
}

export function withIsolatedUnapplied<T extends Pick<WorkspaceRemovalCheck, "id">>(
	check: T,
): T & Pick<WorkspaceRemovalCheck, "isolatedUnapplied"> {
	const unapplied = subagentWorktreeRecords({ workspaceId: check.id }).filter(
		isUnappliedIsolated,
	).length;
	return unapplied > 0 ? { ...check, isolatedUnapplied: unapplied } : check;
}

export function sweepIsolatedWorktrees(): Promise<void> {
	return sweepSubagentWorktrees();
}
