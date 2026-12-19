import { expect, test } from "bun:test";
import type {
	ReviewComment,
	SubagentCompletionDetails,
	SubagentReviewLoop,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { reviewFindingState, reviewLoopRounds, reviewLoopTally } from "../lib";
import { SubagentResult } from "./BackgroundResult";
import { ReviewLoopStrip, type ReviewLoops, ReviewLoopsContext } from "./ReviewLoopStrip";
import { agentSummary } from "./tools/subagent/runDetails";

const loop: SubagentReviewLoop = { id: "loop-1", round: 1, rounds: 3, costs: [0.214] };

function finding(
	id: string,
	status: ReviewComment["status"],
	overrides: Partial<ReviewComment> = {},
): ReviewComment {
	return {
		id,
		reviewId: "rev",
		kind: "review",
		anchor: null,
		body: `Finding ${id}`,
		status,
		anchorState: "anchored",
		author: "agent",
		loop: { id: "loop-1", round: 1, childSessionId: "reviewer-1" },
		createdAt: 1,
		...overrides,
	};
}

const FINDINGS = [
	finding("a", "resolved", { triage: { action: "fix", by: "agent", at: 2 } }),
	finding("b", "resolved"),
	finding("c", "dismissed", {
		triage: { action: "dismiss", reason: "Intended.", by: "agent", at: 2 },
	}),
	finding("d", "sent", { triage: { action: "escalate", reason: "Which?", by: "agent", at: 2 } }),
	finding("e", "sent"),
	finding("f", "sent", { loop: { id: "loop-1", round: 2, childSessionId: "reviewer-1" } }),
];

function loops(opened: string[] = []): ReviewLoops {
	const rounds = reviewLoopRounds(FINDINGS);
	return {
		findingsOf: (loopId, round) =>
			rounds.find((group) => group.loopId === loopId && group.round === round)?.comments ?? [],
		openReview: () => opened.push("review"),
	};
}

function html(
	value: ReviewLoops | null,
	node: ReactNode = <ReviewLoopStrip loop={loop} />,
): string {
	return renderToStaticMarkup(
		<TooltipProvider>
			<ReviewLoopsContext.Provider value={value}>{node}</ReviewLoopsContext.Provider>
		</TooltipProvider>,
	);
}

function text(markup: string, testId: string): string {
	const start = markup.indexOf(`data-testid="${testId}"`);
	if (start < 0) throw new Error(`missing ${testId}`);
	const open = markup.indexOf(">", start) + 1;
	return markup.slice(open, markup.indexOf("</", open)).replaceAll("&#x27;", "'");
}

test("finding states and tallies: fixed, dismissed, escalated, open, by loop round", () => {
	expect(FINDINGS.map(reviewFindingState)).toEqual([
		"fixed",
		"fixed",
		"dismissed",
		"escalated",
		"open",
		"open",
	]);
	expect(reviewLoopRounds(FINDINGS).map((group) => [group.round, group.comments.length])).toEqual([
		[1, 5],
		[2, 1],
	]);
	expect(reviewLoopTally(FINDINGS.slice(0, 5))).toEqual({
		total: 5,
		draft: 0,
		open: 1,
		escalated: 1,
		fixed: 2,
		dismissed: 1,
	});
});

test("the strip names the round, this round's tallies, the cost per round and Open in Review", () => {
	const markup = html(loops());
	expect(markup).toContain('data-testid="review-loop-strip"');
	expect(markup).toContain('data-round="1"');
	expect(text(markup, "review-loop-round")).toBe("Round 1 of 3");
	expect(text(markup, "review-loop-tally")).toBe(
		"5 findings: 2 fixed · 1 dismissed · 1 escalated · 1 open",
	);
	expect(markup).toContain('data-escalated="true"');
	expect(text(markup, "review-loop-costs")).toBe("Cost per round: $0.214");
	expect(markup).toContain('data-testid="review-loop-open"');
	const later = html(loops(), <ReviewLoopStrip loop={{ ...loop, round: 3, costs: [0, 0, 0] }} />);
	expect(text(later, "review-loop-round")).toBe("Round 3 of 3");
	expect(text(later, "review-loop-tally")).toBe("no findings");
	expect(later).not.toContain("review-loop-costs");
});

test("without the review store the strip keeps the round and drops tallies and Open in Review", () => {
	const markup = html(null);
	expect(text(markup, "review-loop-round")).toBe("Round 1 of 3");
	expect(markup).not.toContain("review-loop-tally");
	expect(markup).not.toContain("review-loop-open");
});

test("a reviewer's result row and Agent summary carry the loop", () => {
	const details: SubagentCompletionDetails = {
		childSessionId: "reviewer-1",
		roleName: "reviewer",
		task: "Review it",
		status: "completed",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0.214,
			turns: 2,
			contextTokens: 0,
		},
		durationMs: 1_000,
		delivery: "wake",
		reviewLoop: loop,
	};
	expect(
		html(loops(), <SubagentResult id="r" details={details} text="Subagent report" />),
	).toContain('data-testid="review-loop-strip"');
	const { reviewLoop: _loop, ...plain } = details;
	expect(
		html(loops(), <SubagentResult id="r" details={plain} text="Subagent report" />),
	).not.toContain("review-loop-strip");
	const t = (key: string, values?: Record<string, unknown>) =>
		key === "tools.agent.summaryReviewLoop"
			? `review round ${values?.round} of ${values?.rounds}`
			: key;
	expect(
		agentSummary(
			{ toolCallId: "1", args: {}, result: { details }, status: "done" } as never,
			t as never,
		),
	).toContain("review round 1 of 3");
});

test("Open in Review reveals the Review tool", async () => {
	type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean; window?: unknown; document?: unknown };
	const globals = globalThis as ReactGlobals;
	const saved = { ...globals };
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	Object.assign(globals, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: dom.window,
		document: dom.document,
	});
	const container = dom.document.createElement("div") as unknown as HTMLElement;
	dom.document.body.appendChild(container);
	const root = createRoot(container);
	const opened: string[] = [];
	try {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<ReviewLoopsContext.Provider value={loops(opened)}>
						<ReviewLoopStrip loop={loop} />
					</ReviewLoopsContext.Provider>
				</TooltipProvider>,
			),
		);
		const button = container.querySelector('[data-testid="review-loop-open"]');
		await act(async () => {
			button?.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		expect(opened).toEqual(["review"]);
	} finally {
		await act(async () => root.unmount());
		Object.assign(globals, {
			IS_REACT_ACT_ENVIRONMENT: saved.IS_REACT_ACT_ENVIRONMENT,
			window: saved.window,
			document: saved.document,
		});
	}
});
