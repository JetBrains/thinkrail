import type {
	DigestProgress,
	IndexState,
	SessionListRow,
	SessionRef,
	StatsParams,
} from "./core.ts";
import type { DigestStore, SessionDigest } from "./digest.ts";
import {
	attributedSubagents,
	listRows,
	parseSessionsListParams,
	type SessionsListInput,
} from "./list.ts";
import type { SubagentJoin } from "./subagents.ts";
import type { SessionSummary } from "./summary.ts";
import type { ContextWindowLookup } from "./timeline.ts";

/** What a statistics query reads: the list's input plus the digests and host lookups. */
export interface StatsInput extends SessionsListInput {
	digests: DigestStore;
	contextWindow?: ContextWindowLookup;
	/** How long a query waits for missing digests before answering with what is built. */
	budgetMs?: number;
	/** The user's labels of a session (the embedder's store); none when omitted. */
	labelsOf?: (sessionId: string) => readonly string[];
}

/** A session in scope with a digest (its file's latest), at its index in the result's `sessions`. */
export interface ScopedSession {
	index: number;
	row: SessionListRow;
	summary: SessionSummary;
	digest: SessionDigest;
	join: SubagentJoin | null;
}

export interface StatsScope {
	state: IndexState;
	/** The scope's list rows, start descending; `sessions` are their refs. */
	rows: readonly SessionListRow[];
	/** Each row with an indexed summary and that summary, both read before the digests are waited for. */
	placed: readonly { row: SessionListRow; summary: SessionSummary; rewindJoin?: SubagentJoin }[];
	sessions: SessionRef[];
	ready: ScopedSession[];
	progress: DigestProgress;
}

const BUDGET_MS = 150;

/** `{ scope }` params of `stats.usage` and `findings.list`. */
export function parseStatsParams(value: unknown, method: string): StatsParams {
	try {
		return { scope: parseSessionsListParams(value).scope };
	} catch {
		throw new Error(`Invalid ${method} params`);
	}
}

export function refOf(row: SessionListRow): SessionRef {
	return {
		sessionId: row.sessionId,
		title: row.title,
		firstPrompt: row.firstPrompt,
		start: row.start.value,
		projectId: row.projectId,
		workspaceId: row.workspaceId,
		workspaceState: row.workspaceState,
	};
}

/** The index is ready and every session of the scope has a digest (a growing file's previous one counts). */
export function digestsComplete(state: IndexState, progress: DigestProgress): boolean {
	return state.phase === "ready" && progress.ready === progress.total;
}

async function scopeOf(
	input: StatsInput,
	state: IndexState,
	progressOf: (summaries: readonly SessionSummary[]) => Promise<DigestProgress>,
): Promise<StatsScope> {
	const rows = await listRows(input);
	const summaries: SessionSummary[] = [];
	const placed: (StatsScope["placed"][number] & { index: number })[] = [];
	rows.forEach((row, index) => {
		const summary = input.index.summaryOf(row.sessionId);
		if (!summary) return;
		summaries.push(summary);
		const rewindJoin = summary.rewindUsage ? attributedSubagents(input.index, summary) : undefined;
		placed.push({ row, summary, index, ...(rewindJoin ? { rewindJoin } : {}) });
	});
	const progress = await progressOf(summaries);
	const ready: ScopedSession[] = [];
	for (const { row, summary, index, rewindJoin } of placed) {
		const digest = input.digests.latest(summary);
		if (digest)
			ready.push({
				index,
				row,
				summary,
				digest,
				join: rewindJoin ?? attributedSubagents(input.index, summary),
			});
	}
	return {
		state,
		rows,
		placed,
		sessions: rows.map(refOf),
		ready,
		progress,
	};
}

/**
 * The scope's sessions (the list's rows, start descending) and their files' latest digests (a growing
 * file's previous revision while its new one is built); missing ones are queued newest first and waited
 * for up to the budget.
 */
export function statsScope(input: StatsInput, state: IndexState): Promise<StatsScope> {
	return scopeOf(input, state, (summaries) =>
		input.digests.ensure(summaries, input.budgetMs ?? BUDGET_MS),
	);
}

/** The scope with the digests built so far: it queues and waits for none. */
export function builtScope(input: StatsInput, state: IndexState): Promise<StatsScope> {
	return scopeOf(input, state, async (summaries) => input.digests.progress(summaries));
}
