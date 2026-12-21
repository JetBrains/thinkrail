import type { SubagentIsolatedSummary, WorkspaceRemovalCheck } from "@thinkrail/contracts";
import { isUnappliedIsolated } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { publishSessionResourcesChanged, type SubagentIsolation } from "../agent";
import { logger } from "../log";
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
import {
	applyParallel,
	batchOfMember,
	noteBatchMemberBound,
	noteBatchMemberSettled,
	noteParallelPreparing,
	openParallelBatch,
	parallelBatchOf,
	parallelBatchRefusal,
} from "./subagentBatches";

const log = logger("subagent-isolation");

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

function unrecordedNote(failure: string): string {
	return `${failure}. They stay in its worktree, not in your workspace: resume it to record them again, or the user can discard them.`;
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
		const part = request.batch;
		if (part) noteParallelPreparing(part.id, part.label);
		const member = part ?? (request.baseKey !== undefined ? { id: request.baseKey } : undefined);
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
		const current = () =>
			subagentWorktreeRecords({ workspaceId: workspace.id }).find(
				(candidate) => candidate.id === record.id,
			);
		return {
			cwd: record.worktreePath,
			bind: (childSessionId) => {
				bindSubagentWorktree(record.id, childSessionId);
				if (member) noteBatchMemberBound(member, childSessionId, record.baseTree);
				publish(record);
			},
			settle: async (outcome) => {
				let failure: string | undefined;
				const settled = await settleSubagentWorktree(record.id).catch((error: unknown) => {
					log.warn(`could not settle isolated worktree ${record.id}`, error);
					failure = error instanceof Error ? error.message : String(error);
					return current();
				});
				publish(settled);
				await noteBatchMemberSettled(
					settled,
					failure ? { ...outcome, unrecorded: failure } : outcome,
				);
				return failure ? unrecordedNote(failure) : settledNote(settled, workspace.id);
			},
			abandon: () => abandonSubagentWorktree(record.id),
			resume: () => {
				const refusal = resumeRefusal(current());
				if (refusal) return refusal;
				publish(resumeSubagentWorktree(record.id));
				return undefined;
			},
		};
	},
	agentMayApply: (workspaceId) =>
		getConfig().subagentIsolatedAgentApply === true && !isChatWorkspace(getWorkspace(workspaceId)),
	batchRefusal: (workspaceId, { size }) => parallelBatchRefusal(workspaceId, size),
	openBatch: (workspaceId, batch) => openParallelBatch(workspaceId, batch),
	async applyForAgent(workspaceId, { spawnerSessionId, childSessionId }) {
		const batch = parallelBatchOf(workspaceId, spawnerSessionId, childSessionId);
		if (batch) return applyBatchForAgent(workspaceId, spawnerSessionId, batch.id);
		const owner = batchOfMember(childSessionId);
		if (owner)
			throw new Error(
				owner.kind === "parallel"
					? `Refused: ${childSessionId} is part ${owner.members.find((member) => member.childSessionId === childSessionId)?.label ?? ""} of the parallel batch ${owner.id}; apply the batch with session_id "${owner.id}", so its parts land in order.`
					: `Refused: ${childSessionId} is a candidate of a best-of batch; the user picks and applies the winner. Do not retry.`,
			);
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

async function applyBatchForAgent(
	workspaceId: string,
	sessionId: string,
	batchId: string,
): Promise<string> {
	if (getConfig().subagentIsolatedAgentApply !== true)
		throw new Error(
			"Refused: the user applies isolated subagents' changes (their settings). Tell the user the parts are ready to review; do not retry.",
		);
	const result = await applyParallel(
		workspaceId,
		sessionId,
		batchId,
		{ labels: "all", mode: "apply", confirmOutOfBounds: false, by: "agent" },
		getWorkspace(workspaceId).worktreePath,
	);
	const applied =
		result.applied.length > 0
			? `Applied ${result.applied.join(", ")} to your workspace in order.`
			: "Nothing was applied.";
	const member = result.batch.members.find(
		(candidate) => candidate.label === result.stopped?.label,
	);
	if (result.stopped?.reason === "out-of-bounds")
		return `${applied} Stopped at part ${result.stopped.label}: it changed files it does not own (${(member?.outOfBounds ?? []).join(", ")}), so the user confirms it in the batch tab. Tell them; do not retry.`;
	if (result.stopped?.reason === "conflict")
		return `${applied} Stopped at part ${result.stopped.label}: its changes conflict with your workspace in ${(member?.isolated?.conflicts ?? []).join(", ")}. The user resolves conflicts; tell them, and do not retry.`;
	return result.batch.state === "applied"
		? `${applied} The integration checks are running; their results arrive as a message, then integrate the parts.`
		: applied;
}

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
	if (batchOfMember(childSessionId))
		throw new CodedError(
			"ISOLATED_UNAVAILABLE",
			"This run belongs to a batch; apply it from the batch.",
		);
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
