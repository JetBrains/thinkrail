import type { ReviewComment } from "@thinkrail/contracts";
import { useMemo } from "react";
import { useAppStore } from "@/store";
import { reviewLoopRounds } from "../lib";
import type { ReviewLoops } from "./ReviewLoopStrip";

const NO_FINDINGS: readonly ReviewComment[] = [];

export function useReviewLoops(workspaceId: string): ReviewLoops | null {
	const comments = useAppStore((s) => s.reviewsByWorkspace[workspaceId]?.comments);
	return useMemo(() => {
		if (!comments) return null;
		const rounds = new Map(
			reviewLoopRounds(comments).map((group) => [
				JSON.stringify([group.loopId, group.round]),
				group.comments,
			]),
		);
		return {
			findingsOf: (loopId: string, round: number) =>
				rounds.get(JSON.stringify([loopId, round])) ?? NO_FINDINGS,
			openReview: () => useAppStore.getState().requestToolView(workspaceId, "review"),
		};
	}, [comments, workspaceId]);
}
