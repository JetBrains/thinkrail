import { expect, test } from "bun:test";
import type { PlanReviewResult } from "@thinkrail/contracts";
import { composeText, parseVerdict, reviewFailureDetail } from "./requestReview";

const ID = "t_1";
const TITLE = "Wire login redirect";

test("parseVerdict extracts a fenced json verdict and stamps host-owned id/title", () => {
	const finalText = [
		"Here is my review.",
		"```json",
		'{ "verdict": "request_changes", "summary": "off-by-one", "findings": [',
		'  { "id": "f1", "path": "src/a.ts", "startLine": 4, "endLine": 6, "body": "loop bound" } ] }',
		"```",
	].join("\n");
	const result = parseVerdict(finalText, ID, TITLE);
	expect(result).not.toBeNull();
	expect(result?.itemId).toBe(ID);
	expect(result?.itemTitle).toBe(TITLE);
	expect(result?.verdict).toBe("request_changes");
	expect(result?.findings[0]).toEqual({
		id: "f1",
		kind: "inline",
		body: "loop bound",
		path: "src/a.ts",
		startLine: 4,
		endLine: 6,
	});
});

test("parseVerdict reads a reviewer's backslashes as path separators", () => {
	const result = parseVerdict(
		JSON.stringify({
			verdict: "request_changes",
			findings: [{ id: "f1", path: "src\\x.ts", startLine: 2, body: "b" }],
			readingOrder: [{ path: "C:\\repo\\src\\x.ts", why: "w" }],
		}),
		ID,
		TITLE,
	);
	expect(result?.findings[0]?.path).toBe("src/x.ts");
	expect(result?.readingOrder).toEqual([{ path: "C:/repo/src/x.ts", why: "w" }]);
});

test("parseVerdict accepts an approve with no findings and no fence (bare json)", () => {
	const result = parseVerdict('{ "verdict": "approve", "findings": [] }', ID, TITLE);
	expect(result?.verdict).toBe("approve");
	expect(result?.findings).toEqual([]);
});

test("parseVerdict rejects malformed / missing / bad-verdict output", () => {
	expect(parseVerdict(undefined, ID, TITLE)).toBeNull();
	expect(parseVerdict("no json here", ID, TITLE)).toBeNull();
	expect(parseVerdict("```json\nnot json\n```", ID, TITLE)).toBeNull();
	expect(parseVerdict('{ "verdict": "maybe", "findings": [] }', ID, TITLE)).toBeNull();
	expect(
		parseVerdict('{ "verdict": "approve", "findings": [ { "id": "f1" } ] }', ID, TITLE),
	).toBeNull();
});

const CHANGES: PlanReviewResult = {
	itemId: "t_1",
	itemTitle: "Wire login",
	verdict: "request_changes",
	summary: "one bug",
	findings: [
		{ id: "f1", kind: "inline", body: "off-by-one", path: "a.ts", startLine: 4, endLine: 6 },
	],
};

test("composeText tracks the fix budget: a live cycle tells the worker to fix, a spent one to wait", () => {
	const on = composeText(CHANGES, { kind: "changes", canAutoFix: true });
	expect(on).toContain("REQUEST_CHANGES");
	expect(on).toContain("request_review again");
	expect(on).toContain("[f1] (a.ts:4-6) off-by-one");

	const off = composeText(CHANGES, { kind: "changes", canAutoFix: false });
	expect(off).toContain("spent or auto-fix is off");
	expect(off).toContain("do NOT fix now");
	expect(off).not.toContain("request_review again");
});

test("an approve the host refused to settle tells the worker to resolve, not that it is done", () => {
	const text = composeText(
		{ ...CHANGES, verdict: "approve", findings: [] },
		{
			kind: "approve-blocked",
			openFindings: 2,
		},
	);
	expect(text).toContain("NOT settled");
	expect(text).toContain("2 earlier findings");
	expect(text).toContain("resolve_comment");
});

test("composeText for approve names the step and never asks for a fix", () => {
	const text = composeText({ ...CHANGES, verdict: "approve", findings: [] }, { kind: "approved" });
	expect(text).toContain("APPROVE");
	expect(text).not.toContain("REQUEST_CHANGES");
});

test("parseVerdict strips a model-supplied host-only field (blockedByOpenFindings)", () => {
	const result = parseVerdict(
		'{ "verdict": "approve", "findings": [], "blockedByOpenFindings": 5 }',
		ID,
		TITLE,
	);
	expect(result?.verdict).toBe("approve");
	// The host owns this field; a hallucinated value must not survive an approve and mislead the card.
	expect(result?.blockedByOpenFindings).toBeUndefined();
});

test("parseVerdict defaults a finding's kind and drops absent location fields", () => {
	const result = parseVerdict(
		'{ "verdict": "request_changes", "findings": [ { "id": "f1", "body": "no location" } ] }',
		ID,
		TITLE,
	);
	expect(result?.findings[0]).toEqual({ id: "f1", kind: "inline", body: "no location" });
});

test("reviewFailureDetail carries the subagent's own error and the resolved reviewer", () => {
	const detail = reviewFailureDetail(
		{ status: "error", errorMessage: "  provider returned 529 overloaded  " },
		{ provider: "anthropic", id: "claude-sonnet-4-5" },
	);
	expect(detail).toBe(" provider returned 529 overloaded; reviewer anthropic/claude-sonnet-4-5");
});

test("reviewFailureDetail redacts credentials the subagent surfaced", () => {
	const detail = reviewFailureDetail(
		{
			status: "error",
			errorMessage: "call failed with Authorization: Bearer sk-live-abc123def456",
		},
		undefined,
	);
	expect(detail).not.toContain("sk-live-abc123def456");
	expect(detail).toContain("[REDACTED]");
});

test("reviewFailureDetail bounds a long message and stays empty when there is nothing to add", () => {
	const long = reviewFailureDetail({ status: "error", errorMessage: "x".repeat(2000) }, undefined);
	expect(long.length).toBeLessThanOrEqual(501);

	expect(reviewFailureDetail({ status: "error" }, undefined)).toBe("");
	expect(reviewFailureDetail({ status: "aborted", errorMessage: "   " }, undefined)).toBe("");
});
