import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
	BEST_OF_CANDIDATES,
	type CheckRunResult,
	type GitFileChange,
	isUnappliedIsolated,
	PARALLEL_PARTS,
	SUBAGENT_BATCH_CUSTOM_TYPE,
	SUBAGENT_BATCH_LABELS,
	type SubagentBatch,
	type SubagentBatchMember,
	type SubagentBatchResultDetails,
	type SubagentIsolatedSummary,
	type TranscriptMessage,
	type Workspace,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import type { RunOutcome } from "pi-delegation";
import {
	assertHostNoticeReady,
	checkUserSubagent,
	decidePlanForBatch,
	type IsolatedBatch,
	type IsolatedBatchHandle,
	outOfBounds,
	publishSessionResourcesChanged,
	runReviewSubagent,
	type SubagentBatchView,
	sendHostMessageToSession,
	startUserSubagent,
	stopSubagent,
	withSessionResources,
} from "../agent";
import { treeFileChanges } from "../git";
import { logger } from "../log";
import { loadSubagentBatches, loadWorkspaces, saveSubagentBatches } from "../persistence";
import { projectCheckCommands } from "../projects";
import { getConfig } from "../settings";
import {
	applySubagentWorktree,
	discardSubagentWorktree,
	getWorkspace,
	isChatWorkspace,
	subagentWorktreeOf,
	subagentWorktreeRecords,
	subagentWorktreeSummary,
} from "../workspaces";
import { runChecks } from "./checkRuns";
import { resolveNewChatModel } from "./newChatModel";
import { REVIEWER_TOOLS } from "./reviewerRole";
import { createKeyedLock } from "./reviewLock";
import { resolveSubagentMaxConcurrent } from "./subagentPolicy";

const log = logger("subagent-batches");

const CHANGES_LIMIT = 500;
const NOTES_LIMIT = 4000;
const REPORT_LIMIT = 2000;
const RESULT_LIMIT = 20_000;
const CHECK_TAIL = 1500;
const LIVE_STATUSES = new Set<SubagentBatchMember["status"]>(["pending", "preparing", "running"]);

export interface BestOfRequest {
	agent: string;
	task?: string;
	plan?: { childSessionId: string; planPath: string };
	candidates: { model?: string }[];
	checks: string[];
}

type Worktree = NonNullable<ReturnType<typeof subagentWorktreeOf>>;
type Settled = Pick<RunOutcome, "status" | "errorMessage" | "finalText"> & {
	details: Pick<RunOutcome["details"], "usage" | "durationMs" | "model">;
	unrecorded?: string;
};

let publisher: (batch: SubagentBatch) => void = () => {};

export function setSubagentBatchPublisher(fn: ((batch: SubagentBatch) => void) | null): void {
	publisher = fn ?? (() => {});
}

const launches = new Map<string, AbortController>();
const checkRuns = new Map<string, AbortController>();
const noteRuns = new Map<string, AbortController>();
const integrationRuns = new Map<string, AbortController>();
const withBatchDecision = createKeyedLock();

function batchLimit(message: string): CodedError<"BATCH_LIMIT"> {
	return new CodedError("BATCH_LIMIT", message);
}

function notFound(): CodedError<"BATCH_NOT_FOUND"> {
	return new CodedError("BATCH_NOT_FOUND", "This chat has no such batch.");
}

function unavailable(message: string): CodedError<"ISOLATED_UNAVAILABLE"> {
	return new CodedError("ISOLATED_UNAVAILABLE", message);
}

function find(id: string): SubagentBatch | undefined {
	return loadSubagentBatches().find((batch) => batch.id === id);
}

function update(id: string, mutate: (batch: SubagentBatch) => void): SubagentBatch | undefined {
	const batches = loadSubagentBatches();
	const batch = batches.find((candidate) => candidate.id === id);
	if (!batch) return undefined;
	mutate(batch);
	saveSubagentBatches(batches);
	return batch;
}

function updateMember(
	id: string,
	label: string,
	mutate: (member: SubagentBatchMember, batch: SubagentBatch) => void,
): SubagentBatch | undefined {
	return update(id, (batch) => {
		const member = batch.members.find((candidate) => candidate.label === label);
		if (member) mutate(member, batch);
		settleState(batch);
	});
}

function settleState(batch: SubagentBatch): void {
	if (batch.state !== "preparing" && batch.state !== "running") return;
	if (batch.members.some((member) => member.status === "pending" || member.status === "preparing"))
		return;
	batch.state = batch.members.some((member) => member.status === "running") ? "running" : "settled";
}

function worktreeRecordOf(member: SubagentBatchMember): Worktree | undefined {
	return member.childSessionId ? subagentWorktreeOf(member.childSessionId) : undefined;
}

function liveIsolated(member: SubagentBatchMember): SubagentIsolatedSummary | undefined {
	const record = worktreeRecordOf(member);
	return record ? subagentWorktreeSummary(record) : member.isolated;
}

export function projectBatch(batch: SubagentBatch): SubagentBatch {
	return {
		...batch,
		members: batch.members.map(({ model, ...member }) => {
			const isolated = liveIsolated(member);
			return {
				...member,
				...(isolated ? { isolated } : {}),
				...(!batch.blind && model ? { model } : {}),
			};
		}),
	};
}

function publish(batch: SubagentBatch | undefined): void {
	if (!batch) return;
	try {
		publisher(projectBatch(batch));
	} catch (error) {
		log.warn(`could not publish batch ${batch.id}`, error);
	}
	publishSessionResourcesChanged(batch.workspaceId, batch.sessionId);
}

export function shuffleLabels(count: number, random: () => number = Math.random): string[] {
	const labels: string[] = SUBAGENT_BATCH_LABELS.slice(0, count);
	for (let index = labels.length - 1; index > 0; index--) {
		const pick = Math.min(index, Math.floor(random() * (index + 1)));
		[labels[index], labels[pick]] = [labels[pick] ?? "", labels[index] ?? ""];
	}
	return labels;
}

function reservedSlots(workspaceId: string): number {
	return loadSubagentBatches()
		.filter((batch) => batch.workspaceId === workspaceId)
		.flatMap((batch) => batch.members)
		.filter((member) => member.status === "pending" || member.status === "preparing").length;
}

function batchRoom(
	workspace: Workspace,
	most: number,
): { fanOut: number; free: number; max: number } {
	const config = getConfig();
	const kept = subagentWorktreeRecords({ workspaceId: workspace.id }).filter(
		isUnappliedIsolated,
	).length;
	return {
		fanOut: Math.min(most, resolveSubagentMaxConcurrent(config.subagentMaxConcurrent, workspace)),
		free: Math.max(0, config.subagentIsolatedMax - kept - reservedSlots(workspace.id)),
		max: config.subagentIsolatedMax,
	};
}

function refuseOverLimit(workspace: Workspace, size: number): void {
	const { fanOut, free, max } = batchRoom(workspace, BEST_OF_CANDIDATES.max);
	if (size > fanOut)
		throw batchLimit(
			`Best of ${size} runs ${size} subagents at once, but this workspace runs at most ${fanOut}.`,
		);
	if (size > free)
		throw batchLimit(
			`Best of ${size} needs ${size} isolated worktrees, but this workspace has ${free} of ${max} free. Apply or discard isolated changes first.`,
		);
}

function refuseUnknownChecks(workspace: Workspace, checks: readonly string[]): void {
	const known = new Set(projectCheckCommands(workspace.projectId));
	const unknown = checks.filter((check) => !known.has(check));
	if (unknown.length > 0)
		throw new Error(`Not one of the project's check commands: ${unknown.join(", ")}`);
}

function ownBatch(workspaceId: string, sessionId: string, batchId: string): SubagentBatch {
	const batch = find(batchId);
	if (!batch || batch.workspaceId !== workspaceId || batch.sessionId !== sessionId)
		throw notFound();
	return batch;
}

export async function startBestOf(
	workspaceId: string,
	sessionId: string,
	request: BestOfRequest,
	cwd: string,
	random: () => number = Math.random,
): Promise<SubagentBatch> {
	const workspace = getWorkspace(workspaceId);
	if (isChatWorkspace(workspace))
		throw unavailable("Best of N needs a project: its candidates work in their own worktrees.");
	const size = request.candidates.length;
	if (size < BEST_OF_CANDIDATES.min || size > BEST_OF_CANDIDATES.max)
		throw new Error(
			`Best of N runs ${BEST_OF_CANDIDATES.min}–${BEST_OF_CANDIDATES.max} candidates.`,
		);
	refuseOverLimit(workspace, size);
	refuseUnknownChecks(workspace, request.checks);
	await checkUserSubagent(
		workspaceId,
		sessionId,
		{ agent: request.agent, access: "isolated" },
		cwd,
	);
	let created: SubagentBatch | undefined;
	const create = async (task: string): Promise<string> => {
		const labels = shuffleLabels(size, random);
		const batch: SubagentBatch = {
			id: `b_${randomBytes(6).toString("hex")}`,
			kind: "best-of",
			workspaceId,
			sessionId,
			task,
			agent: request.agent,
			state: "preparing",
			blind: true,
			checks: [...request.checks],
			members: request.candidates
				.map(
					(candidate, index): SubagentBatchMember => ({
						label: labels[index] ?? "",
						roleName: request.agent,
						...(candidate.model ? { model: candidate.model } : {}),
						status: "pending",
						checks: [],
					}),
				)
				.sort((a, b) => a.label.localeCompare(b.label)),
			...(request.plan
				? { plan: { childSessionId: request.plan.childSessionId, path: request.plan.planPath } }
				: {}),
			createdAt: Date.now(),
		};
		saveSubagentBatches([...loadSubagentBatches(), batch]);
		created = batch;
		publish(batch);
		void launchMembers(batch.id, cwd).catch((error) =>
			log.warn(`batch ${batch.id} stopped launching`, error),
		);
		return batch.id;
	};
	if (request.plan) {
		await decidePlanForBatch(workspaceId, sessionId, request.plan, cwd, create);
	} else {
		const task = request.task?.trim() ?? "";
		if (!task) throw new Error("Write the task the candidates implement.");
		await create(task);
	}
	if (!created) throw notFound();
	return projectBatch(find(created.id) ?? created);
}

async function launchMembers(batchId: string, cwd: string): Promise<void> {
	const launch = new AbortController();
	launches.set(batchId, launch);
	try {
		const labels = find(batchId)?.members.map((member) => member.label) ?? [];
		for (const label of labels) {
			const batch = find(batchId);
			const member = batch?.members.find((candidate) => candidate.label === label);
			if (!batch || !member || member.status !== "pending") continue;
			if (launch.signal.aborted) {
				publish(
					updateMember(batchId, label, (stored) => {
						stored.status = "aborted";
					}),
				);
				continue;
			}
			publish(
				updateMember(batchId, label, (stored) => {
					stored.status = "preparing";
				}),
			);
			let childSessionId: string;
			try {
				({ childSessionId } = await startUserSubagent(
					batch.workspaceId,
					batch.sessionId,
					{
						agent: batch.agent,
						task: batch.task,
						...(member.model ? { model: member.model } : {}),
						access: "isolated",
						batch: { id: batch.id, kind: batch.kind, label, size: batch.members.length },
					},
					cwd,
				));
			} catch (error) {
				publish(
					updateMember(batchId, label, (stored) => {
						stored.status = "refused";
						stored.error = error instanceof Error ? error.message : String(error);
					}),
				);
				continue;
			}
			const worktree = subagentWorktreeOf(childSessionId);
			publish(
				updateMember(batchId, label, (stored, owner) => {
					stored.childSessionId = childSessionId;
					if (stored.status === "preparing") stored.status = "running";
					if (!owner.baseTree && worktree) owner.baseTree = worktree.baseTree;
				}),
			);
			if (launch.signal.aborted)
				await stopSubagent(batch.workspaceId, batch.sessionId, childSessionId, cwd).catch(() => {});
		}
	} finally {
		if (launches.get(batchId) === launch) launches.delete(batchId);
		publish(update(batchId, settleState));
	}
}

function memberOf(
	childSessionId: string,
): { batch: SubagentBatch; member: SubagentBatchMember } | undefined {
	for (const batch of loadSubagentBatches()) {
		const member = batch.members.find((candidate) => candidate.childSessionId === childSessionId);
		if (member) return { batch, member };
	}
	return undefined;
}

export async function noteBatchMemberSettled(
	worktree: Worktree | undefined,
	outcome: Settled,
): Promise<void> {
	const childSessionId = worktree?.childSessionId;
	if (!worktree || !childSessionId) return;
	const found = memberOf(childSessionId);
	if (found) await recordSettled(found.batch.id, found.member.label, worktree, outcome);
}

function changedFiles(worktree: Worktree): Promise<GitFileChange[]> {
	return worktree.headTree && worktree.headTree !== worktree.baseTree
		? treeFileChanges(
				worktree.gitDir,
				worktree.baseTree,
				worktree.headTree,
				Number.POSITIVE_INFINITY,
			)
		: Promise.resolve([]);
}

async function recordSettled(
	batchId: string,
	label: string,
	worktree: Worktree,
	outcome: Settled,
): Promise<void> {
	const changes = await changedFiles(worktree).catch((error: unknown) => {
		log.warn(`could not list the changes of batch ${batchId} member ${label}`, error);
		return undefined;
	});
	const was = find(batchId)?.state;
	const batch = updateMember(batchId, label, (member, owner) => {
		member.status = outcome.status;
		member.usage = { ...outcome.details.usage };
		member.durationMs = outcome.details.durationMs;
		if (outcome.details.model) member.model = outcome.details.model;
		if (outcome.unrecorded) member.error = outcome.unrecorded;
		else if (outcome.status === "error" && outcome.errorMessage)
			member.error = outcome.errorMessage;
		member.isolated = subagentWorktreeSummary(worktree);
		if (changes) member.changes = changes.slice(0, CHANGES_LIMIT);
		if (owner.kind !== "parallel") return;
		const stray = outOfBounds(
			member.owns ?? [],
			(changes ?? []).map((change) => change.path),
		);
		if (stray.length > 0) member.outOfBounds = stray.slice(0, CHANGES_LIMIT);
		else delete member.outOfBounds;
		if (outcome.finalText) member.report = outcome.finalText.slice(0, REPORT_LIMIT);
	});
	publish(batch);
	if (!batch) return;
	if (batch.kind === "parallel") noteParallelSettled(batch, was);
	else if (batch.checks.length > 0 && worktree.state === "ready") startChecks(batch, label);
}

function checkKey(batchId: string, label: string): string {
	return `${batchId}:${label}`;
}

function worktreeOf(member: SubagentBatchMember): Worktree | undefined {
	const record = worktreeRecordOf(member);
	return record && !record.worktreeRemoved && existsSync(record.worktreePath) ? record : undefined;
}

function startChecks(batch: SubagentBatch, label: string): void {
	const member = batch.members.find((candidate) => candidate.label === label);
	const worktree = member ? worktreeOf(member) : undefined;
	if (!worktree) return;
	const key = checkKey(batch.id, label);
	checkRuns.get(key)?.abort();
	const controller = new AbortController();
	checkRuns.set(key, controller);
	void runChecks({
		queueKey: batch.workspaceId,
		cwd: worktree.worktreePath,
		commands: batch.checks,
		signal: controller.signal,
		onUpdate: (results: CheckRunResult[]) => {
			if (controller.signal.aborted) return;
			publish(
				updateMember(batch.id, label, (stored) => {
					stored.checks = results;
				}),
			);
		},
	})
		.catch((error) => log.warn(`checks of batch ${batch.id} member ${label} failed`, error))
		.finally(() => {
			if (checkRuns.get(key) === controller) checkRuns.delete(key);
		});
}

function unfinished(check: CheckRunResult): boolean {
	return check.state === "queued" || check.state === "running";
}

function dropUnfinishedRuns(batchId: string, member: SubagentBatchMember): void {
	const key = checkKey(batchId, member.label);
	if (!checkRuns.has(key)) member.checks = member.checks.filter((check) => !unfinished(check));
	if (!noteRuns.has(key) && member.notes?.state === "running") member.notes = { state: "failed" };
}

function integrationKey(batchId: string): string {
	return `${batchId}:integration`;
}

function abortRuns(batchId: string): void {
	for (const runs of [checkRuns, noteRuns, integrationRuns])
		for (const [key, controller] of runs)
			if (key.startsWith(`${batchId}:`)) {
				controller.abort();
				runs.delete(key);
			}
}

function isLive(batch: SubagentBatch): boolean {
	return batch.members.some((member) => LIVE_STATUSES.has(member.status));
}

function settledMembers(batch: SubagentBatch): SubagentBatchMember[] {
	return batch.members.filter((member) => !LIVE_STATUSES.has(member.status));
}

export function getSubagentBatch(
	workspaceId: string,
	sessionId: string,
	batchId: string,
): SubagentBatch {
	return projectBatch(ownBatch(workspaceId, sessionId, batchId));
}

export function listSubagentBatches(workspaceId: string, sessionId: string): SubagentBatch[] {
	return loadSubagentBatches()
		.filter((batch) => batch.workspaceId === workspaceId && batch.sessionId === sessionId)
		.map(projectBatch);
}

export function runBatchChecks(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	label?: string,
): SubagentBatch {
	const batch = ownBatch(workspaceId, sessionId, batchId);
	if (batch.checks.length === 0) throw unavailable("This batch runs no checks.");
	const members = settledMembers(batch).filter(
		(member) => (label === undefined || member.label === label) && worktreeOf(member),
	);
	if (members.length === 0) throw unavailable("No candidate has a worktree to check.");
	for (const member of members) startChecks(batch, member.label);
	return projectBatch(find(batchId) ?? batch);
}

function notesTask(task: string, member: SubagentBatchMember): string {
	const isolated = liveIsolated(member);
	return `Review one implementation of this task, on its own. It is in your working directory as uncommitted changes against HEAD: read them with \`git status\` and \`git diff HEAD\` (new files are untracked). Do not edit anything.

Write short notes for the user: first one line on whether it does what the task asks, then at most five bullets on what is wrong, missing, risky or untested, most important first. Judge it only against the task: never mention, guess at or compare with other implementations.

${isolated?.files ? `It changes ${isolated.files} files (+${isolated.added ?? 0} −${isolated.removed ?? 0}).\n\n` : ""}The task:

${task}`;
}

const NOTES_SYSTEM_PROMPT =
	"You are an independent, read-only code reviewer writing notes on one implementation of a task. You never edit files. Inspect the change with your tools and report plainly and briefly.";

export async function startBatchNotes(
	workspaceId: string,
	sessionId: string,
	batchId: string,
): Promise<SubagentBatch> {
	const batch = ownBatch(workspaceId, sessionId, batchId);
	const members = settledMembers(batch).filter(
		(member) => worktreeOf(member) && member.notes?.state !== "running",
	);
	if (members.length === 0) throw unavailable("No candidate has a worktree to review.");
	const config = getConfig();
	const fallback = await resolveNewChatModel({});
	const model = config.reviewModel ?? fallback.model;
	const thinkingLevel = config.reviewEffort ?? fallback.thinkingLevel;
	for (const member of members) {
		const worktree = worktreeOf(member);
		if (!worktree) continue;
		const key = checkKey(batchId, member.label);
		const controller = new AbortController();
		noteRuns.set(key, controller);
		publish(
			updateMember(batchId, member.label, (stored) => {
				stored.notes = { state: "running" };
			}),
		);
		void runReviewSubagent(
			workspaceId,
			sessionId,
			notesTask(batch.task, member),
			{
				systemPrompt: NOTES_SYSTEM_PROMPT,
				tools: REVIEWER_TOOLS,
				readOnly: true,
				...(model ? { model: { provider: model.provider, id: model.id } } : {}),
				thinkingLevel,
			},
			controller.signal,
			worktree.worktreePath,
		)
			.then(
				(run) =>
					run.status === "completed" && run.finalText
						? { state: "ready" as const, text: run.finalText.slice(0, NOTES_LIMIT) }
						: { state: "failed" as const },
				(error: unknown) => {
					log.warn(`notes for batch ${batchId} member ${member.label} failed`, error);
					return { state: "failed" as const };
				},
			)
			.then((notes) => {
				if (noteRuns.get(key) !== controller) return;
				noteRuns.delete(key);
				publish(
					updateMember(batchId, member.label, (stored) => {
						stored.notes = notes;
					}),
				);
			});
	}
	return projectBatch(find(batchId) ?? batch);
}

export function revealBatch(
	workspaceId: string,
	sessionId: string,
	batchId: string,
): SubagentBatch {
	ownBatch(workspaceId, sessionId, batchId);
	const batch = update(batchId, (stored) => {
		stored.blind = false;
	});
	if (!batch) throw notFound();
	publish(batch);
	return projectBatch(batch);
}

export async function stopBatch(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	cwd: string,
): Promise<SubagentBatch> {
	const batch = ownBatch(workspaceId, sessionId, batchId);
	launches.get(batchId)?.abort();
	for (const member of batch.members)
		if (member.status === "running" && member.childSessionId)
			await stopSubagent(workspaceId, sessionId, member.childSessionId, cwd).catch((error) =>
				log.warn(`could not stop batch ${batchId} member ${member.label}`, error),
			);
	return projectBatch(find(batchId) ?? batch);
}

function resultDetails(batch: SubagentBatch, winner: string): SubagentBatchResultDetails {
	return {
		batchId: batch.id,
		kind: batch.kind,
		task: batch.task,
		winner,
		members: batch.members.map((member) => {
			const isolated = liveIsolated(member);
			return {
				label: member.label,
				roleName: member.roleName,
				...(member.model ? { model: member.model } : {}),
				status: member.status,
				...(isolated?.files !== undefined ? { files: isolated.files } : {}),
				...(isolated?.added !== undefined ? { added: isolated.added } : {}),
				...(isolated?.removed !== undefined ? { removed: isolated.removed } : {}),
				checksPassed: member.checks.filter((check) => check.state === "passed").length,
				checksRun: member.checks.filter(
					(check) => check.state !== "queued" && check.state !== "running",
				).length,
			};
		}),
	};
}

function resultText(details: SubagentBatchResultDetails): string {
	const lines = details.members.map((member) => {
		const size =
			member.files !== undefined
				? `${member.files} file${member.files === 1 ? "" : "s"}, +${member.added ?? 0} −${member.removed ?? 0}`
				: "no changes";
		const checks =
			member.checksRun > 0 ? `, checks ${member.checksPassed}/${member.checksRun}` : "";
		return `- ${member.label}${member.label === details.winner ? " (applied)" : ""}: ${member.model ?? member.roleName}, ${member.status}, ${size}${checks}`;
	});
	return `The user ran ${details.members.length} candidates of "${details.members[0]?.roleName ?? "worker"}" side by side on this task and applied candidate ${details.winner}: its changes are now in your workspace, uncommitted; the others were discarded.

${lines.join("\n")}

The task:

${details.task}`;
}

async function recordResult(batch: SubagentBatch, winner: string, cwd: string): Promise<void> {
	const details = resultDetails(batch, winner);
	await withSessionResources(batch.workspaceId, batch.sessionId, cwd, (_commands, subagents) =>
		subagents.notify({
			customType: SUBAGENT_BATCH_CUSTOM_TYPE,
			content: resultText(details),
			details,
		}),
	).catch((error) => log.warn(`could not record batch ${batch.id}'s result in its chat`, error));
}

export function applyBatchWinner(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	label: string,
	mode: "apply" | "markers",
	cwd: string,
): Promise<SubagentBatch> {
	return withBatchDecision(batchId, () =>
		applyWinner(workspaceId, sessionId, batchId, label, mode, cwd),
	);
}

async function applyWinner(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	label: string,
	mode: "apply" | "markers",
	cwd: string,
): Promise<SubagentBatch> {
	const batch = ownBatch(workspaceId, sessionId, batchId);
	if (batch.kind !== "best-of") throw unavailable("Apply a parallel batch's parts in order.");
	if (batch.state === "applied" || batch.state === "discarded")
		throw unavailable("This batch is already decided.");
	if (isLive(batch))
		throw unavailable("Stop the batch or wait for its candidates before applying.");
	const member = batch.members.find((candidate) => candidate.label === label);
	const record = member ? worktreeRecordOf(member) : undefined;
	if (!member || !record) throw unavailable("This candidate has no changes to apply.");
	await withSessionResources(workspaceId, sessionId, cwd, () => assertHostNoticeReady(sessionId));
	publish(
		update(batchId, (stored) => {
			stored.blind = false;
		}),
	);
	const applied = await applySubagentWorktree(record.id, mode, "user");
	if (applied.state !== "applied") {
		const conflicted = updateMember(batchId, label, (stored) => {
			stored.isolated = subagentWorktreeSummary(applied);
		});
		publish(conflicted);
		return projectBatch(conflicted ?? batch);
	}
	abortRuns(batchId);
	for (const other of batch.members) {
		if (other.label === label) continue;
		const rest = worktreeRecordOf(other);
		if (!rest || !isUnappliedIsolated(subagentWorktreeSummary(rest))) continue;
		await discardSubagentWorktree(rest.id).catch((error) =>
			log.warn(`could not discard batch ${batchId} member ${other.label}`, error),
		);
	}
	const decided = update(batchId, (stored) => {
		stored.state = "applied";
		stored.winner = label;
		for (const candidate of stored.members) {
			dropUnfinishedRuns(batchId, candidate);
			const live = liveIsolated(candidate);
			if (candidate.label === label) {
				candidate.applied = true;
				if (live) candidate.isolated = live;
			} else if (candidate.isolated && !worktreeRecordOf(candidate))
				candidate.isolated = { ...candidate.isolated, state: "discarded" };
		}
	});
	publish(decided);
	if (decided) await recordResult(decided, label, cwd);
	return projectBatch(decided ?? batch);
}

export function discardBatch(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	cwd: string,
): Promise<SubagentBatch> {
	return withBatchDecision(batchId, () => discardRest(workspaceId, sessionId, batchId, cwd));
}

async function discardRest(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	cwd: string,
): Promise<SubagentBatch> {
	const batch = ownBatch(workspaceId, sessionId, batchId);
	if (batch.state === "applied" || batch.state === "discarded")
		throw unavailable("This batch is already decided.");
	if (isLive(batch)) throw unavailable("Stop the batch before discarding it.");
	abortRuns(batchId);
	for (const member of batch.members) {
		const record = worktreeRecordOf(member);
		if (!record || !isUnappliedIsolated(subagentWorktreeSummary(record))) continue;
		await discardSubagentWorktree(record.id);
	}
	if (batch.members.some((member) => member.applied)) {
		const finished = await finishParallel(batchId, "user", cwd);
		return projectBatch(finished ?? batch);
	}
	const discarded = update(batchId, (stored) => {
		stored.state = "discarded";
		for (const member of stored.members) {
			dropUnfinishedRuns(batchId, member);
			if (member.isolated && !worktreeRecordOf(member))
				member.isolated = { ...member.isolated, state: "discarded" };
		}
	});
	publish(discarded);
	return projectBatch(discarded ?? batch);
}

export function batchViews(
	workspaceId: string,
	sessionId: string,
): ReadonlyMap<string, SubagentBatchView> {
	const views = new Map<string, SubagentBatchView>();
	for (const batch of loadSubagentBatches())
		if (batch.workspaceId === workspaceId && batch.sessionId === sessionId)
			for (const member of batch.members)
				if (member.childSessionId)
					views.set(member.childSessionId, {
						batch: { id: batch.id, kind: batch.kind, label: member.label },
						blind: batch.blind,
					});
	return views;
}

export function blindTranscript(
	childSessionId: string,
	messages: TranscriptMessage[],
): TranscriptMessage[] {
	const found = memberOf(childSessionId);
	if (!found?.batch.blind) return messages;
	return messages.map((message) =>
		message.role === "assistant" ? { ...message, api: "", provider: "", model: "" } : message,
	);
}

export function removeSubagentBatches(filter: { workspaceId: string; sessionId?: string }): void {
	const kept = loadSubagentBatches().filter((batch) => {
		const removed =
			batch.workspaceId === filter.workspaceId &&
			(filter.sessionId === undefined || batch.sessionId === filter.sessionId);
		if (removed) {
			launches.get(batch.id)?.abort();
			launches.delete(batch.id);
			abortRuns(batch.id);
		}
		return !removed;
	});
	saveSubagentBatches(kept);
}

export function bootSubagentBatches(): ReadonlySet<string> {
	return new Set(loadSubagentBatches().map((batch) => batch.id));
}

export function sweepSubagentBatches(booted: ReadonlySet<string>): void {
	const workspaces = new Set(loadWorkspaces().map((workspace) => workspace.id));
	const batches = loadSubagentBatches().filter((batch) => workspaces.has(batch.workspaceId));
	for (const batch of batches) {
		if (!booted.has(batch.id)) continue;
		for (const member of batch.members) {
			if (member.status === "running") member.status = "interrupted";
			else if (member.status === "pending" || member.status === "preparing")
				member.status = member.childSessionId ? "interrupted" : "aborted";
			dropUnfinishedRuns(batch.id, member);
			const isolated = liveIsolated(member);
			if (isolated) member.isolated = isolated;
		}
		if (batch.integration && !integrationRuns.has(integrationKey(batch.id)))
			batch.integration = batch.integration.filter((check) => !unfinished(check));
		settleState(batch);
	}
	saveSubagentBatches(batches);
}

export function parallelBatchRefusal(workspaceId: string, size: number): string | undefined {
	const workspace = getWorkspace(workspaceId);
	if (isChatWorkspace(workspace))
		return "Refused: parallel parts need a project, and this chat has none. Do not retry; do the work yourself or with Agent.";
	const { fanOut, free, max } = batchRoom(workspace, PARALLEL_PARTS.max);
	if (size > fanOut)
		return `Refused: ${size} parts would run at once, but this workspace runs at most ${fanOut} subagents at a time. Do not retry with more; use at most ${fanOut} parts.`;
	if (size > free)
		return `Refused: ${size} parts need ${size} isolated worktrees, but this workspace has ${free} of ${max} free. Do not retry as is: ask the user to apply or discard isolated changes, or use fewer parts.`;
	return undefined;
}

export function openParallelBatch(workspaceId: string, opened: IsolatedBatch): IsolatedBatchHandle {
	const workspace = getWorkspace(workspaceId);
	const batch: SubagentBatch = {
		id: opened.id,
		kind: "parallel",
		workspaceId,
		sessionId: opened.parentSessionId,
		task: opened.goal,
		agent: opened.parts[0]?.roleName ?? "worker",
		state: "preparing",
		blind: false,
		checks: projectCheckCommands(workspace.projectId),
		members: opened.parts.map((part) => ({
			label: part.label,
			title: part.title,
			roleName: part.roleName,
			owns: [...part.owns],
			...(part.model ? { model: part.model } : {}),
			status: "pending",
			checks: [],
		})),
		order: opened.parts.map((part) => part.label),
		contract: opened.contract,
		toolCallId: opened.toolCallId,
		createdAt: Date.now(),
	};
	saveSubagentBatches([...loadSubagentBatches(), batch]);
	const launch = new AbortController();
	launches.set(batch.id, launch);
	publish(batch);
	return {
		refused: (label, reason) => {
			const was = find(batch.id)?.state;
			const next = updateMember(batch.id, label, (member) => {
				member.status = launch.signal.aborted ? "aborted" : "refused";
				member.error = reason;
			});
			publish(next);
			if (next) noteParallelSettled(next, was);
		},
		signal: launch.signal,
	};
}

export function noteParallelPreparing(batchId: string, label: string): void {
	publish(
		updateMember(batchId, label, (member) => {
			if (member.status === "pending") member.status = "preparing";
		}),
	);
}

export function noteBatchMemberBound(
	member: { id: string; label?: string },
	childSessionId: string,
	baseTree: string,
): void {
	const batch = find(member.id);
	const bound = batch?.members.find((candidate) =>
		member.label === undefined
			? batch.kind === "best-of" && candidate.status === "preparing" && !candidate.childSessionId
			: candidate.label === member.label,
	);
	if (!bound) return;
	publish(
		updateMember(member.id, bound.label, (stored, owner) => {
			stored.childSessionId = childSessionId;
			stored.status = "running";
			if (!owner.baseTree) owner.baseTree = baseTree;
		}),
	);
}

function pendingParts(batch: SubagentBatch): SubagentBatchMember[] {
	return orderedMembers(batch).filter((member) => {
		if (member.applied) return false;
		const record = worktreeRecordOf(member);
		const summary = record ? subagentWorktreeSummary(record) : undefined;
		return isUnappliedIsolated(summary) && (summary?.files ?? 0) > 0;
	});
}

function orderedMembers(batch: SubagentBatch): SubagentBatchMember[] {
	const order = batch.order ?? batch.members.map((member) => member.label);
	return order.flatMap((label) => batch.members.filter((member) => member.label === label));
}

function noteParallelSettled(batch: SubagentBatch, was: SubagentBatch["state"] | undefined): void {
	if (batch.state !== "preparing") launches.delete(batch.id);
	if (was === "settled" || batch.state !== "settled") return;
	if (getConfig().subagentIsolatedAgentApply !== true || pendingParts(batch).length === 0) return;
	const details = { ...parallelDetails(batch, "agent"), applied: [] };
	void postToChat(batch, parallelReadyText(batch), details);
}

function partLine(member: SubagentBatchMember): string {
	const isolated = liveIsolated(member);
	const size =
		isolated?.files !== undefined && isolated.files > 0
			? `${isolated.files} file${isolated.files === 1 ? "" : "s"}, +${isolated.added ?? 0} −${isolated.removed ?? 0}`
			: "no changes";
	const stray = member.outOfBounds?.length
		? `; changed files it does not own: ${member.outOfBounds.slice(0, 10).join(", ")}`
		: "";
	return `- ${member.label} "${member.title ?? member.label}" (${member.roleName}, ${member.status}${member.childSessionId ? `, ${member.childSessionId}` : ""}): ${size}; owns ${(member.owns ?? []).join(", ")}${stray}`;
}

function reportsText(batch: SubagentBatch): string {
	return orderedMembers(batch)
		.map(
			(member) =>
				`### ${member.label} — ${member.title ?? member.label}\n\n${member.report ?? member.error ?? "(no report)"}`,
		)
		.join("\n\n");
}

function parallelReadyText(batch: SubagentBatch): string {
	const text = `Every part of the parallel batch ${batch.id} has finished; nothing is in your workspace yet.

Goal: ${batch.task}

${orderedMembers(batch).map(partLine).join("\n")}

Apply them in order with apply_subagent_changes and session_id "${batch.id}" (a part that changed files it does not own needs the user, and a conflict stops there), or leave it to the user. After they are applied you get the integration checks.

Reports (read a full one with get_subagent_result):

${reportsText(batch)}`;
	return text.slice(0, RESULT_LIMIT);
}

function integrationLine(check: CheckRunResult): string {
	if (check.state === "passed") return `- \`${check.command}\` passed`;
	const tail = check.output ? `:\n\n\`\`\`\n${check.output.slice(-CHECK_TAIL)}\n\`\`\`` : "";
	return `- \`${check.command}\` ${check.state}${tail}`;
}

function parallelResultText(batch: SubagentBatch, by: "user" | "agent"): string {
	const applied = orderedMembers(batch).filter((member) => member.applied);
	const skipped = orderedMembers(batch).filter(
		(member) => !member.applied && (member.isolated?.files ?? 0) > 0,
	);
	const who = by === "agent" ? "You applied" : "The user applied";
	const checks = batch.integration?.length
		? `Integration checks in your workspace:\n${batch.integration.map(integrationLine).join("\n")}`
		: "The project has no check commands, so no integration checks ran.";
	const text = `${who} the parallel parts of this change to your workspace in order: ${applied.map((member) => `${member.label} "${member.title ?? member.label}"`).join(", ")}. The changes are uncommitted.${skipped.length > 0 ? ` Not applied (discarded): ${skipped.map((member) => member.label).join(", ")}.` : ""}

Goal: ${batch.task}

Contract:
${batch.contract ?? ""}

${orderedMembers(batch).map(partLine).join("\n")}

${checks}

Now integrate the parts: add an "Integrate parts" step to your TODO list, check that they fit together under the contract, write the glue no single part could (wiring, imports, registrations, shared types), fix what the checks report and run them again.

Reports:

${reportsText(batch)}`;
	return text.slice(0, RESULT_LIMIT);
}

function parallelDetails(batch: SubagentBatch, by: "user" | "agent"): SubagentBatchResultDetails {
	return {
		batchId: batch.id,
		kind: batch.kind,
		task: batch.task,
		applied: orderedMembers(batch)
			.filter((member) => member.applied)
			.map((member) => member.label),
		appliedBy: by,
		...(batch.integration
			? {
					integration: batch.integration.map((check) => ({
						command: check.command,
						state: check.state,
					})),
				}
			: {}),
		members: orderedMembers(batch).map((member) => {
			const isolated = liveIsolated(member);
			return {
				label: member.label,
				roleName: member.roleName,
				...(member.model ? { model: member.model } : {}),
				status: member.status,
				...(isolated?.files !== undefined ? { files: isolated.files } : {}),
				...(isolated?.added !== undefined ? { added: isolated.added } : {}),
				...(isolated?.removed !== undefined ? { removed: isolated.removed } : {}),
				checksPassed: 0,
				checksRun: 0,
				...(member.title ? { title: member.title } : {}),
				...(member.childSessionId ? { childSessionId: member.childSessionId } : {}),
				...(member.outOfBounds?.length ? { outOfBounds: member.outOfBounds.length } : {}),
			};
		}),
	};
}

async function postToChat(
	batch: SubagentBatch,
	text: string,
	details: SubagentBatchResultDetails,
): Promise<void> {
	const workspace = getWorkspace(batch.workspaceId);
	await withSessionResources(batch.workspaceId, batch.sessionId, workspace.worktreePath, () =>
		sendHostMessageToSession(batch.sessionId, SUBAGENT_BATCH_CUSTOM_TYPE, text, details),
	).catch((error) => log.warn(`could not tell batch ${batch.id}'s chat about it`, error));
}

async function finishParallel(
	batchId: string,
	by: "user" | "agent",
	cwd: string,
): Promise<SubagentBatch | undefined> {
	for (const member of find(batchId)?.members ?? []) {
		const record = worktreeRecordOf(member);
		if (member.applied || !record || !isUnappliedIsolated(subagentWorktreeSummary(record)))
			continue;
		await discardSubagentWorktree(record.id).catch((error) =>
			log.warn(`could not discard batch ${batchId} part ${member.label}`, error),
		);
	}
	const finished = update(batchId, (stored) => {
		stored.state = "applied";
		stored.integration = stored.checks.map((command) => ({ command, state: "queued" }));
		for (const member of stored.members) {
			dropUnfinishedRuns(batchId, member);
			const record = worktreeRecordOf(member);
			if (record) member.isolated = subagentWorktreeSummary(record);
			else if (member.isolated && !member.applied)
				member.isolated = { ...member.isolated, state: "discarded" };
		}
	});
	publish(finished);
	if (!finished) return undefined;
	void runIntegration(finished, by, cwd);
	return finished;
}

async function runIntegration(
	batch: SubagentBatch,
	by: "user" | "agent",
	cwd: string,
): Promise<void> {
	if (batch.checks.length > 0) {
		const key = integrationKey(batch.id);
		const controller = new AbortController();
		integrationRuns.set(key, controller);
		await runChecks({
			queueKey: batch.workspaceId,
			cwd,
			commands: batch.checks,
			signal: controller.signal,
			onUpdate: (results) => {
				if (controller.signal.aborted) return;
				publish(
					update(batch.id, (stored) => {
						stored.integration = results;
					}),
				);
			},
		}).catch((error) => log.warn(`integration checks of batch ${batch.id} failed`, error));
		if (integrationRuns.get(key) !== controller) return;
		integrationRuns.delete(key);
	}
	const done = find(batch.id);
	if (done) await postToChat(done, parallelResultText(done, by), parallelDetails(done, by));
}

export interface ParallelApplyRequest {
	labels: string[] | "all";
	mode: "apply" | "markers";
	confirmOutOfBounds: boolean;
	by: "user" | "agent";
}

export interface ParallelApplied {
	batch: SubagentBatch;
	applied: string[];
	stopped?: { label: string; reason: "conflict" | "out-of-bounds" };
}

export function applyParallel(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	request: ParallelApplyRequest,
	cwd: string,
): Promise<ParallelApplied> {
	return withBatchDecision(batchId, () =>
		applyParts(workspaceId, sessionId, batchId, request, cwd),
	);
}

async function strayFiles(
	batchId: string,
	targets: readonly SubagentBatchMember[],
): Promise<Map<string, string[]>> {
	const strays = new Map<string, string[]>();
	for (const member of targets) {
		const record = worktreeRecordOf(member);
		if (!record) continue;
		let changes: GitFileChange[];
		try {
			changes = await changedFiles(record);
		} catch (error) {
			log.warn(`could not check the files batch ${batchId} part ${member.label} changed`, error);
			throw new CodedError(
				"BATCH_OWNERSHIP_UNCHECKED",
				`Nothing was applied: part ${member.label}'s changes could not be listed to check them against the files it owns.`,
			);
		}
		const stray = outOfBounds(
			member.owns ?? [],
			changes.map((change) => change.path),
		);
		strays.set(member.label, stray);
	}
	return strays;
}

async function applyParts(
	workspaceId: string,
	sessionId: string,
	batchId: string,
	request: ParallelApplyRequest,
	cwd: string,
): Promise<ParallelApplied> {
	const batch = ownBatch(workspaceId, sessionId, batchId);
	if (batch.kind !== "parallel") throw unavailable("Only a parallel batch applies parts in order.");
	if (batch.state === "applied" || batch.state === "discarded")
		throw unavailable("This batch is already decided.");
	if (isLive(batch)) throw unavailable("Stop the batch or wait for its parts before applying.");
	const wanted = request.labels === "all" ? undefined : new Set(request.labels);
	const targets = pendingParts(batch).filter((member) => !wanted || wanted.has(member.label));
	const strays = await strayFiles(batchId, targets);
	const applied: string[] = [];
	let stopped: ParallelApplied["stopped"];
	for (const member of targets) {
		const record = worktreeRecordOf(member);
		if (!record) continue;
		const stray = strays.get(member.label) ?? [];
		if (stray.length > 0 && !(request.confirmOutOfBounds && member.outOfBounds?.length)) {
			publish(
				updateMember(batchId, member.label, (stored) => {
					stored.outOfBounds = stray.slice(0, CHANGES_LIMIT);
				}),
			);
			stopped = { label: member.label, reason: "out-of-bounds" };
			break;
		}
		const result = await applySubagentWorktree(record.id, request.mode, request.by);
		const done = result.state === "applied";
		publish(
			updateMember(batchId, member.label, (stored) => {
				stored.isolated = subagentWorktreeSummary(result);
				if (done) stored.applied = true;
			}),
		);
		if (!done) {
			stopped = { label: member.label, reason: "conflict" };
			break;
		}
		applied.push(member.label);
	}
	const current = find(batchId) ?? batch;
	const finished =
		!stopped &&
		current.members.some((member) => member.applied) &&
		pendingParts(current).length === 0
			? await finishParallel(batchId, request.by, cwd)
			: undefined;
	return {
		batch: projectBatch(finished ?? current),
		applied,
		...(stopped ? { stopped } : {}),
	};
}

export function parallelBatchOf(
	workspaceId: string,
	sessionId: string,
	id: string,
): SubagentBatch | undefined {
	const batch = find(id);
	return batch?.kind === "parallel" &&
		batch.workspaceId === workspaceId &&
		batch.sessionId === sessionId
		? batch
		: undefined;
}

export function batchOfMember(childSessionId: string): SubagentBatch | undefined {
	return memberOf(childSessionId)?.batch;
}
