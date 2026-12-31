import {
	compareResourceHistory,
	isLiveResource,
	type ResourceKind,
	type ResourceRecord,
	resourceHistoryCursor,
	resourceRecordId,
	resourceRuns,
	type SessionResources,
	type SubagentIsolatedSummary,
	type SubagentResourceSummary,
} from "@thinkrail/contracts";
import type { ConnectionStatus } from "../transport";

export interface ChatResourceScope {
	workspaceId: string;
	sessionId: string;
}

export interface ChatResourceRead extends ChatResourceScope {
	connectionGeneration: number;
	revision: number;
}

export interface ChatResourceProjection {
	snapshot: SessionResources | null;
	older?: readonly ResourceRecord[];
	revision: number;
	connectionGeneration: number | null;
	fresh: boolean;
	error: string | null;
	retrying?: boolean;
}

export type ChatResourceSnapshots = Record<string, Record<string, ChatResourceProjection>>;

export interface ChatResourceState {
	status: ConnectionStatus;
	protocolVersion: number | null;
	connectionGeneration: number;
	resourceSnapshots: ChatResourceSnapshots;
	removedWorkspaceIds: Record<string, true>;
	deletedSessionsByWorkspace: Record<string, Record<string, true>>;
}

export function staleChatResources(snapshots: ChatResourceSnapshots): ChatResourceSnapshots {
	return Object.fromEntries(
		Object.entries(snapshots).map(([workspaceId, sessions]) => [
			workspaceId,
			Object.fromEntries(
				Object.entries(sessions).map(([sessionId, projection]) => [
					sessionId,
					{ ...projection, fresh: false },
				]),
			),
		]),
	);
}

function snapshotRecords(snapshot: SessionResources | null | undefined): ResourceRecord[] {
	return [
		...(snapshot?.commands ?? []).map((summary): ResourceRecord => ({ kind: "command", summary })),
		...(snapshot?.subagents ?? []).map(
			(summary): ResourceRecord => ({ kind: "subagent", summary }),
		),
	];
}

function recordKey(record: ResourceRecord): string {
	return `${record.kind}:${resourceRecordId(record)}`;
}

/** The history a record pages with: the chat's own commands, or the delegation runs everything else rides in. */
export function historyKind(record: ResourceRecord): ResourceKind {
	return record.kind === "command" && record.summary.ownerSessionId === undefined
		? "command"
		: "subagent";
}

export function heldResources(
	projection: Pick<ChatResourceProjection, "snapshot" | "older"> | undefined,
): ResourceRecord[] {
	const current = snapshotRecords(projection?.snapshot);
	const held = new Set(current.map(recordKey));
	return [
		...current,
		...(projection?.older ?? []).filter((record) => !held.has(recordKey(record))),
	];
}

function newestFirst(a: ResourceRecord, b: ResourceRecord): number {
	return compareResourceHistory(resourceHistoryCursor(a), resourceHistoryCursor(b));
}

export interface HistoryUnit {
	root: ResourceRecord;
	records: ResourceRecord[];
}

/** What history pages by, newest first: each finished own command, or each finished delegation run with its subtree. */
export function finishedUnits(
	projection: Pick<ChatResourceProjection, "snapshot" | "older"> | undefined,
	kind: ResourceKind,
): HistoryUnit[] {
	const records = heldResources(projection);
	const units =
		kind === "command"
			? records
					.filter((record) => historyKind(record) === "command" && !isLiveResource(record))
					.map((record) => ({ root: record, records: [record] }))
			: resourceRuns(records)
					.filter((run) => !run.live)
					.map(({ root, records }) => ({ root, records }));
	return units.sort((a, b) => newestFirst(a.root, b.root));
}

export function carryOlderResources(
	previous: ChatResourceProjection | undefined,
	next: SessionResources,
): readonly ResourceRecord[] | undefined {
	const carried = (["command", "subagent"] as const).flatMap((kind) => {
		if (!previous?.older?.some((record) => historyKind(record) === kind)) return [];
		const chain = finishedUnits(previous, kind);
		const oldest = finishedUnits({ snapshot: next }, kind).at(-1);
		const at = oldest
			? chain.findIndex((unit) => recordKey(unit.root) === recordKey(oldest.root))
			: -1;
		if (at === -1) return [];
		const taken = new Set(snapshotRecords(next).map(recordKey));
		return chain
			.slice(at + 1)
			.flatMap((unit) => unit.records)
			.filter((record) => !taken.has(recordKey(record)));
	});
	return carried.length > 0 ? carried : undefined;
}

export function appendOlderResources(
	projection: ChatResourceProjection,
	kind: ResourceKind,
	after: string,
	page: readonly ResourceRecord[],
): readonly ResourceRecord[] | null {
	const last = finishedUnits(projection, kind).at(-1);
	if (!last || resourceRecordId(last.root) !== after) return null;
	const known = new Set(heldResources(projection).map(recordKey));
	return [
		...(projection.older ?? []),
		...page.filter((record) => historyKind(record) === kind && !known.has(recordKey(record))),
	];
}

export function withIsolatedSummary(
	projection: ChatResourceProjection,
	childSessionId: string,
	isolated: SubagentIsolatedSummary | undefined,
): ChatResourceProjection {
	const patch = (summary: SubagentResourceSummary): SubagentResourceSummary => {
		if (summary.childSessionId !== childSessionId) return summary;
		const { isolated: _previous, ...rest } = summary;
		return isolated ? { ...rest, isolated } : rest;
	};
	return {
		...projection,
		snapshot: projection.snapshot && {
			...projection.snapshot,
			subagents: projection.snapshot.subagents.map(patch),
		},
		...(projection.older
			? {
					older: projection.older.map(
						(record): ResourceRecord =>
							record.kind === "subagent"
								? { kind: "subagent", summary: patch(record.summary) }
								: record,
					),
				}
			: {}),
	};
}

export function refreshOlderResources(
	older: readonly ResourceRecord[],
	page: readonly ResourceRecord[],
): readonly ResourceRecord[] {
	const fresh = new Map(page.map((record) => [recordKey(record), record]));
	return older.map((record) => fresh.get(recordKey(record)) ?? record);
}

function carriesIsolated(unit: HistoryUnit): boolean {
	return unit.records.some(
		(record) => record.kind === "subagent" && record.summary.isolated !== undefined,
	);
}

export function isolatedHistoryRefresh(
	projection: Pick<ChatResourceProjection, "snapshot" | "older"> | undefined,
	refreshed: ReadonlySet<string>,
): { before: ResourceRecord; runs: number } | undefined {
	const older = new Set((projection?.older ?? []).map(recordKey));
	const chain = finishedUnits(projection, "subagent");
	const stale = (unit: HistoryUnit) =>
		older.has(recordKey(unit.root)) &&
		!refreshed.has(resourceRecordId(unit.root)) &&
		carriesIsolated(unit);
	const first = chain.findIndex(stale);
	const anchor = chain[first - 1];
	return first > 0 && anchor
		? { before: anchor.root, runs: chain.findLastIndex(stale) - first + 1 }
		: undefined;
}
