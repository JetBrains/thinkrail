import type { PlanReviewResult, ReviewComment, ReviewFixComment } from "@thinkrail/contracts";
import { isPlanReviewResult } from "@thinkrail/contracts";
import type { AdditionalAnalyticsCapture } from "../analytics";
import { addComment, anchorProblem, deleteComment } from "../reviews";
import { captureReviewCommentAdded } from "./productAnalytics";

function agentPath(path: string): string {
	return path.replaceAll("\\", "/");
}

function lastJsonFence(text: string): string | undefined {
	let last: string | undefined;
	for (const match of text.matchAll(/```json\s*([\s\S]*?)```/gi)) last = match[1];
	return last;
}

export function parseVerdict(
	finalText: string | undefined,
	itemId: string,
	itemTitle: string,
): PlanReviewResult | null {
	if (!finalText) return null;
	const raw = lastJsonFence(finalText) ?? finalText;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.trim());
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const candidate = { ...parsed, itemId, itemTitle };
	if (!isPlanReviewResult(candidate)) return null;
	const findings: ReviewFixComment[] = candidate.findings.map((f) => ({
		id: f.id,
		kind: f.kind ?? "inline",
		body: f.body,
		...(f.path ? { path: agentPath(f.path) } : {}),
		...(f.startLine !== undefined ? { startLine: f.startLine } : {}),
		...(f.endLine !== undefined ? { endLine: f.endLine } : {}),
	}));
	// Construct explicitly, never spread the model object: `blockedByOpenFindings` is host-set only, so a
	// hallucinated value must not survive an approve. See planReview.SPEC.md.
	return {
		verdict: candidate.verdict,
		itemId,
		itemTitle,
		...(candidate.summary !== undefined ? { summary: candidate.summary } : {}),
		...(candidate.readingOrder !== undefined
			? {
					readingOrder: candidate.readingOrder.map((step) => ({
						path: agentPath(step.path),
						why: step.why,
					})),
				}
			: {}),
		findings,
	};
}

export type FindingProvenance = Pick<ReviewComment, "origin" | "loop">;

/** File a reviewer finding into the Review tab (an inline comment when it anchors, else review-level).
 * Anchor resolution is best-effort — a bad anchor falls back to a review-level comment — but a store-write
 * failure propagates so the caller cancels the review rather than dropping the finding. See host/SPEC.md. */
function fileFinding(
	workspaceId: string,
	f: ReviewFixComment,
	provenance: FindingProvenance,
): Promise<ReviewComment> {
	if (f.path && f.startLine && !anchorProblem(workspaceId, f.path, f.startLine)) {
		return addComment({
			workspaceId,
			kind: "inline",
			author: "agent",
			body: f.body,
			...provenance,
			anchor: {
				path: f.path,
				side: "worktree",
				contentHash: "",
				selectors: [
					{ kind: "lineRange", startLine: f.startLine, endLine: f.endLine ?? f.startLine },
				],
			},
		});
	}
	return addComment({
		workspaceId,
		kind: "review",
		author: "agent",
		body: f.body,
		...provenance,
		anchor: null,
	});
}

/** File a whole finding set as one all-or-nothing operation: if any `fileFinding()` write throws
 * partway, the drafts already persisted in this call are deleted before the error propagates, so a
 * partial failure never strands open findings whose canonical ids the caller never received. All filed
 * comments are still drafts here, so `deleteComment` always applies. See planReview.SPEC.md. */
export async function fileFindings(
	workspaceId: string,
	raw: ReviewFixComment[],
	provenance: FindingProvenance,
	capture: AdditionalAnalyticsCapture | null,
): Promise<{ filed: ReviewFixComment[]; comments: ReviewComment[] }> {
	const filed: ReviewFixComment[] = [];
	const comments: ReviewComment[] = [];
	try {
		for (const f of raw) {
			const persisted = await fileFinding(workspaceId, f, provenance);
			captureReviewCommentAdded(capture, persisted);
			filed.push({ ...f, id: persisted.id });
			comments.push(persisted);
		}
	} catch (err) {
		for (const f of filed) await deleteComment(workspaceId, f.id).catch(() => {});
		throw err;
	}
	return { filed, comments };
}
