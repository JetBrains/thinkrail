import { expect, test } from "bun:test";
import type { PlanReviewResult } from "@thinkrail/contracts";
import { composeText } from "./requestReview";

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
