import type {
	CheckRunResult,
	GitFileChange,
	SubagentBatch,
	SubagentBatchMember,
} from "@thinkrail/contracts";

export type CandidateState =
	| "waiting"
	| "preparing"
	| "working"
	| "finished"
	| "failed"
	| "stopped"
	| "interrupted"
	| "refused";

export function candidateState(member: SubagentBatchMember): CandidateState {
	switch (member.status) {
		case "pending":
			return "waiting";
		case "preparing":
			return "preparing";
		case "running":
			return "working";
		case "completed":
			return "finished";
		case "error":
			return "failed";
		case "aborted":
			return "stopped";
		case "interrupted":
			return "interrupted";
		case "refused":
			return "refused";
	}
}

export function isLiveCandidate(member: SubagentBatchMember): boolean {
	const state = candidateState(member);
	return state === "waiting" || state === "preparing" || state === "working";
}

export function isBatchLive(batch: SubagentBatch): boolean {
	return batch.members.some(isLiveCandidate);
}

export function isCheckDone(check: CheckRunResult): boolean {
	return check.state !== "queued" && check.state !== "running";
}

export function checksPassed(member: SubagentBatchMember): number {
	return member.checks.filter((check) => check.state === "passed").length;
}

const FINISH_RANK: Record<CandidateState, number> = {
	finished: 0,
	stopped: 1,
	interrupted: 1,
	failed: 2,
	refused: 3,
	working: 4,
	preparing: 4,
	waiting: 4,
};

export function rankCandidates(batch: SubagentBatch): string[] {
	return batch.members
		.slice()
		.sort(
			(a, b) =>
				checksPassed(b) - checksPassed(a) ||
				FINISH_RANK[candidateState(a)] - FINISH_RANK[candidateState(b)] ||
				a.label.localeCompare(b.label),
		)
		.map((member) => member.label);
}

export function leadingCandidate(batch: SubagentBatch): string | undefined {
	if (isBatchLive(batch) || batch.state === "applied" || batch.state === "discarded")
		return undefined;
	const [first] = rankCandidates(batch);
	const member = batch.members.find((candidate) => candidate.label === first);
	return member && (member.isolated?.files ?? 0) > 0 ? member.label : undefined;
}

export interface FileMatrixRow {
	path: string;
	changes: Readonly<Record<string, GitFileChange>>;
	count: number;
}

export function fileMatrix(batch: SubagentBatch): FileMatrixRow[] {
	const rows = new Map<string, Record<string, GitFileChange>>();
	for (const member of batch.members)
		for (const change of member.changes ?? []) {
			const row = rows.get(change.path) ?? {};
			row[member.label] = change;
			rows.set(change.path, row);
		}
	return [...rows]
		.map(([path, changes]) => ({ path, changes, count: Object.keys(changes).length }))
		.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
}

export function likelyEnvironment(batch: SubagentBatch): Set<string> {
	const flagged = new Set<string>();
	const ran = batch.members.filter((member) => member.checks.length > 0);
	if (ran.length < 2) return flagged;
	for (const command of batch.checks) {
		const results = ran.map((member) =>
			member.checks.find((check) => check.command === command && isCheckDone(check)),
		);
		const [first] = results;
		if (
			first &&
			first.state !== "passed" &&
			results.every((result) => result?.state === first.state)
		)
			flagged.add(command);
	}
	return flagged;
}

export function canApply(batch: SubagentBatch, member: SubagentBatchMember): boolean {
	const state = member.isolated?.state;
	return (
		(batch.state === "settled" || batch.state === "running") &&
		!isBatchLive(batch) &&
		(member.isolated?.files ?? 0) > 0 &&
		(state === "ready" || state === "interrupted" || state === "conflict")
	);
}

export function canReview(member: SubagentBatchMember): boolean {
	const isolated = member.isolated;
	return (
		isolated?.baseTree !== undefined &&
		isolated.headTree !== undefined &&
		isolated.state !== "discarded" &&
		isolated.state !== "lost"
	);
}

export function hasWorktree(member: SubagentBatchMember): boolean {
	return canReview(member) && !isLiveCandidate(member) && member.isolated?.worktreeRemoved !== true;
}

export function firstLine(text: string): string {
	return text.trim().split("\n", 1)[0] ?? "";
}
