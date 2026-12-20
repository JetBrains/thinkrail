import {
	type BackgroundCommandOutputResult,
	type BackgroundCommandStatus,
	type BackgroundCommandSummary,
	compareResourceHistory,
	isLiveResource,
	RESOURCE_HISTORY_MAX_PAGE_LIMIT,
	RESOURCE_HISTORY_PAGE_LIMIT,
	type ResourceHistoryCursor,
	type ResourceHistoryPage,
	type ResourceKind,
	type ResourceRecord,
	type ResourceRun,
	resourceHistoryCursor,
	resourceRecordId,
	resourceRuns,
	type SessionResources,
	type SubagentBatchRef,
	type SubagentResourceSummary,
	tallyResources,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import type { BackgroundCommandSnapshot, BackgroundCommands } from "pi-background-commands";
import type { ChildHandle, DelegationService, LifecycleEvent } from "pi-delegation";
import { USER_RUN_CREATED_BY } from "pi-subagents";
import {
	archivedCommandOutput,
	finishedResources,
	pageResources,
	recordResource,
} from "../resourceHistory";
import { peerSummaries, withSessionResources } from "./agentSessionManager";
import { commandPortsFor } from "./commandPorts";
import {
	childCommandServices,
	delegationServiceFor,
	INTERRUPTED_ABORT_REASON,
	isolatedSummaries,
	stopSessionChildren,
} from "./delegation";
import { mcpResourceSummaries } from "./mcpSessions";
import { interruptedQuestions, questionSummaries } from "./subagentQuestions";

let publish: (payload: { workspaceId: string; sessionId: string }) => void = () => {};
export function setSessionResourcesPublisher(fn: typeof publish): void {
	publish = fn;
}
export function publishSessionResourcesChanged(workspaceId: string, sessionId: string): void {
	publish({ workspaceId, sessionId });
}

/** A batch member as its chat's Resources show it; `blind` withholds its model. */
export interface SubagentBatchView {
	batch: SubagentBatchRef;
	blind: boolean;
}

type BatchViews = (
	workspaceId: string,
	rootSessionId: string,
) => ReadonlyMap<string, SubagentBatchView>;

let batchViews: BatchViews = () => new Map();

/** The host's batches, read at every Resources snapshot; `null` restores none. */
export function setSubagentBatchViews(fn: BatchViews | null): void {
	batchViews = fn ?? (() => new Map());
}

function unavailable(): CodedError {
	return new CodedError("RESOURCE_UNAVAILABLE", "Resource unavailable");
}

function childFor(
	workspaceId: string,
	parentSessionId: string,
	childSessionId: string,
): ChildHandle {
	const child = delegationServiceFor(workspaceId).findChild(childSessionId);
	if (
		!child ||
		child.record.scope !== workspaceId ||
		child.record.rootSessionId !== parentSessionId
	)
		throw unavailable();
	return child;
}

function subagentSummary(
	{ record, snapshot }: ChildHandle,
	service: DelegationService,
): SubagentResourceSummary | undefined {
	if (!snapshot) return undefined;
	const live = snapshot.status === "running" || snapshot.status === "queued";
	const questions = questionSummaries(service, record.sessionId);
	return {
		childSessionId: record.sessionId,
		parentSessionId: record.rootSessionId,
		...(record.depth > 1 ? { spawnedBy: record.parentSessionId, depth: record.depth } : {}),
		...(record.info.createdBy === USER_RUN_CREATED_BY ? { startedBy: "user" as const } : {}),
		...(record.info.roleName !== undefined ? { roleName: record.info.roleName.slice(0, 200) } : {}),
		task: snapshot.task.slice(0, 2000),
		status: snapshot.status,
		createdAt: record.createdAt,
		...(record.info.detached === true ? { detached: true } : {}),
		...(snapshot.details.model !== undefined ? { model: snapshot.details.model } : {}),
		...(snapshot.details.thinkingLevel !== undefined
			? { thinkingLevel: snapshot.details.thinkingLevel }
			: {}),
		...(snapshot.details.abortReason !== undefined
			? { abortReason: snapshot.details.abortReason }
			: {}),
		...(live ? {} : { durationMs: snapshot.details.durationMs }),
		...(questions ? { questions } : {}),
	};
}

function treeOf(workspaceId: string, rootSessionId: string): ChildHandle[] {
	const service = delegationServiceFor(workspaceId);
	const tree: ChildHandle[] = [];
	let level = [rootSessionId];
	while (level.length > 0) {
		const next: string[] = [];
		for (const parent of level)
			for (const child of service.childrenOf(parent)) {
				if (child.record.scope !== workspaceId || child.record.rootSessionId !== rootSessionId)
					continue;
				tree.push(child);
				next.push(child.sessionId);
			}
		level = next;
	}
	return tree;
}

function ownedChildren(workspaceId: string, parentSessionId: string): ResourceRecord[] {
	const service = delegationServiceFor(workspaceId);
	return treeOf(workspaceId, parentSessionId).flatMap((child): ResourceRecord[] => {
		const summary = subagentSummary(child, service);
		return summary ? [{ kind: "subagent", summary }] : [];
	});
}

function ownedSummary(
	snapshot: BackgroundCommandSnapshot,
	sessionId: string,
	owner: string | undefined,
): BackgroundCommandSummary {
	const { addresses: _addresses, ...summary } = snapshot;
	return owner === undefined ? summary : { ...summary, sessionId, ownerSessionId: owner };
}

interface CommandOwner {
	ownerSessionId?: string;
	commands: BackgroundCommands;
}

function commandOwners(
	workspaceId: string,
	sessionId: string,
	commands: BackgroundCommands,
): CommandOwner[] {
	return [{ commands }, ...childCommandServices(workspaceId, sessionId)];
}

function commandSummary(
	workspaceId: string,
	sessionId: string,
	snapshot: BackgroundCommandSnapshot,
	owner?: string,
): BackgroundCommandSummary {
	const ports = commandPortsFor(workspaceId, owner ?? sessionId, snapshot.id);
	const summary = ownedSummary(snapshot, sessionId, owner);
	return ports ? { ...summary, ports } : summary;
}

function commandRecords(
	workspaceId: string,
	sessionId: string,
	commands: BackgroundCommands,
): ResourceRecord[] {
	return commandOwners(workspaceId, sessionId, commands).flatMap(({ ownerSessionId, commands }) =>
		commands.list().map(
			(snapshot): ResourceRecord => ({
				kind: "command",
				summary: commandSummary(workspaceId, sessionId, snapshot, ownerSessionId),
			}),
		),
	);
}

function findCommand(
	workspaceId: string,
	sessionId: string,
	commands: BackgroundCommands,
	commandId: string,
) {
	for (const owner of commandOwners(workspaceId, sessionId, commands)) {
		const handle = owner.commands.find(commandId);
		if (handle) return { handle, ownerSessionId: owner.ownerSessionId };
	}
	return undefined;
}

function historyOf(
	scope: { workspaceId: string; sessionId: string },
	kind: ResourceKind,
	current: readonly ResourceRecord[],
) {
	const live = current.filter(isLiveResource);
	const settled = new Map(
		current
			.filter((record) => !isLiveResource(record))
			.map((record) => [resourceRecordId(record), record]),
	);
	const finished = finishedResources(scope, kind, new Set(live.map(resourceRecordId))).map(
		(record) => (record.summary.interrupted && settled.get(resourceRecordId(record))) || record,
	);
	const archived = new Set(finished.map(resourceRecordId));
	for (const [id, record] of settled) if (!archived.has(id)) finished.push(record);
	finished.sort((a, b) =>
		compareResourceHistory(resourceHistoryCursor(a), resourceHistoryCursor(b)),
	);
	return { live, finished };
}

function commandHistory(
	workspaceId: string,
	sessionId: string,
	commands: BackgroundCommands,
): ReturnType<typeof historyOf> {
	return historyOf(
		{ workspaceId, sessionId },
		"command",
		commandRecords(workspaceId, sessionId, commands),
	);
}

function subagentHistory(workspaceId: string, sessionId: string): ReturnType<typeof historyOf> {
	return historyOf({ workspaceId, sessionId }, "subagent", ownedChildren(workspaceId, sessionId));
}

export function interruptedSessionResources(
	workspaceId: string,
	sessionId: string,
	commands: BackgroundCommands,
): ResourceRecord[] {
	return [
		...commandHistory(workspaceId, sessionId, commands).finished,
		...subagentHistory(workspaceId, sessionId).finished,
	].filter(
		(record) =>
			record.summary.interrupted &&
			(record.kind === "command"
				? record.summary.ownerSessionId === undefined
				: record.summary.detached === true && record.summary.spawnedBy === undefined),
	);
}

function commandSummaries(records: readonly ResourceRecord[]): BackgroundCommandSummary[] {
	return records.flatMap((record) => (record.kind === "command" ? [record.summary] : []));
}

function asBatchMember(
	summary: SubagentResourceSummary,
	view: SubagentBatchView | undefined,
): SubagentResourceSummary {
	if (!view) return summary;
	if (!view.blind) return { ...summary, batch: view.batch };
	const { model: _model, thinkingLevel: _thinking, ...hidden } = summary;
	return { ...hidden, batch: view.batch };
}

function subagentSummaries(
	records: readonly ResourceRecord[],
	scope: { workspaceId: string; sessionId: string },
): SubagentResourceSummary[] {
	const isolated = isolatedSummaries(scope.workspaceId, scope.sessionId);
	const batches = batchViews(scope.workspaceId, scope.sessionId);
	return records.flatMap((record) => {
		if (record.kind !== "subagent") return [];
		const own = isolated.get(record.summary.childSessionId);
		const summary = own ? { ...record.summary, isolated: own } : record.summary;
		return [asBatchMember(summary, batches.get(summary.childSessionId))];
	});
}

function isOwnCommand(record: ResourceRecord): boolean {
	return record.kind === "command" && record.summary.ownerSessionId === undefined;
}

function newestFirst(a: ResourceRecord, b: ResourceRecord): number {
	return compareResourceHistory(resourceHistoryCursor(a), resourceHistoryCursor(b));
}

function delegationRuns(
	command: ReturnType<typeof historyOf>,
	subagent: ReturnType<typeof historyOf>,
) {
	const runs = resourceRuns([
		...subagent.live,
		...subagent.finished,
		...command.live,
		...command.finished,
	]).map((run) => ({
		...run,
		records: [run.root, ...run.records.filter((record) => record !== run.root).sort(newestFirst)],
	}));
	return {
		live: runs.filter((run) => run.live),
		finished: runs.filter((run) => !run.live).sort((a, b) => newestFirst(a.root, b.root)),
	};
}

function pageRuns(
	runs: readonly ResourceRun[],
	before: ResourceHistoryCursor | undefined,
	limit: number,
): { runs: ResourceRun[]; hasMore: boolean } {
	const older = before
		? runs.filter((run) => compareResourceHistory(before, resourceHistoryCursor(run.root)) < 0)
		: runs;
	const page: ResourceRun[] = [];
	let nodes = 0;
	for (const run of older) {
		if (page.length >= limit) break;
		if (page.length > 0 && nodes + run.records.length > RESOURCE_HISTORY_MAX_PAGE_LIMIT) break;
		page.push(run);
		nodes += run.records.length;
	}
	return { runs: page, hasMore: page.length < older.length };
}

export function getSessionResources(
	workspaceId: string,
	sessionId: string,
	cwd: string,
): Promise<SessionResources> {
	return withSessionResources(workspaceId, sessionId, cwd, async (commands) => {
		const peers = await peerSummaries(workspaceId, cwd, sessionId);
		const command = commandHistory(workspaceId, sessionId, commands);
		const subagent = subagentHistory(workspaceId, sessionId);
		const runs = delegationRuns(command, subagent);
		const ownFinished = command.finished.filter(isOwnCommand);
		const held = [
			...runs.live,
			...pageRuns(runs.finished, undefined, RESOURCE_HISTORY_PAGE_LIMIT).runs,
		].flatMap((run) => run.records);
		return {
			workspaceId,
			sessionId,
			commands: commandSummaries([
				...command.live.filter(isOwnCommand),
				...ownFinished.slice(0, RESOURCE_HISTORY_PAGE_LIMIT),
				...held,
			]),
			subagents: subagentSummaries(held, { workspaceId, sessionId }),
			mcpServers: mcpResourceSummaries(sessionId),
			history: {
				commands: tallyResources(ownFinished),
				subagents: tallyResources(subagent.finished),
			},
			peers,
		};
	});
}

export function getResourceHistoryPage(
	workspaceId: string,
	sessionId: string,
	cwd: string,
	request: { kind: ResourceKind; before?: ResourceHistoryCursor; limit?: number },
): Promise<ResourceHistoryPage> {
	const limit = Math.min(
		Math.max(Math.trunc(request.limit ?? RESOURCE_HISTORY_PAGE_LIMIT), 1),
		RESOURCE_HISTORY_MAX_PAGE_LIMIT,
	);
	return withSessionResources(workspaceId, sessionId, cwd, (commands): ResourceHistoryPage => {
		const command = commandHistory(workspaceId, sessionId, commands);
		if (request.kind === "command") {
			const page = pageResources(command.finished.filter(isOwnCommand), request.before, limit);
			return { kind: "command", items: commandSummaries(page.items), hasMore: page.hasMore };
		}
		const page = pageRuns(
			delegationRuns(command, subagentHistory(workspaceId, sessionId)).finished,
			request.before,
			limit,
		);
		const records = page.runs.flatMap((run) => run.records);
		return {
			kind: "subagent",
			items: subagentSummaries(records, { workspaceId, sessionId }),
			commands: commandSummaries(records),
			hasMore: page.hasMore,
		};
	});
}

export function readBackgroundCommandOutput(
	workspaceId: string,
	sessionId: string,
	commandId: string,
	cwd: string,
): Promise<BackgroundCommandOutputResult> {
	return withSessionResources(workspaceId, sessionId, cwd, (commands) => {
		const found = findCommand(workspaceId, sessionId, commands, commandId);
		const output = found?.handle.output;
		if (found && output)
			return {
				available: true,
				command: commandSummary(
					workspaceId,
					sessionId,
					found.handle.snapshot,
					found.ownerSessionId,
				),
				output,
			};
		const archived = commandHistory(workspaceId, sessionId, commands).finished.find(
			(record) => resourceRecordId(record) === commandId,
		);
		const log = archived && archivedCommandOutput({ workspaceId, sessionId }, commandId);
		return archived?.kind === "command" && log
			? { available: true, command: archived.summary, output: log }
			: { available: false };
	});
}

export function archiveCommandHistory(
	workspaceId: string,
	sessionId: string,
	commands: BackgroundCommands,
	closing: () => boolean,
	ownerSessionId?: string,
): { finish: () => void } {
	const withoutAddresses = (snapshot: BackgroundCommandSnapshot) =>
		ownedSummary(snapshot, sessionId, ownerSessionId);
	const scope = { workspaceId, sessionId };
	const recorded = new Map<string, BackgroundCommandStatus>();
	const requestedStops = new Set<string>();
	let finished = false;
	const sync = () => {
		if (finished) return;
		const listed = new Set<string>();
		for (const snapshot of commands.list()) {
			listed.add(snapshot.id);
			if (recorded.get(snapshot.id) === snapshot.status) continue;
			recorded.set(snapshot.id, snapshot.status);
			if (snapshot.status === "stopping" && !closing()) requestedStops.add(snapshot.id);
			const cutOff = snapshot.status === "stopped" && closing() && !requestedStops.has(snapshot.id);
			const record: ResourceRecord = {
				kind: "command",
				summary: cutOff
					? { ...withoutAddresses(snapshot), interrupted: true }
					: withoutAddresses(snapshot),
			};
			recordResource(
				scope,
				record,
				isLiveResource(record) ? undefined : commands.find(snapshot.id)?.output,
			);
		}
		for (const id of recorded.keys()) {
			if (listed.has(id)) continue;
			recorded.delete(id);
			requestedStops.delete(id);
		}
	};
	const unsubscribe = commands.onChange(sync);
	sync();
	return {
		finish: () => {
			sync();
			finished = true;
			unsubscribe();
			for (const snapshot of commands.list()) {
				if (!isLiveResource({ kind: "command", summary: snapshot })) continue;
				recordResource(
					scope,
					{ kind: "command", summary: { ...withoutAddresses(snapshot), interrupted: true } },
					commands.find(snapshot.id)?.output,
				);
			}
		},
	};
}

export function archiveSubagentRun(
	workspaceId: string,
	service: DelegationService,
	event: LifecycleEvent,
): void {
	if (event.type !== "run-queued" && event.type !== "run-started" && event.type !== "run-terminal")
		return;
	const child = service.findChild(event.sessionId);
	if (!child || child.record.scope !== workspaceId) return;
	const summary = subagentSummary(child, service);
	if (!summary) return;
	const terminal = event.type === "run-terminal";
	const cutOff =
		terminal && summary.status === "aborted" && summary.abortReason === INTERRUPTED_ABORT_REASON;
	const questions = cutOff ? interruptedQuestions(summary.questions) : summary.questions;
	recordResource(
		{ workspaceId, sessionId: event.rootSessionId },
		{
			kind: "subagent",
			summary: {
				...summary,
				...(terminal ? { finishedAt: Date.now() } : {}),
				...(cutOff ? { interrupted: true } : {}),
				...(questions ? { questions } : {}),
			},
		},
	);
}

export function stopBackgroundCommand(
	workspaceId: string,
	sessionId: string,
	commandId: string,
	cwd: string,
): Promise<void> {
	return withSessionResources(workspaceId, sessionId, cwd, (commands) => {
		const found = findCommand(workspaceId, sessionId, commands, commandId);
		if (!found) throw unavailable();
		found.handle.stop();
	});
}

export function stopSubagent(
	workspaceId: string,
	parentSessionId: string,
	childSessionId: string,
	cwd: string,
): Promise<void> {
	return withSessionResources(workspaceId, parentSessionId, cwd, () => {
		void childFor(workspaceId, parentSessionId, childSessionId)
			.abort("user")
			.catch(() => {});
	});
}

export function stopAllSubagents(
	workspaceId: string,
	parentSessionId: string,
	cwd: string,
): Promise<number> {
	return withSessionResources(
		workspaceId,
		parentSessionId,
		cwd,
		() => stopSessionChildren(workspaceId, parentSessionId, "user").stopped,
	);
}
