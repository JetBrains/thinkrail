import type { ReviewComment } from "@thinkrail/contracts";

export type ReviewFindingState = "draft" | "open" | "escalated" | "fixed" | "dismissed";

export function reviewFindingState(
	comment: Pick<ReviewComment, "status" | "triage">,
): ReviewFindingState {
	if (comment.status === "resolved") return "fixed";
	if (comment.status === "dismissed") return "dismissed";
	if (comment.status === "draft") return "draft";
	return comment.triage?.action === "escalate" ? "escalated" : "open";
}

export type ReviewLoopTally = Record<ReviewFindingState, number> & { total: number };

export function reviewLoopTally(
	comments: readonly Pick<ReviewComment, "status" | "triage">[],
): ReviewLoopTally {
	const tally: ReviewLoopTally = {
		total: comments.length,
		draft: 0,
		open: 0,
		escalated: 0,
		fixed: 0,
		dismissed: 0,
	};
	for (const comment of comments) tally[reviewFindingState(comment)] += 1;
	return tally;
}

export const REVIEW_TALLY_ORDER: readonly ReviewFindingState[] = [
	"fixed",
	"dismissed",
	"escalated",
	"open",
	"draft",
];

export interface ReviewLoopRound {
	loopId: string;
	round: number;
	comments: ReviewComment[];
}

export function reviewLoopRounds(comments: readonly ReviewComment[]): ReviewLoopRound[] {
	const rounds = new Map<string, ReviewLoopRound>();
	for (const comment of comments) {
		const loop = comment.loop;
		if (!loop) continue;
		const key = JSON.stringify([loop.id, loop.round]);
		const group = rounds.get(key);
		if (group) group.comments.push(comment);
		else rounds.set(key, { loopId: loop.id, round: loop.round, comments: [comment] });
	}
	return [...rounds.values()];
}
