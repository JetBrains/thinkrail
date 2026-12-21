import { RiRepeatLine as LoopIcon, RiDiscussLine as ReviewIcon } from "@remixicon/react";
import type { ReviewComment, SubagentReviewLoop } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { InlineButton } from "@thinkrail/ui/button";
import { createContext, useContext } from "react";
import {
	REVIEW_TALLY_ORDER,
	type ReviewFindingState,
	type ReviewLoopTally,
	reviewLoopTally,
} from "../lib";
import { formatCost } from "./SessionStatsBar";

export interface ReviewLoops {
	findingsOf: (loopId: string, round: number) => readonly ReviewComment[];
	openReview: () => void;
}

export const ReviewLoopsContext = createContext<ReviewLoops | null>(null);

function stateText(t: Translator, state: ReviewFindingState, count: number): string {
	switch (state) {
		case "fixed":
			return t("chat.reviewLoop.fixed", { count });
		case "dismissed":
			return t("chat.reviewLoop.dismissed", { count });
		case "escalated":
			return t("chat.reviewLoop.escalated", { count });
		case "open":
			return t("chat.reviewLoop.open", { count });
		case "draft":
			return t("chat.reviewLoop.drafts", { count });
	}
}

export function reviewTallyText(t: Translator, tally: ReviewLoopTally): string {
	if (tally.total === 0) return t("chat.reviewLoop.noFindings");
	const states = REVIEW_TALLY_ORDER.filter((state) => tally[state] > 0)
		.map((state) => stateText(t, state, tally[state]))
		.join(" · ");
	return t("chat.reviewLoop.findings", { count: tally.total, states });
}

export function ReviewLoopStrip({ loop }: { loop: SubagentReviewLoop }) {
	const t = useT();
	const loops = useContext(ReviewLoopsContext);
	const tally = loops ? reviewLoopTally(loops.findingsOf(loop.id, loop.round)) : undefined;
	const costs = loop.costs.some((cost) => cost > 0) ? loop.costs.map(formatCost).join(" · ") : "";
	return (
		<div
			data-testid="review-loop-strip"
			data-loop={loop.id}
			data-round={loop.round}
			data-rounds={loop.rounds}
			className="flex min-w-0 flex-col gap-4 rounded-md border border-border-default bg-container-elevated-bg px-12 py-8 tr-text-metadata"
		>
			<div className="flex min-w-0 flex-wrap items-center gap-4">
				<LoopIcon aria-hidden className="size-12 shrink-0 text-text-muted" />
				<span data-testid="review-loop-round" className="shrink-0 text-text-default">
					{t("chat.reviewLoop.round", { round: loop.round, rounds: loop.rounds })}
				</span>
				{tally ? (
					<>
						<span aria-hidden className="text-text-muted">
							·
						</span>
						<span
							data-testid="review-loop-tally"
							data-escalated={tally.escalated > 0 || undefined}
							className="min-w-0 text-text-muted"
						>
							{reviewTallyText(t, tally)}
						</span>
					</>
				) : null}
				{loops ? (
					<InlineButton
						iconLeft={ReviewIcon}
						data-testid="review-loop-open"
						onClick={loops.openReview}
						className="ml-auto shrink-0"
					>
						{t("chat.reviewLoop.openInReview")}
					</InlineButton>
				) : null}
			</div>
			{costs ? (
				<span data-testid="review-loop-costs" className="text-text-muted">
					{t("chat.reviewLoop.costs", { costs })}
				</span>
			) : null}
		</div>
	);
}
